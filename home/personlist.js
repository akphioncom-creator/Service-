import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { StyleSheet, Text, View, TextInput, FlatList, TouchableOpacity, Image, Alert, ActivityIndicator, ScrollView } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import API from '../apiConfig';
import {
  fetchCardsFromServer,
  deleteCardOnServer,
  getAuthToken,
  resetAllScansOnServer,
  fetchScanSummary,
  saveFaceVectorOnServer,
  saveFaceVectorByNidOrCode,
} from './serverApi';
import { extractFaceVectorFromImage } from './faceVector';

// ব্যক্তির তথ্য, AI ফেস ভেক্টর ও স্ক্যানের চিহ্ন (লাল/সবুজ) সার্ভার ও লোকাল স্টোরেজে সংরক্ষিত থাকে
const PAGE_SIZE = 30;
const STORAGE_KEY = 'smart_cards_data';

// লিগ্যাসি FileSystem API নিরাপদে লোড করা (Expo SDK 54+ সামঞ্জস্যের জন্য)
function getLegacyFileSystem() {
  try {
    return require('expo-file-system/legacy');
  } catch (_) {
    return FileSystem;
  }
}

// যেকোনো মানকে নিরাপদে স্ট্রিং-এ রূপান্তর (খালি/undefined হলে ক্র্যাশ এড়াতে)
const safeText = (value) => (value === undefined || value === null ? '' : String(value));

