// সার্ভারের ঠিকানা ও API পথ — অ্যাপের সব ফাইল এখান থেকেই সার্ভারের ঠিকানা নেবে[span_8](start_span)[span_8](end_span)
// সার্ভারের ঠিকানা বদলালে (যেমন নতুন কোডস্পেস বা আসল হোস্টিং) শুধু নিচের BASE_URL বদলালেই সব ফাইলে বদলে যাবে[span_9](start_span)[span_9](end_span)

// ↓↓↓ শুধু এই লাইনটি বদলান (শেষে '/' দেবেন না) ↓↓↓[span_10](start_span)[span_10](end_span)
export const BASE_URL = 'https://up-server-mk84.onrender.com';[span_11](start_span)[span_11](end_span)
// ↑↑↑ ----------------------------------------- ↑↑↑[span_12](start_span)[span_12](end_span)

// কোনো পথ (যেমন '/api/cards') থেকে পুরো ঠিকানা বানায়[span_13](start_span)[span_13](end_span)
export const apiUrl = (path = '') => `${BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;[span_14](start_span)[span_14](end_span)

// সব API ঠিকানা এক জায়গায়[span_15](start_span)[span_15](end_span)
export const API = {
  health: () => apiUrl('/api/health'),[span_16](start_span)[span_16](end_span)

  // লগইন: অ্যাপ শুধু পাসওয়ার্ড পাঠায়, পাসওয়ার্ড ঠিক কিনা সার্ভার ঠিক করে[span_17](start_span)[span_17](end_span)
  appLogin: () => apiUrl('/api/auth/app-login'),[span_18](start_span)[span_18](end_span)
  login: () => apiUrl('/api/auth/login'), // ইউজারনেম+পাসওয়ার্ড লগইন (অ্যাডমিনের জন্য)[span_19](start_span)[span_19](end_span)
  verifyPassword: () => apiUrl('/api/auth/verify-password'),   // বর্তমান পাসওয়ার্ড ঠিক কিনা (লগইন লাগে)[span_20](start_span)[span_20](end_span)
  changePassword: () => apiUrl('/api/auth/change-password'),   // পাসওয়ার্ড বদলানো (লগইন লাগে)[span_21](start_span)[span_21](end_span)

  // কার্ডের তথ্য[span_22](start_span)[span_22](end_span)
  cards: () => apiUrl('/api/cards'),                                   // POST: নতুন কার্ড, GET: তালিকা[span_23](start_span)[span_23](end_span)
  checkNid: (nid) => apiUrl(`/api/cards/check-nid/${encodeURIComponent(nid)}`), // এনআইডি সার্ভারে আছে কিনা[span_24](start_span)[span_24](end_span)
  card: (code) => apiUrl(`/api/cards/${code}`),                        // GET / PUT / DELETE[span_25](start_span)[span_25](end_span)
  cardPhoto: (code) => apiUrl(`/api/cards/${code}/photo`),             // ব্যক্তির ছবি (লগইন লাগে)[span_26](start_span)[span_26](end_span)
  cardHistory: (code) => apiUrl(`/api/cards/${code}/history`),         // কার্ডের ইতিহাস[span_27](start_span)[span_27](end_span)
  cardEvents: (code) => apiUrl(`/api/cards/${code}/events`),           // card_opened / card_saved জানানো[span_28](start_span)[span_28](end_span)
  cardRestore: (code) => apiUrl(`/api/cards/${code}/restore`),         // মুছে ফেলা কার্ড ফেরানো (admin)[span_29](start_span)[span_29](end_span)

  // ফেস ভেক্টর রুটসমূহ
  cardFaceVector: (code) => apiUrl(`/api/cards/${encodeURIComponent(code)}/face-vector`),
  faceSearch: () => apiUrl('/api/cards/face-search'),
  faceBind: () => apiUrl('/api/cards/face-bind'),

  // অনুদানের কার্ড স্ক্যান[span_30](start_span)[span_30](end_span)
  cardScan: (code) => apiUrl(`/api/cards/${code}/scan`),               // POST: স্ক্যান (একবারই চলবে)[span_31](start_span)[span_31](end_span)
  scansSummary: () => apiUrl('/api/cards/scans/summary'),              // GET: মোট ও স্ক্যান হওয়া কার্ডের সংখ্যা[span_32](start_span)[span_32](end_span)
  scansReset: () => apiUrl('/api/cards/scans/reset'),                  // POST: নতুন দফা শুরু, সব কার্ড আবার স্ক্যানযোগ্য (admin)[span_33](start_span)[span_33](end_span)

  // কিউআর যাচাই (লগইন লাগে না)[span_34](start_span)[span_34](end_span)
  verify: (code) => apiUrl(`/api/verify/${code}`),[span_35](start_span)[span_35](end_span)
};

export default API;

/*
  ব্যবহারের নিয়ম (অন্য ফাইলে):[span_36](start_span)[span_36](end_span)

  import API from './apiConfig';[span_37](start_span)[span_37](end_span)

  // কার্ডের ইতিহাস দেখা (টোকেন serverApi.js নিজে সামলায়, সরাসরি fetch না করে সেখানকার ফাংশন ব্যবহার করুন)[span_38](start_span)[span_38](end_span)

  // কার্ডের ইতিহাস দেখা[span_39](start_span)[span_39](end_span)
  const history = await fetch(API.cardHistory(code), {
    headers: { Authorization: `Bearer ${token}` },
  });[span_40](start_span)[span_40](end_span)

  // শুধু ঠিকানা লাগলে (যেমন Image এ)[span_41](start_span)[span_41](end_span)
  import { BASE_URL } from './apiConfig';[span_42](start_span)[span_42](end_span)
*/
