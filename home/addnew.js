import React, { useState, useEffect, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  Image,
  ScrollView,
  Alert,
  ActivityIndicator,
  Platform,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as ImagePicker from 'expo-image-picker';
import { sendRegistrationToServer, checkNidOnServer } from './serverApi';
import { extractFaceVectorFromImage } from './faceVector';

const STORAGE_KEY = 'smart_cards_data';
const REGISTERED_NIDS_KEY = 'smart_service_registered_nids';
const NID_MAX_LENGTH = 17;
const MARRIED = 'বিবাহিত';

const OCCUPATION_OPTIONS = ['কৃষক', 'শ্রমিক', 'ব্যবসায়ী', 'গৃহিণী', 'অন্যান্য'];
const SOCIAL_STATUS_OPTIONS = ['Extremely Poor', 'Poor', 'Middle Class', 'Disabled'];
const GENDER_OPTIONS = ['পুরুষ', 'মহিলা', 'অন্যান্য'];
const MARITAL_OPTIONS = ['অবিবাহিত', 'বিবাহিত', 'তালাকপ্রাপ্ত', 'বিধবা/বিপত্নীক'];
const AREA_TYPE_OPTIONS = ['ইউনিয়ন', 'পৌরসভা'];

// বাংলা ডিজিটকে ইংরেজি ডিজিটে রূপান্তর ও শুধু সংখ্যা রাখা
const sanitizeNid = (text) =>
  String(text || '')
    .replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)))
    .replace(/[^0-9]/g, '')
    .slice(0, NID_MAX_LENGTH);

const safeStr = (v) => (v === undefined || v === null ? '' : String(v).trim());