// কার্ড অবজেক্ট বা স্ট্রিং থেকে নিরাপদে ১২৮-মাত্রার ভেক্টর অ্যারে বের করা
const parseVectorArray = (raw) => {
  if (!raw) return null;
  let arr = raw;
  if (typeof raw === 'string') {
    try {
      arr = JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }
  if (!Array.isArray(arr) || arr.length === 0) return null;
  const nums = arr.map((v) => Number(v));
  if (nums.some((v) => !Number.isFinite(v))) return null;
  return nums;
};

const getItemFaceVector = (item) => {
  if (!item) return null;
  return (
    parseVectorArray(item.faceVector) ||
    parseVectorArray(item.face_vector) ||
    parseVectorArray(item.vector) ||
    null
  );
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
  // কোন কার্ডের সম্পূর্ণ ভেক্টর খোলা আছে এবং কোন কার্ডে ভেক্টর তৈরি হচ্ছে তার স্টেট
  const [expandedVectorKey, setExpandedVectorKey] = useState(null);
  const [vectorSavingKey, setVectorSavingKey] = useState(null);
  const [vectorSavingStep, setVectorSavingStep] = useState('');

  const mountedRef = useRef(true);
  const requestIdRef = useRef(0); // দ্রুত সার্চ করলে পুরনো উত্তর যেন নতুনটাকে ঢেকে না দেয়

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // লোকাল AsyncStorage-এর ভেক্টর তথ্যের সাথে সার্ভারের তালিকা মিলিয়ে ভেক্টরসহ সেভ রাখা
  const mergeAndPersistVectors = useCallback(async (serverItems, mode, previousItems = []) => {
    try {
      const rawStored = await AsyncStorage.getItem(STORAGE_KEY);
      const localList = rawStored ? JSON.parse(rawStored) : [];
      const localByCode = new Map();
      const localByNid = new Map();

      if (Array.isArray(localList)) {
        localList.forEach((loc) => {
          const vec = getItemFaceVector(loc);
          if (vec) {
            if (loc.uniqueCode) localByCode.set(String(loc.uniqueCode), vec);
            if (loc.nid) localByNid.set(String(loc.nid), vec);
          }
        });
      }

      const enrichedIncoming = serverItems.map((srv) => {
        const serverVec = getItemFaceVector(srv);
        const cachedVec =
          serverVec ||
          (srv.uniqueCode ? localByCode.get(String(srv.uniqueCode)) : null) ||
          (srv.nid ? localByNid.get(String(srv.nid)) : null) ||
          null;
        const hasFace = Boolean(srv.hasFace || srv.has_face || (cachedVec && cachedVec.length > 0));

        return {
          ...srv,
          faceVector: cachedVec,
          hasFace,
        };
      });

      const mergedForState =
        mode === 'more'
          ? [
              ...previousItems,
              ...enrichedIncoming.filter(
                (n) => !previousItems.some((p) => p.uniqueCode === n.uniqueCode)
              ),
            ]
          : enrichedIncoming;

      // লোকাল AsyncStorage-এ ভেক্টরসহ আপডেট করে সংরক্ষণ
      const updatedLocalMap = new Map();
      if (Array.isArray(localList)) {
        localList.forEach((loc) => {
          const key = String(loc.uniqueCode || loc.nid || loc.id || '');
          if (key) updatedLocalMap.set(key, loc);
        });
      }

      mergedForState.forEach((card) => {
        const key = String(card.uniqueCode || card.nid || card.id || '');
        if (!key) return;
        const prev = updatedLocalMap.get(key) || {};
        const vec = getItemFaceVector(card) || getItemFaceVector(prev) || null;
        updatedLocalMap.set(key, {
          ...prev,
          ...card,
          faceVector: vec,
          hasFace: Boolean(card.hasFace || prev.hasFace || (vec && vec.length > 0)),
        });
      });

      const finalLocalArray = Array.from(updatedLocalMap.values()).slice(0, 2000);
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(finalLocalArray));

      return mergedForState;
    } catch (storageErr) {
      console.warn('[PersonList] AsyncStorage vector sync warning:', storageErr);
      return serverItems;
    }
  }, []);

  // সার্ভার থেকে একটি পাতা আনা। mode: 'initial' (নতুন করে) | 'more' (আরও) | 'refresh' (টেনে রিফ্রেশ)
  const loadPage = useCallback(async (pageNum, query, mode) => {
    const reqId = ++requestIdRef.current;
    if (mode === 'more') setLoadingMore(true);
    else if (mode === 'refresh') setRefreshing(true);
    else setLoading(true);
    setError('');

    const result = await fetchCardsFromServer({ page: pageNum, limit: PAGE_SIZE, q: query });
    if (!mountedRef.current || reqId !== requestIdRef.current) return;

    if (result.ok) {
      const tk = await getAuthToken().catch(() => null);
      if (!mountedRef.current || reqId !== requestIdRef.current) return;

      if (tk) setToken(tk);

      setItems((prev) => {
        // প্রথমে তাৎক্ষণিক রেন্ডারের জন্য আগের ভেক্টর ধরে রাখা
        const quickMerged =
          mode === 'more'
            ? [...prev, ...result.items.filter((n) => !prev.some((p) => p.uniqueCode === n.uniqueCode))]
            : result.items.map((srv) => {
                const existing = prev.find((p) => p.uniqueCode === srv.uniqueCode);
                const vec = getItemFaceVector(srv) || getItemFaceVector(existing);
                return {
                  ...srv,
                  faceVector: vec,
                  hasFace: Boolean(srv.hasFace || srv.has_face || (existing && existing.hasFace) || vec),
                };
              });

        // ব্যাকগ্রাউন্ডে AsyncStorage থেকে ভেক্টর মিলিয়ে সেভ ও স্টেট আপডেট
        mergeAndPersistVectors(result.items, mode, prev).then((fullyMerged) => {
          if (mountedRef.current && reqId === requestIdRef.current) {
            setItems(fullyMerged);
          }
        });

        return quickMerged;
      });

      setTotal(result.total);
      setPage(result.page);
    } else {
      setError(result.message);
    }

    setLoading(false);
    setLoadingMore(false);
    setRefreshing(false);
  }, [mergeAndPersistVectors]);

  // টাইপ থামার ০.৪ সেকেন্ড পর সার্ভারে খোঁজা হবে (প্রতিটি অক্ষরে নয়)
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(searchQuery.trim()), 400);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    loadPage(1, debouncedQuery, 'initial');
  }, [debouncedQuery, loadPage]);

  const handleEndReached = () => {
    if (loading || loadingMore || refreshing || error) return;
    if (items.length >= total) return;
    loadPage(page + 1, debouncedQuery, 'more');
  };

  // কিবোর্ডের সার্চ (🔍) বাটনে চাপ দিলে ০.৪ সেকেন্ড অপেক্ষা না করে সাথে সাথে খোঁজা হবে
  const handleSubmitSearch = () => {
    const q = searchQuery.trim();
    if (q === debouncedQuery) loadPage(1, q, 'initial');
    else setDebouncedQuery(q);
  };

  // নির্দিষ্ট কার্ডের ছবি থেকে AI ভেক্টর বের করে সার্ভারে ও লোকাল স্টোরেজে ভেক্টরসহ সেভ করা
  const generateAndSaveVectorForCard = async (item, forcePickGallery = false) => {
    const cardKey = safeText(item.uniqueCode || item.nid || item.id);
    if (!cardKey || vectorSavingKey) return;

    setVectorSavingKey(cardKey);
    setVectorSavingStep('ছবি প্রস্তুত হচ্ছে...');

    try {
      let localImageUri = null;

      if (!forcePickGallery && item.photoUrl && token && item.uniqueCode) {
        const legacyFS = getLegacyFileSystem();
        const cacheDir = FileSystem.cacheDirectory || legacyFS.cacheDirectory || FileSystem.documentDirectory || legacyFS.documentDirectory;
        if (cacheDir && typeof legacyFS.downloadAsync === 'function') {
          try {
            setVectorSavingStep('সার্ভার থেকে ছবি নামানো হচ্ছে...');
            const targetPath = `${cacheDir}card_vec_${item.uniqueCode}_${Date.now()}.jpg`;
            const dl = await legacyFS.downloadAsync(API.cardPhoto(item.uniqueCode), targetPath, {
              headers: { Authorization: `Bearer ${token}` },
            });
            if (dl && dl.status === 200 && dl.uri) {
              localImageUri = dl.uri;
            }
          } catch (dlErr) {
            console.warn('[PersonList] Server photo download fallback to gallery:', dlErr.message);
          }
        }
      }

      if (!localImageUri) {
        const picked = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ImagePicker.MediaTypeOptions.Images,
          allowsEditing: true,
          aspect: [1, 1],
          quality: 0.9,
        });
        if (picked.canceled || !picked.assets || !picked.assets[0]) {
          setVectorSavingKey(null);
          setVectorSavingStep('');
          return;
        }
        localImageUri = picked.assets[0].uri;
      }

      const extracted = await extractFaceVectorFromImage(localImageUri, (progressMsg) => {
        if (progressMsg) setVectorSavingStep(progressMsg);
      });

      if (!extracted.ok || !extracted.vector) {
        Alert.alert('ভেক্টর তৈরি হয়নি', extracted.message || 'ছবিতে স্পষ্ট মুখ শনাক্ত করা যায়নি।');
        return;
      }

      setVectorSavingStep('সার্ভারে ভেক্টর সেভ হচ্ছে...');
      let saveRes = { ok: false, message: 'সার্ভার ফাংশন পাওয়া যায়নি' };
      if (typeof saveFaceVectorOnServer === 'function' && item.uniqueCode) {
        saveRes = await saveFaceVectorOnServer(item.uniqueCode, extracted.vector);
      }
      if (!saveRes.ok && typeof saveFaceVectorByNidOrCode === 'function') {
        saveRes = await saveFaceVectorByNidOrCode(item.nid || item.uniqueCode, extracted.vector);
      }

      if (!saveRes.ok) {
        Alert.alert('সার্ভারে সেভ হয়নি', saveRes.message || 'ভেক্টর সার্ভারে সংরক্ষণ করা যায়নি।');
        return;
      }

      // লোকাল AsyncStorage ও তালিকার স্টেটে ভেক্টরসহ সেভ করা
      const updatedItems = items.map((row) =>
        safeText(row.uniqueCode || row.nid || row.id) === cardKey
          ? { ...row, faceVector: extracted.vector, hasFace: true }
          : row
      );
      setItems(updatedItems);
      setExpandedVectorKey(cardKey);

      try {
        const rawStored = await AsyncStorage.getItem(STORAGE_KEY);
        const list = rawStored ? JSON.parse(rawStored) : [];
        let foundInLocal = false;
        const nextLocal = Array.isArray(list)
          ? list.map((loc) => {
              if (
                (item.uniqueCode && String(loc.uniqueCode) === String(item.uniqueCode)) ||
                (item.nid && String(loc.nid) === String(item.nid))
              ) {
                foundInLocal = true;
                return { ...loc, faceVector: extracted.vector, hasFace: true };
              }
              return loc;
            })
          : [];

        if (!foundInLocal) {
          nextLocal.unshift({
            ...item,
            faceVector: extracted.vector,
            hasFace: true,
          });
        }
        await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(nextLocal.slice(0, 2000)));
      } catch (e) {
        console.warn('[PersonList] Local vector save warning:', e);
      }

      Alert.alert('সফল', `${safeText(item.name)}-এর কার্ডে ১২৮-মাত্রার AI ভেক্টর সংরক্ষিত হয়েছে!`);
    } catch (err) {
      console.error('[PersonList] Vector generate/save error:', err);
      Alert.alert('ত্রুটি', 'ভেক্টর তৈরি ও সংরক্ষণ করার সময় সমস্যা হয়েছে।');
    } finally {
      setVectorSavingKey(null);
      setVectorSavingStep('');
    }
  };

  // তালিকায় যা দেখানো হবে:
  // ১) শুধু এনআইডি দিয়ে সার্চ: সার্ভার নাম/মোবাইল/কিউআর কোডেও মিলিয়ে ফেলতে পারে (যেমন "7273" কিউআর কোডের সাথে মিলে যায়),
  //    তাই ফলাফল থেকে শুধু যাদের এনআইডিতে সংখ্যাটি আছে তাদেরই দেখানো হয়
  // ২) স্ক্যান ফিল্টার: scannedAt থাকলে স্ক্যান হয়েছে, না থাকলে স্ক্যান হয়নি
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

  // ফিল্টার চালু থাকলে একটি পাতায় মিলে যাওয়া কার্ড কম হতে পারে, তাই তালিকা ছোট থাকলে বাকি পাতাগুলো নিজে থেকেই আনা হয়
  useEffect(() => {
    if (!isFiltering) return;
    if (loading || loadingMore || refreshing || error) return;
    if (items.length >= total) return;
    if (visibleItems.length >= PAGE_SIZE) return;
    loadPage(page + 1, debouncedQuery, 'more');
  }, [isFiltering, loading, loadingMore, refreshing, error, items.length, total, visibleItems.length, page, debouncedQuery, loadPage]);

  // সার্ভার থেকে নির্দিষ্ট ব্যক্তির তথ্য মুছে ফেলা (সার্ভারে শুধু admin পারে)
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

  // রিস্টার্ট: সার্ভারে সবার স্ক্যানের চিহ্ন মুছে ফেলা, ফলে সবাই আবার সবুজ হবে এবং সবার কার্ড আবার স্ক্যান করা যাবে
  // সার্ভার সফল না হলে কিছুই বদলায় না এবং কারণ দেখানো হয় (সার্ভারে শুধু admin পারে)
  const restartAll = async () => {
    if (restarting) return;
    setRestarting(true);
    try {
      const result = await resetAllScansOnServer();
      if (!mountedRef.current) return;

      if (!result.ok) {
        Alert.alert(
          'রিস্টার্ট হয়নি',
          result.status === 403 ? 'শুধু অ্যাডমিন রিস্টার্ট করতে পারে।' : result.message
        );
        return;
      }

      // তালিকার সবার চিহ্ন সঙ্গে সঙ্গে সবুজ করা, তারপর সার্ভার থেকে নতুন করে আনা
      setItems((prev) => prev.map((r) => ({ ...r, scannedAt: null })));
      loadPage(1, debouncedQuery, 'refresh');

      Alert.alert('সফল', 'সার্ভারে রিস্টার্ট সম্পন্ন হয়েছে। সবাই এখন আবার সবুজ, সবার কার্ড আবার স্ক্যান করা যাবে।');
    } catch (err) {
      console.error('Restart error:', err);
      Alert.alert('ত্রুটি', 'রিস্টার্ট করার সময় একটি সমস্যা হয়েছে।');
    } finally {
      if (mountedRef.current) setRestarting(false);
    }
  };

  // রিস্টার্ট বাটনে চাপ দিলে ৩ ধাপের সতর্কবার্তা, তিন ধাপ পার হলে তবেই রিস্টার্ট হবে
  // রিস্টার্ট করার মতো স্ক্যান আছে কিনা সার্ভারের হিসাব থেকে দেখা হয় (তালিকার শুধু বর্তমান পাতা নয়)
  const confirmRestart = async () => {
    if (restarting) return;

    const summary = await fetchScanSummary();
    if (summary.ok && summary.scanned === 0) {
      Alert.alert('রিস্টার্ট', 'রিস্টার্ট করার মতো কোনো স্ক্যান করা তথ্য নেই।');
      return;
    }
    // সার্ভারের হিসাব না পেলে (নেট সমস্যা) এখানে আটকানো হয় না; রিস্টার্টের সময়ই ত্রুটি জানানো হবে

    Alert.alert(
      'সতর্কতা (১/৩)',
      'রিস্টার্ট দিলে সবার স্ক্যানের তথ্য মুছে যাবে এবং সবাই আবার সবুজ হয়ে যাবে। আপনি কি এগিয়ে যেতে চান?',
      [
        { text: 'বাতিল', style: 'cancel' },
        {
          text: 'এগিয়ে যান',
          onPress: () =>
            Alert.alert(
              'সতর্কতা (২/৩)',
              'এই কাজ ফেরানো যাবে না। যাদের কার্ড আগে স্ক্যান হয়েছে, তাদের কার্ড আবার স্ক্যান করা যাবে। আপনি কি নিশ্চিত?',
              [
                { text: 'বাতিল', style: 'cancel' },
                {
                  text: 'হ্যাঁ, নিশ্চিত',
                  onPress: () =>
                    Alert.alert(
                      'চূড়ান্ত সতর্কতা (৩/৩)',
                      'এটিই শেষ ধাপ। "রিস্টার্ট করুন" চাপলে এখনই সবার স্ক্যানের তথ্য মুছে যাবে।',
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

  // ডিলিট করার আগে নিশ্চিতকরণ বার্তা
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

        {/* রিস্টার্ট বাটন */}
        <TouchableOpacity
          style={[styles.restartBtn, restarting && { opacity: 0.5 }]}
          onPress={confirmRestart}
          disabled={restarting}
        >
          {restarting ? (
            <ActivityIndicator color="#1A365D" />
          ) : (
            <Text style={styles.restartIcon}>↻</Text>
          )}
        </TouchableOpacity>
      </View>

      {/* স্ক্যান ফিল্টার: All (ডিফল্ট, সব একসাথে), Scanned ও Not Scanned। চালু বাটনে আবার চাপলে All-এ ফিরে যায় */}
      <View style={styles.filterRow}>
        <TouchableOpacity
          style={[styles.chip, styles.chipAll, scanFilter === null && styles.chipAllActive]}
          onPress={() => setScanFilter(null)}
        >
          <Text style={[styles.chipText, styles.chipTextAll, scanFilter === null && styles.chipTextActive]}>
            All
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.chip, styles.chipScanned, scanFilter === 'scanned' && styles.chipScannedActive]}
          onPress={() => setScanFilter((prev) => (prev === 'scanned' ? null : 'scanned'))}
        >
          <Text style={[styles.chipText, styles.chipTextScanned, scanFilter === 'scanned' && styles.chipTextActive]}>
            Scanned
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.chip, styles.chipNotScanned, scanFilter === 'notScanned' && styles.chipNotScannedActive]}
          onPress={() => setScanFilter((prev) => (prev === 'notScanned' ? null : 'notScanned'))}
        >
          <Text style={[styles.chipText, styles.chipTextNotScanned, scanFilter === 'notScanned' && styles.chipTextActive]}>
            Not Scanned
          </Text>
        </TouchableOpacity>

        {/* ^ চিহ্ন: চাপলে নিচের দুই সারি (পেশা ও অবস্থা) দেখায়/লুকায়; লুকানো অবস্থায় ফিল্টার চালু থাকলে ছোট বিন্দু দেখায় */}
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
      {/* পেশা বাছাই: সার্চ নয়, সিলেক্ট করে আলাদা করা হয় (চালু বাটনে আবার চাপলে All) */}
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

      {/* সামাজিক অবস্থা বাছাই */}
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

      {/* সার্ভার থেকে তথ্য আনতে সমস্যা হলে বার্তা ও আবার চেষ্টার বাটন */}
      {error ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{error}</Text>
          <TouchableOpacity style={styles.retryBtn} onPress={() => loadPage(1, debouncedQuery, 'initial')}>
            <Text style={styles.retryText}>আবার চেষ্টা করুন</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      <FlatList
        data={visibleItems}
        keyExtractor={(item, index) => safeText(item.uniqueCode || item.id) || String(index)}
        refreshing={refreshing}
        onRefresh={() => loadPage(1, debouncedQuery, 'refresh')}
        onEndReached={handleEndReached}
        onEndReachedThreshold={0.4}
        ListEmptyComponent={renderEmpty}
        ListFooterComponent={
          loadingMore ? <ActivityIndicator color="#1A365D" style={{ marginVertical: 12 }} /> : null
        }
        renderItem={({ item, index }) => {
          // একবার স্ক্যান হলে লাল, একবারও স্ক্যান না হলে সবুজ
          // স্ক্যানের তথ্য সার্ভার থেকে আসে (scannedAt থাকলে স্ক্যান হয়েছে)
          const scan = item.scannedAt ? { scannedAt: item.scannedAt } : null;
          const isScanned = !!scan;

          // ব্যক্তির ছবি সার্ভার থেকে আসে (লগইন-টোকেন সহ)
          const photoSource =
            item.photoUrl && token
              ? { uri: API.cardPhoto(item.uniqueCode), headers: { Authorization: `Bearer ${token}` } }
              : null;

          // ব্যক্তির ১২৮-মাত্রার AI ফেস ভেক্টর
          const cardKey = safeText(item.uniqueCode || item.nid || item.id);
          const faceVector = getItemFaceVector(item);
          const hasVectorArray = Array.isArray(faceVector) && faceVector.length > 0;
          const hasServerVector = Boolean(item.hasFace || item.has_face || hasVectorArray);
          const isExpanded = expandedVectorKey === cardKey;
          const isSavingThisVector = vectorSavingKey === cardKey;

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

                {/* কার্ড খোলার (নিবন্ধনের) তারিখ ও সময় */}
                {item.createdAt ? (
                  <Text style={styles.detailText}>কার্ড খোলার তারিখ: {formatDateTime(item.createdAt)}</Text>
                ) : null}

                {/* কার্ডের কিউআর কোডে বসানো ইউনিক সংখ্যা */}
                {item.uniqueCode ? (
                  <View style={styles.codeBox}>
                    <Text style={styles.codeLabel}>QR কোড:</Text>
                    <Text style={styles.codeText} selectable>{item.uniqueCode}</Text>
                  </View>
                ) : null}

                {/* AI ফেস ভেক্টর সংরক্ষণ ও প্রদর্শন বক্স */}
                <View style={styles.vectorBox}>
                  <View style={styles.vectorHeaderRow}>
                    <Text
                      style={[
                        styles.vectorBadgeText,
                        hasServerVector ? styles.vectorBadgeOk : styles.vectorBadgeMissing,
                      ]}
                    >
                      {hasVectorArray
                        ? `AI ভেক্টর সংরক্ষিত ✓ (${faceVector.length}D)`
                        : hasServerVector
                        ? 'AI ভেক্টর সার্ভারে সংরক্ষিত ✓'
                        : 'AI ভেক্টর সংরক্ষিত নেই'}
                    </Text>

                    {hasVectorArray ? (
                      <TouchableOpacity
                        style={styles.vectorToggleBtn}
                        onPress={() => setExpandedVectorKey(isExpanded ? null : cardKey)}
                      >
                        <Text style={styles.vectorToggleBtnText}>
                          {isExpanded ? 'লুকান' : 'সম্পূর্ণ দেখুন'}
                        </Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>

                  {hasVectorArray ? (
                    <Text style={styles.vectorValuesText} selectable>
                      {isExpanded
                        ? `[${faceVector.join(', ')}]`
                        : `[${faceVector.slice(0, 4).join(', ')}, ...]`}
                    </Text>
                  ) : null}

                  {/* ভেক্টর না থাকলে (অথবা পূর্ণ ভেক্টর ডেটা লোড না থাকলে) কার্ড থেকেই ভেক্টর তৈরি ও সেভ বাটন */}
                  {!hasVectorArray && (
                    <View style={styles.vectorActionRow}>
                      <TouchableOpacity
                        style={[styles.saveVectorBtn, isSavingThisVector && { opacity: 0.6 }]}
                        onPress={() => generateAndSaveVectorForCard(item, false)}
                        disabled={Boolean(vectorSavingKey)}
                      >
                        {isSavingThisVector ? (
                          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                            <ActivityIndicator size="small" color="#fff" style={{ marginRight: 6 }} />
                            <Text style={styles.saveVectorBtnText}>{vectorSavingStep || 'প্রসেস হচ্ছে...'}</Text>
                          </View>
                        ) : (
                          <Text style={styles.saveVectorBtnText}>
                            {photoSource ? 'ভেক্টর তৈরি ও সেভ করুন' : 'ছবি দিয়ে ভেক্টর সেভ করুন'}
                          </Text>
                        )}
                      </TouchableOpacity>
                    </View>
                  )}
                </View>

                {/* স্ক্যান স্ট্যাটাস */}
                <Text style={[styles.statusText, isScanned ? styles.statusScanned : styles.statusNotScanned]}>
                  {isScanned
                    ? 'স্ক্যান হয়েছে' + (scan.scannedAt ? ' (' + formatDateTime(scan.scannedAt) + ')' : '')
                    : 'এখনো স্ক্যান হয়নি'}
                </Text>
              </View>

              {/* ডিলিট বাটন (deleteicon.xml) */}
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
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 20, backgroundColor: '#f8f9fa', paddingTop: 15 },
  title: { fontSize: 9, fontWeight: 'normal', marginBottom: 6, textAlign: 'center', color: '#9aa0a6' },
  searchRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 8 },
  input: { flex: 1, height: 34, borderWidth: 1, borderColor: '#ced4da', borderRadius: 6, paddingVertical: 0, paddingHorizontal: 10, backgroundColor: '#fff', fontSize: 13 },
  restartBtn: { width: 34, height: 34, marginLeft: 8, borderRadius: 6, borderWidth: 1, borderColor: '#ced4da', backgroundColor: '#fff', justifyContent: 'center', alignItems: 'center' },
  filterRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 8 },
  chip: { paddingVertical: 5, paddingHorizontal: 14, borderRadius: 16, borderWidth: 1.5, marginRight: 8, backgroundColor: '#fff' },
  chipAll: { borderColor: '#1A365D' },
  chipAllActive: { backgroundColor: '#1A365D' },
  chipTextAll: { color: '#1A365D' },
  chipScanned: { borderColor: '#dc3545' },
  chipNotScanned: { borderColor: '#28a745' },
  chipScannedActive: { backgroundColor: '#dc3545' },
  chipNotScannedActive: { backgroundColor: '#28a745' },
  chipText: { fontSize: 12, fontWeight: 'bold' },
  chipTextScanned: { color: '#dc3545' },
  chipTextNotScanned: { color: '#28a745' },
  chipTextActive: { color: '#fff' },
  moreToggle: { marginLeft: 'auto', width: 34, height: 28, justifyContent: 'center', alignItems: 'center' },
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
  codeBox: { flexDirection: 'row', alignItems: 'center', marginTop: 4, backgroundColor: '#eef4ff', paddingVertical: 3, paddingHorizontal: 8, borderRadius: 4, alignSelf: 'flex-start' },
  codeLabel: { fontSize: 12, color: '#1A365D', marginRight: 6 },
  codeText: { fontSize: 13, fontWeight: 'bold', color: '#1A365D', letterSpacing: 0.5 },

  vectorBox: {
    marginTop: 5,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#d0d7de',
    borderRadius: 6,
    paddingVertical: 5,
    paddingHorizontal: 8,
  },
  vectorHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  vectorBadgeText: {
    fontSize: 11,
    fontWeight: 'bold',
  },
  vectorBadgeOk: {
    color: '#198754',
  },
  vectorBadgeMissing: {
    color: '#b45309',
  },
  vectorToggleBtn: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    backgroundColor: '#eef4ff',
    borderRadius: 4,
    marginLeft: 6,
  },
  vectorToggleBtnText: {
    fontSize: 10,
    fontWeight: 'bold',
    color: '#1A365D',
  },
  vectorValuesText: {
    fontSize: 10,
    color: '#334155',
    marginTop: 3,
    fontFamily: 'monospace',
  },
  vectorActionRow: {
    marginTop: 5,
    flexDirection: 'row',
    alignItems: 'center',
  },
  saveVectorBtn: {
    backgroundColor: '#1A365D',
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: 5,
    alignSelf: 'flex-start',
  },
  saveVectorBtnText: {
    color: '#fff',
    fontSize: 11,
    fontWeight: 'bold',
  },

  deleteBtn: { padding: 8, backgroundColor: '#ffffff', borderRadius: 6, marginLeft: 8, justifyContent: 'center', alignItems: 'center' },
  deleteIconStyle: { width: 22, height: 22, tintColor: '#dc3545' },
  centerSpinner: { marginTop: 40 },
  emptyText: { textAlign: 'center', color: '#888', fontSize: 15, marginTop: 40 },
  errorBox: { backgroundColor: '#fdecea', borderColor: '#dc3545', borderWidth: 1, borderRadius: 8, padding: 12, marginBottom: 10 },
  errorText: { color: '#a71d2a', fontSize: 14, textAlign: 'center' },
  retryBtn: { alignSelf: 'center', marginTop: 8, paddingVertical: 6, paddingHorizontal: 16, backgroundColor: '#dc3545', borderRadius: 6 },
  retryText: { color: '#fff', fontWeight: 'bold', fontSize: 13 }
});
