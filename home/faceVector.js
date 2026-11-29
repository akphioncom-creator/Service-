// অন-ডিভাইস AI ফেস ডিটেকশন (ML Kit) + MobileFaceNet (TFLite) ভেক্টর ইঞ্জিন
// প্রতিটি ধাপের বিস্তারিত সময় ও ডিটেলস সরাসরি Metro/Codespace টার্মিনালে প্রিন্ট করে

import { Image } from 'react-native';
import { Asset } from 'expo-asset';
import * as FileSystem from 'expo-file-system';
import FaceDetection from '@react-native-ml-kit/face-detection';
import * as ImageManipulator from 'expo-image-manipulator';
import { loadTensorflowModel } from 'react-native-fast-tflite';

const VECTOR_DIM = 128;
const MODEL_INPUT_SIZE = 112;
const MODEL_FILENAME = 'mobilefacenet_v1.tflite';
const DIRECT_MODEL_URLS = [
  'https://github.com/MCarlomagno/FaceRecognitionAuth/raw/master/assets/mobilefacenet.tflite',
  'https://huggingface.co/litert-community/MobileFaceNet/resolve/main/mobilefacenet.tflite',
];

let cachedTfliteModel = null;
let modelLoadPromise = null;
let customModelExtractor = null;

// লিগ্যাসি FileSystem API নিরাপদে লোড করা (Expo SDK 54+ সামঞ্জস্যের জন্য)
function getLegacyFileSystem() {
  try {
    return require('expo-file-system/legacy');
  } catch (_) {
    return FileSystem;
  }
}

