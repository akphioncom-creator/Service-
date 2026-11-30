import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  FlatList,
  TouchableOpacity,
  Image,
  Alert,
  ActivityIndicator,
  ScrollView,
  Share,
  Platform,
  Modal,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system';
import * as DocumentPicker from 'expo-document-picker';
import API from '../apiConfig';
import {
  fetchCardsFromServer,
  deleteCardOnServer,
  getAuthToken,
  resetAllScansOnServer,
  fetchScanSummary,
  fetchScanRoundsHistory,
  sendRegistrationToServer,
  saveFaceVectorOnServer,
} from './serverApi';

// ব্যক্তির তথ্য ও স্ক্যানের চিহ্ন (লাল/সবুজ) সার্ভার ও লোকাল স্টোরেজে সংরক্ষিত থাকে
// প্রতিটি কার্ডের ১২৮-মাত্রার faceVector ব্যাকআপ ও যাচাইয়ের জন্য সংরক্ষিত থাকে, তবে লিস্টে সংখ্যাগুলো না দেখিয়ে শুধু Face AI স্ট্যাটাস ব্যাজ দেখানো হয়
const PAGE_SIZE = 30;
const EXPORT_FETCH_LIMIT = 100;
const STORAGE_KEY = 'smart_cards_data';
const PERSON_LIST_KEY = 'persistent_numbers_data';
const SAF_PARENT_DIR_KEY = 'smart_service_saf_parent_dir';
const EXPORT_FOLDER_NAME = 'Smart Service';
const BACKUP_FORMAT_VERSION = '1.1';

// লিগ্যাসি ও বর্তমান FileSystem API নিরাপদে লোড করা
function getLegacyFileSystem() {
  try {
    return require('expo-file-system/legacy');
  } catch (_) {
    return FileSystem;
  }
}

// যেকোনো মানকে নিরাপদে স্ট্রিং-এ রূপান্তর (খালি/undefined হলে ক্র্যাশ এড়াতে)
const safeText = (value) => (value === undefined || value === null ? '' : String(value));

// কার্ড থেকে নিরাপদে faceVector অ্যারে বের করা (লিস্টে সংখ্যা না দেখালেও ব্যাকআপ/রিস্টোর ও সিঙ্কের জন্য)
const extractFaceVector = (raw) => {
  if (!raw || typeof raw !== 'object') return null;
  const candidate =
    raw.faceVector !== undefined
      ? raw.faceVector
      : raw.face_vector !== undefined
      ? raw.face_vector
      : raw.vector;

  if (!candidate) return null;

  let arr = candidate;
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim();
    if (!trimmed) return null;
    try {
      arr = JSON.parse(trimmed);
    } catch (_) {
      return null;
    }
  }

  if (!Array.isArray(arr) || arr.length === 0) return null;
  const nums = arr.map((n) => Number(n));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return nums;
};

// পেশার পাঁচটি ভাগ এবং প্রতিটির সামাজিক অবস্থার চারটি ভাগ (কার্ড তৈরির ফর্মের তালিকার সাথে হুবহু মিল রাখতে হবে)
const OCCUPATION_OPTIONS = ['কৃষক', 'শ্রমিক', 'ব্যবসায়ী', 'গৃহিণী', 'অন্যান্য'];
const SOCIAL_STATUS_OPTIONS = ['Extremely Poor', 'Poor', 'Middle Class', 'Disabled'];

// তুলনার আগে লেখা মিলিয়ে নেওয়া: দুই পাশের ফাঁকা বাদ, ছোট হাতের অক্ষর, একাধিক ফাঁকা এক ফাঁকা
const normalizeText = (value) => safeText(value).trim().toLowerCase().replace(/\s+/g, ' ');

// পেশা মিলেছে কিনা। "অন্যান্য" বেছে নিলে মূল চার পেশার বাইরের যেকোনো লেখা (যেমন হাতে লেখা অন্য পেশা) এর মধ্যে ধরা হয়;
// পেশা একেবারে ফাঁকা থাকলে শুধু All-এ দেখাবে
const matchesOccupation = (item, selected) => {
  const value = normalizeText(item.occupation);
  if (!value) return false;
  if (selected === 'অন্যান্য') {
    const mainFour = OCCUPATION_OPTIONS.filter((o) => o !== 'অন্যান্য').map(normalizeText);
    return !mainFour.includes(value);
  }
  return value === normalizeText(selected);
};

// সার্চ বক্সে শুধু এনআইডি (সংখ্যা) লেখা যাবে: বাংলা সংখ্যা ইংরেজিতে বদলে যায়, সংখ্যা ছাড়া সব অক্ষর বাদ যায়
// (এনআইডি সর্বোচ্চ ১৭ ডিজিটের হয়)
const NID_MAX_LENGTH = 17;
const sanitizeNid = (text) =>
  String(text || '')
    .replace(/[০-৯]/g, (d) => '০১২৩৪৫৬৭৮৯'.indexOf(d))
    .replace(/[^0-9]/g, '')
    .slice(0, NID_MAX_LENGTH);

// ISO সময়কে পড়ার উপযোগী তারিখ-সময়ে রূপান্তর (দিন/মাস/বছর ঘণ্টা:মিনিট)
const formatDateTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

// ডাটাবেজ পরিবর্তনের জন্য পোর্টেবল কার্ড রেকর্ড তৈরি (প্রত্যেকটির faceVector সহ)
function normalizePortableRecord(raw, fallbackVector = null) {
  if (!raw || typeof raw !== 'object') return null;
  const nid = safeText(raw.nid).trim();
  const name = safeText(raw.name).trim();
  const uniqueCode = safeText(raw.uniqueCode || raw.unique_code).trim();
  if (!nid && !uniqueCode && !name) return null;

  const vec = extractFaceVector(raw) || extractFaceVector(fallbackVector) || null;

  return {
    id: safeText(raw.id || raw.clientId || raw.client_id || uniqueCode || nid),
    uniqueCode,
    name,
    fatherName: safeText(raw.fatherName || raw.father_name),
    motherName: safeText(raw.motherName || raw.mother_name),
    nid,
    phone: safeText(raw.phone),
    dob: safeText(raw.dob),
    age: raw.age === undefined || raw.age === null || raw.age === '' ? null : Number(raw.age),
    ageText: safeText(raw.ageText || raw.age_text),
    gender: safeText(raw.gender),
    maritalStatus: safeText(raw.maritalStatus || raw.marital_status),
    spouseNid: safeText(raw.spouseNid || raw.spouse_nid),
    occupation: safeText(raw.occupation),
    socialStatus: safeText(raw.socialStatus || raw.social_status),
    areaType: safeText(raw.areaType || raw.area_type),
    areaName: safeText(raw.areaName || raw.area_name),
    ward: safeText(raw.ward),
    village: safeText(raw.village || raw.areaName || raw.area_name),
    upazila: safeText(raw.upazila),
    district: safeText(raw.district),
    photoUrl: safeText(raw.photoUrl || raw.photo_url),
    hasFace: Boolean(vec || raw.hasFace || raw.has_face),
    faceVector: vec,
    scannedAt: raw.scannedAt || raw.scanned_at || null,
    createdAt: raw.createdAt || raw.created_at || new Date().toISOString(),
  };
}

// ফোনের লোকাল স্টোরেজ (smart_cards_data ও persistent_numbers_data) থেকে সব স্ক্যান চিহ্ন মুছে স্বাভাবিক করা
async function clearAllLocalScanStatuses() {
  const keys = [STORAGE_KEY, PERSON_LIST_KEY];
  for (let k = 0; k < keys.length; k += 1) {
    const key = keys[k];
    try {
      const raw = await AsyncStorage.getItem(key);
      if (!raw) continue;
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) continue;
      const resetList = list.map((item) => {
        if (!item || typeof item !== 'object') return item;
        const copy = { ...item };
        delete copy.scanned;
        copy.isScanned = false;
        copy.scanStatus = 'unscanned';
        copy.scannedAt = null;
        delete copy.scanned_at;
        return copy;
      });
      await AsyncStorage.setItem(key, JSON.stringify(resetList));
    } catch (_) {}
  }
}

