import React, { useState, useEffect, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  Image,
  ScrollView,
  ActivityIndicator,
  TextInput,
  Alert,
  Animated,
  Easing,
} from 'react-native';
import { CameraView, Camera, useCameraPermissions } from 'expo-camera';
import * as ImagePicker from 'expo-image-picker';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { captureRef } from 'react-native-view-shot';
// কার্ড সার্ভারে যাচাই হয়
import { scanCardOnServer, searchFaceOnServer, saveFaceVectorByNidOrCode } from './serverApi';
// অন-ডিভাইস AI ফেস ভেক্টর বের করার মডিউল
import { extractFaceVectorFromImage } from './faceVector';

const QR_IDLE_MESSAGE = 'স্ক্যান করার জন্য ক্যামেরা নির্দেশ করুন...';
const FACE_IDLE_MESSAGE = 'ফ্রেমের ভেতরে মুখ রেখে নিচের বাটনে চাপ দিয়ে ছবি তুলুন...';
const RETRY_DELAY_MS = 2500;
const CROP_DP = 480;
const STORAGE_KEY = 'smart_cards_data';

// ক্যামেরা ঘুরানোর জন্য শুধুমাত্র রোটেশন আইকন (কোনো লেখা ছাড়া)
function RotateIcon({ size = 22, color = '#fff' }) {
  const w = Math.max(2, Math.round(size * 0.12));
  const hs = Math.round(size * 0.42);
  const r = size / 2 - w / 2;
  const c = size / 2;
  const theta = (315 * Math.PI) / 180;
  const px = c + r * Math.sin(theta);
  const py = c - r * Math.cos(theta);

  return (
    <View style={{ width: size, height: size }}>
      <View
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: w,
          borderColor: color,
          borderTopColor: 'transparent',
        }}
      />
      <View
        style={{
          position: 'absolute',
          left: px - hs / 2,
          top: py - hs / 2,
          width: 0,
          height: 0,
          borderLeftWidth: hs / 2,
          borderRightWidth: hs / 2,
          borderBottomWidth: hs,
          borderLeftColor: 'transparent',
          borderRightColor: 'transparent',
          borderBottomColor: color,
          transform: [{ rotate: '45deg' }],
        }}
      />
    </View>
  );
}

const toEnglishDigits = (text) =>
  String(text || '').replace(/[০-৯]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x09e6 + 48));

const formatDateTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

// দুটি ১২৮-মাত্রার ভেক্টরের মধ্যে কোসাইন সিমিলারিটি (%) হিসাব করা (অন-ডিভাইস ফলব্যাক যাচাইয়ের জন্য)
const computeCosineSimilarityPercent = (vecA, vecB) => {
  if (
    !Array.isArray(vecA) ||
    !Array.isArray(vecB) ||
    vecA.length === 0 ||
    vecA.length !== vecB.length
  ) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i += 1) {
    const a = Number(vecA[i]) || 0;
    const b = Number(vecB[i]) || 0;
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  if (normA === 0 || normB === 0) return 0;
  const sim = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return Math.max(0, Math.min(100, Math.round(sim * 1000) / 10));
};

// সার্ভার রেসপন্স থেকে সিমিলারিটি মানকে ০-১০০ শতাংশ স্কেলে রূপান্তর করা
const normalizeSimilarityPercent = (result) => {
  if (!result || typeof result !== 'object') return 0;
  const candidates = [
    result.similarityPercent,
    result.similarity,
    result.score,
    result.confidence,
    result.matchPercent,
  ];
  for (let i = 0; i < candidates.length; i += 1) {
    const raw = candidates[i];
    if (raw !== undefined && raw !== null && raw !== '') {
      const num = Number(raw);
      if (Number.isFinite(num)) {
        if (num > 0 && num <= 1) {
          return Math.round(num * 1000) / 10;
        }
        return Math.max(0, Math.min(100, Math.round(num * 10) / 10));
      }
    }
  }
  return 0;
};

// লোকাল স্টোরেজে স্ক্যান স্ট্যাটাস আপডেট বা পড়া
const syncLocalScanStatus = async (card, forceMarkScanned = false) => {
  if (!card) return { status: 'success', person: card };
  const targetCode = toEnglishDigits(card.uniqueCode || card.unique_code).trim();
  const targetNid = toEnglishDigits(card.nid).trim();

  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    if (Array.isArray(list)) {
      const idx = list.findIndex((it) => {
        if (!it) return false;
        const c = toEnglishDigits(it.uniqueCode || it.unique_code).trim();
        const n = toEnglishDigits(it.nid).trim();
        return (targetCode && c === targetCode) || (targetNid && n === targetNid);
      });

      if (idx !== -1) {
        const existing = list[idx];
        const prevScannedAt = card.scannedAt || card.scanned_at || existing.scannedAt || existing.scanned_at;

        if (prevScannedAt && !forceMarkScanned) {
          return {
            status: 'duplicate',
            person: { ...existing, ...card, scannedAt: prevScannedAt },
          };
        }

        const nowIso = prevScannedAt || new Date().toISOString();
        const updatedRecord = { ...existing, ...card, scannedAt: nowIso };
        list[idx] = updatedRecord;
        await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(list));
        return {
          status: 'success',
          person: updatedRecord,
        };
      }
    }
  } catch (_) {}

  const existingScannedAt = card.scannedAt || card.scanned_at;
  if (existingScannedAt && !forceMarkScanned) {
    return { status: 'duplicate', person: { ...card, scannedAt: existingScannedAt } };
  }
  return {
    status: 'success',
    person: { ...card, scannedAt: existingScannedAt || new Date().toISOString() },
  };
};

