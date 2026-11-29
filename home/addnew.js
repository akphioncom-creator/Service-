import React, { useState, useRef, useEffect } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  Alert,
  Image,
  ScrollView,
  Keyboard,
  Platform,
  Modal,
  ActivityIndicator,
  Animated,
  Easing,
  useWindowDimensions,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { CameraView, useCameraPermissions } from 'expo-camera';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { captureRef } from 'react-native-view-shot';
// সার্ভারে নিবন্ধনের তথ্য ও ভেক্টর পাঠানোর ফাইল
import { sendRegistrationToServer, checkNidOnServer, saveFaceVectorOnServer } from './serverApi';
// অন-ডিভাইস AI ফেস ভেক্টর বের করার মডিউল
import { extractFaceVectorFromImage } from './faceVector';

const STORAGE_KEY = 'smart_cards_data';
const CREATED_CARDS_STORAGE_KEY = 'smart_app_created_cards';
const CROP_DP = 480;

function RotateIcon({ size = 30, color = '#fff' }) {
  const w = Math.max(2, Math.round(size * 0.11));
  const hs = Math.round(size * 0.4);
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

const OCCUPATION_OPTIONS = ['কৃষক', 'শ্রমিক', 'ব্যবসায়ী', 'গৃহিণী', 'অন্যান্য'];
const GENDER_OPTIONS = ['পুরুষ', 'মহিলা', 'তৃতীয় লিঙ্গ'];
const MARITAL_OPTIONS = ['বিবাহিত', 'অবিবাহিত', 'বিধবা', 'বিপত্নিক'];
const SOCIAL_STATUS_OPTIONS = ['Extremely Poor', 'Poor', 'Middle Class', 'Disabled'];
const MARRIED = 'বিবাহিত';

const AREA_TYPE_UNION = 'ইউনিয়ন';
const AREA_TYPE_POURASHAVA = 'পৌরসভা';
const AREA_TYPE_OPTIONS = [AREA_TYPE_UNION, AREA_TYPE_POURASHAVA];
const AREA_NAMES = {
  [AREA_TYPE_UNION]: [
    'নাওগাঁও', 'পুটিজানা', 'কুশমাইল', 'বালিয়ান', 'দেওখোলা', 'ফুলবাড়ীয়া', 'বাক্তা',
    'রাঙ্গামাটিয়া', 'এনায়েতপুর', 'কালাদহ', 'রাধাকানাই', 'আছিমপাটুলী', 'ভবানীপুর',
  ],
  [AREA_TYPE_POURASHAVA]: ['ফুলবাড়ীয়া পৌরসভা'],
};
const WARD_OPTIONS = ['১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];

const UPAZILA_OPTIONS = ['ফুলবাড়িয়া'];
const DISTRICT_OPTIONS = ['ময়মনসিংহ', 'সিলেট'];

const toEnglishDigits = (text) =>
  String(text || '').replace(/[০-৯]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x09e6 + 48));

const isValidDob = (value) => {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  if (!match) return false;

  const day = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const year = parseInt(match[3], 10);

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;

  if (year < 1900 || year > currentYear) return false;
  if (month > 12 || day > 31) return false;
  if (month === 0) return true;
  if (year === currentYear && month > currentMonth) return false;
  if (day === 0) return true;

  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return false;
  }

  return date.getTime() <= now.getTime();
};

const toBengaliDigits = (value) =>
  String(value).replace(/[0-9]/g, (d) => '০১২৩৪৫৬৭৮৯'[d]);

const calculateAge = (value) => {
  if (!isValidDob(value)) return null;

  const [dayStr, monthStr, yearStr] = value.split('/');
  const birthDay = parseInt(dayStr, 10);
  const birthMonth = parseInt(monthStr, 10);
  const birthYear = parseInt(yearStr, 10);

  const today = new Date();
  const todayYear = today.getFullYear();
  const todayMonth = today.getMonth() + 1;
  const todayDay = today.getDate();

  let years = todayYear - birthYear;

  if (birthMonth === 0) {
    return {
      years,
      months: null,
      days: null,
      text: `${toBengaliDigits(years)} বছর`,
    };
  }

  let months = todayMonth - birthMonth;

  if (birthDay === 0) {
    if (months < 0) {
      years -= 1;
      months += 12;
    }
    return {
      years,
      months,
      days: null,
      text: `${toBengaliDigits(years)} বছর ${toBengaliDigits(months)} মাস`,
    };
  }

  let days = todayDay - birthDay;
  if (days < 0) {
    months -= 1;
    days += new Date(todayYear, today.getMonth(), 0).getDate();
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }

  return {
    years,
    months,
    days,
    text: `${toBengaliDigits(years)} বছর ${toBengaliDigits(months)} মাস ${toBengaliDigits(days)} দিন`,
  };
};

