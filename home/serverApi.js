// সার্ভারের সাথে যোগাযোগের ফাইল: পাসওয়ার্ড দিয়ে লগইন, টোকেন জমানো, নিবন্ধনের তথ্য ও ভেক্টর পাঠানো, তালিকা আনা
import AsyncStorage from '@react-native-async-storage/async-storage';
import API from '../apiConfig';

const TOKEN_KEY = 'server_auth_token';
const TIMEOUT_MS = 50000; // রেন্ডার সার্ভারের কোল্ড স্টার্ট বা স্লো নেটওয়ার্কের কথা মাথায় রেখে সময় বাড়িয়ে ৫০ সেকেন্ড করা হয়েছে
const NETWORK_ERROR_MESSAGE = 'সার্ভারের সাথে যোগাযোগ করা যায়নি। ইন্টারনেট সংযোগ দেখে আবার চেষ্টা করুন।';
const EXPECTED_VECTOR_DIM = 128;

// ভেক্টর অ্যারে যাচাই ও পরিষ্কার সংখ্যায় রূপান্তর
function sanitizeFaceVector(vector) {
  if (!Array.isArray(vector) || vector.length !== EXPECTED_VECTOR_DIM) return null;
  const cleaned = vector.map((v) => Number(v));
  if (cleaned.some((n) => !Number.isFinite(n))) return null;
  return cleaned;
}

// সময়সীমা দিয়ে fetch: নেট খুব ধীর হলে বা সার্ভার জাগতে সময় নিলে যেন হঠাৎ ঝুলে না যায়
async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// ---------- লগইন ----------

// লগইন করা আছে কিনা (ফোনে সার্ভারের টোকেন জমা আছে কিনা)
export async function hasSavedToken() {
  try {
    return Boolean(await AsyncStorage.getItem(TOKEN_KEY));
  } catch (e) {
    return false;
  }
}

// লগআউট: টোকেন মুছে ফেলা
export async function clearToken() {
  try {
    await AsyncStorage.removeItem(TOKEN_KEY);
  } catch (e) {
    // উপেক্ষা
  }
}

// টোকেনের মেয়াদ শেষ হলে বা বাতিল হলে অ্যাপকে জানানোর ব্যবস্থা (App.js এটা বসায়, তখন অ্যাপ লগইন স্ক্রিনে ফিরবে)
let authExpiredHandler = null;
export function setAuthExpiredHandler(handler) {
  authExpiredHandler = handler;
}