// পেশা ও সামাজিক অবস্থা বাছাইয়ের ছোট বাটন
function FilterChip({ label, active, onPress }) {
  return (
    <TouchableOpacity
      style={[styles.optChip, active && styles.optChipActive]}
      onPress={onPress}
      activeOpacity={0.7}
    >
      <Text style={[styles.optChipText, active && styles.optChipTextActive]}>{label}</Text>
    </TouchableOpacity>
  );
}

export default function PersonListScreen({ onBack }) {
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  // স্ক্যান ফিল্টার: null = সব, 'scanned' = শুধু স্ক্যান হয়েছে, 'notScanned' = শুধু স্ক্যান হয়নি
  const [scanFilter, setScanFilter] = useState(null);
  // পেশা ও সামাজিক অবস্থার ফিল্টার: null = সব। দুটি একসাথে দিলে দুটোই মিলতে হবে (যেমন কৃষক + Poor)
  const [occupationFilter, setOccupationFilter] = useState(null);
  const [statusFilter, setStatusFilter] = useState(null);
  // পেশা ও অবস্থার দুটি সারি ডিফল্টে লুকানো থাকে; প্রথম সারির শেষের ^ চিহ্নে চাপলে দেখায়
  const [showMoreFilters, setShowMoreFilters] = useState(false);
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [token, setToken] = useState(null); // ছবি দেখানোর জন্য
  const [restarting, setRestarting] = useState(false); // রিস্টার্ট চলাকালীন বারবার চাপ ঠেকাতে
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);

  // সার্ভারের স্ক্যান সারাংশ (মোট, স্ক্যান হয়েছে, বাকি আছে, বর্তমান দফা)
  const [scanSummary, setScanSummary] = useState({
    total: 0,
    scanned: 0,
    unscanned: 0,
    currentRound: 1,
  });

  // রিসেটের পর সার্ভারে সংরক্ষিত আগের দফাগুলোর ইতিহাস দেখার মডাল
  const [showRoundsModal, setShowRoundsModal] = useState(false);
  const [loadingRounds, setLoadingRounds] = useState(false);
  const [roundsHistory, setRoundsHistory] = useState([]);

  const mountedRef = useRef(true);
  const requestIdRef = useRef(0); // দ্রুত সার্চ করলে পুরনো উত্তর যেন নতুনটাকে ঢেকে না দেয়
  const syncedVectorCodesRef = useRef(new Set()); // একই সেশনে একই কার্ডের ভেক্টর বারবার সিঙ্ক ঠেকাতে

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // সার্ভার থেকে স্ক্যান সারাংশ রিফ্রেশ করা
  const refreshServerSummary = useCallback(async () => {
    const sumRes = await fetchScanSummary();
    if (mountedRef.current && sumRes.ok) {
      setScanSummary({
        total: sumRes.total || 0,
        scanned: sumRes.scanned || 0,
        unscanned:
          sumRes.unscanned !== undefined
            ? sumRes.unscanned
            : Math.max(0, (sumRes.total || 0) - (sumRes.scanned || 0)),
        currentRound: sumRes.currentRound || 1,
      });
    }
    return sumRes;
  }, []);

  // সার্ভার থেকে আসা কার্ডগুলোর সাথে ফোনের লোকাল ভেক্টর মিলিয়ে দেখা এবং সার্ভারে ভেক্টর না থাকলে স্বয়ংক্রিয়ভাবে আপলোড করা
  const enrichAndSyncLocalVectors = useCallback(async (serverRows) => {
    if (!Array.isArray(serverRows) || serverRows.length === 0) return serverRows;

    const localVecByCode = new Map();
    const localVecByNid = new Map();

    try {
      const rawLocal = await AsyncStorage.getItem(STORAGE_KEY);
      const parsedLocal = rawLocal ? JSON.parse(rawLocal) : [];
      if (Array.isArray(parsedLocal)) {
        parsedLocal.forEach((loc) => {
          const vec = extractFaceVector(loc);
          if (vec) {
            const c = safeText(loc.uniqueCode || loc.unique_code).trim();
            const n = safeText(loc.nid).trim();
            if (c) localVecByCode.set(c, vec);
            if (n) localVecByNid.set(n, vec);
          }
        });
      }
    } catch (_) {}

    const pendingAutoUploads = [];

    const enriched = serverRows.map((row) => {
      const code = safeText(row.uniqueCode || row.unique_code).trim();
      const nid = safeText(row.nid).trim();
      const serverVec = extractFaceVector(row);
      const serverHasFlag = Boolean(row.hasFace || row.has_face || serverVec);
      const localVec =
        (code && localVecByCode.get(code)) ||
        (nid && localVecByNid.get(nid)) ||
        null;

      const resolvedVec = serverVec || localVec || null;
      const hasFace = Boolean(serverHasFlag || resolvedVec);

      // সার্ভারে ভেক্টর নেই কিন্তু ফোনের লোকাল স্টোরেজে ভেক্টর আছে -> ব্যাকগ্রাউন্ডে সার্ভারে পাঠিয়ে দেওয়া
      if (!serverHasFlag && localVec && code && !syncedVectorCodesRef.current.has(code)) {
        syncedVectorCodesRef.current.add(code);
        pendingAutoUploads.push({ code, vector: localVec });
      }

      return {
        ...row,
        hasFace,
        faceVector: resolvedVec,
      };
    });

    if (pendingAutoUploads.length > 0 && typeof saveFaceVectorOnServer === 'function') {
      (async () => {
        for (let i = 0; i < pendingAutoUploads.length; i += 1) {
          if (!mountedRef.current) break;
          const job = pendingAutoUploads[i];
          try {
            const res = await saveFaceVectorOnServer(job.code, job.vector);
            if (!res || !res.ok) {
              syncedVectorCodesRef.current.delete(job.code);
            }
          } catch (_) {
            syncedVectorCodesRef.current.delete(job.code);
          }
        }
      })();
    }

    return enriched;
  }, []);

  // সার্ভার থেকে একটি পাতা আনা। mode: 'initial' (নতুন করে) | 'more' (আরও) | 'refresh' (টেনে রিফ্রেশ)
  const loadPage = useCallback(
    async (pageNum, query, mode, activeScanFilter = scanFilter) => {
      const reqId = ++requestIdRef.current;
      if (mode === 'more') setLoadingMore(true);
      else if (mode === 'refresh') setRefreshing(true);
      else setLoading(true);
      setError('');

      const serverScanStatus =
        activeScanFilter === 'scanned'
          ? 'scanned'
          : activeScanFilter === 'notScanned'
          ? 'unscanned'
          : 'all';

      const result = await fetchCardsFromServer({
        page: pageNum,
        limit: PAGE_SIZE,
        q: query,
        scanStatus: serverScanStatus,
      });
      if (!mountedRef.current || reqId !== requestIdRef.current) return;

      if (result.ok) {
        const [tk, enrichedItems] = await Promise.all([
          getAuthToken().catch(() => null),
          enrichAndSyncLocalVectors(result.items),
        ]);
        if (!mountedRef.current || reqId !== requestIdRef.current) return;

        if (tk) setToken(tk);

        if (result.summary) {
          setScanSummary({
            total: result.summary.total || 0,
            scanned: result.summary.scanned || 0,
            unscanned:
              result.summary.unscanned !== undefined
                ? result.summary.unscanned
                : Math.max(0, (result.summary.total || 0) - (result.summary.scanned || 0)),
            currentRound: result.summary.currentRound || 1,
          });
        } else {
          refreshServerSummary();
        }

        setItems((prev) =>
          mode === 'more'
            ? [...prev, ...enrichedItems.filter((n) => !prev.some((p) => p.uniqueCode === n.uniqueCode))]
            : enrichedItems
        );
        setTotal(result.total);
        setPage(result.page);
      } else {
        setError(result.message);
      }

      setLoading(false);
      setLoadingMore(false);
      setRefreshing(false);
    },
    [enrichAndSyncLocalVectors, refreshServerSummary, scanFilter]
  );

  // টাইপ থামার ০.৪ সেকেন্ড পর সার্ভারে খোঁজা হবে (প্রতিটি অক্ষরে নয়)
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(searchQuery.trim()), 400);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    loadPage(1, debouncedQuery, 'initial', scanFilter);
  }, [debouncedQuery, scanFilter, loadPage]);

  const handleEndReached = () => {
    if (loading || loadingMore || refreshing || error) return;
    if (items.length >= total) return;
    loadPage(page + 1, debouncedQuery, 'more', scanFilter);
  };

  // কিবোর্ডের সার্চ (🔍) বাটনে চাপ দিলে ০.৪ সেকেন্ড অপেক্ষা না করে সাথে সাথে খোঁজা হবে
  const handleSubmitSearch = () => {
    const q = searchQuery.trim();
    if (q === debouncedQuery) loadPage(1, q, 'initial', scanFilter);
    else setDebouncedQuery(q);
  };

  // ডিভাইসের ডকুমেন্ট/ক্যাশ ডিরেক্টরি খুঁজে বের করা
  const getWritableDirectory = () => {
    const legacyFS = getLegacyFileSystem();
    return (
      legacyFS.documentDirectory ||
      FileSystem.documentDirectory ||
      legacyFS.cacheDirectory ||
      FileSystem.cacheDirectory ||
      ''
    );
  };

  // ফোনের স্টোরেজে "Smart Service" নামে ফোল্ডার তৈরি করে তার ভেতরে JSON ফাইল সেভ করা
  const saveJsonToSmartServiceFolder = async (fileName, jsonString) => {
    const legacyFS = getLegacyFileSystem();
    const SAF =
      FileSystem.StorageAccessFramework ||
      (legacyFS && legacyFS.StorageAccessFramework);

    // ১. অ্যাপের অভ্যন্তরীণ ডকুমেন্ট ডিরেক্টরিতেও "Smart Service" ফোল্ডারে ব্যাকআপ রাখা
    const internalBase = getWritableDirectory();
    let internalFileUri = '';
    if (internalBase) {
      try {
        const cleanBase = internalBase.endsWith('/') ? internalBase : `${internalBase}/`;
        const internalFolderUri = `${cleanBase}${encodeURIComponent(EXPORT_FOLDER_NAME)}/`;
        const mkDir = legacyFS.makeDirectoryAsync || FileSystem.makeDirectoryAsync;
        if (typeof mkDir === 'function') {
          await mkDir(internalFolderUri, { intermediates: true });
        }
        internalFileUri = `${internalFolderUri}${fileName}`;
        const writeFn = legacyFS.writeAsStringAsync || FileSystem.writeAsStringAsync;
        if (typeof writeFn === 'function') {
          await writeFn(internalFileUri, jsonString, {
            encoding: legacyFS.EncodingType ? legacyFS.EncodingType.UTF8 : 'utf8',
          });
        }
      } catch (_) {
        internalFileUri = '';
      }
    }

    // ২. Android-এ দৃশ্যমান ফোনের স্টোরেজে (যেমন Download/Smart Service) ফোল্ডার তৈরি ও সেভ করা
    if (Platform.OS === 'android' && SAF && typeof SAF.requestDirectoryPermissionsAsync === 'function') {
      const writeToParentUri = async (parentUri) => {
        const decodedParent = decodeURIComponent(parentUri);
        let smartServiceFolderUri = '';

        if (
          decodedParent.endsWith(`/${EXPORT_FOLDER_NAME}`) ||
          decodedParent.endsWith(`:${EXPORT_FOLDER_NAME}`)
        ) {
          smartServiceFolderUri = parentUri;
        } else {
          const children = await SAF.readDirectoryAsync(parentUri);
          const existingFolder = (children || []).find((childUri) => {
            try {
              const decoded = decodeURIComponent(childUri);
              return (
                decoded.endsWith(`/${EXPORT_FOLDER_NAME}`) ||
                decoded.endsWith(`:${EXPORT_FOLDER_NAME}`)
              );
            } catch (_) {
              return false;
            }
          });

          if (existingFolder) {
            smartServiceFolderUri = existingFolder;
          } else {
            smartServiceFolderUri = await SAF.makeDirectoryAsync(parentUri, EXPORT_FOLDER_NAME);
          }
        }

        const createdFileUri = await SAF.createFileAsync(
          smartServiceFolderUri,
          fileName,
          'application/json'
        );

        const safWrite =
          SAF.writeAsStringAsync ||
          legacyFS.writeAsStringAsync ||
          FileSystem.writeAsStringAsync;

        await safWrite(createdFileUri, jsonString, {
          encoding: legacyFS.EncodingType ? legacyFS.EncodingType.UTF8 : 'utf8',
        });

        return createdFileUri;
      };

      // আগে থেকে অনুমতি নেওয়া ফোল্ডার থাকলে সরাসরি সেখানেই "Smart Service" ফোল্ডার ব্যবহার করবে
      const savedParentUri = await AsyncStorage.getItem(SAF_PARENT_DIR_KEY);
      if (savedParentUri) {
        try {
          const savedUri = await writeToParentUri(savedParentUri);
          return {
            ok: true,
            fileUri: savedUri,
            locationLabel: `Download / ${EXPORT_FOLDER_NAME} / ${fileName}`,
            usedPublicFolder: true,
          };
        } catch (_) {
          // অনুমতি বাতিল হয়ে থাকলে নিচের ধাপে নতুন করে অনুমতি নেবে
          await AsyncStorage.removeItem(SAF_PARENT_DIR_KEY);
        }
      }

      // প্রথমবার ফোনের Download ফোল্ডারের অনুমতি নিয়ে তার ভেতরে "Smart Service" ফোল্ডার তৈরি করবে
      let initialUri;
      try {
        if (typeof SAF.getUriForDirectoryInRoot === 'function') {
          initialUri = SAF.getUriForDirectoryInRoot('Download');
        }
      } catch (_) {
        initialUri = undefined;
      }

      const permission = await SAF.requestDirectoryPermissionsAsync(initialUri);
      if (permission && permission.granted && permission.directoryUri) {
        await AsyncStorage.setItem(SAF_PARENT_DIR_KEY, permission.directoryUri);
        const savedUri = await writeToParentUri(permission.directoryUri);
        return {
          ok: true,
          fileUri: savedUri,
          locationLabel: `Download / ${EXPORT_FOLDER_NAME} / ${fileName}`,
          usedPublicFolder: true,
        };
      }
    }

    if (internalFileUri) {
      return {
        ok: true,
        fileUri: internalFileUri,
        locationLabel: `${EXPORT_FOLDER_NAME} / ${fileName}`,
        usedPublicFolder: false,
      };
    }

    throw new Error('ডিভাইসে "Smart Service" ফোল্ডার তৈরি করে ফাইল সেভ করা যায়নি।');
  };

  // সবগুলো ব্যক্তির তথ্য (প্রত্যেকটির ভেক্টরসহ) একসাথে "Smart Service" ফোল্ডারে সেভ করা
  const handleExportAllPersons = async () => {
    if (exporting || importing) return;
    setExporting(true);

    try {
      // লোকাল স্টোরেজ ও মেমোরিতে লোড হওয়া আইটেম থেকে ভেক্টর ম্যাপ তৈরি করা
      const localVectorByCode = new Map();
      const localVectorByNid = new Map();
      const localStoredList = [];

      items.forEach((it) => {
        const vec = extractFaceVector(it);
        if (vec) {
          if (it.uniqueCode) localVectorByCode.set(String(it.uniqueCode).trim(), vec);
          if (it.nid) localVectorByNid.set(String(it.nid).trim(), vec);
        }
      });

      try {
        const rawLocal = await AsyncStorage.getItem(STORAGE_KEY);
        const parsedLocal = rawLocal ? JSON.parse(rawLocal) : [];
        if (Array.isArray(parsedLocal)) {
          parsedLocal.forEach((loc) => {
            localStoredList.push(loc);
            const vec = extractFaceVector(loc);
            if (vec) {
              if (loc.uniqueCode) localVectorByCode.set(String(loc.uniqueCode).trim(), vec);
              if (loc.nid) localVectorByNid.set(String(loc.nid).trim(), vec);
            }
          });
        }
      } catch (_) {}

      const allRecords = [];
      let currentPage = 1;
      let expectedTotal = Infinity;

      while (allRecords.length < expectedTotal) {
        const res = await fetchCardsFromServer({
          page: currentPage,
          limit: EXPORT_FETCH_LIMIT,
          q: '',
        });

        if (!res.ok) {
          throw new Error(res.message || 'সার্ভার থেকে সব তথ্য আনা যায়নি।');
        }

        const batch = Array.isArray(res.items) ? res.items : [];
        expectedTotal = typeof res.total === 'number' && res.total > 0 ? res.total : batch.length;

        if (batch.length === 0) break;

        for (let i = 0; i < batch.length; i += 1) {
          const row = batch[i];
          const codeKey = safeText(row.uniqueCode || row.unique_code).trim();
          const nidKey = safeText(row.nid).trim();
          const fallbackVec =
            (codeKey && localVectorByCode.get(codeKey)) ||
            (nidKey && localVectorByNid.get(nidKey)) ||
            null;
          const normalized = normalizePortableRecord(row, fallbackVec);
          if (normalized) allRecords.push(normalized);
        }

        if (batch.length < EXPORT_FETCH_LIMIT) break;
        currentPage += 1;
      }

      const localFallbackRecords = localStoredList
        .map((loc) => normalizePortableRecord(loc))
        .filter(Boolean);

      const finalRecords = allRecords.length > 0 ? allRecords : localFallbackRecords;

      if (finalRecords.length === 0) {
        Alert.alert('তথ্য নেই', 'ডাউনলোড করার মতো কোনো ব্যক্তির তথ্য পাওয়া যায়নি।');
        return;
      }

      const vectorsIncludedCount = finalRecords.filter(
        (r) => Array.isArray(r.faceVector) && r.faceVector.length > 0
      ).length;

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const fileName = `smart_service_persons_with_vectors_${timestamp}.json`;

      const backupPayload = {
        app: 'Smart Service',
        folder: EXPORT_FOLDER_NAME,
        schemaVersion: BACKUP_FORMAT_VERSION,
        exportedAt: new Date().toISOString(),
        totalRecords: finalRecords.length,
        vectorsIncludedCount,
        persons: finalRecords,
      };

      const jsonString = JSON.stringify(backupPayload, null, 2);
      const saveOutcome = await saveJsonToSmartServiceFolder(fileName, jsonString);

      // লোকাল স্টোরেজে বিদ্যমান ভেক্টর অক্ষুণ্ণ রেখে নিরাপদভাবে ব্যাকআপ মার্জ করা (কোনো ভেক্টর মুছবে না)
      const safeMergeMap = new Map();
      localStoredList.forEach((oldItem) => {
        const key = safeText(oldItem.uniqueCode || oldItem.nid || oldItem.id).trim();
        if (key) safeMergeMap.set(key, oldItem);
      });
      finalRecords.forEach((rec) => {
        const key = safeText(rec.uniqueCode || rec.nid || rec.id).trim();
        if (key) {
          const prev = safeMergeMap.get(key) || {};
          const keptVec = extractFaceVector(rec) || extractFaceVector(prev) || null;
          safeMergeMap.set(key, {
            ...prev,
            ...rec,
            faceVector: keptVec,
            hasFace: Boolean(keptVec || rec.hasFace || prev.hasFace),
          });
        }
      });
      await AsyncStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(Array.from(safeMergeMap.values()).slice(0, 2000))
      );

      if (!mountedRef.current) return;

      Alert.alert(
        'Smart Service ফোল্ডারে সেভ হয়েছে',
        `ফোল্ডার: ${EXPORT_FOLDER_NAME}\nফাইল: ${fileName}\nমোট তথ্য: ${finalRecords.length}টি (ভেক্টরসহ: ${vectorsIncludedCount}টি)`,
        [
          {
            text: 'ফোল্ডার পরিবর্তন',
            onPress: async () => {
              await AsyncStorage.removeItem(SAF_PARENT_DIR_KEY);
              Alert.alert('তথ্য', 'পরের বার ডাউনলোড চাপলে নতুন ফোল্ডার বাছাই করতে পারবেন।');
            },
          },
          {
            text: 'শেয়ার করুন',
            onPress: async () => {
              try {
                await Share.share({
                  title: fileName,
                  url: saveOutcome.fileUri,
                  message: `Smart Service ব্যাকআপ ফাইল (${finalRecords.length} জন, ভেক্টরসহ ${vectorsIncludedCount} জন): ${fileName}`,
                });
              } catch (_) {}
            },
          },
          { text: 'ঠিক আছে', style: 'cancel' },
        ]
      );
    } catch (err) {
      console.error('Export persons error:', err);
      if (mountedRef.current) {
        Alert.alert('ডাউনলোড ব্যর্থ', err.message || 'তথ্য ডাউনলোড করতে সমস্যা হয়েছে।');
      }
    } finally {
      if (mountedRef.current) setExporting(false);
    }
  };

  // ডিভাইসের "Smart Service" ফোল্ডার বা যেকোনো স্থান থেকে ব্যাকআপ ফাইল ইমপোর্ট করে সার্ভার/নতুন ডাটাবেজে সেভ করা
  const handleImportPersonsFromFile = async () => {
    if (importing || exporting) return;

    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['application/json', 'text/plain', '*/*'],
        copyToCacheDirectory: true,
        multiple: false,
      });

      if (picked.canceled || !picked.assets || !picked.assets[0]) {
        return;
      }

      const asset = picked.assets[0];
      const fileUri = asset.uri;
      if (!fileUri) {
        Alert.alert('ত্রুটি', 'নির্বাচিত ফাইলের ঠিকানা পাওয়া যায়নি।');
        return;
      }

      setImporting(true);

      const legacyFS = getLegacyFileSystem();
      let rawContent = '';
      if (typeof legacyFS.readAsStringAsync === 'function') {
        rawContent = await legacyFS.readAsStringAsync(fileUri, {
          encoding: legacyFS.EncodingType ? legacyFS.EncodingType.UTF8 : 'utf8',
        });
      } else if (typeof FileSystem.readAsStringAsync === 'function') {
        rawContent = await FileSystem.readAsStringAsync(fileUri);
      } else {
        throw new Error('ফাইল পড়ার সুবিধা পাওয়া যায়নি।');
      }

      const parsed = JSON.parse(rawContent);
      const rawList = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed && parsed.persons)
        ? parsed.persons
        : Array.isArray(parsed && parsed.items)
        ? parsed.items
        : null;

      if (!rawList) {
        throw new Error('সঠিক ব্যাকআপ JSON ফাইল নয়।');
      }

      const importedRecords = rawList
        .map((row) => normalizePortableRecord(row))
        .filter(Boolean);

      if (importedRecords.length === 0) {
        throw new Error('ফাইলে কোনো বৈধ ব্যক্তির তথ্য পাওয়া যায়নি।');
      }

      // লোকাল স্টোরেজে প্রত্যেক ব্যক্তির তথ্য ও ভেক্টর সংরক্ষণ ও মার্জ করা
      const existingRaw = await AsyncStorage.getItem(STORAGE_KEY);
      const existingList = existingRaw ? JSON.parse(existingRaw) : [];
      const mergedMap = new Map();

      if (Array.isArray(existingList)) {
        existingList.forEach((oldRec) => {
          const norm = normalizePortableRecord(oldRec);
          if (norm) {
            const key = norm.nid || norm.uniqueCode || norm.id;
            if (key) mergedMap.set(key, norm);
          }
        });
      }

      importedRecords.forEach((newRec) => {
        const key = newRec.nid || newRec.uniqueCode || newRec.id;
        if (key) {
          const prev = mergedMap.get(key) || {};
          const mergedVec = newRec.faceVector || prev.faceVector || null;
          mergedMap.set(key, {
            ...prev,
            ...newRec,
            faceVector: mergedVec,
            hasFace: Boolean(mergedVec || newRec.hasFace || prev.hasFace),
          });
        }
      });

      const mergedArray = Array.from(mergedMap.values()).slice(0, 2000);
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(mergedArray));

      // নতুন ডাটাবেজ বা সার্ভারে তথ্য ও প্রতিটি ব্যক্তির ভেক্টর রিস্টোর করা
      let syncedCount = 0;
      let vectorsRestoredCount = 0;
      let skippedOrDuplicateCount = 0;
      let failedCount = 0;

      for (let i = 0; i < importedRecords.length; i += 1) {
        if (!mountedRef.current) break;
        const rec = importedRecords[i];
        const key = rec.nid || rec.uniqueCode || rec.id;
        const mergedRec = (key && mergedMap.get(key)) || rec;
        const vectorToSync = mergedRec.faceVector || rec.faceVector || null;

        const pushRes = await sendRegistrationToServer({
          ...mergedRec,
          faceVector: vectorToSync,
        });

        if (pushRes.ok) {
          syncedCount += 1;
          const targetCode = (pushRes.card && pushRes.card.uniqueCode) || mergedRec.uniqueCode;
          if (vectorToSync && targetCode && typeof saveFaceVectorOnServer === 'function') {
            const vecSaved = await saveFaceVectorOnServer(targetCode, vectorToSync);
            if (vecSaved.ok) {
              vectorsRestoredCount += 1;
              syncedVectorCodesRef.current.add(String(targetCode));
            }
          }
        } else if (pushRes.status === 409) {
          skippedOrDuplicateCount += 1;
          const existingCode = pushRes.uniqueCode || mergedRec.uniqueCode;
          if (vectorToSync && existingCode && typeof saveFaceVectorOnServer === 'function') {
            const vecSaved = await saveFaceVectorOnServer(existingCode, vectorToSync);
            if (vecSaved.ok) {
              vectorsRestoredCount += 1;
              syncedVectorCodesRef.current.add(String(existingCode));
            }
          }
        } else {
          failedCount += 1;
        }
      }

      if (!mountedRef.current) return;

      await loadPage(1, debouncedQuery, 'refresh', scanFilter);

      Alert.alert(
        'ইমপোর্ট সম্পন্ন',
        `ফাইল থেকে পড়া হয়েছে: ${importedRecords.length}টি তথ্য\nসার্ভারে নতুন যুক্ত: ${syncedCount}টি\nভেক্টর রিস্টোর হয়েছে: ${vectorsRestoredCount}টি\nআগে থেকেই বিদ্যমান: ${skippedOrDuplicateCount}টি${failedCount > 0 ? `\nসার্ভারে পাঠানো যায়নি: ${failedCount}টি (ভেক্টরসহ লোকাল স্টোরেজে সেভ আছে)` : ''}`
      );
    } catch (err) {
      console.error('Import persons error:', err);
      if (mountedRef.current) {
        Alert.alert('ইমপোর্ট ব্যর্থ', err.message || 'ফাইলটি ইমপোর্ট করা যায়নি।');
      }
    } finally {
      if (mountedRef.current) setImporting(false);
    }
  };

  // রিসেট দেওয়ার পর সার্ভারে সংরক্ষিত আগের দফাগুলোর ইতিহাস খুলে দেখা
  const openRoundsHistory = async () => {
    setShowRoundsModal(true);
    setLoadingRounds(true);
    try {
      if (typeof fetchScanRoundsHistory === 'function') {
        const res = await fetchScanRoundsHistory();
        if (mountedRef.current && res.ok) {
          setRoundsHistory(Array.isArray(res.rounds) ? res.rounds : []);
        } else if (mountedRef.current) {
          Alert.alert('তথ্য', res.message || 'আগের দফার ইতিহাস আনা যায়নি।');
        }
      }
    } catch (_) {
    } finally {
      if (mountedRef.current) setLoadingRounds(false);
    }
  };

  // তালিকায় যা দেখানো হবে
  const visibleItems = useMemo(() => {
    let list = items;
    if (debouncedQuery) {
      list = list.filter((it) => safeText(it.nid).includes(debouncedQuery));
    }
    if (scanFilter === 'scanned') {
      list = list.filter((it) => !!it.scannedAt);
    } else if (scanFilter === 'notScanned') {
      list = list.filter((it) => !it.scannedAt);
    }
    if (occupationFilter) {
      list = list.filter((it) => matchesOccupation(it, occupationFilter));
    }
    if (statusFilter) {
      const wanted = normalizeText(statusFilter);
      list = list.filter((it) => normalizeText(it.socialStatus) === wanted);
    }
    return list;
  }, [items, debouncedQuery, scanFilter, occupationFilter, statusFilter]);

  const isFiltering = !!debouncedQuery || !!scanFilter || !!occupationFilter || !!statusFilter;

  useEffect(() => {
    if (!isFiltering) return;
    if (loading || loadingMore || refreshing || error) return;
    if (items.length >= total) return;
    if (visibleItems.length >= PAGE_SIZE) return;
    loadPage(page + 1, debouncedQuery, 'more', scanFilter);
  }, [
    isFiltering,
    loading,
    loadingMore,
    refreshing,
    error,
    items.length,
    total,
    visibleItems.length,
    page,
    debouncedQuery,
    scanFilter,
    loadPage,
  ]);

  // সার্ভার থেকে নির্দিষ্ট ব্যক্তির তথ্য মুছে ফেলা
  const deleteItem = async (item) => {
    const result = await deleteCardOnServer(item.uniqueCode);
    if (!result.ok) {
      Alert.alert(
        'মুছে ফেলা যায়নি',
        result.status === 403 ? 'শুধু অ্যাডমিন তথ্য মুছতে পারে।' : result.message
      );
      return;
    }
    setItems((prev) => prev.filter((r) => r.uniqueCode !== item.uniqueCode));
    setTotal((prev) => Math.max(0, prev - 1));
    refreshServerSummary();

    try {
      const rawStored = await AsyncStorage.getItem(STORAGE_KEY);
      if (rawStored) {
        const list = JSON.parse(rawStored);
        if (Array.isArray(list)) {
          const filtered = list.filter((r) => String(r.uniqueCode) !== String(item.uniqueCode));
          await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(filtered));
        }
      }
    } catch (_) {}
  };

  // রিস্টার্ট: আগে সার্ভারে আগের দফার তথ্য সংরক্ষণ ও সব কার্ড রিসেট নিশ্চিত করে তারপর ফোনের তালিকা ও ক্যাশ স্বাভাবিক করা
  const restartAll = async () => {
    if (restarting) return;
    setRestarting(true);
    try {
      const result = await resetAllScansOnServer();
      if (!mountedRef.current) return;

      if (!result.ok) {
        Alert.alert(
          'রিস্টার্ট হয়নি',
          result.status === 403
            ? 'শুধু অ্যাডমিন রিস্টার্ট করতে পারে।'
            : result.message || 'সার্ভারে রিস্টার্ট করা যায়নি।'
        );
        return;
      }

      // সার্ভার থেকে পুনরায় সারাংশ যাচাই করে নিশ্চিত হওয়া যে সার্ভারে আসলেই স্ক্যান শূন্য (০) হয়েছে
      const verifySummary = await refreshServerSummary();
      if (!mountedRef.current) return;

      if (verifySummary.ok && verifySummary.scanned > 0) {
        Alert.alert(
          'সার্ভার রিস্টার্ট অসম্পূর্ণ',
          `সার্ভারে এখনো ${verifySummary.scanned}টি কার্ড স্ক্যান অবস্থায় আছে। সার্ভারে নতুন আপডেট (db.js ও cards.js) ডিপ্লয় করা আছে কি না পরীক্ষা করুন।`
        );
        return;
      }

      // সার্ভার নিশ্চিতভাবে রিসেট হওয়ার পর ফোনের লোকাল স্টোরেজ (smart_cards_data ও persistent_numbers_data) পরিষ্কার করা
      await clearAllLocalScanStatuses();

      setScanFilter(null);
      setItems((prev) =>
        prev.map((r) => ({
          ...r,
          scannedAt: null,
          isScanned: false,
          scanStatus: 'unscanned',
        }))
      );

      await loadPage(1, debouncedQuery, 'refresh', null);

      const archivedRoundNum =
        result.archivedRound && result.archivedRound.round_number
          ? result.archivedRound.round_number
          : null;

      Alert.alert(
        'সফল',
        archivedRoundNum
          ? `দফা #${archivedRoundNum}-এর স্ক্যান তথ্য সার্ভারে সংরক্ষিত হয়েছে এবং সব কার্ড আবার স্বাভাবিক (সবুজ) করা হয়েছে। এখন নতুন দফায় সবাইকে পুনরায় স্ক্যান করা যাবে।`
          : 'সার্ভারে রিস্টার্ট সম্পন্ন হয়েছে। আগের তথ্য সার্ভারে সংরক্ষিত আছে এবং সবাই এখন আবার সবুজ, সবার কার্ড আবার স্ক্যান করা যাবে।'
      );
    } catch (err) {
      console.error('Restart error:', err);
      if (mountedRef.current) {
        Alert.alert('ত্রুটি', 'রিস্টার্ট করার সময় একটি সমস্যা হয়েছে।');
      }
    } finally {
      if (mountedRef.current) setRestarting(false);
    }
  };

  const confirmRestart = async () => {
    if (restarting) return;

    const summary = await refreshServerSummary();
    if (!summary.ok) {
      Alert.alert(
        'সার্ভার সংযোগ ব্যর্থ',
        summary.message || 'সার্ভারের সাথে যোগাযোগ না হওয়ায় রিস্টার্ট করা যাচ্ছে না।'
      );
      return;
    }

    if (summary.scanned === 0) {
      Alert.alert('রিস্টার্ট', 'সার্ভারে রিস্টার্ট করার মতো কোনো স্ক্যান করা তথ্য নেই।');
      return;
    }

    Alert.alert(
      'সতর্কতা (১/৩)',
      `বর্তমান দফা #${summary.currentRound}-এ মোট ${summary.scanned}টি কার্ড স্ক্যান হয়েছে। রিস্টার্ট দিলে এই দফার তথ্য সার্ভারে সংরক্ষিত রেখে সবাই আবার স্বাভাবিক (সবুজ) হয়ে যাবে। আপনি কি এগিয়ে যেতে চান?`,
      [
        { text: 'বাতিল', style: 'cancel' },
        {
          text: 'এগিয়ে যান',
          onPress: () =>
            Alert.alert(
              'সতর্কতা (২/৩)',
              'আগের দফার স্ক্যান রেকর্ড সার্ভারে সংরক্ষিত থাকবে এবং সবার কার্ড নতুন দফায় আবার স্ক্যান করা যাবে। আপনি কি নিশ্চিত?',
              [
                { text: 'বাতিল', style: 'cancel' },
                {
                  text: 'হ্যাঁ, নিশ্চিত',
                  onPress: () =>
                    Alert.alert(
                      'চূড়ান্ত সতর্কতা (৩/৩)',
                      'এটিই শেষ ধাপ। "রিস্টার্ট করুন" চাপলে এখনই সার্ভারে নতুন দফা শুরু হবে এবং সব কার্ড স্বাভাবিক হয়ে যাবে।',
                      [
                        { text: 'বাতিল', style: 'cancel' },
                        { text: 'রিস্টার্ট করুন', style: 'destructive', onPress: restartAll },
                      ]
                    ),
                },
              ]
            ),
        },
      ]
    );
  };

  const confirmDelete = (item) => {
    Alert.alert(
      'মুছে ফেলুন',
      `আপনি কি "${safeText(item.name)}" এর তথ্য মুছে ফেলতে চান?`,
      [
        { text: 'বাতিল', style: 'cancel' },
        { text: 'মুছে ফেলুন', style: 'destructive', onPress: () => deleteItem(item) },
      ]
    );
  };

  const renderEmpty = () => {
    if (loading || loadingMore) {
      return <ActivityIndicator size="large" color="#1A365D" style={styles.centerSpinner} />;
    }
    if (error) return null;
    return <Text style={styles.emptyText}>কোনো তথ্য পাওয়া যায়নি।</Text>;
  };

  return (
    <View style={styles.container}>
      <View style={styles.searchRow}>
        <TextInput
          style={styles.input}
          placeholder="এনআইডি নম্বর লিখুন"
          placeholderTextColor="#adb5bd"
          value={searchQuery}
          onChangeText={(t) => setSearchQuery(sanitizeNid(t))}
          keyboardType="number-pad"
          returnKeyType="search"
          maxLength={NID_MAX_LENGTH}
          onSubmitEditing={handleSubmitSearch}
          autoCorrect={false}
        />

        {/* সব তথ্য (ভেক্টরসহ) একসাথে "Smart Service" ফোল্ডারে ডাউনলোড বাটন */}
        <TouchableOpacity
          style={[styles.actionIconBtn, styles.downloadBtn, (exporting || importing) && { opacity: 0.5 }]}
          onPress={handleExportAllPersons}
          disabled={Boolean(exporting || importing)}
          accessibilityLabel="Smart Service ফোল্ডারে সব তথ্য ডাউনলোড করুন"
        >
          {exporting ? (
            <ActivityIndicator size="small" color="#fff" />
          ) : (
            <Text style={styles.actionBtnText}>↓</Text>
          )}
        </TouchableOpacity>

        {/* "Smart Service" ফোল্ডার বা ফাইল থেকে সব তথ্য (ভেক্টরসহ) ইমপোর্ট বাটন */}
        <TouchableOpacity
          style={[styles.actionIconBtn, styles.importBtn, (importing || exporting) && { opacity: 0.5 }]}
          onPress={handleImportPersonsFromFile}
          disabled={Boolean(importing || exporting)}
          accessibilityLabel="ফাইল থেকে তথ্য ইমপোর্ট করুন"
        >
          {importing ? (
            <ActivityIndicator size="small" color="#fff" />
          ) : (
            <Text style={styles.actionBtnText}>↑</Text>
          )}
        </TouchableOpacity>

        {/* পূর্বের দফার সার্ভার রেকর্ড দেখার বাটন */}
        <TouchableOpacity
          style={styles.restartBtn}
          onPress={openRoundsHistory}
          accessibilityLabel="পূর্বের দফার রেকর্ড দেখুন"
        >
          <Text style={styles.historyIcon}>🕒</Text>
        </TouchableOpacity>

        {/* রিস্টার্ট বাটন */}
        <TouchableOpacity
          style={[styles.restartBtn, restarting && { opacity: 0.5 }]}
          onPress={confirmRestart}
          disabled={restarting}
          accessibilityLabel="নতুন দফা শুরু (রিস্টার্ট)"
        >
          {restarting ? (
            <ActivityIndicator color="#1A365D" />
          ) : (
            <Text style={styles.restartIcon}>↻</Text>
          )}
        </TouchableOpacity>
      </View>

      {/* সার্ভারের লাইভ স্ক্যান অগ্রগতি বার */}
      <View style={styles.summaryBar}>
        <Text style={styles.summaryText}>দফা #{scanSummary.currentRound}</Text>
        <Text style={styles.summaryDivider}>|</Text>
        <Text style={styles.summaryText}>মোট: {scanSummary.total}</Text>
        <Text style={styles.summaryDivider}>|</Text>
        <Text style={[styles.summaryText, { color: '#dc3545' }]}>
          স্ক্যান: {scanSummary.scanned}
        </Text>
        <Text style={styles.summaryDivider}>|</Text>
        <Text style={[styles.summaryText, { color: '#28a745' }]}>
          বাকি: {scanSummary.unscanned}
        </Text>
      </View>

      {/* স্ক্যান ফিল্টার */}
      <View style={styles.filterRow}>
        <TouchableOpacity
          style={[styles.chip, styles.chipAll, scanFilter === null && styles.chipAllActive]}
          onPress={() => setScanFilter(null)}
        >
          <Text style={[styles.chipText, styles.chipTextAll, scanFilter === null && styles.chipTextActive]}>
            All ({scanSummary.total})
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.chip, styles.chipScanned, scanFilter === 'scanned' && styles.chipScannedActive]}
          onPress={() => setScanFilter((prev) => (prev === 'scanned' ? null : 'scanned'))}
        >
          <Text style={[styles.chipText, styles.chipTextScanned, scanFilter === 'scanned' && styles.chipTextActive]}>
            Scanned ({scanSummary.scanned})
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.chip, styles.chipNotScanned, scanFilter === 'notScanned' && styles.chipNotScannedActive]}
          onPress={() => setScanFilter((prev) => (prev === 'notScanned' ? null : 'notScanned'))}
        >
          <Text style={[styles.chipText, styles.chipTextNotScanned, scanFilter === 'notScanned' && styles.chipTextActive]}>
            Not Scanned ({scanSummary.unscanned})
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.moreToggle}
          onPress={() => setShowMoreFilters((prev) => !prev)}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        >
          <View style={[styles.chevron, showMoreFilters ? styles.chevronDown : styles.chevronUp]} />
          {!showMoreFilters && (occupationFilter || statusFilter) ? <View style={styles.moreDot} /> : null}
        </TouchableOpacity>
      </View>

      {showMoreFilters ? (
        <>
          <View style={styles.optGroup}>
            <Text style={styles.optLabel}>পেশা</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <FilterChip label="All" active={occupationFilter === null} onPress={() => setOccupationFilter(null)} />
              {OCCUPATION_OPTIONS.map((opt) => (
                <FilterChip
                  key={opt}
                  label={opt}
                  active={occupationFilter === opt}
                  onPress={() => setOccupationFilter((prev) => (prev === opt ? null : opt))}
                />
              ))}
            </ScrollView>
          </View>

          <View style={styles.optGroup}>
            <Text style={styles.optLabel}>অবস্থা</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <FilterChip label="All" active={statusFilter === null} onPress={() => setStatusFilter(null)} />
              {SOCIAL_STATUS_OPTIONS.map((opt) => (
                <FilterChip
                  key={opt}
                  label={opt}
                  active={statusFilter === opt}
                  onPress={() => setStatusFilter((prev) => (prev === opt ? null : opt))}
                />
              ))}
            </ScrollView>
          </View>
        </>
      ) : null}

      <Text style={styles.title}>All Person List ({isFiltering ? visibleItems.length : total})</Text>

      {error ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{error}</Text>
          <TouchableOpacity
            style={styles.retryBtn}
            onPress={() => loadPage(1, debouncedQuery, 'initial', scanFilter)}
          >
            <Text style={styles.retryText}>আবার চেষ্টা করুন</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      <FlatList
        data={visibleItems}
        keyExtractor={(item, index) => safeText(item.uniqueCode || item.id) || String(index)}
        refreshing={refreshing}
        onRefresh={() => loadPage(1, debouncedQuery, 'refresh', scanFilter)}
        onEndReached={handleEndReached}
        onEndReachedThreshold={0.4}
        ListEmptyComponent={renderEmpty}
        ListFooterComponent={
          loadingMore ? <ActivityIndicator color="#1A365D" style={{ marginVertical: 12 }} /> : null
        }
        renderItem={({ item, index }) => {
          const scan = item.scannedAt ? { scannedAt: item.scannedAt } : null;
          const isScanned = !!scan;
          const hasFaceVector = Boolean(
            item.hasFace || item.has_face || (Array.isArray(item.faceVector) && item.faceVector.length > 0)
          );

          const photoSource =
            item.photoUrl && token
              ? { uri: API.cardPhoto(item.uniqueCode), headers: { Authorization: `Bearer ${token}` } }
              : null;

          return (
            <View style={[styles.card, isScanned ? styles.cardScanned : styles.cardNotScanned]}>
              <Text style={styles.index}>#{index + 1}</Text>

              {photoSource ? <Image source={photoSource} style={styles.userImage} /> : null}

              <View style={{ flex: 1 }}>
                <Text style={styles.nameText}>{item.name}</Text>

                <Text style={styles.numberText}>এনআইডি: {item.nid}</Text>

                {item.phone ? (
                  <Text style={styles.detailText}>মোবাইল: {item.phone}</Text>
                ) : null}

                {item.district || item.upazila || item.areaName || item.village ? (
                  <Text style={styles.detailText}>
                    {[
                      item.district,
                      item.upazila,
                      item.areaName || item.village
                        ? (item.areaType === 'পৌরসভা' ? 'পৌরসভা: ' : 'ইউনিয়ন: ') + (item.areaName || item.village)
                        : '',
                      item.ward ? 'ওয়ার্ড: ' + item.ward : '',
                    ]
                      .filter(Boolean)
                      .join(', ')}
                  </Text>
                ) : null}

                {item.createdAt ? (
                  <Text style={styles.detailText}>কার্ড খোলার তারিখ: {formatDateTime(item.createdAt)}</Text>
                ) : null}

                <View style={styles.metaBadgeRow}>
                  {item.uniqueCode ? (
                    <View style={styles.codeBox}>
                      <Text style={styles.codeLabel}>QR কোড:</Text>
                      <Text style={styles.codeText} selectable>
                        {item.uniqueCode}
                      </Text>
                    </View>
                  ) : null}

                  {/* ভেক্টরের সংখ্যা না দেখিয়েই বায়োমেট্রিক ভেক্টর সক্রিয় আছে কি না তা নির্দেশ করে */}
                  <View
                    style={[
                      styles.faceBadge,
                      hasFaceVector ? styles.faceBadgeActive : styles.faceBadgeMissing,
                    ]}
                  >
                    <Text
                      style={[
                        styles.faceBadgeText,
                        hasFaceVector ? styles.faceBadgeTextActive : styles.faceBadgeTextMissing,
                      ]}
                    >
                      {hasFaceVector ? 'Face AI ✓' : 'Face AI নেই'}
                    </Text>
                  </View>
                </View>

                {/* স্ক্যান স্ট্যাটাস */}
                <Text style={[styles.statusText, isScanned ? styles.statusScanned : styles.statusNotScanned]}>
                  {isScanned
                    ? 'স্ক্যান হয়েছে' + (scan.scannedAt ? ' (' + formatDateTime(scan.scannedAt) + ')' : '')
                    : 'এখনো স্ক্যান হয়নি'}
                </Text>
              </View>

              {/* ডিলিট বাটন */}
              <TouchableOpacity
                style={styles.deleteBtn}
                onPress={() => confirmDelete(item)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Image source={{ uri: 'deleteicon' }} style={styles.deleteIconStyle} />
              </TouchableOpacity>
            </View>
          );
        }}
      />

      {/* সার্ভারে সংরক্ষিত পূর্বের দফাগুলোর ইতিহাস দেখার মডাল */}
      <Modal
        visible={showRoundsModal}
        transparent
        animationType="slide"
        onRequestClose={() => setShowRoundsModal(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>সার্ভারে সংরক্ষিত পূর্বের দফাসমূহ</Text>
              <TouchableOpacity onPress={() => setShowRoundsModal(false)} style={styles.modalCloseBtn}>
                <Text style={styles.modalCloseText}>✕</Text>
              </TouchableOpacity>
            </View>

            {loadingRounds ? (
              <ActivityIndicator size="large" color="#1A365D" style={{ marginVertical: 24 }} />
            ) : roundsHistory.length === 0 ? (
              <Text style={styles.emptyText}>সার্ভারে এখনো কোনো রিসেট করা দফার রেকর্ড নেই।</Text>
            ) : (
              <ScrollView style={{ maxHeight: 420 }}>
                {roundsHistory.map((rnd) => (
                  <View key={String(rnd.id || rnd.roundNumber)} style={styles.roundItemBox}>
                    <Text style={styles.roundItemTitle}>
                      দফা #{rnd.roundNumber} — রিসেট: {formatDateTime(rnd.resetAt)}
                    </Text>
                    <Text style={styles.roundItemSub}>
                      মোট কার্ড: {rnd.totalCards} | স্ক্যান হয়েছিল: {rnd.scannedCount} | বাকি ছিল:{' '}
                      {rnd.unscannedCount}
                    </Text>
                    {Array.isArray(rnd.scannedItems) && rnd.scannedItems.length > 0 ? (
                      <View style={styles.roundPersonList}>
                        {rnd.scannedItems.map((p, idx) => (
                          <Text
                            key={String(p.uniqueCode || p.nid || idx)}
                            style={styles.roundPersonLine}
                          >
                            {idx + 1}. {p.name} (NID: {p.nid}) — {formatDateTime(p.scannedAt)}
                          </Text>
                        ))}
                      </View>
                    ) : null}
                  </View>
                ))}
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 20, backgroundColor: '#f8f9fa', paddingTop: 15 },
  title: { fontSize: 9, fontWeight: 'normal', marginBottom: 6, textAlign: 'center', color: '#9aa0a6' },
  searchRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 6 },
  input: { flex: 1, height: 34, borderWidth: 1, borderColor: '#ced4da', borderRadius: 6, paddingVertical: 0, paddingHorizontal: 10, backgroundColor: '#fff', fontSize: 13 },
  actionIconBtn: { width: 34, height: 34, marginLeft: 5, borderRadius: 6, justifyContent: 'center', alignItems: 'center' },
  downloadBtn: { backgroundColor: '#1A365D' },
  importBtn: { backgroundColor: '#0d6efd' },
  actionBtnText: { color: '#fff', fontSize: 17, fontWeight: 'bold', lineHeight: 20 },
  restartBtn: { width: 34, height: 34, marginLeft: 5, borderRadius: 6, borderWidth: 1, borderColor: '#ced4da', backgroundColor: '#fff', justifyContent: 'center', alignItems: 'center' },
  historyIcon: { fontSize: 15 },
  summaryBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 6,
    paddingVertical: 5,
    paddingHorizontal: 8,
    marginBottom: 8,
  },
  summaryText: { fontSize: 11, fontWeight: 'bold', color: '#1A365D' },
  summaryDivider: { marginHorizontal: 6, color: '#cbd5e1', fontSize: 11 },
  filterRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 8 },
  chip: { paddingVertical: 5, paddingHorizontal: 10, borderRadius: 16, borderWidth: 1.5, marginRight: 6, backgroundColor: '#fff' },
  chipAll: { borderColor: '#1A365D' },
  chipAllActive: { backgroundColor: '#1A365D' },
  chipTextAll: { color: '#1A365D' },
  chipScanned: { borderColor: '#dc3545' },
  chipNotScanned: { borderColor: '#28a745' },
  chipScannedActive: { backgroundColor: '#dc3545' },
  chipNotScannedActive: { backgroundColor: '#28a745' },
  chipText: { fontSize: 11, fontWeight: 'bold' },
  chipTextScanned: { color: '#dc3545' },
  chipTextNotScanned: { color: '#28a745' },
  chipTextActive: { color: '#fff' },
  moreToggle: { marginLeft: 'auto', width: 30, height: 28, justifyContent: 'center', alignItems: 'center' },
  chevron: { width: 10, height: 10, borderRightWidth: 2, borderBottomWidth: 2, borderColor: '#1A365D' },
  chevronUp: { transform: [{ rotate: '-135deg' }], marginTop: 4 },
  chevronDown: { transform: [{ rotate: '45deg' }], marginBottom: 4 },
  moreDot: { position: 'absolute', top: 2, right: 6, width: 8, height: 8, borderRadius: 4, backgroundColor: '#dc3545' },
  optGroup: { flexDirection: 'row', alignItems: 'center', marginBottom: 6 },
  optLabel: { width: 44, fontSize: 11, color: '#6c757d' },
  optChip: { paddingVertical: 3, paddingHorizontal: 11, borderRadius: 14, borderWidth: 1, borderColor: '#1A365D', backgroundColor: '#fff', marginRight: 6 },
  optChipActive: { backgroundColor: '#1A365D' },
  optChipText: { fontSize: 12, color: '#1A365D' },
  optChipTextActive: { color: '#fff', fontWeight: 'bold' },
  restartIcon: { fontSize: 20, color: '#1A365D', lineHeight: 24 },
  card: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#fff', padding: 12, borderRadius: 8, marginBottom: 8, borderWidth: 1, borderColor: '#e9ecef' },
  cardScanned: { backgroundColor: '#fdecea', borderColor: '#dc3545', borderWidth: 1.5 },
  cardNotScanned: { backgroundColor: '#eaf7ee', borderColor: '#28a745', borderWidth: 1.5 },
  statusText: { fontSize: 12, fontWeight: 'bold', marginTop: 5 },
  statusScanned: { color: '#dc3545' },
  statusNotScanned: { color: '#28a745' },
  index: { fontSize: 14, fontWeight: 'bold', color: '#888', marginRight: 15 },
  userImage: { width: 50, height: 62, borderRadius: 4, borderWidth: 1, borderColor: '#ccc', marginRight: 12 },
  nameText: { fontSize: 16, fontWeight: 'bold', color: '#333' },
  numberText: { fontSize: 14, color: '#666' },
  detailText: { fontSize: 13, color: '#666', marginTop: 1 },
  metaBadgeRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', marginTop: 4, gap: 6 },
  codeBox: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#eef4ff', paddingVertical: 3, paddingHorizontal: 8, borderRadius: 4 },
  codeLabel: { fontSize: 12, color: '#1A365D', marginRight: 6 },
  codeText: { fontSize: 13, fontWeight: 'bold', color: '#1A365D', letterSpacing: 0.5 },
  faceBadge: { paddingVertical: 3, paddingHorizontal: 7, borderRadius: 4, borderWidth: 1 },
  faceBadgeActive: { backgroundColor: '#e6f4ea', borderColor: '#28a745' },
  faceBadgeMissing: { backgroundColor: '#f1f3f5', borderColor: '#adb5bd' },
  faceBadgeText: { fontSize: 11, fontWeight: 'bold' },
  faceBadgeTextActive: { color: '#1e7e34' },
  faceBadgeTextMissing: { color: '#6c757d' },
  deleteBtn: { padding: 8, backgroundColor: '#ffffff', borderRadius: 6, marginLeft: 8, justifyContent: 'center', alignItems: 'center' },
  deleteIconStyle: { width: 22, height: 22, tintColor: '#dc3545' },
  centerSpinner: { marginTop: 40 },
  emptyText: { textAlign: 'center', color: '#888', fontSize: 15, marginTop: 40 },
  errorBox: { backgroundColor: '#fdecea', borderColor: '#dc3545', borderWidth: 1, borderRadius: 8, padding: 12, marginBottom: 10 },
  errorText: { color: '#a71d2a', fontSize: 14, textAlign: 'center' },
  retryBtn: { alignSelf: 'center', marginTop: 8, paddingVertical: 6, paddingHorizontal: 16, backgroundColor: '#dc3545', borderRadius: 6 },
  retryText: { color: '#fff', fontWeight: 'bold', fontSize: 13 },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    padding: 18,
  },
  modalCard: {
    backgroundColor: '#fff',
    borderRadius: 12,
    padding: 16,
    maxHeight: '82%',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    paddingBottom: 8,
  },
  modalTitle: { fontSize: 15, fontWeight: 'bold', color: '#1A365D' },
  modalCloseBtn: { paddingHorizontal: 8, paddingVertical: 2 },
  modalCloseText: { fontSize: 18, fontWeight: 'bold', color: '#dc3545' },
  roundItemBox: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    padding: 10,
    marginBottom: 8,
  },
  roundItemTitle: { fontSize: 13, fontWeight: 'bold', color: '#1A365D' },
  roundItemSub: { fontSize: 12, color: '#475569', marginTop: 3 },
  roundPersonList: {
    marginTop: 6,
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
  },
  roundPersonLine: { fontSize: 11, color: '#334155', marginBottom: 2 },
});