function DropdownField({ label, value, placeholder, options, onSelect, onOpen }) {
  const [open, setOpen] = useState(false);

  const toggle = () => {
    Keyboard.dismiss();
    const next = !open;
    setOpen(next);
    if (next && onOpen) onOpen();
  };

  return (
    <View>
      <Text style={styles.label}>{label}</Text>

      <TouchableOpacity
        style={[styles.input, styles.dropdownBox]}
        onPress={toggle}
        activeOpacity={0.7}
      >
        <Text style={value ? styles.dropdownValue : styles.dropdownPlaceholder}>
          {value || placeholder}
        </Text>
        <Text style={styles.dropdownArrow}>{open ? '▲' : '▼'}</Text>
      </TouchableOpacity>

      {open && (
        <View style={styles.optionsBox}>
          {options.map((option) => {
            const selected = option === value;
            return (
              <TouchableOpacity
                key={option}
                style={[styles.optionItem, selected && styles.optionItemSelected]}
                onPress={() => {
                  onSelect(option);
                  setOpen(false);
                }}
              >
                <Text style={[styles.optionText, selected && styles.optionTextSelected]}>
                  {option}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      )}
    </View>
  );
}

export default function AddNewScreen({ onNext, onBack }) {
  const [image, setImage] = useState(null);
  // অন-ডিভাইস AI ভেক্টর এবং তার অবস্থা: 'idle' | 'extracting' | 'ready' | 'warning'
  const [faceVector, setFaceVector] = useState(null);
  const [vectorStatus, setVectorStatus] = useState('idle');
  const [vectorMessage, setVectorMessage] = useState('');
  const vectorJobRef = useRef(0);

  const [cameraVisible, setCameraVisible] = useState(false);
  const [cameraFacing, setCameraFacing] = useState('back');
  const [isCapturing, setIsCapturing] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [nidStatus, setNidStatus] = useState('idle');
  const [spouseStatus, setSpouseStatus] = useState('idle');
  const cameraRef = useRef(null);
  const { width: winWidth, height: winHeight } = useWindowDimensions();
  const frameSize = Math.min(winWidth * 0.88, winHeight * 0.5);
  const [cropJob, setCropJob] = useState(null);
  const cropRef = useRef(null);
  const cropDoneRef = useRef(false);
  const spinValue = useRef(new Animated.Value(0)).current;
  const spinCountRef = useRef(0);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const [name, setName] = useState('');
  const [fatherName, setFatherName] = useState('');
  const [motherName, setMotherName] = useState('');
  const [nid, setNid] = useState('');
  const [phone, setPhone] = useState('');
  const [dobDay, setDobDay] = useState('');
  const [dobMonth, setDobMonth] = useState('');
  const [dobYear, setDobYear] = useState('');
  const [gender, setGender] = useState('');
  const [maritalStatus, setMaritalStatus] = useState('');
  const [spouseNid, setSpouseNid] = useState('');
  const [occupation, setOccupation] = useState('');
  const [socialStatus, setSocialStatus] = useState('');
  const [areaType, setAreaType] = useState('');
  const [areaName, setAreaName] = useState('');
  const [ward, setWard] = useState('');
  const [upazila, setUpazila] = useState('');
  const [district, setDistrict] = useState('');

  const dayPart = dobDay.length === 1 ? '0' + dobDay : dobDay;
  const monthPart = dobMonth.length === 1 ? '0' + dobMonth : dobMonth;
  const dob =
    dayPart.length === 2 && monthPart.length === 2 && dobYear.length === 4
      ? `${dayPart}/${monthPart}/${dobYear}`
      : '';

  // ছবি এডিট বা ক্রপ হওয়ার সাথে সাথেই অন-ডিভাইস AI দিয়ে মুখের বায়োমেট্রিক ভেক্টর বের করা
  const processEditedPhoto = async (editedUri) => {
    const jobId = ++vectorJobRef.current;
    console.log(`[AddNew] ছবি প্রস্তুত হয়েছে, ভেক্টর ইঞ্জিন শুরু হচ্ছে (jobId=${jobId}): ${editedUri}`);
    setImage(editedUri);
    setFaceVector(null);
    setVectorStatus('extracting');
    setVectorMessage('AI দিয়ে মুখ শনাক্ত ও ভেক্টর তৈরি হচ্ছে...');

    const res = await extractFaceVectorFromImage(editedUri, (progressText) => {
      if (jobId === vectorJobRef.current && progressText) {
        setVectorMessage(progressText);
      }
    });
    if (jobId !== vectorJobRef.current) return null;

    if (res.ok && res.vector) {
      const sec = res.durationMs ? ` (${(res.durationMs / 1000).toFixed(2)}s)` : '';
      setFaceVector(res.vector);
      setVectorStatus('ready');
      setVectorMessage(`AI মুখের ভেক্টর প্রস্তুত${sec} ✓`);
      return res.vector;
    }

    setFaceVector(null);
    setVectorStatus('warning');
    setVectorMessage(res.message || 'ছবিতে মুখ শনাক্ত করা যায়নি।');
    return null;
  };

  useEffect(() => {
    const value = toEnglishDigits(nid).trim();
    if (!value || !/^\d+$/.test(value)) {
      setNidStatus('idle');
      return undefined;
    }

    setNidStatus('checking');
    let cancelled = false;
    const timer = setTimeout(async () => {
      const result = await checkNidOnServer(value);
      if (cancelled) return;
      setNidStatus(result.ok ? (result.exists ? 'exists' : 'available') : 'error');
    }, 600);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [nid]);

  useEffect(() => {
    if (maritalStatus !== MARRIED) {
      setSpouseStatus('idle');
      return undefined;
    }

    const value = toEnglishDigits(spouseNid).trim();
    if (!value || !/^\d+$/.test(value)) {
      setSpouseStatus('idle');
      return undefined;
    }
    if (value === toEnglishDigits(nid).trim()) {
      setSpouseStatus('same');
      return undefined;
    }

    setSpouseStatus('checking');
    let cancelled = false;
    const timer = setTimeout(async () => {
      const result = await checkNidOnServer(value);
      if (cancelled) return;
      setSpouseStatus(result.ok ? (result.exists ? 'exists' : 'available') : 'error');
    }, 600);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [spouseNid, nid, maritalStatus]);

  const spouseBlocked = maritalStatus === MARRIED && (spouseStatus === 'exists' || spouseStatus === 'same');
  const nextBlocked = isSubmitting || vectorStatus === 'extracting' || nidStatus === 'exists' || spouseBlocked;

  const ageInfo = calculateAge(dob);

  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const scrollRef = useRef(null);

  const dayRef = useRef(null);
  const monthRef = useRef(null);
  const yearRef = useRef(null);

  const cleanDigits = (text, max) => toEnglishDigits(text).replace(/\D/g, '').slice(0, max);

  const handleDayChange = (text) => {
    const value = cleanDigits(text, 2);

    if (value.length === 1 && parseInt(value, 10) > 3) {
      setDobDay('0' + value);
      if (monthRef.current) monthRef.current.focus();
      return;
    }

    if (value.length === 2 && parseInt(value, 10) > 31) return;

    setDobDay(value);
    if (value.length === 2 && monthRef.current) monthRef.current.focus();
  };

  const handleMonthChange = (text) => {
    const value = cleanDigits(text, 2);

    if (value.length === 1 && parseInt(value, 10) > 1) {
      setDobMonth('0' + value);
      if (yearRef.current) yearRef.current.focus();
      return;
    }

    if (value.length === 2 && parseInt(value, 10) > 12) return;

    setDobMonth(value);
    if (value.length === 2 && yearRef.current) yearRef.current.focus();
  };

  const handleYearChange = (text) => {
    setDobYear(cleanDigits(text, 4));
  };

  const padOnBlur = (value, setter) => {
    if (value.length === 1) setter('0' + value);
    handleFieldBlur();
  };

  const handleBackspaceToPrev = (value, prevRef) => ({ nativeEvent }) => {
    if (nativeEvent.key === 'Backspace' && value === '' && prevRef.current) {
      prevRef.current.focus();
    }
  };

  const fieldYRef = useRef({});
  const focusedFieldRef = useRef(null);

  const onFieldLayout = (key) => (e) => {
    fieldYRef.current[key] = e.nativeEvent.layout.y;
  };

  const scrollToField = (key) => {
    setTimeout(() => {
      const y = fieldYRef.current[key];
      if (scrollRef.current && y !== undefined) {
        scrollRef.current.scrollTo({ y: Math.max(0, y - 100), animated: true });
      }
    }, 250);
  };

  const handleFieldFocus = (key) => {
    focusedFieldRef.current = key;
    scrollToField(key);
  };

  const handleFieldBlur = () => {
    focusedFieldRef.current = null;
  };

  const scrollYRef = useRef(0);
  const viewHeightRef = useRef(0);

  const OPTION_ITEM_HEIGHT = 48;
  const DROPDOWN_HEAD_HEIGHT = 76;

  const ensureOptionsVisible = (key, optionCount) => {
    setTimeout(() => {
      const y = fieldYRef.current[key];
      const viewH = viewHeightRef.current;
      if (!scrollRef.current || y === undefined || !viewH) return;

      const needBottom = y + DROPDOWN_HEAD_HEIGHT + optionCount * OPTION_ITEM_HEIGHT + 16;
      const visibleBottom = scrollYRef.current + viewH;
      if (needBottom <= visibleBottom) return;

      let target = Math.min(needBottom - viewH, y - 20);
      target = Math.max(0, target);
      if (target > scrollYRef.current) {
        scrollRef.current.scrollTo({ y: target, animated: true });
      }
    }, 60);
  };

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const showSub = Keyboard.addListener(showEvent, (e) => {
      setKeyboardHeight(e.endCoordinates ? e.endCoordinates.height : 0);
      if (focusedFieldRef.current) {
        scrollToField(focusedFieldRef.current);
      }
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      setKeyboardHeight(0);
    });

    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const pickImageFromGallery = async () => {
    try {
      console.log('[AddNew] গ্যালারি খোলা হচ্ছে...');
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.9,
      });

      if (!result.canceled && result.assets && result.assets[0]) {
        console.log('[AddNew] গ্যালারি থেকে ছবি নেওয়া হয়েছে');
        await processEditedPhoto(result.assets[0].uri);
      }
    } catch (error) {
      console.error('Gallery error:', error);
      Alert.alert('ত্রুটি', 'গ্যালারি খুলতে সমস্যা হয়েছে।');
    }
  };

  const openCamera = async () => {
    Keyboard.dismiss();

    let granted = cameraPermission && cameraPermission.granted;
    if (!granted) {
      const response = await requestCameraPermission();
      granted = response && response.granted;
    }

    if (!granted) {
      Alert.alert('অনুমতি প্রয়োজন', 'ক্যামেরা ব্যবহারের অনুমতি পাওয়া যায়নি, তাই গ্যালারি থেকে ছবি বাছাই করুন।');
      pickImageFromGallery();
      return;
    }

    setCameraFacing('back');
    setCameraVisible(true);
  };

  const closeCamera = () => {
    setCameraVisible(false);
  };

  const getImageSize = (uri) =>
    new Promise((resolve, reject) => {
      Image.getSize(uri, (w, h) => resolve({ w, h }), reject);
    });

  const takePicture = async () => {
    if (!cameraRef.current || isCapturing) return;

    setIsCapturing(true);
    const t0 = Date.now();
    console.log('[AddNew] ক্যামেরা শাটার চাপানো হয়েছে...');
    try {
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.9 });
      console.log(`[AddNew] takePictureAsync সম্পন্ন (+${Date.now() - t0}ms)`);
      if (photo && photo.uri) {
        const size = await getImageSize(photo.uri);
        console.log(`[AddNew] ছবির মাপ: ${size.w}x${size.h}, অফস্ক্রিন ক্রপ শুরু হচ্ছে...`);
        cropDoneRef.current = false;
        setCropJob({ uri: photo.uri, w: size.w, h: size.h });
        return;
      }
      setIsCapturing(false);
    } catch (error) {
      console.error('Camera capture error:', error);
      Alert.alert('ত্রুটি', 'ছবি তুলতে সমস্যা হয়েছে।');
      setIsCapturing(false);
    }
  };

  const handleCropImageLoaded = () => {
    if (cropDoneRef.current || !cropJob) return;
    cropDoneRef.current = true;

    setTimeout(async () => {
      const t0 = Date.now();
      console.log('[AddNew] captureRef দিয়ে স্কয়ার ক্রপ শুরু হচ্ছে...');
      try {
        const croppedUri = await captureRef(cropRef, { format: 'jpg', quality: 0.9 });
        console.log(`[AddNew] captureRef ক্রপ সম্পন্ন (+${Date.now() - t0}ms)`);
        setCameraVisible(false);
        await processEditedPhoto(croppedUri);
      } catch (error) {
        console.error('Crop error:', error);
        Alert.alert('ত্রুটি', 'ছবি কেটে সংরক্ষণ করতে সমস্যা হয়েছে, আবার চেষ্টা করুন।');
      } finally {
        setCropJob(null);
        setIsCapturing(false);
      }
    }, 120);
  };

  const openGalleryFromCamera = () => {
    setCameraVisible(false);
    setTimeout(() => {
      pickImageFromGallery();
    }, 400);
  };

  const toggleCameraFacing = () => {
    setCameraFacing((prev) => (prev === 'back' ? 'front' : 'back'));
    spinCountRef.current += 1;
    Animated.timing(spinValue, {
      toValue: spinCountRef.current,
      duration: 400,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  };

  const spin = spinValue.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '180deg'] });

  const handleAreaTypeSelect = (option) => {
    if (option !== areaType) {
      setAreaName('');
      setWard('');
    }
    setAreaType(option);
  };

  const handleAreaNameSelect = (option) => {
    if (option !== areaName) setWard('');
    setAreaName(option);
  };

  const handleMaritalSelect = (option) => {
    setMaritalStatus(option);
    if (option !== MARRIED) {
      setSpouseNid('');
    }
  };

  // ভেক্টরটি সার্ভারে সেভ হওয়া শতভাগ নিশ্চিত করা (সর্বোচ্চ ২ বার চেষ্টা)
  const uploadVectorToServerGuaranteed = async (uniqueCode, vector) => {
    if (!uniqueCode || !Array.isArray(vector) || vector.length === 0) {
      return { ok: false, message: 'ভেক্টর বা কার্ড কোড পাওয়া যায়নি।' };
    }

    let lastResult = { ok: false, message: 'সার্ভারে ভেক্টর পাঠানো যায়নি।' };
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        console.log(`[AddNew] সার্ভারে AI ভেক্টর পাঠানো হচ্ছে (চেষ্টা ${attempt}, code=${uniqueCode})...`);
        const res = await saveFaceVectorOnServer(uniqueCode, vector);
        if (res && res.ok) {
          console.log(`[AddNew] সার্ভারে AI ভেক্টর সফলভাবে সংরক্ষিত হয়েছে (code=${uniqueCode})`);
          return { ok: true };
        }
        lastResult = res || lastResult;
      } catch (err) {
        lastResult = { ok: false, message: err.message || 'ভেক্টর আপলোড ত্রুটি' };
      }
    }
    return lastResult;
  };

  const handleNext = async () => {
    if (isSubmitting || vectorStatus === 'extracting') return;

    if (nidStatus === 'exists') {
      Alert.alert('আগেই নিবন্ধিত', 'এই এনআইডি নম্বর সার্ভারে আগেই আছে, তাই এই নম্বরে নতুন নিবন্ধন করা যাবে না।');
      return;
    }

    if (maritalStatus === MARRIED && spouseStatus === 'exists') {
      Alert.alert('নিবন্ধন করা যাবে না', 'স্বামী/স্ত্রীর এনআইডি নম্বর দিয়ে সার্ভারে আগেই কার্ড আছে, তাই এই নিবন্ধন করা যাবে না।');
      return;
    }
    if (maritalStatus === MARRIED && spouseStatus === 'same') {
      Alert.alert('সতর্কতা', 'নিজের এনআইডি ও স্বামী/স্ত্রীর এনআইডি এক হতে পারে না।');
      return;
    }
    if (
      !name.trim() || !fatherName.trim() || !motherName.trim() || !nid.trim() || !phone.trim() ||
      !dob.trim() || !gender || !maritalStatus || !occupation || !socialStatus ||
      !areaType || !areaName || !ward || !upazila.trim() || !district.trim()
    ) {
      Alert.alert('সতর্কতা', 'দয়া করে সবগুলো ঘর সঠিকভাবে পূরণ করুন!');
      return;
    }

    if (!isValidDob(dob.trim())) {
      Alert.alert('সতর্কতা', 'জন্ম তারিখ সঠিক নয়! দিন, মাস ও বছর সঠিকভাবে লিখুন (যেমন: 25 / 12 / 1990)। দিন বা মাস জানা না থাকলে ০০ লিখুন।');
      return;
    }

    if (maritalStatus === MARRIED && !spouseNid.trim()) {
      Alert.alert('সতর্কতা', 'বিবাহিত হলে স্বামী/স্ত্রীর এনআইডি কার্ড নম্বর দেওয়া বাধ্যতামূলক!');
      return;
    }

    // ছবি দেওয়া থাকলে অবশ্যই AI দিয়ে মুখ শনাক্ত ও ভেক্টর তৈরি হতে হবে
    if (image && (!Array.isArray(faceVector) || faceVector.length === 0)) {
      Alert.alert('স্পষ্ট মুখ প্রয়োজন', vectorMessage || 'ছবিতে স্পষ্ট মুখ শনাক্ত করা যায়নি। দয়া করে মুখ সোজা রেখে আবার ছবি তুলুন।');
      return;
    }

    setIsSubmitting(true);
    try {
      const fresh = await checkNidOnServer(toEnglishDigits(nid).trim());
      if (fresh.ok && fresh.exists) {
        setNidStatus('exists');
        Alert.alert('আগেই নিবন্ধিত', 'এই এনআইডি নম্বর সার্ভারে আগেই আছে, তাই এই নম্বরে নতুন নিবন্ধন করা যাবে না।');
        return;
      }

      if (maritalStatus === MARRIED && spouseNid.trim()) {
        const freshSpouse = await checkNidOnServer(toEnglishDigits(spouseNid).trim());
        if (freshSpouse.ok && freshSpouse.exists) {
          setSpouseStatus('exists');
          Alert.alert('নিবন্ধন করা যাবে না', 'স্বামী/স্ত্রীর এনআইডি নম্বর দিয়ে সার্ভারে আগেই কার্ড আছে, তাই এই নিবন্ধন করা যাবে না।');
          return;
        }
      }

      const existingData = await AsyncStorage.getItem(STORAGE_KEY);
      let list = existingData ? JSON.parse(existingData) : [];
      if (!Array.isArray(list)) list = [];

      if (list.length >= 2000) {
        Alert.alert('লিমিট পূর্ণ', 'সর্বোচ্চ ২০০০টি ডেটার সীমা পূর্ণ হয়ে গেছে!');
        return;
      }

      const newItem = {
        id: Date.now().toString(),
        image,
        faceVector: faceVector || null,
        name: name.trim(),
        fatherName: fatherName.trim(),
        motherName: motherName.trim(),
        nid: toEnglishDigits(nid).trim(),
        phone: toEnglishDigits(phone).trim(),
        dob: dob.trim(),
        age: ageInfo ? ageInfo.years : null,
        ageText: ageInfo ? ageInfo.text : '',
        gender,
        maritalStatus,
        spouseNid: maritalStatus === MARRIED ? toEnglishDigits(spouseNid).trim() : '',
        occupation,
        socialStatus,
        areaType,
        areaName,
        ward,
        village: areaName,
        upazila: upazila.trim(),
        district: district.trim(),
        createdAt: new Date().toISOString(),
      };

      const result = await sendRegistrationToServer(newItem);

      if (!result.ok) {
        if (result.status === 409) {
          Alert.alert('নিবন্ধন করা যাবে না', result.message);
        } else {
          Alert.alert('সার্ভারে সংরক্ষণ হয়নি', result.message);
        }
        return;
      }

      newItem.uniqueCode = result.card.uniqueCode;
      newItem.createdAt = result.card.createdAt;
      newItem.hasFace = Boolean(result.card.hasFace);

      // ভেক্টর থাকলে সরাসরি সার্ভারে পাঠিয়ে সংরক্ষণ নিশ্চিত করা (শুধু লোকাল স্টোরেজে সীমাবদ্ধ না রেখে)
      if (Array.isArray(faceVector) && faceVector.length > 0 && newItem.uniqueCode) {
        const vecUpload = await uploadVectorToServerGuaranteed(newItem.uniqueCode, faceVector);
        if (vecUpload.ok) {
          newItem.hasFace = true;
        } else {
          Alert.alert(
            'ভেক্টর সার্ভারে সেভ হয়নি',
            `কার্ডটি সার্ভারে তৈরি হয়েছে (কোড: ${newItem.uniqueCode}), কিন্তু AI মুখের ভেক্টর সার্ভারে সংরক্ষণ করা যায়নি: ${vecUpload.message || 'নেটওয়ার্ক ত্রুটি'}। ইন্টারনেট ঠিক রেখে All Person List রিফ্রেশ করলে স্বয়ংক্রিয়ভাবে আপলোড হয়ে যাবে।`
          );
        }
      }

      // লোকাল স্টোরেজ ও অ্যাপ-তৈরি কার্ড তালিকায় ব্যাকআপ রাখা
      list.unshift(newItem);
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(list));

      try {
        const createdRaw = await AsyncStorage.getItem(CREATED_CARDS_STORAGE_KEY);
        const createdList = createdRaw ? JSON.parse(createdRaw) : [];
        const safeCreated = Array.isArray(createdList) ? createdList : [];
        safeCreated.unshift({ ...newItem, createdLocally: true });
        await AsyncStorage.setItem(CREATED_CARDS_STORAGE_KEY, JSON.stringify(safeCreated.slice(0, 2000)));
      } catch (_) {}

      if (onNext) {
        onNext(newItem);
      }
    } catch (error) {
      Alert.alert('ত্রুটি', 'ডেটা সংরক্ষণ করতে সমস্যা হয়েছে।');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <ScrollView
      ref={scrollRef}
      contentContainerStyle={[styles.container, { paddingBottom: 15 + keyboardHeight }]}
      keyboardShouldPersistTaps="handled"
      onScroll={(e) => {
        scrollYRef.current = e.nativeEvent.contentOffset.y;
      }}
      scrollEventThrottle={16}
      onLayout={(e) => {
        viewHeightRef.current = e.nativeEvent.layout.height;
      }}
    >
      <Text style={styles.mainTitle}>Smart Card Register</Text>

      {/* ফটো আপলোড ও এডিট অপশন */}
      <View style={styles.imageContainer}>
        <TouchableOpacity style={styles.imagePickerBtn} onPress={openCamera}>
          {image ? (
            <Image source={{ uri: image }} style={styles.previewImage} />
          ) : (
            <View style={{ alignItems: 'center' }}>
              <Image source={{ uri: 'ic_camera' }} style={styles.imagePickerIcon} resizeMode="contain" />
              <Text style={styles.imagePickerText}>ছবি তুলুন</Text>
            </View>
          )}
        </TouchableOpacity>

        {vectorStatus !== 'idle' && (
          <View style={styles.vectorStatusRow}>
            {vectorStatus === 'extracting' && (
              <ActivityIndicator size="small" color="#1A365D" style={{ marginRight: 6 }} />
            )}
            <Text
              style={[
                styles.vectorStatusText,
                vectorStatus === 'ready' && styles.vectorReady,
                vectorStatus === 'warning' && styles.vectorWarning,
              ]}
            >
              {vectorMessage}
            </Text>
          </View>
        )}
      </View>

      {/* ইনপুট ফিল্ডসমূহ */}
      <View style={styles.inputGroup} onLayout={onFieldLayout('name')}>
        <Text style={styles.label}>Name (নাম):</Text>
        <TextInput
          style={styles.input}
          placeholder="ব্যক্তির নাম লিখুন..."
          placeholderTextColor="#999"
          value={name}
          onChangeText={setName}
          onFocus={() => handleFieldFocus('name')}
          onBlur={handleFieldBlur}
        />
      </View>

      <View style={styles.inputGroup} onLayout={onFieldLayout('fatherName')}>
        <Text style={styles.label}>Father's Name (পিতার নাম):</Text>
        <TextInput
          style={styles.input}
          placeholder="পিতার নাম লিখুন..."
          placeholderTextColor="#999"
          value={fatherName}
          onChangeText={setFatherName}
          onFocus={() => handleFieldFocus('fatherName')}
          onBlur={handleFieldBlur}
        />
      </View>

      <View style={styles.inputGroup} onLayout={onFieldLayout('motherName')}>
        <Text style={styles.label}>Mother's Name (মাতার নাম):</Text>
        <TextInput
          style={styles.input}
          placeholder="মাতার নাম লিখুন..."
          placeholderTextColor="#999"
          value={motherName}
          onChangeText={setMotherName}
          onFocus={() => handleFieldFocus('motherName')}
          onBlur={handleFieldBlur}
        />
      </View>

      <View style={styles.inputGroup} onLayout={onFieldLayout('nid')}>
        <Text style={styles.label}>NID Card No. (এনআইডি নম্বর):</Text>
        <TextInput
          style={[styles.input, nidStatus === 'exists' && styles.inputError]}
          placeholder="এনআইডি কার্ড নম্বর লিখুন..."
          placeholderTextColor="#999"
          value={nid}
          onChangeText={setNid}
          keyboardType="numeric"
          onFocus={() => handleFieldFocus('nid')}
          onBlur={handleFieldBlur}
        />
        {nidStatus === 'checking' && (
          <Text style={[styles.nidStatusText, styles.nidChecking]}>সার্ভারে যাচাই হচ্ছে...</Text>
        )}
        {nidStatus === 'exists' && (
          <Text style={[styles.nidStatusText, styles.nidExists]}>
            এই এনআইডি সার্ভারে আগেই নিবন্ধিত আছে, নতুন নিবন্ধন করা যাবে না।
          </Text>
        )}
        {nidStatus === 'available' && (
          <Text style={[styles.nidStatusText, styles.nidAvailable]}>এই এনআইডি নতুন, নিবন্ধন করা যাবে।</Text>
        )}
        {nidStatus === 'error' && (
          <Text style={[styles.nidStatusText, styles.nidChecking]}>
            এনআইডি যাচাই করা যায়নি (ইন্টারনেট/সার্ভার দেখুন)। জমা দেওয়ার সময় আবার যাচাই হবে।
          </Text>
        )}
      </View>

      <View style={styles.inputGroup} onLayout={onFieldLayout('phone')}>
        <Text style={styles.label}>Phone Number (ফোন নম্বর):</Text>
        <TextInput
          style={styles.input}
          placeholder="ফোন নম্বর লিখুন..."
          placeholderTextColor="#999"
          value={phone}
          onChangeText={setPhone}
          keyboardType="phone-pad"
          onFocus={() => handleFieldFocus('phone')}
          onBlur={handleFieldBlur}
        />
      </View>

      <View style={styles.inputGroup} onLayout={onFieldLayout('dob')}>
        <Text style={styles.label}>Date of Birth (জন্ম তারিখ):</Text>
        <View style={styles.dobRow}>
          <TextInput
            ref={dayRef}
            style={[styles.input, styles.dobBox]}
            placeholder="দিন"
            placeholderTextColor="#999"
            value={dobDay}
            onChangeText={handleDayChange}
            keyboardType="numeric"
            maxLength={2}
            onFocus={() => handleFieldFocus('dob')}
            onBlur={() => padOnBlur(dobDay, setDobDay)}
          />
          <TextInput
            ref={monthRef}
            style={[styles.input, styles.dobBox]}
            placeholder="মাস"
            placeholderTextColor="#999"
            value={dobMonth}
            onChangeText={handleMonthChange}
            keyboardType="numeric"
            maxLength={2}
            onKeyPress={handleBackspaceToPrev(dobMonth, dayRef)}
            onFocus={() => handleFieldFocus('dob')}
            onBlur={() => padOnBlur(dobMonth, setDobMonth)}
          />
          <TextInput
            ref={yearRef}
            style={[styles.input, styles.dobBox, styles.dobYearBox]}
            placeholder="বছর"
            placeholderTextColor="#999"
            value={dobYear}
            onChangeText={handleYearChange}
            keyboardType="numeric"
            maxLength={4}
            onKeyPress={handleBackspaceToPrev(dobYear, monthRef)}
            onFocus={() => handleFieldFocus('dob')}
            onBlur={handleFieldBlur}
          />
        </View>
        <Text style={styles.hintText}>দিন সর্বোচ্চ ৩১, মাস সর্বোচ্চ ১২ এবং বছর ৪ সংখ্যার হবে। দিন বা মাস জানা না থাকলে ০০ লিখুন</Text>
      </View>

      <View style={styles.inputGroup}>
        <Text style={styles.label}>Age (বয়স):</Text>
        <View style={[styles.input, styles.readOnlyBox]}>
          <Text style={ageInfo ? styles.readOnlyValue : styles.readOnlyPlaceholder}>
            {ageInfo ? ageInfo.text : 'জন্ম তারিখ দিলে বয়স নিজে থেকে বসবে'}
          </Text>
        </View>
      </View>

      <View style={styles.inputGroup} onLayout={onFieldLayout('gender')}>
        <DropdownField
          label="Gender (লিঙ্গ):"
          value={gender}
          placeholder="লিঙ্গ নির্বাচন করুন"
          options={GENDER_OPTIONS}
          onSelect={setGender}
          onOpen={() => ensureOptionsVisible('gender', GENDER_OPTIONS.length)}
        />
      </View>

      <View style={styles.inputGroup} onLayout={onFieldLayout('maritalStatus')}>
        <DropdownField
          label="Marital Status (বৈবাহিক অবস্থা):"
          value={maritalStatus}
          placeholder="বৈবাহিক অবস্থা নির্বাচন করুন"
          options={MARITAL_OPTIONS}
          onSelect={handleMaritalSelect}
          onOpen={() => ensureOptionsVisible('maritalStatus', MARITAL_OPTIONS.length)}
        />
      </View>

      {maritalStatus === MARRIED && (
        <View style={styles.inputGroup} onLayout={onFieldLayout('spouseNid')}>
          <Text style={styles.label}>Spouse NID Card No. (স্বামী/স্ত্রীর এনআইডি নম্বর): *</Text>
          <TextInput
            style={[styles.input, (spouseStatus === 'exists' || spouseStatus === 'same') && styles.inputError]}
            placeholder="স্বামী/স্ত্রীর এনআইডি কার্ড নম্বর লিখুন..."
            placeholderTextColor="#999"
            value={spouseNid}
            onChangeText={setSpouseNid}
            keyboardType="numeric"
            onFocus={() => handleFieldFocus('spouseNid')}
            onBlur={handleFieldBlur}
          />
          {spouseStatus === 'checking' && (
            <Text style={[styles.nidStatusText, styles.nidChecking]}>সার্ভারে যাচাই হচ্ছে...</Text>
          )}
          {spouseStatus === 'exists' && (
            <Text style={[styles.nidStatusText, styles.nidExists]}>
              এই নম্বর দিয়ে সার্ভারে আগেই কার্ড আছে, তাই নিবন্ধন করা যাবে না।
            </Text>
          )}
          {spouseStatus === 'same' && (
            <Text style={[styles.nidStatusText, styles.nidExists]}>
              নিজের এনআইডি ও স্বামী/স্ত্রীর এনআইডি এক হতে পারে না।
            </Text>
          )}
          {spouseStatus === 'available' && (
            <Text style={[styles.nidStatusText, styles.nidAvailable]}>এই নম্বর সার্ভারে নেই, ঠিক আছে।</Text>
          )}
          {spouseStatus === 'error' && (
            <Text style={[styles.nidStatusText, styles.nidChecking]}>
              যাচাই করা যায়নি (ইন্টারনেট/সার্ভার দেখুন)। জমা দেওয়ার সময় আবার যাচাই হবে।
            </Text>
          )}
        </View>
      )}

      <View style={styles.inputGroup} onLayout={onFieldLayout('occupation')}>
        <DropdownField
          label="Occupation (পেশা):"
          value={occupation}
          placeholder="পেশা নির্বাচন করুন"
          options={OCCUPATION_OPTIONS}
          onSelect={setOccupation}
          onOpen={() => ensureOptionsVisible('occupation', OCCUPATION_OPTIONS.length)}
        />
      </View>

      <View style={styles.inputGroup} onLayout={onFieldLayout('socialStatus')}>
        <DropdownField
          label="Social Status (সামাজিক অবস্থান):"
          value={socialStatus}
          placeholder="সামাজিক অবস্থান নির্বাচন করুন"
          options={SOCIAL_STATUS_OPTIONS}
          onSelect={setSocialStatus}
          onOpen={() => ensureOptionsVisible('socialStatus', SOCIAL_STATUS_OPTIONS.length)}
        />
      </View>

      <View style={styles.inputGroup} onLayout={onFieldLayout('areaType')}>
        <DropdownField
          label="Type (ধরন):"
          value={areaType}
          placeholder="ইউনিয়ন / পৌরসভা নির্বাচন করুন"
          options={AREA_TYPE_OPTIONS}
          onSelect={handleAreaTypeSelect}
          onOpen={() => ensureOptionsVisible('areaType', AREA_TYPE_OPTIONS.length)}
        />
      </View>

      {areaType !== '' && (
        <View style={styles.inputGroup} onLayout={onFieldLayout('areaName')}>
          <DropdownField
            key={'name-' + areaType}
            label={areaType === AREA_TYPE_UNION ? 'Union (ইউনিয়নের নাম):' : 'Pourashava (পৌরসভার নাম):'}
            value={areaName}
            placeholder={areaType === AREA_TYPE_UNION ? 'ইউনিয়ন নির্বাচন করুন' : 'পৌরসভা নির্বাচন করুন'}
            options={AREA_NAMES[areaType] || []}
            onSelect={handleAreaNameSelect}
            onOpen={() => ensureOptionsVisible('areaName', (AREA_NAMES[areaType] || []).length)}
          />
        </View>
      )}

      {areaName !== '' && (
        <View style={styles.inputGroup} onLayout={onFieldLayout('ward')}>
          <DropdownField
            key={'ward-' + areaName}
            label="Ward No (ওয়ার্ড নং):"
            value={ward}
            placeholder="ওয়ার্ড নির্বাচন করুন"
            options={WARD_OPTIONS}
            onSelect={setWard}
            onOpen={() => ensureOptionsVisible('ward', WARD_OPTIONS.length)}
          />
        </View>
      )}

      <View style={styles.inputGroup} onLayout={onFieldLayout('upazila')}>
        <DropdownField
          label="Upazila (উপজেলা):"
          value={upazila}
          placeholder="উপজেলা নির্বাচন করুন"
          options={UPAZILA_OPTIONS}
          onSelect={setUpazila}
          onOpen={() => ensureOptionsVisible('upazila', UPAZILA_OPTIONS.length)}
        />
      </View>

      <View style={styles.inputGroup} onLayout={onFieldLayout('district')}>
        <DropdownField
          label="District (জেলা):"
          value={district}
          placeholder="জেলা নির্বাচন করুন"
          options={DISTRICT_OPTIONS}
          onSelect={setDistrict}
          onOpen={() => ensureOptionsVisible('district', DISTRICT_OPTIONS.length)}
        />
      </View>

      <TouchableOpacity
        style={[styles.btn, nextBlocked && { opacity: 0.5 }]}
        onPress={handleNext}
        disabled={nextBlocked}
      >
        {isSubmitting ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <Text style={styles.btnText}>নেক্সট (কার্ড দেখুন)</Text>
        )}
      </TouchableOpacity>

      <TouchableOpacity style={[styles.btn, styles.backBtn]} onPress={onBack}>
        <Text style={styles.btnText}>ফিরে যান</Text>
      </TouchableOpacity>

      {/* ক্যামেরা স্ক্রিন */}
      <Modal
        visible={cameraVisible}
        animationType="slide"
        onRequestClose={closeCamera}
      >
        <View style={styles.cameraScreen}>
          <View style={styles.cameraTopBar}>
            <TouchableOpacity style={styles.cameraCloseBtn} onPress={closeCamera}>
              <Text style={styles.cameraCloseText}>✕</Text>
            </TouchableOpacity>
            <Text style={styles.cameraTitle}>ছবি তুলুন</Text>
          </View>

          <View style={styles.cameraMiddle}>
            <View style={[styles.cameraFrame, { width: frameSize, height: frameSize }]}>
              {cameraVisible && (
                <CameraView
                  ref={cameraRef}
                  style={styles.cameraView}
                  facing={cameraFacing}
                />
              )}
              <View style={[styles.corner, styles.cornerTL]} pointerEvents="none" />
              <View style={[styles.corner, styles.cornerTR]} pointerEvents="none" />
              <View style={[styles.corner, styles.cornerBL]} pointerEvents="none" />
              <View style={[styles.corner, styles.cornerBR]} pointerEvents="none" />
            </View>
            <Text style={styles.cameraHint}>
              মুখ ফ্রেমের ভেতরে রাখুন। ফ্রেমের ভেতরের অংশটুকুই সেভ হবে।
            </Text>
          </View>

          <View style={styles.cameraBottomBar}>
            <TouchableOpacity style={styles.cameraSideBtn} onPress={openGalleryFromCamera}>
              <Image source={{ uri: 'add_photo' }} style={styles.cameraSideIconImg} resizeMode="contain" />
              <Text style={styles.cameraSideText}>গ্যালারি</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.shutterOuter}
              onPress={takePicture}
              disabled={isCapturing}
              activeOpacity={0.7}
            >
              {isCapturing ? (
                <ActivityIndicator size="large" color="#1A365D" />
              ) : (
                <View style={styles.shutterInner} />
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.cameraSideBtn}
              onPress={toggleCameraFacing}
              disabled={isCapturing}
            >
              <Animated.View style={{ transform: [{ rotate: spin }] }}>
                <RotateIcon size={30} color="#fff" />
              </Animated.View>
              <Text style={styles.cameraSideText}>ক্যামেরা</Text>
            </TouchableOpacity>
          </View>

          {cropJob ? (
            <View style={styles.cropOffscreen} pointerEvents="none">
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
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flexGrow: 1, padding: 15, backgroundColor: '#f8f9fa', paddingTop: 40 },
  mainTitle: { fontSize: 22, fontWeight: 'bold', marginBottom: 20, textAlign: 'center', color: '#1A365D' },
  imageContainer: { alignItems: 'center', marginBottom: 20 },
  imagePickerBtn: { width: 100, height: 100, borderRadius: 8, backgroundColor: '#e9ecef', borderWidth: 2, borderColor: '#007bff', justifyContent: 'center', alignItems: 'center', overflow: 'hidden' },
  previewImage: { width: '100%', height: '100%' },
  imagePickerText: { fontSize: 12, textAlign: 'center', color: '#007bff', fontWeight: 'bold' },
  vectorStatusRow: { flexDirection: 'row', alignItems: 'center', marginTop: 8, paddingHorizontal: 12 },
  vectorStatusText: { fontSize: 12, color: '#1A365D', textAlign: 'center' },
  vectorReady: { color: '#28a745', fontWeight: 'bold' },
  vectorWarning: { color: '#dc3545', fontWeight: 'bold' },

  cameraScreen: { flex: 1, backgroundColor: '#000' },
  cameraTopBar: { paddingTop: 40, paddingHorizontal: 20, paddingBottom: 10, flexDirection: 'row', alignItems: 'center' },
  cameraCloseBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.15)', justifyContent: 'center', alignItems: 'center' },
  cameraCloseText: { color: '#fff', fontSize: 20, fontWeight: 'bold' },
  cameraTitle: { flex: 1, textAlign: 'center', color: '#fff', fontSize: 16, fontWeight: 'bold', marginRight: 40 },
  cameraMiddle: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  cameraFrame: { backgroundColor: '#111', overflow: 'hidden', borderWidth: 1, borderColor: 'rgba(255,255,255,0.35)' },
  cameraView: { width: '100%', height: '100%' },
  corner: { position: 'absolute', width: 30, height: 30, borderColor: '#fff' },
  cornerTL: { top: 10, left: 10, borderTopWidth: 4, borderLeftWidth: 4 },
  cornerTR: { top: 10, right: 10, borderTopWidth: 4, borderRightWidth: 4 },
  cornerBL: { bottom: 10, left: 10, borderBottomWidth: 4, borderLeftWidth: 4 },
  cornerBR: { bottom: 10, right: 10, borderBottomWidth: 4, borderRightWidth: 4 },
  cameraHint: { color: '#fff', fontSize: 13, textAlign: 'center', marginTop: 14, paddingHorizontal: 30, opacity: 0.9 },
  cameraBottomBar: { paddingTop: 20, paddingBottom: 35, paddingHorizontal: 25, backgroundColor: '#000', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  cameraSideBtn: { width: 70, alignItems: 'center', justifyContent: 'center' },
  cameraSideIconImg: { width: 30, height: 30, tintColor: '#fff' },
  cameraSideText: { color: '#fff', fontSize: 12, marginTop: 4 },
  shutterOuter: { width: 76, height: 76, borderRadius: 38, backgroundColor: '#fff', borderWidth: 4, borderColor: '#ccc', justifyContent: 'center', alignItems: 'center' },
  shutterInner: { width: 58, height: 58, borderRadius: 29, backgroundColor: '#fff', borderWidth: 2, borderColor: '#1A365D' },
  cropOffscreen: { position: 'absolute', top: 0, left: -20000 },
  imagePickerIcon: { width: 28, height: 28, tintColor: '#007bff', marginBottom: 4 },
  inputGroup: { marginBottom: 12 },
  label: { fontSize: 14, fontWeight: 'bold', color: '#333', marginBottom: 5 },
  input: { height: 48, borderWidth: 1, borderColor: '#ced4da', borderRadius: 8, paddingHorizontal: 15, backgroundColor: '#fff', fontSize: 16, color: '#000' },

  inputError: { borderColor: '#dc3545', borderWidth: 2 },
  nidStatusText: { fontSize: 12, marginTop: 4 },
  nidChecking: { color: '#888' },
  nidExists: { color: '#dc3545', fontWeight: 'bold' },
  nidAvailable: { color: '#28a745' },

  dobRow: { flexDirection: 'row' },
  dobBox: { flex: 1, marginRight: 8, paddingHorizontal: 4, textAlign: 'center' },
  dobYearBox: { flex: 1.6, marginRight: 0 },
  hintText: { fontSize: 11, color: '#888', marginTop: 4 },

  dropdownBox: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  dropdownValue: { fontSize: 16, color: '#000', flex: 1 },
  dropdownPlaceholder: { fontSize: 16, color: '#999', flex: 1 },
  dropdownArrow: { fontSize: 12, color: '#1A365D', marginLeft: 8 },
  optionsBox: { marginTop: 4, borderWidth: 1, borderColor: '#ced4da', borderRadius: 8, backgroundColor: '#fff', overflow: 'hidden' },
  optionItem: { paddingVertical: 12, paddingHorizontal: 15, borderBottomWidth: 1, borderBottomColor: '#f0f0f0' },
  optionItemSelected: { backgroundColor: '#e7f1ff' },
  optionText: { fontSize: 16, color: '#333' },
  optionTextSelected: { color: '#007bff', fontWeight: 'bold' },

  readOnlyBox: { justifyContent: 'center', backgroundColor: '#e9ecef' },
  readOnlyValue: { fontSize: 16, color: '#000', fontWeight: 'bold' },
  readOnlyPlaceholder: { fontSize: 14, color: '#999' },

  btn: { backgroundColor: '#28a745', paddingVertical: 12, borderRadius: 8, alignItems: 'center', marginTop: 10, marginBottom: 10 },
  backBtn: { backgroundColor: '#6c757d', marginBottom: 30 },
  btnText: { color: '#fff', fontSize: 16, fontWeight: 'bold' },
});
