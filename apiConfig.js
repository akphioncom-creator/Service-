// সার্ভারের ঠিকানা ও API পথ — অ্যাপের সব ফাইল এখান থেকেই সার্ভারের ঠিকানা নেবে
// সার্ভারের ঠিকানা বদলালে (যেমন নতুন কোডস্পেস বা আসল হোস্টিং) শুধু নিচের BASE_URL বদলালেই সব ফাইলে বদলে যাবে

// ↓↓↓ শুধু এই লাইনটি বদলান (শেষে '/' দেবেন না) ↓↓↓
export const BASE_URL = 'https://up-server-mk84.onrender.com';
// ↑↑↑ ----------------------------------------- ↑↑↑

// কোনো পথ (যেমন '/api/cards') থেকে পুরো ঠিকানা বানায়
export const apiUrl = (path = '') => `${BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;

// সব API ঠিকানা এক জায়গায়
export const API = {
  health: () => apiUrl('/api/health'),

  // লগইন: অ্যাপ শুধু পাসওয়ার্ড পাঠায়, পাসওয়ার্ড ঠিক কিনা সার্ভার ঠিক করে
  appLogin: () => apiUrl('/api/auth/app-login'),
  login: () => apiUrl('/api/auth/login'), // ইউজারনেম+পাসওয়ার্ড লগইন (অ্যাডমিনের জন্য)
  verifyPassword: () => apiUrl('/api/auth/verify-password'),   // বর্তমান পাসওয়ার্ড ঠিক কিনা (লগইন লাগে)
  changePassword: () => apiUrl('/api/auth/change-password'),   // পাসওয়ার্ড বদলানো (লগইন লাগে)

  // কার্ডের তথ্য
  cards: () => apiUrl('/api/cards'),                                   // POST: নতুন কার্ড, GET: তালিকা
  checkNid: (nid) => apiUrl(`/api/cards/check-nid/${encodeURIComponent(nid)}`), // এনআইডি সার্ভারে আছে কিনা
  card: (code) => apiUrl(`/api/cards/${code}`),                        // GET / PUT / DELETE
  cardPhoto: (code) => apiUrl(`/api/cards/${code}/photo`),             // ব্যক্তির ছবি (লগইন লাগে)
  cardHistory: (code) => apiUrl(`/api/cards/${code}/history`),         // কার্ডের ইতিহাস
  cardEvents: (code) => apiUrl(`/api/cards/${code}/events`),           // card_opened / card_saved জানানো
  cardRestore: (code) => apiUrl(`/api/cards/${code}/restore`),         // মুছে ফেলা কার্ড ফেরানো (admin)

  // ফেস ভেক্টর রুটসমূহ
  cardFaceVector: (code) => apiUrl(`/api/cards/${encodeURIComponent(code)}/face-vector`),
  faceSearch: () => apiUrl('/api/cards/face-search'),
  faceBind: () => apiUrl('/api/cards/face-bind'),

  // অনুদানের কার্ড স্ক্যান ও দফা ব্যবস্থাপনা
  cardScan: (code) => apiUrl(`/api/cards/${code}/scan`),               // POST: স্ক্যান (একবারই চলবে)
  scansSummary: () => apiUrl('/api/cards/scans/summary'),              // GET: মোট, স্ক্যান হয়েছে ও স্ক্যান হয়নি সংখ্যা
  scansLists: () => apiUrl('/api/cards/scans/lists'),                  // GET: স্ক্যান হওয়া ও না হওয়া কার্ডের আলাদা তালিকা
  scansRounds: () => apiUrl('/api/cards/scans/rounds'),                // GET: রিসেটের পর সংরক্ষিত আগের দফার তথ্য
  scansReset: () => apiUrl('/api/cards/scans/reset'),                  // POST: আগের তথ্য সংরক্ষণ করে সব কার্ড স্বাভাবিক করা

  // কিউআর যাচাই (লগইন লাগে না)
  verify: (code) => apiUrl(`/api/verify/${code}`),
};

export default API;