// শুধু পাসওয়ার্ড দিয়ে লগইন: পাসওয়ার্ড ঠিক কিনা সার্ভার ঠিক করে
// সফল হলে: { ok: true }   ব্যর্থ হলে: { ok: false, message }
export async function loginWithPassword(password) {
  try {
    const res = await fetchWithTimeout(API.appLogin(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    const json = await res.json().catch(() => ({}));

    if (res.ok && json.token) {
      await AsyncStorage.setItem(TOKEN_KEY, json.token);
      return { ok: true };
    }
    return { ok: false, message: json.error || 'লগইন করা যায়নি।' };
  } catch (error) {
    console.error('loginWithPassword error:', error);
    return { ok: false, message: NETWORK_ERROR_MESSAGE };
  }
}

// ---------- পাসওয়ার্ড বদলানো ----------

// বর্তমান পাসওয়ার্ড ঠিক কিনা সার্ভারে যাচাই (ভুল হলে এখান থেকে লগআউট হয় না)
// সফল হলে: { ok: true }   ব্যর্থ হলে: { ok: false, message }
export async function verifyCurrentPasswordOnServer(password) {
  try {
    const res = await authedFetch(API.verifyPassword(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok) return { ok: true };
    return { ok: false, status: res.status, message: json.error || 'পাসওয়ার্ড যাচাই করা যায়নি।' };
  } catch (error) {
    console.error('verifyCurrentPasswordOnServer error:', error);
    return { ok: false, status: 0, message: NETWORK_ERROR_MESSAGE };
  }
}

// পাসওয়ার্ড বদলানো: সার্ভার বর্তমান পাসওয়ার্ড আবার যাচাই করে নতুনটি সংরক্ষণ করে
// সফল হলে সার্ভারের দেওয়া নতুন টোকেন ফোনে বসে যায় (এই ফোনে আবার লগইন লাগে না; অন্য ফোনে নতুন পাসওয়ার্ড দিয়ে ঢুকতে হবে)
// সফল হলে: { ok: true }   ব্যর্থ হলে: { ok: false, message }
export async function changePasswordOnServer(currentPassword, newPassword) {
  try {
    const res = await authedFetch(API.changePassword(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    const json = await res.json().catch(() => ({}));

    if (res.ok && json.token) {
      await AsyncStorage.setItem(TOKEN_KEY, json.token);
      return { ok: true };
    }
    return { ok: false, status: res.status, message: json.error || 'পাসওয়ার্ড বদলানো যায়নি।' };
  } catch (error) {
    console.error('changePasswordOnServer error:', error);
    return { ok: false, status: 0, message: NETWORK_ERROR_MESSAGE };
  }
}

async function getToken() {
  const saved = await AsyncStorage.getItem(TOKEN_KEY);
  if (!saved) {
    await clearToken();
    if (authExpiredHandler) authExpiredHandler();
    throw new Error('লগইন করা নেই।');
  }
  return saved;
}

// টোকেনসহ অনুরোধ পাঠানো; সার্ভার টোকেন না মানলে (401) টোকেন মুছে অ্যাপকে লগইন স্ক্রিনে ফেরানো হয়
async function authedFetch(url, options = {}) {
  const token = await getToken();
  const res = await fetchWithTimeout(url, {
    ...options,
    headers: { ...(options.headers || {}), Authorization: `Bearer ${token}` },
  });

  if (res.status === 401) {
    await clearToken();
    if (authExpiredHandler) authExpiredHandler();
  }
  return res;
}

// নিবন্ধনের তথ্য ও এডিট করা ছবির ভেক্টর সার্ভারে পাঠানো — শুধু লেখা ও ভেক্টর (JSON); মূল ছবি ফোনে থাকে
// সফল হলে: { ok: true, card, vectorSaved }   ব্যর্থ হলে: { ok: false, message, status?, uniqueCode? }
export async function sendRegistrationToServer(item) {
  try {
    const validVector = sanitizeFaceVector(item.faceVector);

    const payload = {
      clientId: item.id, // একই তথ্য দুইবার গেলেও সার্ভারে ডুপ্লিকেট কার্ড হবে না
      name: item.name,
      fatherName: item.fatherName,
      motherName: item.motherName,
      nid: item.nid,
      phone: item.phone,
      dob: item.dob,
      age: item.age,
      ageText: item.ageText,
      gender: item.gender,
      maritalStatus: item.maritalStatus,
      spouseNid: item.spouseNid,
      occupation: item.occupation,
      socialStatus: item.socialStatus,
      areaType: item.areaType, // ইউনিয়ন বা পৌরসভা
      areaName: item.areaName, // ইউনিয়ন/পৌরসভার নাম
      ward: item.ward,
      village: item.village, // এখন areaName-এর সমান (পুরোনো সার্ভার কোডের জন্য)
      upazila: item.upazila,
      district: item.district,
      faceVector: validVector,
      hasFace: Boolean(validVector),
      createdAt: item.createdAt, // কার্ড খোলার (নিবন্ধনের) তারিখ ও সময়
    };

    const res = await authedFetch(API.cards(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const json = await res.json().catch(() => ({}));

    if (res.ok && json.card) {
      let cardObj = {
        ...json.card,
        hasFace: Boolean(json.card.hasFace || json.card.has_face || validVector),
      };
      let vectorSaved = Boolean(json.card.hasFace || json.card.has_face);

      // ভেক্টর থাকলে আলাদা ডেডিকেটেড এন্ডপয়েন্টেও পাঠানো হয় যাতে সার্ভার ডাটাবেজে ভেক্টর কলামটি নিশ্চিতভাবে সেভ হয়
      if (validVector && cardObj.uniqueCode) {
        const vecRes = await saveFaceVectorOnServer(cardObj.uniqueCode, validVector);
        if (vecRes.ok) {
          vectorSaved = true;
          cardObj = {
            ...cardObj,
            ...(vecRes.card || {}),
            hasFace: true,
          };
        } else {
          console.warn(
            `[serverApi] কার্ড তৈরি হয়েছে (${cardObj.uniqueCode}), কিন্তু ভেক্টর সেভ হয়নি: ${vecRes.message}`
          );
        }
      }

      return {
        ok: true,
        card: cardObj,
        vectorSaved,
        duplicate: Boolean(json.duplicate),
      };
    }

    let message = json.error || 'সার্ভারে তথ্য সংরক্ষণ করা যায়নি।';
    if (Array.isArray(json.details) && json.details.length) {
      message += '\n' + json.details.join('\n');
    }
    return { ok: false, status: res.status, message, uniqueCode: json.uniqueCode };
  } catch (error) {
    console.error('sendRegistrationToServer error:', error);
    return { ok: false, status: 0, message: NETWORK_ERROR_MESSAGE };
  }
}

// নির্দিষ্ট কার্ডের এডিট করা ছবির ভেক্টর সার্ভারে স্থায়ীভাবে সেভ বা আপডেট করা
export async function saveFaceVectorOnServer(uniqueCode, faceVector) {
  try {
    const cleanCode = String(uniqueCode || '').trim();
    const validVector = sanitizeFaceVector(faceVector);

    if (!cleanCode || !validVector) {
      return { ok: false, status: 400, message: 'কার্ড কোড বা ভেক্টর সঠিক নয়।' };
    }

    const url =
      typeof API.cardFaceVector === 'function'
        ? API.cardFaceVector(cleanCode)
        : `${API.card(cleanCode)}/face-vector`;

    const res = await authedFetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        uniqueCode: cleanCode,
        faceVector: validVector,
        vector: validVector,
      }),
    });

    const json = await res.json().catch(() => ({}));

    if (res.ok) {
      return {
        ok: true,
        card: json.card || { uniqueCode: cleanCode, hasFace: true },
      };
    }

    return {
      ok: false,
      status: res.status,
      message: json.error || json.message || `ভেক্টর সংরক্ষণ ব্যর্থ (${res.status})।`,
    };
  } catch (error) {
    console.error('saveFaceVectorOnServer error:', error);
    return { ok: false, status: 0, message: NETWORK_ERROR_MESSAGE };
  }
}

// এনআইডি নম্বর অথবা ১২ ডিজিটের কার্ড কোড দিয়ে আগে তৈরি করা কার্ডে AI মুখের ভেক্টর সেভ/আপডেট করা
export async function saveFaceVectorByNidOrCode(nidOrCode, faceVector) {
  try {
    const cleanKey = String(nidOrCode || '').trim();
    const validVector = sanitizeFaceVector(faceVector);
    if (!cleanKey) {
      return { ok: false, status: 400, message: 'এনআইডি নম্বর অথবা কার্ড কোড লিখুন।' };
    }
    if (!validVector) {
      return { ok: false, status: 400, message: 'ভেক্টর সঠিক নয়।' };
    }

    const bindUrl =
      typeof API.faceBind === 'function' ? API.faceBind() : `${API.cards()}/face-bind`;

    const res = await authedFetch(bindUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nidOrCode: cleanKey, faceVector: validVector }),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json.ok !== false) {
      return { ok: true, card: json.card || null };
    }
    return {
      ok: false,
      status: res.status,
      message: json.error || json.message || 'এই এনআইডি বা কার্ড কোডে কার্ড পাওয়া যায়নি।',
    };
  } catch (error) {
    console.error('saveFaceVectorByNidOrCode error:', error);
    return { ok: false, status: 0, message: NETWORK_ERROR_MESSAGE };
  }
}

// এনআইডি নম্বর সার্ভারে আগে থেকেই আছে কিনা দেখা
// সফল হলে: { ok: true, exists: true/false }   ব্যর্থ হলে: { ok: false, message }
export async function checkNidOnServer(nid) {
  try {
    const res = await authedFetch(API.checkNid(nid));
    const json = await res.json().catch(() => ({}));
    if (res.ok) return { ok: true, exists: Boolean(json.exists) };
    return { ok: false, status: res.status, message: json.error || 'এনআইডি যাচাই করা যায়নি।' };
  } catch (error) {
    console.error('checkNidOnServer error:', error);
    return { ok: false, status: 0, message: NETWORK_ERROR_MESSAGE };
  }
}

// কার্ড খুললে/গ্যালারিতে সেভ করলে সার্ভারের ইতিহাসে জানানো (ব্যর্থ হলে চুপচাপ বাদ, অ্যাপ আটকাবে না)
export async function reportCardEvent(uniqueCode, action) {
  try {
    await authedFetch(API.cardEvents(uniqueCode), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
  } catch (e) {
    // উপেক্ষা
  }
}

// ---------- অনুদানের কার্ড স্ক্যান ও দফা ব্যবস্থাপনা ----------

// পারসন লিস্ট ও কিউআর স্ক্যানারের সাথে একই স্টোরেজ কী (ফোনে থাকা নিজস্ব তালিকা)
const PERSON_LIST_KEY = 'persistent_numbers_data';

// ফোনের তালিকায় (পারসন লিস্টের জন্য) স্ক্যান চিহ্ন মিলিয়ে রাখা; ব্যর্থ হলে চুপচাপ বাদ
// scannedAt থাকলে "স্ক্যান হয়েছে" বসে, null হলে চিহ্ন মুছে যায়; code না দিলে সব কার্ড
async function mirrorScanLocally(scannedAt, code) {
  try {
    const data = await AsyncStorage.getItem(PERSON_LIST_KEY);
    const list = data ? JSON.parse(data) : [];
    if (!Array.isArray(list)) return;

    let changed = false;
    list.forEach((person) => {
      if (code && String(person.uniqueCode) !== String(code)) return;
      if (scannedAt) {
        person.scanned = true;
        person.isScanned = true;
        person.scannedAt = scannedAt;
      } else {
        delete person.scanned;
        delete person.isScanned;
        delete person.scannedAt;
      }
      changed = true;
    });
    if (changed) await AsyncStorage.setItem(PERSON_LIST_KEY, JSON.stringify(list));
  } catch (e) {
    // উপেক্ষা
  }
}

// কিউআর কোড সার্ভারে যাচাই ও "স্ক্যান হয়েছে" চিহ্ন বসানো
// সার্ভারের উত্তর পেলে: { ok: true, status: 'success' | 'duplicate' | 'notfound', card?, summary? }
export async function scanCardOnServer(code) {
  try {
    const res = await authedFetch(API.cardScan(code), { method: 'POST' });
    const json = await res.json().catch(() => ({}));

    if (json && ['success', 'duplicate', 'notfound'].includes(json.status)) {
      if (json.card && json.card.scannedAt && json.status !== 'notfound') {
        await mirrorScanLocally(json.card.scannedAt, code);
      }
      return { ok: true, status: json.status, card: json.card, summary: json.summary };
    }
    return { ok: false, status: res.status, message: json.error || 'কার্ড যাচাই করা যায়নি।' };
  } catch (error) {
    console.error('scanCardOnServer error:', error);
    return { ok: false, status: 0, message: NETWORK_ERROR_MESSAGE };
  }
}

// ফেস ভেক্টর দিয়ে সার্ভারে কার্ড খোঁজা ও স্ক্যান চিহ্ন বসানো
export async function searchFaceOnServer(faceVector) {
  try {
    const validVector = sanitizeFaceVector(faceVector);
    const searchUrl =
      typeof API.faceSearch === 'function' ? API.faceSearch() : `${API.cards()}/face-search`;

    const res = await authedFetch(searchUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ faceVector: validVector || faceVector }),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok) {
      if (json.match && json.card && json.card.scannedAt) {
        await mirrorScanLocally(json.card.scannedAt, json.card.uniqueCode);
      }
      return { ok: true, ...json };
    }
    return { ok: false, status: res.status, message: json.error || json.message || 'মুখ যাচাই করা যায়নি।' };
  } catch (error) {
    console.error('searchFaceOnServer error:', error);
    return { ok: false, status: 0, message: NETWORK_ERROR_MESSAGE };
  }
}