// ফোনের লোকাল স্টোরেজে সংরক্ষিত ভেক্টরগুলোর সাথে মুখ মিলিয়ে দেখা
const searchFaceLocally = async (queryVector) => {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return { match: false, similarity: 0, card: null, localCount: 0 };
    const list = JSON.parse(raw);
    if (!Array.isArray(list) || list.length === 0) {
      return { match: false, similarity: 0, card: null, localCount: 0 };
    }

    let bestCard = null;
    let bestSim = 0;
    let localCount = 0;

    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (!item || !Array.isArray(item.faceVector) || item.faceVector.length === 0) continue;
      localCount += 1;
      const sim = computeCosineSimilarityPercent(queryVector, item.faceVector);
      if (sim > bestSim) {
        bestSim = sim;
        bestCard = item;
      }
    }

    return {
      match: Boolean(bestCard && bestSim >= 55),
      similarity: bestSim,
      card: bestCard,
      localCount,
    };
  } catch (_) {
    return { match: false, similarity: 0, card: null, localCount: 0 };
  }
};

export default function QRScannerScreen({ onBack }) {
  // উপরের দুটি অপশন: 'qr' | 'face'
  const [scanMode, setScanMode] = useState('qr');
  const [cameraFacing, setCameraFacing] = useState('back');

  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const [hasPermission, setHasPermission] = useState(null);
  const [scannedData, setScannedData] = useState(QR_IDLE_MESSAGE);
  const [selectedImage, setSelectedImage] = useState(null);
  const [isFaceProcessing, setIsFaceProcessing] = useState(false);

  const [lastExtractedVector, setLastExtractedVector] = useState(null);
  const [bindNidInput, setBindNidInput] = useState('');
  const [isBindingVector, setIsBindingVector] = useState(false);

  const [scanResult, setScanResult] = useState(null);

  const processingRef = useRef(false);
  const cameraRef = useRef(null);
  const spinValue = useRef(new Animated.Value(0)).current;
  const spinCountRef = useRef(0);

  const [cropJob, setCropJob] = useState(null);
  const cropRef = useRef(null);
  const cropDoneRef = useRef(false);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        if (cameraPermission && cameraPermission.granted) {
          if (active) setHasPermission(true);
          return;
        }
        if (typeof requestCameraPermission === 'function') {
          const res = await requestCameraPermission();
          if (active) setHasPermission(Boolean(res && res.granted));
          return;
        }
        if (Camera && typeof Camera.requestCameraPermissionsAsync === 'function') {
          const { status } = await Camera.requestCameraPermissionsAsync();
          if (active) setHasPermission(status === 'granted');
        }
      } catch (_) {
        if (active) setHasPermission(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [cameraPermission, requestCameraPermission]);

  const toggleCameraFacing = () => {
    setCameraFacing((prev) => (prev === 'back' ? 'front' : 'back'));
    spinCountRef.current += 1;
    Animated.timing(spinValue, {
      toValue: spinCountRef.current,
      duration: 380,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  };

  const spin = spinValue.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '180deg'] });

  const switchMode = (nextMode) => {
    if (nextMode === scanMode) return;
    processingRef.current = false;
    setIsFaceProcessing(false);
    setCropJob(null);
    setScanResult(null);
    setSelectedImage(null);
    setLastExtractedVector(null);
    setBindNidInput('');
    setCameraFacing('back');
    setScanMode(nextMode);
    setScannedData(nextMode === 'qr' ? QR_IDLE_MESSAGE : FACE_IDLE_MESSAGE);
  };

  const processScan = async (rawData) => {
    if (processingRef.current) return;
    processingRef.current = true;

    try {
      const code = toEnglishDigits(rawData).trim();

      if (!/^\d{12,13}$/.test(code)) {
        setScanResult({ mode: 'qr', status: 'notfound', code });
        return;
      }

      setScannedData('সার্ভারে যাচাই হচ্ছে...');
      const result = await scanCardOnServer(code);

      if (!result.ok) {
        setScannedData('ত্রুটি: ' + result.message);
        setTimeout(() => {
          processingRef.current = false;
        }, RETRY_DELAY_MS);
        return;
      }

      if (result.card) {
        await syncLocalScanStatus(result.card, result.status === 'success');
      }

      setScanResult({ mode: 'qr', status: result.status, person: result.card, code });
    } catch (error) {
      console.error('Scan process error:', error);
      setScannedData('ত্রুটি: কার্ড যাচাই করার সময় সমস্যা হয়েছে। আবার চেষ্টা করুন।');
      setTimeout(() => {
        processingRef.current = false;
      }, RETRY_DELAY_MS);
    }
  };

  const handleBarCodeScanned = ({ type, data }) => {
    if (scanMode !== 'qr') return;
    processScan(data);
  };

  // মুখ মিলে গেলে কার্ডের uniqueCode দিয়ে সার্ভারে স্ক্যান স্ট্যাটাস রেকর্ড ও ডুপ্লিকেট যাচাই করা
  const finalizeFaceMatchScan = async (matchedCard, similarityPercent) => {
    const matchedCode = toEnglishDigits(
      (matchedCard && (matchedCard.uniqueCode || matchedCard.unique_code)) || ''
    ).trim();

    if (/^\d{12,13}$/.test(matchedCode)) {
      setScannedData('কার্ডের স্ক্যান অবস্থা যাচাই ও রেকর্ড হচ্ছে...');
      const serverScan = await scanCardOnServer(matchedCode);
      if (serverScan.ok) {
        const finalCard = serverScan.card || matchedCard;
        await syncLocalScanStatus(finalCard, serverScan.status === 'success');
        setScanResult({
          mode: 'face',
          status: serverScan.status, // প্রথমবার 'success', দ্বিতীয়বার 'duplicate'
          person: finalCard,
          code: matchedCode,
          similarityPercent,
        });
        return;
      }
    }

    // সার্ভার অফলাইন থাকলে লোকাল স্ট্যাটাস অনুযায়ী প্রথম/দ্বিতীয়বার নির্ধারণ
    const localOutcome = await syncLocalScanStatus(matchedCard, false);
    setScanResult({
      mode: 'face',
      status: localOutcome.status,
      person: localOutcome.person,
      code: matchedCode,
      similarityPercent,
    });
  };

  // ছবি থেকে অন-ডিভাইস AI দিয়ে মুখের ভেক্টর বের করে সার্ভারে থাকা ভেক্টরগুলোর সাথে মিলিয়ে দেখা
  const verifyFaceImageUri = async (faceImageUri) => {
    console.log(`[QRScanner] Face ভেরিফিকেশন শুরু হচ্ছে: ${faceImageUri}`);
    setIsFaceProcessing(true);
    setSelectedImage(faceImageUri);
    setScanResult(null);
    setLastExtractedVector(null);
    setScannedData('AI দিয়ে মুখ শনাক্ত ও বায়োমেট্রিক ভেক্টর তৈরি হচ্ছে...');

    try {
      const extracted = await extractFaceVectorFromImage(faceImageUri, (progressText) => {
        if (progressText) {
          setScannedData(progressText);
        }
      });
      if (!extracted.ok || !extracted.vector) {
        setScannedData(extracted.message || 'ছবিতে স্পষ্ট মুখ পাওয়া যায়নি। আবার চেষ্টা করুন।');
        setIsFaceProcessing(false);
        return;
      }

      setLastExtractedVector(extracted.vector);
      const tServer = Date.now();
      console.log(
        `[QRScanner] ভেক্টর প্রস্তুত (len=${extracted.vector.length}, time=${extracted.durationMs}ms): [${extracted.vector.slice(0, 5).join(', ')}...]`
      );
      setScannedData('সার্ভারে থাকা ভেক্টরগুলোর সাথে মিলিয়ে দেখা হচ্ছে...');
      const result = await searchFaceOnServer(extracted.vector);
      console.log(
        `[QRScanner] searchFaceOnServer পূর্ণ রেসপন্স (+${Date.now() - tServer}ms):`,
        JSON.stringify(result)
      );

      if (!result.ok) {
        // সার্ভার অফলাইন বা ত্রুটি দিলে লোকাল স্টোরেজে থাকা ভেক্টর দিয়ে যাচাই করা
        const localFallback = await searchFaceLocally(extracted.vector);
        if (localFallback.match && localFallback.card) {
          await finalizeFaceMatchScan(localFallback.card, localFallback.similarity);
          return;
        }
        setScannedData('ত্রুটি: ' + result.message);
        return;
      }

      const similarity = normalizeSimilarityPercent(result);
      const totalVectors =
        result.totalVectors !== undefined && result.totalVectors !== null
          ? Number(result.totalVectors)
          : null;

      // সার্ভার সরাসরি match: true দিলে অথবা ৫৫% বা তার বেশি মিললে নিবন্ধিত ব্যক্তি হিসেবে শনাক্ত হবে এবং স্ক্যান রেকর্ড হবে
      if ((result.match && result.card) || (similarity >= 55 && result.card)) {
        const finalSim = similarity > 0 ? similarity : 100;
        await finalizeFaceMatchScan(result.card, finalSim);
        return;
      }

      // সার্ভারে না মিললে ফোনের লোকাল ব্যাকআপ ভেক্টরে মিল আছে কি না যাচাই করা
      const localCheck = await searchFaceLocally(extracted.vector);
      if (localCheck.match && localCheck.card) {
        await finalizeFaceMatchScan(localCheck.card, localCheck.similarity);
        return;
      }

      const effectiveSim = Math.max(similarity, localCheck.similarity || 0);

      if (effectiveSim < 50) {
        let hint = `সর্বোচ্চ মিল: ${effectiveSim}% (কমপক্ষে ৫৫% প্রয়োজন)।`;
        if (totalVectors === 0) {
          hint = 'সার্ভারে এখনো কোনো কার্ডে AI ভেক্টর সেভ করা নেই। নিচের ঘরে এনআইডি দিয়ে সেভ করুন।';
        } else if (effectiveSim === 0) {
          hint = `সর্বোচ্চ মিল: 0%${totalVectors !== null ? ` (সার্ভারে ভেক্টর সংখ্যা: ${totalVectors})` : ''}। কার্ডটি আগে তৈরি হয়ে থাকলে নিচের ঘরে এনআইডি দিয়ে নতুন AI ভেক্টর সেভ করুন।`;
        }

        setScanResult({
          mode: 'face',
          status: 'notfound',
          person: null,
          code: '',
          similarityPercent: effectiveSim,
          customMessage: hint,
        });
      } else {
        setScanResult({
          mode: 'face',
          status: 'low_confidence',
          person: null,
          code: '',
          similarityPercent: effectiveSim,
          customMessage: `মুখের মিল ${effectiveSim}% পাওয়া গেছে (কমপক্ষে ৫৫% মিল প্রয়োজন)। আবার স্পষ্ট ছবি তুলুন।`,
        });
      }
    } catch (error) {
      console.error('Face verify error:', error);
      setScannedData('ত্রুটি: মুখ যাচাই করার সময় সমস্যা হয়েছে। আবার চেষ্টা করুন।');
    } finally {
      setIsFaceProcessing(false);
    }
  };

  // আগে তৈরি করা কার্ডে নতুন AI ভেক্টর আপডেট করা
  const handleBindVectorToExistingCard = async () => {
    if (!lastExtractedVector) {
      Alert.alert('সতর্কতা', 'আগে একটি স্পষ্ট মুখের ছবি তুলুন বা গ্যালারি থেকে বাছাই করুন।');
      return;
    }
    const cleanNidOrCode = toEnglishDigits(bindNidInput).trim();
    if (!cleanNidOrCode) {
      Alert.alert('সতর্কতা', 'কার্ডের এনআইডি নম্বর অথবা ১২ ডিজিটের কার্ড কোড লিখুন।');
      return;
    }

    setIsBindingVector(true);
    try {
      console.log(
        `[QRScanner] কার্ডে ভেক্টর সেভ পাঠানো হচ্ছে: nidOrCode=${cleanNidOrCode}, vecLen=${lastExtractedVector.length}`
      );
      const saveRes = await saveFaceVectorByNidOrCode(cleanNidOrCode, lastExtractedVector);
      console.log('[QRScanner] saveFaceVectorByNidOrCode রেসপন্স:', JSON.stringify(saveRes));

      if (!saveRes.ok) {
        Alert.alert('সেভ হয়নি', saveRes.message);
        return;
      }

      try {
        const rawLocal = await AsyncStorage.getItem(STORAGE_KEY);
        const list = rawLocal ? JSON.parse(rawLocal) : [];
        if (Array.isArray(list)) {
          const updated = list.map((item) => {
            if (!item) return item;
            const sameNid = toEnglishDigits(item.nid).trim() === cleanNidOrCode;
            const sameCode = toEnglishDigits(item.uniqueCode).trim() === cleanNidOrCode;
            if (sameNid || sameCode) {
              return { ...item, faceVector: lastExtractedVector, hasFace: true };
            }
            return item;
          });
          await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
        }
      } catch (_) {}

      Alert.alert('সফল', `${saveRes.card.name}-এর কার্ডে AI মুখের ভেক্টর সেভ হয়েছে!`);
      setBindNidInput('');
      if (selectedImage) {
        await verifyFaceImageUri(selectedImage);
      }
    } finally {
      setIsBindingVector(false);
    }
  };

  const getImageSize = (uri) =>
    new Promise((resolve, reject) => {
      Image.getSize(uri, (w, h) => resolve({ w, h }), reject);
    });

  const captureFacePhoto = async () => {
    if (!cameraRef.current || isFaceProcessing) return;

    setIsFaceProcessing(true);
    setScannedData('ছবি তোলা হচ্ছে...');
    const t0 = Date.now();
    console.log('[QRScanner] Face ক্যামেরা শাটার চাপানো হয়েছে...');
    try {
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.9 });
      console.log(`[QRScanner] takePictureAsync সম্পন্ন (+${Date.now() - t0}ms)`);
      if (photo && photo.uri) {
        try {
          const size = await getImageSize(photo.uri);
          console.log(`[QRScanner] ছবির মাপ: ${size.w}x${size.h}, স্কয়ার ক্রপ শুরু হচ্ছে...`);
          cropDoneRef.current = false;
          setCropJob({ uri: photo.uri, w: size.w, h: size.h });
          return;
        } catch (_) {
          await verifyFaceImageUri(photo.uri);
          return;
        }
      }
      setIsFaceProcessing(false);
      setScannedData(FACE_IDLE_MESSAGE);
    } catch (error) {
      console.error('Face camera capture error:', error);
      setIsFaceProcessing(false);
      setScannedData('ত্রুটি: ক্যামেরা দিয়ে ছবি তোলা যায়নি। আবার চেষ্টা করুন।');
    }
  };

  const handleCropImageLoaded = () => {
    if (cropDoneRef.current || !cropJob) return;
    cropDoneRef.current = true;
    const fallbackUri = cropJob.uri;

    setTimeout(async () => {
      const t0 = Date.now();
      console.log('[QRScanner] captureRef দিয়ে স্কয়ার ক্রপ শুরু হচ্ছে...');
      try {
        const croppedUri = await captureRef(cropRef, { format: 'jpg', quality: 0.9 });
        console.log(`[QRScanner] captureRef ক্রপ সম্পন্ন (+${Date.now() - t0}ms)`);
        setCropJob(null);
        await verifyFaceImageUri(croppedUri || fallbackUri);
      } catch (error) {
        console.error('Face crop error, using original photo:', error);
        setCropJob(null);
        await verifyFaceImageUri(fallbackUri);
      }
    }, 150);
  };

  const resetScan = () => {
    processingRef.current = false;
    setIsFaceProcessing(false);
    setCropJob(null);
    setScanResult(null);
    setSelectedImage(null);
    setLastExtractedVector(null);
    setBindNidInput('');
    setScannedData(scanMode === 'qr' ? QR_IDLE_MESSAGE : FACE_IDLE_MESSAGE);
  };

  const pickImageFromGallery = async () => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        aspect: [1, 1],
        quality: scanMode === 'face' ? 0.9 : 1.0,
      });

      if (!result.canceled && result.assets && result.assets[0]) {
        const imageUri = result.assets[0].uri;
        processingRef.current = false;
        setScanResult(null);

        if (scanMode === 'face') {
          await verifyFaceImageUri(imageUri);
          return;
        }

        setSelectedImage(imageUri);
        setScannedData('ছবি থেকে কিউআর কোড খোঁজা হচ্ছে...');

        const scanner =
          CameraView && typeof CameraView.scanFromURLAsync === 'function'
            ? CameraView
            : Camera && typeof Camera.scanFromURLAsync === 'function'
            ? Camera
            : null;

        if (!scanner) {
          setScannedData('ত্রুটি: এই ভার্সনে ছবি থেকে কিউআর স্ক্যান করা সমর্থিত নয়।');
          return;
        }

        const barcodes = await scanner.scanFromURLAsync(imageUri, ['qr']);

        if (!barcodes || barcodes.length === 0) {
          setScannedData('এই ছবিতে কোনো কিউআর কোড পাওয়া যায়নি।');
          return;
        }

        await processScan(barcodes[0].data);
      }
    } catch (error) {
      console.error('Gallery error:', error);
      setScannedData('ত্রুটি: গ্যালারি থেকে ছবি লোড করা সম্ভব হয়নি।');
    }
  };

  if (hasPermission === null) {
    return (
      <View style={styles.container}>
        <Text>ক্যামেরা পারমিশন চেক করা হচ্ছে...</Text>
      </View>
    );
  }
  if (hasPermission === false) {
    return (
      <View style={styles.container}>
        <Text style={styles.errorText}>ক্যামেরার অনুমতি পাওয়া যায়নি!</Text>
      </View>
    );
  }

  const isSuccess = scanResult && scanResult.status === 'success';
  const resultPerson = scanResult && scanResult.person;
  const showBindCardBox =
    scanMode === 'face' &&
    scanResult &&
    (scanResult.status === 'notfound' || scanResult.status === 'low_confidence') &&
    Boolean(lastExtractedVector);

  let resultTitle = '';
  let resultMessage = '';
  if (scanResult) {
    const matchBadge =
      scanResult.mode === 'face' && typeof scanResult.similarityPercent === 'number'
        ? ` (মিল: ${scanResult.similarityPercent}%)`
        : '';

    if (scanResult.status === 'success') {
      resultTitle = `নিবন্ধিত ব্যক্তি${matchBadge}`;
      resultMessage =
        scanResult.customMessage || 'প্রথমবার স্ক্যান সফল হয়েছে।';
    } else if (scanResult.status === 'duplicate') {
      resultTitle = `কার্ড আগেই স্ক্যান করা হয়েছে${matchBadge}`;
      resultMessage =
        resultPerson && resultPerson.scannedAt
          ? `আগের স্ক্যানের সময়: ${formatDateTime(resultPerson.scannedAt)}`
          : 'এই কার্ড দ্বিতীয়বার ব্যবহার করা যাবে না।';
    } else if (scanResult.status === 'low_confidence') {
      resultTitle = 'মুখের মিল পর্যাপ্ত নয়';
      resultMessage = scanResult.customMessage || 'কমপক্ষে ৫৫% মিল প্রয়োজন।';
    } else {
      resultTitle = scanResult.mode === 'face' ? 'এটি সার্ভারে নিবন্ধিত নয়' : 'কার্ডের তথ্য মেলেনি';
      resultMessage = scanResult.customMessage || 'এই ব্যক্তি নিবন্ধিত নন।';
    }
  }

  return (
    <View style={styles.rootWrapper}>
      <ScrollView
        style={styles.scrollRoot}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        {/* হেডার */}
        <View style={styles.headerRow}>
          <Text style={styles.title}>
            {scanMode === 'qr' ? 'QR Code Scanner' : 'Face Verification'}
          </Text>
        </View>

        {/* উপরে দুইটি অপশন: QR এবং Face */}
        <View style={styles.modeTabContainer}>
          <TouchableOpacity
            style={[styles.modeTabBtn, scanMode === 'qr' && styles.modeTabBtnActive]}
            onPress={() => switchMode('qr')}
            activeOpacity={0.8}
          >
            <Text style={[styles.modeTabText, scanMode === 'qr' && styles.modeTabTextActive]}>
              QR
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.modeTabBtn, scanMode === 'face' && styles.modeTabBtnActive]}
            onPress={() => switchMode('face')}
            activeOpacity={0.8}
          >
            <Text style={[styles.modeTabText, scanMode === 'face' && styles.modeTabTextActive]}>
              Face
            </Text>
          </TouchableOpacity>
        </View>

        {/* ক্যামেরা প্রিভিউ অথবা গ্যালারি/তোলা ছবির প্রিভিউ এরিয়া */}
        <View style={[styles.scannerBox, scanResult && styles.scannerBoxCompact]}>
          {selectedImage ? (
            <Image source={{ uri: selectedImage }} style={styles.previewImage} resizeMode="contain" />
          ) : (
            <CameraView
              ref={cameraRef}
              facing={cameraFacing}
              onBarcodeScanned={scanMode === 'qr' && !scanResult ? handleBarCodeScanned : undefined}
              barcodeScannerSettings={{
                barcodeTypes: ['qr', 'pdf417'],
              }}
              style={styles.cameraView}
            />
          )}

          {/* ছবি স্ক্যান করার ক্যামেরায় ক্যামেরা ঘুরানোর জন্য শুধুমাত্র একটি রোটেশন আইকন (কোনো লেখা ছাড়া) */}
          {scanMode === 'face' && !selectedImage && !scanResult && (
            <TouchableOpacity
              style={styles.flipCameraBtn}
              onPress={toggleCameraFacing}
              disabled={isFaceProcessing}
              activeOpacity={0.75}
              accessibilityLabel="ক্যামেরা ঘুরান"
            >
              <Animated.View style={{ transform: [{ rotate: spin }] }}>
                <RotateIcon size={22} color="#fff" />
              </Animated.View>
            </TouchableOpacity>
          )}

          {!selectedImage && !scanResult && (
            <View style={styles.overlayBox} pointerEvents="none">
              <View
                style={[
                  styles.scanTargetBox,
                  scanMode === 'face' && styles.faceTargetBox,
                ]}
              />
              <Text style={styles.scannerText}>
                {scanMode === 'qr'
                  ? 'বক্সের ভেতরে কিউআর কোড রাখুন'
                  : 'বক্সের ভেতরে মুখ সোজা করে রাখুন'}
              </Text>
            </View>
          )}
        </View>

        {/* স্ক্যানের ফলাফল */}
        {scanResult ? (
          <View style={[styles.resultCard, isSuccess ? styles.resultCardSuccess : styles.resultCardError]}>
            <View style={[styles.statusCircle, isSuccess ? styles.circleSuccess : styles.circleError]}>
              <Text style={styles.statusIcon}>{isSuccess ? '✓' : '✕'}</Text>
            </View>

            <View style={styles.resultInfo}>
              <Text style={[styles.resultTitle, isSuccess ? styles.titleSuccess : styles.titleError]}>
                {resultTitle}
              </Text>
              <Text style={styles.resultMessage}>{resultMessage}</Text>

              {resultPerson ? (
                <View style={styles.personBox}>
                  <Text style={styles.personName} numberOfLines={1}>
                    {resultPerson.name}
                  </Text>
                  {resultPerson.nid ? (
                    <Text style={styles.personDetail}>এনআইডি: {resultPerson.nid}</Text>
                  ) : null}
                  {resultPerson.phone ? (
                    <Text style={styles.personDetail}>মোবাইল: {resultPerson.phone}</Text>
                  ) : null}
                  {resultPerson.district ||
                  resultPerson.upazila ||
                  resultPerson.areaName ||
                  resultPerson.village ? (
                    <Text style={styles.personDetail} numberOfLines={1}>
                      {[
                        resultPerson.district,
                        resultPerson.upazila,
                        resultPerson.areaName || resultPerson.village
                          ? (resultPerson.areaType === 'পৌরসভা' ? 'পৌরসভা: ' : 'ইউনিয়ন: ') +
                            (resultPerson.areaName || resultPerson.village)
                          : '',
                      ]
                        .filter(Boolean)
                        .join(', ')}
                    </Text>
                  ) : null}
                  {scanResult.code ? (
                    <Text style={styles.personCode}>কার্ড কোড: {scanResult.code}</Text>
                  ) : null}
                </View>
              ) : null}
            </View>
          </View>
        ) : (
          <View style={styles.statusRow}>
            {isFaceProcessing && (
              <ActivityIndicator size="small" color="#1A365D" style={{ marginRight: 8 }} />
            )}
            <Text style={styles.resultText}>{scannedData}</Text>
          </View>
        )}

        {/* আগে তৈরি করা কার্ডে AI ভেক্টর সেভ করার বক্স */}
        {showBindCardBox && (
          <View style={styles.bindBox}>
            <Text style={styles.bindTitle}>আগে তৈরি করা কার্ডে এই AI মুখের ভেক্টর সেভ করুন:</Text>
            <View style={styles.bindRow}>
              <TextInput
                style={styles.bindInput}
                placeholder="এনআইডি নম্বর বা কার্ড কোড..."
                placeholderTextColor="#888"
                keyboardType="numeric"
                value={bindNidInput}
                onChangeText={setBindNidInput}
              />
              <TouchableOpacity
                style={[styles.bindBtn, isBindingVector && { opacity: 0.6 }]}
                onPress={handleBindVectorToExistingCard}
                disabled={isBindingVector}
              >
                {isBindingVector ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <Text style={styles.bindBtnText}>সেভ করুন</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        )}

        {/* Face মোডে ক্যামেরা দিয়ে ছবি তুলে ভেক্টর যাচাইয়ের বাটন */}
        {scanMode === 'face' && !selectedImage && !scanResult && (
          <TouchableOpacity
            style={[styles.captureFaceBtn, isFaceProcessing && { opacity: 0.6 }]}
            onPress={captureFacePhoto}
            disabled={isFaceProcessing}
          >
            {isFaceProcessing ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text style={styles.btnText}>📸 ছবি তুলে Face যাচাই করুন</Text>
            )}
          </TouchableOpacity>
        )}

        {(scanResult || selectedImage) && (
          <TouchableOpacity style={styles.nextScanBtn} onPress={resetScan}>
            <Text style={styles.btnText}>
              {scanMode === 'qr' ? 'পরবর্তী কার্ড স্ক্যান করুন' : 'আবার Face যাচাই করুন'}
            </Text>
          </TouchableOpacity>
        )}

        <TouchableOpacity
          style={[styles.photoUploadBtn, isFaceProcessing && { opacity: 0.6 }]}
          onPress={pickImageFromGallery}
          disabled={isFaceProcessing}
        >
          <Image source={{ uri: 'add_photo' }} style={styles.btnIconStyle} />
          <Text style={styles.btnText}>গ্যালারি থেকে ছবি যুক্ত করুন</Text>
        </TouchableOpacity>
      </ScrollView>

      {/* স্ক্রিনের ভেতরেই অদৃশ্য অবস্থায় স্কয়ার ক্রপ করা হয় যাতে Android-এ কালো ছবি না আসে */}
      {cropJob ? (
        <View style={styles.cropInViewport} pointerEvents="none">
          <View
            ref={cropRef}
            collapsable={false}
            style={{ width: CROP_DP, height: CROP_DP, overflow: 'hidden', backgroundColor: '#000' }}
          >
            {(() => {
              const scale = CROP_DP / Math.min(cropJob.w, cropJob.h);
              const dw = cropJob.w * scale;
              const dh = cropJob.h * scale;
              return (
                <Image
                  source={{ uri: cropJob.uri }}
                  fadeDuration={0}
                  onLoad={handleCropImageLoaded}
                  style={{
                    position: 'absolute',
                    width: dw,
                    height: dh,
                    left: -(dw - CROP_DP) / 2,
                    top: -(dh - CROP_DP) / 2,
                  }}
                />
              );
            })()}
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  rootWrapper: { flex: 1, backgroundColor: '#f8f9fa' },
  container: { flex: 1, padding: 20, paddingTop: 40, backgroundColor: '#f8f9fa', alignItems: 'center' },
  scrollRoot: { flex: 1, backgroundColor: '#f8f9fa' },
  scrollContent: {
    flexGrow: 1,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 16,
    backgroundColor: '#f8f9fa',
    alignItems: 'center',
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', width: '100%', marginBottom: 10 },
  title: { fontSize: 20, fontWeight: 'bold', color: '#1A365D' },

  modeTabContainer: {
    flexDirection: 'row',
    width: '100%',
    backgroundColor: '#e2e8f0',
    borderRadius: 10,
    padding: 4,
    marginBottom: 12,
  },
  modeTabBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeTabBtnActive: {
    backgroundColor: '#1A365D',
    elevation: 2,
  },
  modeTabText: {
    fontSize: 15,
    fontWeight: 'bold',
    color: '#4a5568',
  },
  modeTabTextActive: {
    color: '#ffffff',
  },

  scannerBox: {
    width: '100%',
    height: 280,
    borderWidth: 2,
    borderColor: '#007bff',
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: '#000',
    marginBottom: 14,
    position: 'relative',
    justifyContent: 'center',
    alignItems: 'center',
  },
  scannerBoxCompact: { height: 175, marginBottom: 10 },
  cameraView: { width: '100%', height: '100%', position: 'absolute' },
  previewImage: { width: '100%', height: '100%' },
  flipCameraBtn: {
    position: 'absolute',
    top: 10,
    right: 10,
    zIndex: 10,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.45)',
  },
  overlayBox: {
    flex: 1,
    width: '100%',
    justifyContent: 'center',
    alignItems: 'center',
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  scanTargetBox: {
    width: 160,
    height: 160,
    borderWidth: 2,
    borderColor: 'rgba(0, 255, 0, 0.75)',
    borderRadius: 10,
    backgroundColor: 'transparent',
    marginBottom: 10,
  },
  faceTargetBox: { width: 185, height: 185, borderRadius: 18, borderColor: 'rgba(0, 212, 255, 0.85)' },
  scannerText: {
    fontSize: 13,
    color: '#fff',
    backgroundColor: 'rgba(0,0,0,0.7)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 4,
  },
  statusRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', marginBottom: 14, paddingHorizontal: 10 },
  resultText: { fontSize: 14, fontWeight: 'bold', color: '#28a745', textAlign: 'center' },

  resultCard: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fff',
    borderRadius: 10,
    borderWidth: 2,
    paddingVertical: 10,
    paddingHorizontal: 12,
    marginBottom: 10,
  },
  resultCardSuccess: { borderColor: '#28a745' },
  resultCardError: { borderColor: '#dc3545' },
  statusCircle: { width: 56, height: 56, borderRadius: 28, justifyContent: 'center', alignItems: 'center', marginRight: 12 },
  circleSuccess: { backgroundColor: '#28a745' },
  circleError: { backgroundColor: '#dc3545' },
  statusIcon: { fontSize: 32, color: '#fff', fontWeight: 'bold', lineHeight: 38 },
  resultInfo: { flex: 1 },
  resultTitle: { fontSize: 15, fontWeight: 'bold' },
  titleSuccess: { color: '#28a745' },
  titleError: { color: '#dc3545' },
  resultMessage: { fontSize: 12, color: '#555', marginTop: 2 },
  personBox: { marginTop: 6, paddingTop: 6, borderTopWidth: 1, borderTopColor: '#eee' },
  personName: { fontSize: 14, fontWeight: 'bold', color: '#333' },
  personDetail: { fontSize: 12, color: '#666', marginTop: 1 },
  personCode: { fontSize: 11, color: '#1A365D', marginTop: 3, fontWeight: 'bold', letterSpacing: 0.5 },

  bindBox: {
    width: '100%',
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    padding: 10,
    marginBottom: 10,
  },
  bindTitle: { fontSize: 12, fontWeight: 'bold', color: '#1A365D', marginBottom: 6 },
  bindRow: { flexDirection: 'row', alignItems: 'center' },
  bindInput: {
    flex: 1,
    height: 40,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 6,
    paddingHorizontal: 10,
    backgroundColor: '#f8fafc',
    color: '#000',
    fontSize: 14,
    marginRight: 8,
  },
  bindBtn: {
    height: 40,
    backgroundColor: '#1A365D',
    paddingHorizontal: 14,
    borderRadius: 6,
    justifyContent: 'center',
    alignItems: 'center',
  },
  bindBtnText: { color: '#fff', fontSize: 13, fontWeight: 'bold' },

  captureFaceBtn: {
    backgroundColor: '#28a745',
    paddingVertical: 12,
    paddingHorizontal: 25,
    borderRadius: 8,
    width: '100%',
    alignItems: 'center',
    marginBottom: 8,
    elevation: 2,
  },
  nextScanBtn: {
    backgroundColor: '#007bff',
    paddingVertical: 10,
    paddingHorizontal: 25,
    borderRadius: 8,
    width: '100%',
    alignItems: 'center',
    marginBottom: 8,
    elevation: 2,
  },
  photoUploadBtn: {
    flexDirection: 'row',
    backgroundColor: '#17a2b8',
    paddingVertical: 10,
    paddingHorizontal: 25,
    borderRadius: 8,
    width: '100%',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 8,
    elevation: 2,
  },
  btnIconStyle: { width: 20, height: 20, marginRight: 8, tintColor: '#fff' },
  errorText: { fontSize: 16, color: 'red' },
  btnText: { color: '#fff', fontSize: 15, fontWeight: 'bold' },
  cropInViewport: { position: 'absolute', top: 0, left: 0, opacity: 0.01, zIndex: -1 },
});