// টার্মিনাল লগার তৈরি (প্রতিটি ধাপের মোট সময় ও নিজস্ব সময় দেখাবে)
function createStepLogger(jobLabel) {
  const jobStart = Date.now();
  let lastMark = jobStart;
  let activeStepName = 'INIT';

  const formatTime = () => {
    const now = new Date();
    const pad = (n, w = 2) => String(n).padStart(w, '0');
    return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`;
  };

  const log = (stepName, detail = '') => {
    const now = Date.now();
    const totalMs = now - jobStart;
    const deltaMs = now - lastMark;
    lastMark = now;
    activeStepName = stepName;
    console.log(
      `[FaceVector][${formatTime()}][+${totalMs}ms | Δ ${deltaMs}ms] [${jobLabel}] ${stepName}${detail ? ' -> ' + detail : ''}`
    );
  };

  const warn = (stepName, detail = '') => {
    const now = Date.now();
    const totalMs = now - jobStart;
    console.warn(
      `[FaceVector][${formatTime()}][+${totalMs}ms] [${jobLabel}] ⚠️ ${stepName}${detail ? ' -> ' + detail : ''}`
    );
  };

  const error = (stepName, err) => {
    const now = Date.now();
    const totalMs = now - jobStart;
    const msg = err && err.message ? err.message : String(err);
    console.error(
      `[FaceVector][${formatTime()}][+${totalMs}ms] [${jobLabel}] ❌ ${stepName} -> ${msg}`
    );
  };

  // প্রতি ২ সেকেন্ড পরপর টার্মিনালে জানাবে কোন ধাপটি বর্তমানে চলছে
  const heartbeatTimer = setInterval(() => {
    const elapsedSec = ((Date.now() - jobStart) / 1000).toFixed(1);
    console.log(
      `[FaceVector][HEARTBEAT] ⏳ চলমান ধাপ: "${activeStepName}" | মোট অতিবাহিত সময়: ${elapsedSec}s`
    );
  }, 2000);

  const stop = () => {
    clearInterval(heartbeatTimer);
  };

  return { log, warn, error, stop, getTotalMs: () => Date.now() - jobStart };
}

/**
 * চাইলে বাইরে থেকে কাস্টম ভেক্টর রানার রেজিস্টার করা যাবে
 */
export function registerFaceModelExtractor(extractorFn) {
  customModelExtractor = typeof extractorFn === 'function' ? extractorFn : null;
}

// নির্দিষ্ট সময়ের বেশি আটকে থাকলে টাইমআউট এরর দেওয়া
function withTimeout(promise, ms, errorMessage) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(errorMessage));
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

// ভেক্টরকে ১২৮-মাত্রায় মিলিয়ে L2-normalize করা
export function normalizeVector(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const nums = raw.map((v) => Number(v));
  if (nums.some((v) => !Number.isFinite(v))) return null;

  const resized = new Array(VECTOR_DIM);
  for (let i = 0; i < VECTOR_DIM; i += 1) {
    const srcIdx = Math.min(nums.length - 1, Math.floor((i * nums.length) / VECTOR_DIM));
    resized[i] = nums[srcIdx];
  }

  let sumSq = 0;
  for (let i = 0; i < VECTOR_DIM; i += 1) {
    sumSq += resized[i] * resized[i];
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0) return null;

  return resized.map((v) => Number((v / norm).toFixed(6)));
}

// Base64 স্ট্রিংকে Uint8Array বাইনারি বাইটে রূপান্তর
function decodeBase64ToUint8Array(base64Input) {
  const clean = String(base64Input || '').replace(/\s+/g, '');
  if (!clean) return null;

  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const lookup = new Uint8Array(256);
  for (let i = 0; i < chars.length; i += 1) {
    lookup[chars.charCodeAt(i)] = i;
  }

  let len = clean.length;
  while (len > 0 && clean[len - 1] === '=') {
    len -= 1;
  }

  const byteLen = Math.floor((len * 3) / 4);
  const bytes = new Uint8Array(byteLen);
  let p = 0;

  for (let i = 0; i < len; i += 4) {
    const e1 = lookup[clean.charCodeAt(i)];
    const e2 = lookup[clean.charCodeAt(i + 1)];
    const e3 = i + 2 < len ? lookup[clean.charCodeAt(i + 2)] : 0;
    const e4 = i + 3 < len ? lookup[clean.charCodeAt(i + 3)] : 0;

    bytes[p] = (e1 << 2) | (e2 >> 4);
    p += 1;
    if (p < byteLen) {
      bytes[p] = ((e2 & 15) << 4) | (e3 >> 2);
      p += 1;
    }
    if (p < byteLen) {
      bytes[p] = ((e3 & 3) << 6) | e4;
      p += 1;
    }
  }

  return bytes;
}

// ছোট ক্রপ করা JPEG ছবির URI থেকে বাইনারি Uint8Array পড়া
async function readSmallImageBytes(fileUri) {
  const response = await fetch(fileUri);
  const blob = await response.blob();

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      try {
        const dataUrl = String(reader.result || '');
        const base64Part = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
        const bytes = decodeBase64ToUint8Array(base64Part);
        if (!bytes || bytes.length === 0) {
          reject(new Error('ছবির বাইট পড়া যায়নি'));
          return;
        }
        resolve(bytes);
      } catch (err) {
        reject(err);
      }
    };
    reader.onerror = () => reject(new Error('ফাইল রিডার ত্রুটি'));
    reader.readAsDataURL(blob);
  });
}

// নেটিভ XHR দিয়ে লোকাল file:// ফাইলকে <10ms সময়ে সরাসরি ArrayBuffer হিসেবে পড়া
function readLocalFileAsArrayBufferXHR(fileUri) {
  return new Promise((resolve, reject) => {
    try {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', fileUri, true);
      xhr.responseType = 'arraybuffer';
      xhr.onload = () => {
        if (xhr.response && xhr.response.byteLength > 100000) {
          resolve(xhr.response);
        } else {
          reject(new Error(`XHR বাফার অসম্পূর্ণ (${xhr.response ? xhr.response.byteLength : 0} bytes)`));
        }
      };
      xhr.onerror = () => reject(new Error('XHR লোকাল ফাইল পড়তে ব্যর্থ'));
      xhr.send(null);
    } catch (err) {
      reject(err);
    }
  });
}

// মডেল ফাইলটি ফোনের লোকাল স্টোরেজে আছে কিনা দেখা বা ডাউনলোড প্রোগ্রেসসহ সংরক্ষণ করা
async function resolveLocalModelFileUri(logger, report) {
  const legacyFS = getLegacyFileSystem();
  const docDir = FileSystem.documentDirectory || legacyFS.documentDirectory || null;

  logger.log(
    'MODEL_ENV_CHECK',
    `FileSystem.File=${Boolean(FileSystem.File)}, Paths=${Boolean(FileSystem.Paths)}, docDir=${docDir || 'NULL'}`
  );

  // ১. লিগ্যাসি / স্ট্যান্ডার্ড documentDirectory-তে আগে থেকেই সেভ থাকলে ০ মিলিসেকেন্ডে রিটার্ন
  if (docDir && typeof legacyFS.getInfoAsync === 'function') {
    const cachedPath = `${docDir}${MODEL_FILENAME}`;
    try {
      const info = await legacyFS.getInfoAsync(cachedPath);
      logger.log('MODEL_CACHE_CHECK_LEGACY', `path=${cachedPath}, exists=${info.exists}, size=${info.size || 0}`);
      if (info.exists && (info.size || 0) > 1000000) {
        return cachedPath;
      }
    } catch (e) {
      logger.warn('MODEL_CACHE_CHECK_LEGACY_ERR', e.message);
    }
  }

  // ২. আধুনিক FileSystem.Paths.document-এ সেভ থাকলে রিটার্ন
  if (FileSystem.File && FileSystem.Paths) {
    try {
      const existingFile = new FileSystem.File(FileSystem.Paths.document, MODEL_FILENAME);
      logger.log(
        'MODEL_CACHE_CHECK_MODERN',
        `uri=${existingFile.uri}, exists=${existingFile.exists}, size=${existingFile.size || 0}`
      );
      if (existingFile.exists && existingFile.size > 1000000) {
        return existingFile.uri;
      }
    } catch (e) {
      logger.warn('MODEL_CACHE_CHECK_MODERN_ERR', e.message);
    }
  }

  // ৩. APK-এর ভেতরে বান্ডেল করা localUri থাকলে তাৎক্ষণিক ব্যবহার
  let metroAssetUri = null;
  try {
    const modelRequire = require('../assets/models/mobilefacenet.tflite');
    const asset = Asset.fromModule(modelRequire);
    metroAssetUri = asset.uri || null;
    logger.log(
      'MODEL_ASSET_INSPECT',
      `localUri=${asset.localUri || 'NULL'}, assetUri=${metroAssetUri || 'NULL'}`
    );
    if (asset.localUri && asset.localUri.startsWith('file://')) {
      return asset.localUri;
    }
  } catch (e) {
    logger.warn('MODEL_ASSET_INSPECT_ERR', e.message);
  }

  // ৪. ফোনে মডেল ফাইল না থাকলে ডাউনলোড করা (লাইভ প্রোগ্রেস ও গতিসহ)
  const urlsToTry = [...DIRECT_MODEL_URLS, metroAssetUri].filter(Boolean);
  logger.log('MODEL_DOWNLOAD_NEEDED', `ফোনে মডেল সেভ নেই, ডাউনলোড শুরু হবে (${urlsToTry.length}টি সোর্স)`);

  if (docDir && typeof legacyFS.createDownloadResumable === 'function') {
    const targetPath = `${docDir}${MODEL_FILENAME}`;
    for (let i = 0; i < urlsToTry.length; i += 1) {
      const url = urlsToTry[i];
      let lastLogTime = 0;
      const dlStart = Date.now();
      logger.log(`MODEL_DOWNLOAD_TRY_${i + 1}`, `URL: ${url}`);

      try {
        const downloadResumable = legacyFS.createDownloadResumable(
          url,
          targetPath,
          {},
          (progress) => {
            const now = Date.now();
            if (now - lastLogTime >= 1500) {
              lastLogTime = now;
              const writtenKB = (progress.totalBytesWritten / 1024).toFixed(1);
              const totalKB = progress.totalBytesExpectedToWrite > 0
                ? (progress.totalBytesExpectedToWrite / 1024).toFixed(1)
                : '5110.0';
              const pct = progress.totalBytesExpectedToWrite > 0
                ? ((progress.totalBytesWritten / progress.totalBytesExpectedToWrite) * 100).toFixed(1)
                : '?';
              const elapsedSec = Math.max(0.1, (now - dlStart) / 1000);
              const speedKBs = (progress.totalBytesWritten / 1024 / elapsedSec).toFixed(2);
              const msg = `AI মডেল নামছে: ${writtenKB}/${totalKB} KB (${pct}%) | গতি: ${speedKBs} KB/s`;
              logger.log('MODEL_DOWNLOAD_PROGRESS', msg);
              report(msg);
            }
          }
        );

        const dlResult = await withTimeout(
          downloadResumable.downloadAsync(),
          30000,
          `সোর্স ${i + 1} থেকে ডাউনলোড ৩০ সেকেন্ডে শেষ হয়নি (নেটওয়ার্ক ধীর)।`
        );

        if (dlResult && dlResult.uri) {
          const check = await legacyFS.getInfoAsync(targetPath);
          logger.log('MODEL_DOWNLOAD_VERIFY', `status=${dlResult.status}, savedSize=${check.size || 0}`);
          if (check.exists && (check.size || 0) > 1000000) {
            return targetPath;
          }
        }
      } catch (dlErr) {
        logger.warn(`MODEL_DOWNLOAD_FAIL_${i + 1}`, dlErr.message);
      }
    }
  }

  // ৫. আধুনিক FileSystem.File.downloadFileAsync ফলব্যাক
  if (FileSystem.File && FileSystem.Paths) {
    const targetFile = new FileSystem.File(FileSystem.Paths.document, MODEL_FILENAME);
    for (let i = 0; i < urlsToTry.length; i += 1) {
      const url = urlsToTry[i];
      logger.log(`MODEL_MODERN_DL_TRY_${i + 1}`, `URL: ${url}`);
      report(`AI মডেল ডাউনলোড হচ্ছে (সোর্স ${i + 1})...`);
      try {
        await withTimeout(
          FileSystem.File.downloadFileAsync(url, targetFile, { idempotent: true }),
          30000,
          `সোর্স ${i + 1} থেকে ডাউনলোড ৩০ সেকেন্ডে শেষ হয়নি।`
        );
        logger.log('MODEL_MODERN_DL_VERIFY', `exists=${targetFile.exists}, size=${targetFile.size || 0}`);
        if (targetFile.exists && targetFile.size > 1000000) {
          return targetFile.uri;
        }
      } catch (dlErr) {
        logger.warn(`MODEL_MODERN_DL_FAIL_${i + 1}`, dlErr.message);
      }
    }
  }

  throw new Error('ইন্টারনেট গতি অত্যন্ত কম হওয়ায় AI মডেলটি (5 MB) ডাউনলোড সম্পন্ন হয়নি। ভালো নেটওয়ার্কে একবার চেষ্টা করুন।');
}

// লোকাল .tflite ফাইল থেকে দ্রুত ArrayBuffer তৈরি করা
async function loadMobileFaceNetArrayBuffer(localModelUri, logger) {
  logger.log('BUFFER_LOAD_START', `localModelUri=${localModelUri}`);

  // পদ্ধতি ১: নেটিভ XHR arraybuffer
  try {
    const buf = await readLocalFileAsArrayBufferXHR(localModelUri);
    if (buf && buf.byteLength > 1000000) {
      logger.log('BUFFER_LOAD_OK_XHR', `byteLength=${buf.byteLength}`);
      return buf;
    }
  } catch (e) {
    logger.warn('BUFFER_LOAD_XHR_FAIL', e.message);
  }

  // পদ্ধতি ২: আধুনিক Expo FileSystem File.bytes()
  if (FileSystem.File) {
    try {
      const file = new FileSystem.File(localModelUri);
      if (file.exists && typeof file.bytes === 'function') {
        const u8 = await file.bytes();
        if (u8 && u8.byteLength > 1000000) {
          logger.log('BUFFER_LOAD_OK_FILE_BYTES', `byteLength=${u8.byteLength}`);
          return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
        }
      }
    } catch (e) {
      logger.warn('BUFFER_LOAD_FILE_BYTES_FAIL', e.message);
    }
  }

  // পদ্ধতি ৩: Base64 ফলব্যাক
  const legacyFS = getLegacyFileSystem();
  if (typeof legacyFS.readAsStringAsync === 'function') {
    logger.log('BUFFER_LOAD_TRY_BASE64', 'Base64 পদ্ধতিতে ফাইল পড়া হচ্ছে...');
    const base64Str = await legacyFS.readAsStringAsync(localModelUri, {
      encoding: 'base64',
    });
    const u8 = decodeBase64ToUint8Array(base64Str);
    if (u8 && u8.byteLength > 1000000) {
      logger.log('BUFFER_LOAD_OK_BASE64', `byteLength=${u8.byteLength}`);
      return u8.buffer;
    }
  }

  throw new Error('মডেল ফাইল থেকে ArrayBuffer তৈরি করা যায়নি।');
}

// MobileFaceNet (.tflite) মডেলটি মেমোরিতে লোড করে ক্যাশ রাখা
async function getMobileFaceNetModel(logger, report) {
  if (cachedTfliteModel) {
    logger.log('TFLITE_MODEL_MEMORY_HIT', 'মডেল আগে থেকেই RAM-এ লোড করা আছে');
    return cachedTfliteModel;
  }

  if (!modelLoadPromise) {
    modelLoadPromise = (async () => {
      const localModelUri = await resolveLocalModelFileUri(logger, report);
      const modelBuffer = await loadMobileFaceNetArrayBuffer(localModelUri, logger);

      logger.log('TFLITE_CREATE_MODEL_START', `bufferBytes=${modelBuffer.byteLength}`);
      try {
        const { NitroModules } = require('react-native-nitro-modules');
        if (NitroModules && typeof NitroModules.createHybridObject === 'function') {
          const tfliteModule = NitroModules.createHybridObject('TfliteModule');
          if (tfliteModule && typeof tfliteModule.createModel === 'function') {
            const model = await tfliteModule.createModel(modelBuffer, []);
            if (model) {
              logger.log(
                'TFLITE_CREATE_MODEL_OK_NITRO',
                `Nitro TfliteModule দিয়ে মডেল তৈরি সম্পন্ন | inputs=${JSON.stringify(model.inputs || [])}`
              );
              cachedTfliteModel = model;
              return model;
            }
          }
        }
      } catch (nitroErr) {
        logger.warn('TFLITE_NITRO_FALLBACK', nitroErr.message);
      }

      logger.log('TFLITE_CREATE_MODEL_FALLBACK', `loadTensorflowModel({ url: ${localModelUri} })`);
      const model = await loadTensorflowModel({ url: localModelUri });
      logger.log('TFLITE_CREATE_MODEL_OK_FALLBACK', 'মডেল তৈরি সম্পন্ন');
      cachedTfliteModel = model;
      return model;
    })().catch((err) => {
      modelLoadPromise = null;
      throw err;
    });
  }
  return modelLoadPromise;
}

// ব্যাকগ্রাউন্ডে মডেল প্রি-লোড (Warm-up) করার ঐচ্ছিক ফাংশন
export async function preloadFaceModel() {
  const logger = createStepLogger('WARMUP');
  try {
    await getMobileFaceNetModel(logger, () => {});
    logger.log('WARMUP_DONE', `মোট সময়: ${logger.getTotalMs()}ms`);
  } catch (e) {
    logger.warn('WARMUP_SKIPPED', e.message);
  } finally {
    logger.stop();
  }
}

// ছবির আসল পিক্সেল মাপ (width, height) জানা
function getImageDimensions(uri) {
  return new Promise((resolve, reject) => {
    Image.getSize(
      uri,
      (width, height) => resolve({ width, height }),
      (err) => reject(err)
    );
  });
}

// ---------- 112x112 Baseline JPEG ডিকোডার (RGB পিক্সেল টেনসর তৈরির জন্য) ----------

const DCT_ZIGZAG = new Uint8Array([
   0,  1,  8, 16,  9,  2,  3, 10,
  17, 24, 32, 25, 18, 11,  4,  5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13,  6,  7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
]);

const IDCT_COS = (() => {
  const table = new Float32Array(64);
  for (let u = 0; u < 8; u += 1) {
    const cu = u === 0 ? 1 / Math.SQRT2 : 1;
    for (let x = 0; x < 8; x += 1) {
      table[u * 8 + x] = cu * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
    }
  }
  return table;
})();

function buildHuffmanTable(codeLengths, values) {
  let k = 0;
  const code = [];
  let p = 0;
  for (let i = 1; i <= 16; i += 1) {
    for (let j = 1; j <= codeLengths[i]; j += 1) {
      code[p] = k;
      p += 1;
      k += 1;
    }
    k <<= 1;
  }

  const maxCode = new Int32Array(18).fill(-1);
  const minCode = new Int32Array(18).fill(0);
  const valPtr = new Int32Array(18).fill(0);
  p = 0;
  for (let i = 1; i <= 16; i += 1) {
    if (codeLengths[i] !== 0) {
      valPtr[i] = p;
      minCode[i] = code[p];
      p += codeLengths[i] - 1;
      maxCode[i] = code[p];
      p += 1;
    }
  }
  return { maxCode, minCode, valPtr, values };
}

function idct8x8(zzBlock, quantTable, outBlock) {
  const dequant = new Float32Array(64);
  for (let i = 0; i < 64; i += 1) {
    dequant[DCT_ZIGZAG[i]] = zzBlock[i] * quantTable[i];
  }

  const tmp = new Float32Array(64);
  for (let y = 0; y < 8; y += 1) {
    const yOff = y * 8;
    for (let u = 0; u < 8; u += 1) {
      let sum = 0;
      for (let v = 0; v < 8; v += 1) {
        sum += dequant[v * 8 + u] * IDCT_COS[v * 8 + y];
      }
      tmp[yOff + u] = sum;
    }
  }

  for (let y = 0; y < 8; y += 1) {
    const yOff = y * 8;
    for (let x = 0; x < 8; x += 1) {
      let sum = 0;
      for (let u = 0; u < 8; u += 1) {
        sum += tmp[yOff + u] * IDCT_COS[u * 8 + x];
      }
      const val = Math.round(sum * 0.25 + 128);
      outBlock[yOff + x] = val < 0 ? 0 : val > 255 ? 255 : val;
    }
  }
}

function decodeBaselineJpeg(bytes) {
  if (!bytes || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return null;
  }

  let offset = 2;
  const quantTables = {};
  const huffDC = {};
  const huffAC = {};
  let frame = null;
  let restartInterval = 0;

  const readUint16 = () => {
    const val = (bytes[offset] << 8) | bytes[offset + 1];
    offset += 2;
    return val;
  };

  while (offset < bytes.length - 1) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.length) break;
    const marker = bytes[offset];
    offset += 1;

    if (marker === 0xd9) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;

    if (marker === 0xdb) {
      const len = readUint16();
      const end = offset + len - 2;
      while (offset < end) {
        const info = bytes[offset++];
        const precision = info >> 4;
        const id = info & 0x0f;
        const qt = new Int32Array(64);
        for (let i = 0; i < 64; i += 1) {
          qt[i] = precision === 0 ? bytes[offset++] : readUint16();
        }
        quantTables[id] = qt;
      }
    } else if (marker === 0xc0 || marker === 0xc1) {
      const len = readUint16();
      const precision = bytes[offset++];
      const height = readUint16();
      const width = readUint16();
      const numComponents = bytes[offset++];
      const components = [];
      let maxH = 1;
      let maxV = 1;
      for (let i = 0; i < numComponents; i += 1) {
        const id = bytes[offset++];
        const sampling = bytes[offset++];
        const h = sampling >> 4;
        const v = sampling & 0x0f;
        const qtId = bytes[offset++];
        if (h > maxH) maxH = h;
        if (v > maxV) maxV = v;
        components.push({ id, h, v, qtId });
      }
      frame = { precision, width, height, components, maxH, maxV };
    } else if (marker === 0xc4) {
      const len = readUint16();
      const end = offset + len - 2;
      while (offset < end) {
        const info = bytes[offset++];
        const tc = info >> 4;
        const th = info & 0x0f;
        const lengths = new Uint8Array(17);
        let total = 0;
        for (let i = 1; i <= 16; i += 1) {
          lengths[i] = bytes[offset++];
          total += lengths[i];
        }
        const vals = bytes.subarray(offset, offset + total);
        offset += total;
        const table = buildHuffmanTable(lengths, vals);
        if (tc === 0) huffDC[th] = table;
        else huffAC[th] = table;
      }
    } else if (marker === 0xdd) {
      readUint16();
      restartInterval = readUint16();
    } else if (marker === 0xda) {
      const len = readUint16();
      const ns = bytes[offset++];
      const scanComponents = [];
      for (let i = 0; i < ns; i += 1) {
        const cs = bytes[offset++];
        const tdta = bytes[offset++];
        const td = tdta >> 4;
        const ta = tdta & 0x0f;
        const comp = frame.components.find((c) => c.id === cs);
        scanComponents.push({ comp, td, ta, pred: 0 });
      }
      offset += 3;

      if (!frame || !frame.width || !frame.height) return null;

      let bitsData = 0;
      let bitsCount = 0;

      const readBit = () => {
        if (bitsCount === 0) {
          if (offset >= bytes.length) return 0;
          let b = bytes[offset++];
          if (b === 0xff) {
            const next = bytes[offset];
            if (next === 0x00) {
              offset += 1;
            } else if (next >= 0xd0 && next <= 0xd7) {
              offset += 1;
              b = bytes[offset++];
            }
          }
          bitsData = b;
          bitsCount = 8;
        }
        bitsCount -= 1;
        return (bitsData >> bitsCount) & 1;
      };

      const readBits = (n) => {
        let res = 0;
        for (let i = 0; i < n; i += 1) {
          res = (res << 1) | readBit();
        }
        return res;
      };

      const receiveExtend = (n) => {
        if (n === 0) return 0;
        const vt = 1 << (n - 1);
        let v = readBits(n);
        if (v < vt) {
          v += (-1 << n) + 1;
        }
        return v;
      };

      const decodeHuffman = (table) => {
        let code = 0;
        for (let i = 1; i <= 16; i += 1) {
          code = (code << 1) | readBit();
          if (table.maxCode[i] >= 0 && code <= table.maxCode[i]) {
            const idx = table.valPtr[i] + (code - table.minCode[i]);
            return table.values[idx];
          }
        }
        return 0;
      };

      const mcuWidth = frame.maxH * 8;
      const mcuHeight = frame.maxV * 8;
      const mcusX = Math.ceil(frame.width / mcuWidth);
      const mcusY = Math.ceil(frame.height / mcuHeight);

      const outW = mcusX * mcuWidth;
      const outH = mcusY * mcuHeight;
      const planeY = new Uint8Array(outW * outH).fill(128);
      const planeCb = new Uint8Array(outW * outH).fill(128);
      const planeCr = new Uint8Array(outW * outH).fill(128);

      const zz = new Int32Array(64);
      const blockPixels = new Uint8Array(64);
      let mcuCount = 0;

      for (let my = 0; my < mcusY; my += 1) {
        for (let mx = 0; mx < mcusX; mx += 1) {
          if (restartInterval > 0 && mcuCount > 0 && mcuCount % restartInterval === 0) {
            bitsCount = 0;
            for (let c = 0; c < scanComponents.length; c += 1) {
              scanComponents[c].pred = 0;
            }
            if (offset < bytes.length - 1 && bytes[offset] === 0xff && bytes[offset + 1] >= 0xd0 && bytes[offset + 1] <= 0xd7) {
              offset += 2;
            }
          }

          for (let cIdx = 0; cIdx < scanComponents.length; cIdx += 1) {
            const sc = scanComponents[cIdx];
            const comp = sc.comp;
            const qt = quantTables[comp.qtId];
            const dcTable = huffDC[sc.td];
            const acTable = huffAC[sc.ta];
            const scaleX = frame.maxH / comp.h;
            const scaleY = frame.maxV / comp.v;

            const targetPlane =
              cIdx === 0 ? planeY : cIdx === 1 ? planeCb : planeCr;

            for (let v = 0; v < comp.v; v += 1) {
              for (let h = 0; h < comp.h; h += 1) {
                zz.fill(0);
                const s = decodeHuffman(dcTable);
                const diff = receiveExtend(s);
                sc.pred += diff;
                zz[0] = sc.pred;

                let k = 1;
                while (k < 64) {
                  const rs = decodeHuffman(acTable);
                  const r = rs >> 4;
                  const ssss = rs & 0x0f;
                  if (ssss === 0) {
                    if (r === 15) {
                      k += 16;
                    } else {
                      break;
                    }
                  } else {
                    k += r;
                    if (k < 64) {
                      zz[k] = receiveExtend(ssss);
                      k += 1;
                    }
                  }
                }

                idct8x8(zz, qt, blockPixels);

                const baseX = mx * mcuWidth + h * 8 * scaleX;
                const baseY = my * mcuHeight + v * 8 * scaleY;

                for (let by = 0; by < 8; by += 1) {
                  for (let bx = 0; bx < 8; bx += 1) {
                    const pix = blockPixels[by * 8 + bx];
                    for (let sy = 0; sy < scaleY; sy += 1) {
                      const py = baseY + by * scaleY + sy;
                      const rowOff = py * outW;
                      for (let sx = 0; sx < scaleX; sx += 1) {
                        targetPlane[rowOff + baseX + bx * scaleX + sx] = pix;
                      }
                    }
                  }
                }
              }
            }
          }
          mcuCount += 1;
        }
      }

      const isGrayscale = scanComponents.length === 1;
      const rgb = new Uint8Array(frame.width * frame.height * 3);
      let dst = 0;
      for (let y = 0; y < frame.height; y += 1) {
        const rowOff = y * outW;
        for (let x = 0; x < frame.width; x += 1) {
          const idx = rowOff + x;
          const Y = planeY[idx];
          if (isGrayscale) {
            rgb[dst] = Y;
            rgb[dst + 1] = Y;
            rgb[dst + 2] = Y;
          } else {
            const Cb = planeCb[idx] - 128;
            const Cr = planeCr[idx] - 128;

            const r = Math.round(Y + 1.402 * Cr);
            const g = Math.round(Y - 0.344136 * Cb - 0.714136 * Cr);
            const b = Math.round(Y + 1.772 * Cb);

            rgb[dst] = r < 0 ? 0 : r > 255 ? 255 : r;
            rgb[dst + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
            rgb[dst + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
          }
          dst += 3;
        }
      }

      return { width: frame.width, height: frame.height, rgb };
    } else if (marker !== 0xc2) {
      const len = readUint16();
      offset += len - 2;
    } else {
      return null;
    }
  }

  return null;
}

// 112x112 RGB পিক্সেল থেকে MobileFaceNet ইনপুট টেনসর [1, 112, 112, 3] তৈরি: (pixel - 127.5) / 128.0
function buildMobileFaceNetInputTensor(decoded) {
  const { width, height, rgb } = decoded;
  const totalPixels = MODEL_INPUT_SIZE * MODEL_INPUT_SIZE;
  const tensor = new Float32Array(totalPixels * 3);

  for (let y = 0; y < MODEL_INPUT_SIZE; y += 1) {
    const srcY = Math.min(height - 1, Math.floor((y * height) / MODEL_INPUT_SIZE));
    for (let x = 0; x < MODEL_INPUT_SIZE; x += 1) {
      const srcX = Math.min(width - 1, Math.floor((x * width) / MODEL_INPUT_SIZE));
      const srcIdx = (srcY * width + srcX) * 3;
      const dstIdx = (y * MODEL_INPUT_SIZE + x) * 3;

      tensor[dstIdx] = (rgb[srcIdx] - 127.5) / 128.0;
      tensor[dstIdx + 1] = (rgb[srcIdx + 1] - 127.5) / 128.0;
      tensor[dstIdx + 2] = (rgb[srcIdx + 2] - 127.5) / 128.0;
    }
  }

  return tensor;
}

// TFLite মডেলের আউটপুট (ArrayBuffer বা TypedArray) থেকে সাধারণ JS নাম্বার অ্যারে বের করা
function extractFloatArrayFromModelOutput(firstOutput) {
  if (!firstOutput) return [];
  if (firstOutput instanceof ArrayBuffer) {
    return Array.from(new Float32Array(firstOutput));
  }
  if (ArrayBuffer.isView(firstOutput)) {
    const count = Math.floor(firstOutput.byteLength / 4);
    const view = new Float32Array(firstOutput.buffer, firstOutput.byteOffset, count);
    return Array.from(view);
  }
  if (Array.isArray(firstOutput)) {
    return firstOutput;
  }
  return [];
}

/**
 * ছবির URI থেকে অন-ডিভাইস AI মডেল (ML Kit Face Detection + MobileFaceNet TFLite) চালিয়ে
 * ১২৮-মাত্রার বায়োমেট্রিক ফেস ভেক্টর বের করে এবং প্রতিটি ধাপের লগ টার্মিনালে পাঠায়।
 */
export async function extractFaceVectorFromImage(imageUri, onProgress) {
  const jobId = Math.floor(1000 + Math.random() * 9000);
  const logger = createStepLogger(`JOB-${jobId}`);

  logger.log('PIPELINE_START', `imageUri=${imageUri || 'NULL'}`);

  if (!imageUri) {
    logger.stop();
    return { ok: false, reason: 'NO_IMAGE', message: 'কোনো ছবি দেওয়া হয়নি।' };
  }

  const report = (msg) => {
    if (typeof onProgress === 'function') {
      try {
        onProgress(msg);
      } catch (_) {}
    }
  };

  try {
    if (customModelExtractor) {
      logger.log('CUSTOM_EXTRACTOR_START', 'কাস্টম এক্সট্র্যাক্টর চালানো হচ্ছে');
      const rawVector = await customModelExtractor(imageUri);
      const normalized = normalizeVector(rawVector);
      if (normalized) {
        logger.log('CUSTOM_EXTRACTOR_DONE', `মোট সময়: ${logger.getTotalMs()}ms`);
        logger.stop();
        return { ok: true, vector: normalized, durationMs: logger.getTotalMs() };
      }
    }

    // ধাপ ১: ML Kit দিয়ে ছবিতে মুখ শনাক্ত করা
    report('১/৪: মুখ শনাক্ত করা হচ্ছে...');
    logger.log('STEP_1_MLKIT_DETECT_START', 'FaceDetection.detect কল করা হচ্ছে...');
    const faces = await withTimeout(
      FaceDetection.detect(imageUri, {
        performanceMode: 'fast',
        landmarkMode: 'none',
        contourMode: 'none',
        classificationMode: 'none',
        minFaceSize: 0.15,
      }),
      12000,
      'ML Kit মুখ শনাক্তকরণে ১২ সেকেন্ডের বেশি সময় লাগছে।'
    );
    logger.log('STEP_1_MLKIT_DETECT_DONE', `শনাক্তকৃত মুখের সংখ্যা: ${Array.isArray(faces) ? faces.length : 0}`);

    if (!Array.isArray(faces) || faces.length === 0) {
      logger.stop();
      return {
        ok: false,
        reason: 'NO_FACE',
        message: 'ছবিতে কোনো মুখ শনাক্ত করা যায়নি। মুখ সোজা রেখে স্পষ্ট ছবি তুলুন।',
      };
    }

    if (faces.length > 1) {
      logger.stop();
      return {
        ok: false,
        reason: 'MULTIPLE_FACES',
        message: 'ছবিতে একাধিক মুখ পাওয়া গেছে। ফ্রেমে শুধু একজনের মুখ রাখুন।',
      };
    }

    const faceFrame = faces[0].frame;
    if (!faceFrame || faceFrame.width <= 0 || faceFrame.height <= 0) {
      logger.stop();
      return {
        ok: false,
        reason: 'INVALID_FACE_BOX',
        message: 'মুখের মাপ সঠিকভাবে পাওয়া যায়নি। আবার চেষ্টা করুন।',
      };
    }

    logger.log(
      'STEP_1_FACE_BOX',
      `left=${Math.round(faceFrame.left)}, top=${Math.round(faceFrame.top)}, w=${Math.round(faceFrame.width)}, h=${Math.round(faceFrame.height)}`
    );

    // ধাপ ২: ছবির আসল মাপ নিয়ে মুখের অংশটুকু কেটে 112x112 করা
    report('২/৪: মুখের অংশ কেটে 112x112 করা হচ্ছে...');
    logger.log('STEP_2_IMAGE_DIMENSIONS_START', 'Image.getSize কল করা হচ্ছে...');
    const { width: imgW, height: imgH } = await withTimeout(
      getImageDimensions(imageUri),
      6000,
      'ছবির মাপ পড়তে বেশি সময় লাগছে।'
    );
    logger.log('STEP_2_IMAGE_DIMENSIONS_DONE', `আসল মাপ: ${imgW}x${imgH}`);

    const padX = faceFrame.width * 0.12;
    const padY = faceFrame.height * 0.12;

    const originX = Math.max(0, Math.floor(faceFrame.left - padX));
    const originY = Math.max(0, Math.floor(faceFrame.top - padY));
    const right = Math.min(imgW, Math.ceil(faceFrame.left + faceFrame.width + padX));
    const bottom = Math.min(imgH, Math.ceil(faceFrame.top + faceFrame.height + padY));

    const cropWidth = Math.max(16, right - originX);
    const cropHeight = Math.max(16, bottom - originY);

    logger.log('STEP_2_CROP_START', `crop=(${originX},${originY},${cropWidth}x${cropHeight}) -> 112x112`);
    const croppedFace = await withTimeout(
      ImageManipulator.manipulateAsync(
        imageUri,
        [
          { crop: { originX, originY, width: cropWidth, height: cropHeight } },
          { resize: { width: MODEL_INPUT_SIZE, height: MODEL_INPUT_SIZE } },
        ],
        { compress: 0.95, format: ImageManipulator.SaveFormat.JPEG }
      ),
      8000,
      'ছবি ক্রপ করতে বেশি সময় লাগছে।'
    );
    logger.log('STEP_2_CROP_DONE', `croppedUri=${croppedFace.uri}`);

    // ধাপ ৩: 112x112 ক্রপ করা মুখের পিক্সেল থেকে Float32 টেনসর এবং তার ArrayBuffer তৈরি
    report('৩/৪: মুখের পিক্সেল ডেটা তৈরি হচ্ছে...');
    logger.log('STEP_3_READ_JPEG_START', 'ক্রপ করা ছবির বাইট পড়া হচ্ছে...');
    const bytes = await readSmallImageBytes(croppedFace.uri);
    logger.log('STEP_3_READ_JPEG_DONE', `JPEG বাইট সাইজ: ${bytes.length} bytes`);

    logger.log('STEP_3_DECODE_JPEG_START', 'Baseline JPEG ডিকোড শুরু...');
    const decoded = decodeBaselineJpeg(bytes);
    if (!decoded) {
      logger.error('STEP_3_DECODE_JPEG_FAIL', 'decodeBaselineJpeg null রিটার্ন করেছে');
      logger.stop();
      return {
        ok: false,
        reason: 'DECODE_ERROR',
        message: 'মুখের পিক্সেল ডেটা প্রক্রিয়াকরণ করা যায়নি।',
      };
    }
    logger.log('STEP_3_DECODE_JPEG_DONE', `ডিকোড সম্পন্ন: ${decoded.width}x${decoded.height}`);

    const inputTensor = buildMobileFaceNetInputTensor(decoded);
    const inputArrayBuffer = inputTensor.buffer;
    logger.log(
      'STEP_3_TENSOR_READY',
      `Float32Array দৈর্ঘ্য: ${inputTensor.length}, ArrayBuffer byteLength: ${inputArrayBuffer.byteLength}`
    );

    // ধাপ ৪: MobileFaceNet TFLite মডেল লোড ও ১২৮-মাত্রার বায়োমেট্রিক ভেক্টর বের করা
    report('৪/৪: AI মডেল চালিয়ে ভেক্টর বের করা হচ্ছে...');
    const model = await getMobileFaceNetModel(logger, report);

    logger.log('STEP_4_MODEL_RUN_START', `model.run([ArrayBuffer(${inputArrayBuffer.byteLength} bytes)]) শুরু...`);
    const outputs = await withTimeout(
      Promise.resolve().then(() => model.run([inputArrayBuffer])),
      10000,
      'AI ভেক্টর তৈরিতে ১০ সেকেন্ডের বেশি সময় লাগছে।'
    );

    const rawEmbedding = extractFloatArrayFromModelOutput(outputs && outputs[0]);
    logger.log(
      'STEP_4_MODEL_RUN_DONE',
      `আউটপুট সংখ্যা: ${outputs ? outputs.length : 0}, ভেক্টর মাত্রা: ${rawEmbedding.length}`
    );

    if (rawEmbedding.length === 0) {
      logger.stop();
      return {
        ok: false,
        reason: 'INFERENCE_EMPTY',
        message: 'AI মডেল থেকে ভেক্টর পাওয়া যায়নি।',
      };
    }

    const normalized = normalizeVector(rawEmbedding);

    if (!normalized) {
      logger.stop();
      return {
        ok: false,
        reason: 'NORMALIZE_FAILED',
        message: 'ভেক্টর সঠিক ফরম্যাটে তৈরি হয়নি।',
      };
    }

    const totalMs = logger.getTotalMs();
    logger.log(
      'PIPELINE_SUCCESS',
      `সম্পূর্ণ সফল! মোট সময়: ${totalMs}ms | নমুনা ভেক্টর: [${normalized.slice(0, 4).join(', ')}...]`
    );
    logger.stop();

    return {
      ok: true,
      vector: normalized,
      durationMs: totalMs,
    };
  } catch (error) {
    logger.error('PIPELINE_FAILED', error);
    logger.stop();
    return {
      ok: false,
      reason: 'AI_ERROR',
      message: error && error.message ? error.message : 'AI মুখ শনাক্তকরণে সমস্যা হয়েছে।',
    };
  }
}