// স্ক্যানের অগ্রগতি: { ok: true, total, scanned, unscanned, currentRound }
export async function fetchScanSummary() {
  try {
    const res = await authedFetch(API.scansSummary());
    const json = await res.json().catch(() => ({}));
    if (res.ok) {
      const total = json.total || 0;
      const scanned = json.scanned || 0;
      const unscanned =
        json.unscanned !== undefined ? json.unscanned : Math.max(0, total - scanned);
      return {
        ok: true,
        total,
        scanned,
        unscanned,
        currentRound: json.currentRound || 1,
      };
    }
    return { ok: false, status: res.status, message: json.error || 'অগ্রগতি আনা যায়নি।' };
  } catch (error) {
    return { ok: false, status: 0, message: NETWORK_ERROR_MESSAGE };
  }
}

// কোন কার্ডগুলো স্ক্যান করা হয়েছে এবং কোনগুলো স্ক্যান করা হয়নি তার আলাদা তালিকা সার্ভার থেকে আনা
export async function fetchServerScanLists() {
  try {
    const url =
      typeof API.scansLists === 'function' ? API.scansLists() : `${API.cards()}/scans/lists`;
    const res = await authedFetch(url);
    const json = await res.json().catch(() => ({}));
    if (res.ok) {
      return {
        ok: true,
        summary: json.summary || { total: 0, scanned: 0, unscanned: 0, currentRound: 1 },
        scanned: Array.isArray(json.scanned) ? json.scanned : [],
        unscanned: Array.isArray(json.unscanned) ? json.unscanned : [],
      };
    }
    return { ok: false, status: res.status, message: json.error || 'স্ক্যান তালিকা আনা যায়নি।' };
  } catch (error) {
    console.error('fetchServerScanLists error:', error);
    return { ok: false, status: 0, message: NETWORK_ERROR_MESSAGE };
  }
}