export default function AddNewScreen({ onBack, onCreated }) {
  const [name, setName] = useState('');
  const [fatherName, setFatherName] = useState('');
  const [motherName, setMotherName] = useState('');
  const [nid, setNid] = useState('');
  const [phone, setPhone] = useState('');
  const [dob, setDob] = useState('');
  const [age, setAge] = useState('');
  const [ageText, setAgeText] = useState('');
  const [gender, setGender] = useState('পুরুষ');
  const [maritalStatus, setMaritalStatus] = useState('অবিবাহিত');
  const [spouseNid, setSpouseNid] = useState('');
  const [occupation, setOccupation] = useState('কৃষক');
  const [customOccupation, setCustomOccupation] = useState('');
  const [socialStatus, setSocialStatus] = useState('Poor');
  const [areaType, setAreaType] = useState('ইউনিয়ন');
  const [areaName, setAreaName] = useState('');
  const [ward, setWard] = useState('');
  const [upazila, setUpazila] = useState('');
  const [district, setDistrict] = useState('');

  const [photoUri, setPhotoUri] = useState('');
  const [faceVector, setFaceVector] = useState(null);
  const [extractingVector, setExtractingVector] = useState(false);
  const [checkingNid, setCheckingNid] = useState(false);
  const [nidDuplicateError, setNidDuplicateError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // লোকাল স্টোরেজে সংরক্ষিত এনআইডিগুলোর তালিকা পড়া
  const getLocalRegisteredNids = async () => {
    const nidsSet = new Set();
    try {
      const rawNidList = await AsyncStorage.getItem(REGISTERED_NIDS_KEY);
      if (rawNidList) {
        const arr = JSON.parse(rawNidList);
        if (Array.isArray(arr)) {
          arr.forEach((n) => {
            const clean = sanitizeNid(n);
            if (clean) nidsSet.add(clean);
          });
        }
      }
    } catch (_) {}

    try {
      const rawCards = await AsyncStorage.getItem(STORAGE_KEY);
      if (rawCards) {
        const cards = JSON.parse(rawCards);
        if (Array.isArray(cards)) {
          cards.forEach((c) => {
            const clean = sanitizeNid(c && c.nid);
            if (clean) nidsSet.add(clean);
          });
        }
      }
    } catch (_) {}

    return nidsSet;
  };

  // সফলভাবে নিবন্ধিত এনআইডি ফোনের তালিকাতেও সংরক্ষণ করা (যাতে দ্বিতীয়বার ইনপুট না নেয়)
  const recordRegisteredNidLocally = async (cleanNid) => {
    const valid = sanitizeNid(cleanNid);
    if (!valid) return;
    try {
      const existing = await getLocalRegisteredNids();
      existing.add(valid);
      await AsyncStorage.setItem(REGISTERED_NIDS_KEY, JSON.stringify(Array.from(existing)));
    } catch (_) {}
  };

  // নির্দিষ্ট এনআইডি নম্বর আগে থেকেই ব্যবহৃত হয়েছে কিনা লোকাল ও সার্ভার উভয় জায়গায় যাচাই করা
  const verifyNidNotDuplicate = async (rawNid) => {
    const cleanNid = sanitizeNid(rawNid);
    if (!cleanNid) {
      return { duplicate: false, cleanNid: '' };
    }

    const localSet = await getLocalRegisteredNids();
    if (localSet.has(cleanNid)) {
      return {
        duplicate: true,
        cleanNid,
        message: `এনআইডি (${cleanNid}) আগেই নিবন্ধন করা হয়েছে। একই এনআইডি নম্বর দ্বিতীয়বার গ্রহণ করা হবে না।`,
      };
    }

    if (typeof checkNidOnServer === 'function') {
      const srvRes = await checkNidOnServer(cleanNid);
      if (srvRes && srvRes.ok && srvRes.exists) {
        await recordRegisteredNidLocally(cleanNid);
        return {
          duplicate: true,
          cleanNid,
          message: `এনআইডি (${cleanNid}) আগেই সার্ভারে নিবন্ধিত আছে। একই এনআইডি নম্বর দ্বিতীয়বার গ্রহণ করা হবে না।`,
        };
      }
    }

    return { duplicate: false, cleanNid };
  };

  const handleNidChange = (text) => {
    const cleaned = sanitizeNid(text);
    setNid(cleaned);
    if (nidDuplicateError) {
      setNidDuplicateError('');
    }
  };

  const handleNidBlur = async () => {
    const cleanNid = sanitizeNid(nid);
    if (!cleanNid || cleanNid.length < 10) return;

    setCheckingNid(true);
    try {
      const check = await verifyNidNotDuplicate(cleanNid);
      if (!mountedRef.current) return;
      if (check.duplicate) {
        setNidDuplicateError(check.message);
      }
    } finally {
      if (mountedRef.current) setCheckingNid(false);
    }
  };

  const pickImage = async (fromCamera = false) => {
    if (extractingVector || submitting) return;

    try {
      let result;
      if (fromCamera) {
        const perm = await ImagePicker.requestCameraPermissionsAsync();
        if (!perm.granted) {
          Alert.alert('অনুমতি প্রয়োজন', 'ছবি তোলার জন্য ক্যামেরার অনুমতি দিন।');
          return;
        }
        result = await ImagePicker.launchCameraAsync({
          mediaTypes: ImagePicker.MediaTypeOptions.Images,
          allowsEditing: true,
          aspect: [1, 1],
          quality: 0.85,
        });
      } else {
        const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!perm.granted) {
          Alert.alert('অনুমতি প্রয়োজন', 'ছবি বাছাই করার জন্য গ্যালারির অনুমতি দিন।');
          return;
        }
        result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ImagePicker.MediaTypeOptions.Images,
          allowsEditing: true,
          aspect: [1, 1],
          quality: 0.85,
        });
      }

      if (result.canceled || !result.assets || !result.assets[0]) return;
      const uri = result.assets[0].uri;
      setPhotoUri(uri);
      setFaceVector(null);

      if (typeof extractFaceVectorFromImage === 'function') {
        setExtractingVector(true);
        try {
          const vecRes = await extractFaceVectorFromImage(uri);
          if (mountedRef.current && vecRes && vecRes.ok && Array.isArray(vecRes.vector)) {
            setFaceVector(vecRes.vector);
          }
        } catch (vErr) {
          console.warn('[AddNew] Face vector extraction warning:', vErr);
        } finally {
          if (mountedRef.current) setExtractingVector(false);
        }
      }
    } catch (err) {
      console.error('[AddNew] Image pick error:', err);
      Alert.alert('ত্রুটি', 'ছবি নির্বাচন করতে সমস্যা হয়েছে।');
    }
  };

  const handleSubmit = async () => {
    if (submitting || checkingNid || extractingVector) return;

    const cleanName = safeStr(name);
    const cleanNid = sanitizeNid(nid);
    const finalOccupation =
      occupation === 'অন্যান্য' ? safeStr(customOccupation) || 'অন্যান্য' : safeStr(occupation);
    const cleanSpouseNid = maritalStatus === MARRIED ? sanitizeNid(spouseNid) : safeStr(spouseNid);

    if (!cleanName) {
      Alert.alert('তথ্য অসম্পূর্ণ', 'ব্যক্তির নাম লিখুন।');
      return;
    }
    if (!cleanNid) {
      Alert.alert('তথ্য অসম্পূর্ণ', 'এনআইডি নম্বর লিখুন।');
      return;
    }

    setSubmitting(true);
    try {
      // ১. সার্ভার ও লোকাল উভয় জায়গায় ডুপ্লিকেট এনআইডি আছে কিনা চূড়ান্ত যাচাই
      const dupCheck = await verifyNidNotDuplicate(cleanNid);
      if (!mountedRef.current) return;

      if (dupCheck.duplicate) {
        setNidDuplicateError(dupCheck.message);
        Alert.alert('ডুপ্লিকেট এনআইডি গ্রহণযোগ্য নয়', dupCheck.message);
        return;
      }

      const clientId = `card_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const createdAt = new Date().toISOString();

      const newRecord = {
        id: clientId,
        name: cleanName,
        fatherName: safeStr(fatherName),
        motherName: safeStr(motherName),
        nid: cleanNid,
        phone: safeStr(phone),
        dob: safeStr(dob),
        age: age === '' ? null : Number(age),
        ageText: safeStr(ageText),
        gender: safeStr(gender),
        maritalStatus: safeStr(maritalStatus),
        spouseNid: cleanSpouseNid,
        occupation: finalOccupation,
        socialStatus: safeStr(socialStatus),
        areaType: safeStr(areaType),
        areaName: safeStr(areaName),
        ward: safeStr(ward),
        village: safeStr(areaName),
        upazila: safeStr(upazila),
        district: safeStr(district),
        photoUri: photoUri || '',
        faceVector: Array.isArray(faceVector) ? faceVector : null,
        hasFace: Boolean(Array.isArray(faceVector) && faceVector.length > 0),
        scannedAt: null,
        createdAt,
      };

      const serverRes = await sendRegistrationToServer(newRecord);
      if (!mountedRef.current) return;

      // সার্ভার যদি ৪09 (Conflict) বা ডুপ্লিকেট জানায় তবে দ্বিতীয়বার গ্রহণ করা হবে না
      if (!serverRes.ok) {
        if (serverRes.status === 409) {
          await recordRegisteredNidLocally(cleanNid);
          const msg =
            serverRes.message ||
            `এনআইডি (${cleanNid}) আগেই সার্ভারে নিবন্ধিত আছে। দ্বিতীয়বার গ্রহণ করা হবে না।`;
          setNidDuplicateError(msg);
          Alert.alert('ডুপ্লিকেট এনআইডি গ্রহণযোগ্য নয়', msg);
          return;
        }
        Alert.alert('সংরক্ষণ ব্যর্থ', serverRes.message || 'সার্ভারে তথ্য পাঠানো যায়নি।');
        return;
      }

      // সফলভাবে সংরক্ষিত এনআইডি ফোনের তালিকাতেও লক করে রাখা
      await recordRegisteredNidLocally(cleanNid);

      const savedCard = serverRes.card
        ? { ...newRecord, ...serverRes.card, nid: cleanNid }
        : newRecord;

      try {
        const rawStored = await AsyncStorage.getItem(STORAGE_KEY);
        const list = rawStored ? JSON.parse(rawStored) : [];
        const safeList = Array.isArray(list) ? list : [];
        const filtered = safeList.filter((it) => sanitizeNid(it && it.nid) !== cleanNid);
        filtered.unshift(savedCard);
        await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(filtered.slice(0, 2000)));
      } catch (_) {}

      Alert.alert('সফল', 'নতুন কার্ড ও তথ্য সার্ভারে সংরক্ষিত হয়েছে।', [
        {
          text: 'ঠিক আছে',
          onPress: () => {
            if (typeof onCreated === 'function') onCreated(savedCard);
            if (typeof onBack === 'function') onBack();
          },
        },
      ]);
    } catch (err) {
      console.error('[AddNew] Submit error:', err);
      if (mountedRef.current) {
        Alert.alert('ত্রুটি', 'তথ্য জমা দেওয়ার সময় সমস্যা হয়েছে।');
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={styles.headerRow}>
        <TouchableOpacity onPress={onBack} style={styles.backBtn}>
          <Text style={styles.backBtnText}>← ফিরে যান</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle}>নতুন কার্ড যুক্ত করুন</Text>
      </View>

      <Text style={styles.label}>নাম *</Text>
      <TextInput
        style={styles.input}
        placeholder="পূর্ণ নাম লিখুন"
        value={name}
        onChangeText={setName}
      />

      <Text style={styles.label}>এনআইডি নম্বর * (একবার নিবন্ধিত হলে দ্বিতীয়বার নেওয়া হবে না)</Text>
      <TextInput
        style={[styles.input, nidDuplicateError ? styles.inputError : null]}
        placeholder="এনআইডি নম্বর লিখুন (১০-১৭ ডিজিট)"
        value={nid}
        onChangeText={handleNidChange}
        onBlur={handleNidBlur}
        keyboardType="number-pad"
        maxLength={NID_MAX_LENGTH}
      />
      {checkingNid ? (
        <Text style={styles.checkingText}>এনআইডি নম্বর যাচাই করা হচ্ছে...</Text>
      ) : null}
      {nidDuplicateError ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorBannerText}>{nidDuplicateError}</Text>
        </View>
      ) : null}

      <Text style={styles.label}>পিতার নাম</Text>
      <TextInput
        style={styles.input}
        placeholder="পিতার নাম লিখুন"
        value={fatherName}
        onChangeText={setFatherName}
      />

      <Text style={styles.label}>মাতার নাম</Text>
      <TextInput
        style={styles.input}
        placeholder="মাতার নাম লিখুন"
        value={motherName}
        onChangeText={setMotherName}
      />

      <Text style={styles.label}>মোবাইল নম্বর</Text>
      <TextInput
        style={styles.input}
        placeholder="মোবাইল নম্বর লিখুন"
        value={phone}
        onChangeText={setPhone}
        keyboardType="phone-pad"
      />

      <Text style={styles.label}>জন্মতারিখ / বয়স</Text>
      <View style={styles.rowGap}>
        <TextInput
          style={[styles.input, { flex: 1, marginRight: 6 }]}
          placeholder="জন্মতারিখ (যেমন: 1995-01-15)"
          value={dob}
          onChangeText={setDob}
        />
        <TextInput
          style={[styles.input, { width: 90 }]}
          placeholder="বয়স"
          value={age}
          onChangeText={(t) => setAge(t.replace(/[^0-9]/g, ''))}
          keyboardType="number-pad"
        />
      </View>

      <Text style={styles.label}>লিঙ্গ</Text>
      <View style={styles.chipWrap}>
        {GENDER_OPTIONS.map((opt) => (
          <TouchableOpacity
            key={opt}
            style={[styles.chip, gender === opt && styles.chipActive]}
            onPress={() => setGender(opt)}
          >
            <Text style={[styles.chipText, gender === opt && styles.chipTextActive]}>{opt}</Text>
          </TouchableOpacity>
        ))}
      </View>

      <Text style={styles.label}>বৈবাহিক অবস্থা</Text>
      <View style={styles.chipWrap}>
        {MARITAL_OPTIONS.map((opt) => (
          <TouchableOpacity
            key={opt}
            style={[styles.chip, maritalStatus === opt && styles.chipActive]}
            onPress={() => setMaritalStatus(opt)}
          >
            <Text style={[styles.chipText, maritalStatus === opt && styles.chipTextActive]}>{opt}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {maritalStatus === MARRIED ? (
        <>
          <Text style={styles.label}>স্বামী/স্ত্রীর এনআইডি নম্বর</Text>
          <TextInput
            style={styles.input}
            placeholder="স্বামী/স্ত্রীর এনআইডি নম্বর লিখুন"
            value={spouseNid}
            onChangeText={(t) => setSpouseNid(sanitizeNid(t))}
            keyboardType="number-pad"
            maxLength={NID_MAX_LENGTH}
          />
        </>
      ) : null}

      <Text style={styles.label}>পেশা</Text>
      <View style={styles.chipWrap}>
        {OCCUPATION_OPTIONS.map((opt) => (
          <TouchableOpacity
            key={opt}
            style={[styles.chip, occupation === opt && styles.chipActive]}
            onPress={() => setOccupation(opt)}
          >
            <Text style={[styles.chipText, occupation === opt && styles.chipTextActive]}>{opt}</Text>
          </TouchableOpacity>
        ))}
      </View>
      {occupation === 'অন্যান্য' ? (
        <TextInput
          style={styles.input}
          placeholder="অন্য পেশা লিখুন"
          value={customOccupation}
          onChangeText={setCustomOccupation}
        />
      ) : null}

      <Text style={styles.label}>সামাজিক অবস্থা</Text>
      <View style={styles.chipWrap}>
        {SOCIAL_STATUS_OPTIONS.map((opt) => (
          <TouchableOpacity
            key={opt}
            style={[styles.chip, socialStatus === opt && styles.chipActive]}
            onPress={() => setSocialStatus(opt)}
          >
            <Text style={[styles.chipText, socialStatus === opt && styles.chipTextActive]}>{opt}</Text>
          </TouchableOpacity>
        ))}
      </View>

      <Text style={styles.label}>এলাকার ধরন ও নাম</Text>
      <View style={styles.chipWrap}>
        {AREA_TYPE_OPTIONS.map((opt) => (
          <TouchableOpacity
            key={opt}
            style={[styles.chip, areaType === opt && styles.chipActive]}
            onPress={() => setAreaType(opt)}
          >
            <Text style={[styles.chipText, areaType === opt && styles.chipTextActive]}>{opt}</Text>
          </TouchableOpacity>
        ))}
      </View>
      <TextInput
        style={styles.input}
        placeholder={`${areaType}ের নাম লিখুন`}
        value={areaName}
        onChangeText={setAreaName}
      />

      <View style={styles.rowGap}>
        <TextInput
          style={[styles.input, { flex: 1, marginRight: 6 }]}
          placeholder="ওয়ার্ড নম্বর"
          value={ward}
          onChangeText={setWard}
        />
        <TextInput
          style={[styles.input, { flex: 1, marginRight: 6 }]}
          placeholder="উপজেলা"
          value={upazila}
          onChangeText={setUpazila}
        />
        <TextInput
          style={[styles.input, { flex: 1 }]}
          placeholder="জেলা"
          value={district}
          onChangeText={setDistrict}
        />
      </View>

      <Text style={styles.label}>ব্যক্তির ছবি</Text>
      <View style={styles.rowGap}>
        <TouchableOpacity style={styles.photoBtn} onPress={() => pickImage(false)}>
          <Text style={styles.photoBtnText}>গ্যালারি থেকে ছবি</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.photoBtn, styles.cameraBtn]} onPress={() => pickImage(true)}>
          <Text style={styles.photoBtnText}>ক্যামেরায় ছবি</Text>
        </TouchableOpacity>
      </View>

      {extractingVector ? (
        <Text style={styles.checkingText}>AI ফেস ভেক্টর তৈরি হচ্ছে...</Text>
      ) : null}

      {photoUri ? <Image source={{ uri: photoUri }} style={styles.previewImage} /> : null}

      <TouchableOpacity
        style={[
          styles.submitBtn,
          (submitting || checkingNid || extractingVector || Boolean(nidDuplicateError)) && styles.submitBtnDisabled,
        ]}
        onPress={handleSubmit}
        disabled={Boolean(submitting || checkingNid || extractingVector || nidDuplicateError)}
      >
        {submitting ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <Text style={styles.submitBtnText}>সার্ভারে সংরক্ষণ করুন</Text>
        )}
      </TouchableOpacity>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f8f9fa' },
  content: { padding: 18, paddingBottom: 40 },
  headerRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 14 },
  backBtn: { paddingVertical: 6, paddingHorizontal: 10, backgroundColor: '#e9ecef', borderRadius: 6, marginRight: 10 },
  backBtnText: { color: '#1A365D', fontWeight: 'bold', fontSize: 13 },
  headerTitle: { fontSize: 18, fontWeight: 'bold', color: '#1A365D' },
  label: { fontSize: 13, fontWeight: 'bold', color: '#333', marginTop: 10, marginBottom: 5 },
  input: {
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#ced4da',
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: Platform.OS === 'ios' ? 10 : 8,
    fontSize: 14,
    color: '#212529',
  },
  inputError: { borderColor: '#dc3545', backgroundColor: '#fff5f5' },
  checkingText: { fontSize: 12, color: '#0d6efd', marginTop: 4 },
  errorBanner: {
    marginTop: 6,
    backgroundColor: '#fdecea',
    borderWidth: 1,
    borderColor: '#dc3545',
    borderRadius: 6,
    padding: 8,
  },
  errorBannerText: { color: '#b02a37', fontSize: 12, fontWeight: 'bold' },
  rowGap: { flexDirection: 'row', alignItems: 'center', marginTop: 4 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', marginBottom: 4 },
  chip: {
    paddingVertical: 5,
    paddingHorizontal: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#1A365D',
    backgroundColor: '#fff',
    marginRight: 6,
    marginBottom: 6,
  },
  chipActive: { backgroundColor: '#1A365D' },
  chipText: { fontSize: 12, color: '#1A365D' },
  chipTextActive: { color: '#fff', fontWeight: 'bold' },
  photoBtn: { flex: 1, backgroundColor: '#17a2b8', paddingVertical: 9, borderRadius: 6, alignItems: 'center', marginRight: 6 },
  cameraBtn: { backgroundColor: '#1A365D', marginRight: 0 },
  photoBtnText: { color: '#fff', fontWeight: 'bold', fontSize: 13 },
  previewImage: { width: 96, height: 112, borderRadius: 6, marginTop: 10, borderWidth: 1, borderColor: '#ccc' },
  submitBtn: {
    marginTop: 20,
    backgroundColor: '#198754',
    paddingVertical: 13,
    borderRadius: 8,
    alignItems: 'center',
  },
  submitBtnDisabled: { backgroundColor: '#94a3b8' },
  submitBtnText: { color: '#fff', fontSize: 15, fontWeight: 'bold' },
});