// রিসেট দেওয়ার পর সার্ভারে সংরক্ষিত আগের দফাগুলোর সম্পূর্ণ তথ্য আনা
export async function fetchScanRoundsHistory() {
  try {
    const url =
      typeof API.scansRounds === 'function' ? API.scansRounds() : `${API.cards()}/scans/rounds`;
    const res = await authedFetch(url);
    const json = await res.json().catch(() => ({}));
    if (res.ok) {
      return {
        ok: true,
        currentRound: json.currentRound || 1,
        rounds: Array.isArray(json.rounds) ? json.rounds : [],
      };
    }
    return { ok: false, status: res.status, message: json.error || 'আগের দফার তথ্য আনা যায়নি।' };
  } catch (error) {
    console.error('fetchScanRoundsHistory error:', error);
    return { ok: false, status: 0, message: NETWORK_ERROR_MESSAGE };
  }
}

// নতুন দফা শুরু (রিস্টার্ট): আগের দফার তথ্য সার্ভারে সংরক্ষণ করে সব কার্ডের স্ক্যান চিহ্ন মুছে স্বাভাবিক করা
export async function resetAllScansOnServer() {
  try {
    const res = await authedFetch(API.scansReset(), { method: 'POST' });
    const json = await res.json().catch(() => ({}));
    if (res.ok) {
      await mirrorScanLocally(null, null);
      return {
        ok: true,
        cleared: json.cleared || 0,
        archivedRound: json.archivedRound || null,
        summary: json.summary || null,
      };
    }
    return { ok: false, status: res.status, message: json.error || 'রিস্টার্ট করা যায়নি।' };
  } catch (error) {
    console.error('resetAllScansOnServer error:', error);
    return { ok: false, status: 0, message: NETWORK_ERROR_MESSAGE };
  }
}

// ---------- তালিকা দেখা ও মোছা ----------

// ছবি দেখানোর জন্য টোকেন লাগে (Image এর headers এ বসাতে)
export async function getAuthToken() {
  return getToken();
}

// সার্ভার থেকে কার্ডের তালিকা আনা (পাতা ধরে, চাইলে খুঁজে ও scanStatus = 'all' | 'scanned' | 'unscanned' ফিল্টার দিয়ে)
export async function fetchCardsFromServer({
  page = 1,
  limit = 30,
  q = '',
  scanStatus = 'all',
} = {}) {
  try {
    const cleanQ = String(q || '').trim();
    const cleanStatus = String(scanStatus || 'all').trim();
    const query = `page=${page}&limit=${limit}${cleanQ ? `&q=${encodeURIComponent(cleanQ)}` : ''}${
      cleanStatus && cleanStatus !== 'all' ? `&scanStatus=${encodeURIComponent(cleanStatus)}` : ''
    }`;
    const res = await authedFetch(`${API.cards()}?${query}`);
    const json = await res.json().catch(() => ({}));

    if (res.ok) {
      return {
        ok: true,
        items: Array.isArray(json.items) ? json.items : [],
        total: json.total || 0,
        page: json.page || page,
        limit: json.limit || limit,
        summary: json.summary || null,
      };
    }
    return { ok: false, status: res.status, message: json.error || 'তালিকা আনা যায়নি।' };
  } catch (error) {
    console.error('fetchCardsFromServer error:', error);
    return { ok: false, status: 0, message: NETWORK_ERROR_MESSAGE };
  }
}

// নির্দিষ্ট কিউআর কোডের একটি কার্ড সার্ভার থেকে আনা
export async function fetchCardByCode(uniqueCode) {
  try {
    const res = await authedFetch(API.card(uniqueCode));
    const json = await res.json().catch(() => ({}));
    if (res.ok && json.card) {
      return { ok: true, card: json.card };
    }
    return { ok: false, status: res.status, message: json.error || 'কার্ড পাওয়া যায়নি।' };
  } catch (error) {
    console.error('fetchCardByCode error:', error);
    return { ok: false, status: 0, message: NETWORK_ERROR_MESSAGE };
  }
}

// সার্ভার থেকে কার্ড মুছে ফেলা
export async function deleteCardOnServer(uniqueCode) {
  try {
    const res = await authedFetch(API.card(uniqueCode), { method: 'DELETE' });
    const json = await res.json().catch(() => ({}));
    if (res.ok) return { ok: true };
    return { ok: false, status: res.status, message: json.error || 'মুছে ফেলা যায়নি।' };
  } catch (error) {
    console.error('deleteCardOnServer error:', error);
    return { ok: false, status: 0, message: NETWORK_ERROR_MESSAGE };
  }
}
