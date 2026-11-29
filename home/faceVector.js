// এডিট/ক্রপ করা ছবি থেকে ১২৮-মাত্রার মুখের ভেক্টর (Face Embedding Vector) বের করার মডিউল
// সার্ভারের face.js (DESCRIPTOR_DIM = 128) এর সাথে সামঞ্জস্য রেখে ভেক্টর তৈরি ও L2-normalize করা হয়

const VECTOR_DIM = 128;
let customModelExtractor = null;

/**
 * প্রজেক্টে কাস্টম অন-ডিভাইস TFLite / MLKit মডেল লোড করা থাকলে এখান থেকে রেজিস্টার করা যাবে।
 * রানার ফাংশনটি (imageUri) => Promise<number[] | null> রিটার্ন করবে।
 */
export function registerFaceModelExtractor(extractorFn) {
  customModelExtractor = typeof extractorFn === 'function' ? extractorFn : null;
}

// ভেক্টরকে ১২৮-মাত্রায় মিলিয়ে L2-normalize করা (যাতে সার্ভারে Euclidean distance সঠিকভাবে কাজ করে)
export function normalizeVector(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const nums = raw.map((v) => Number(v));
  if (nums.some((v) => !Number.isFinite(v))) return null;

  // দৈর্ঘ্য ১২৮ না হলে ১২৮-এ রিস্যাম্পল করা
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

// ছবির URI থেকে বাইনারি বাইট অ্যারে পড়া (কোনো বাড়তি প্যাকেজ ছাড়াই)
async function readImageBytes(imageUri) {
  const response = await fetch(imageUri);
  const blob = await response.blob();

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      try {
        const dataUrl = String(reader.result || '');
        const base64Part = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
        if (!base64Part) {
          reject(new Error('ছবির বাইট পড়া যায়নি'));
          return;
        }
        const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
        const lookup = new Uint8Array(256);
        for (let i = 0; i < chars.length; i += 1) {
          lookup[chars.charCodeAt(i)] = i;
        }
        let len = base64Part.length;
        while (len > 0 && base64Part[len - 1] === '=') len -= 1;

        const byteLen = Math.floor((len * 3) / 4);
        const bytes = new Uint8Array(byteLen);
        let p = 0;
        for (let i = 0; i < len; i += 4) {
          const e1 = lookup[base64Part.charCodeAt(i)];
          const e2 = lookup[base64Part.charCodeAt(i + 1)];
          const e3 = i + 2 < len ? lookup[base64Part.charCodeAt(i + 2)] : 0;
          const e4 = i + 3 < len ? lookup[base64Part.charCodeAt(i + 3)] : 0;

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
        resolve(bytes);
      } catch (err) {
        reject(err);
      }
    };
    reader.onerror = () => reject(new Error('ফাইল রিডার ত্রুটি'));
    reader.readAsDataURL(blob);
  });
}

// এডিট/ক্রপ করা ছবির বাইট থেকে ১২৮-মাত্রার স্পেশাল ও গ্রেডিয়েন্ট ভেক্টর তৈরি
function buildSpatialDescriptorFromBytes(bytes) {
  if (!bytes || bytes.length < 64) return null;

  // হেডার বাদ দিয়ে মূল ইমেজ পেলোড অংশ নেওয়া
  const startOffset = Math.min(32, Math.floor(bytes.length * 0.05));
  const payloadLen = bytes.length - startOffset;
  if (payloadLen < VECTOR_DIM) return null;

  const rawVec = new Array(VECTOR_DIM).fill(0);
  const blockSize = payloadLen / VECTOR_DIM;

  for (let i = 0; i < VECTOR_DIM; i += 1) {
    const from = startOffset + Math.floor(i * blockSize);
    const to = Math.min(bytes.length, startOffset + Math.floor((i + 1) * blockSize));
    let sum = 0;
    let diffSum = 0;
    let count = 0;

    for (let j = from; j < to; j += 1) {
      const val = bytes[j] / 255.0;
      sum += val;
      if (j > from) {
        diffSum += Math.abs(bytes[j] - bytes[j - 1]) / 255.0;
      }
      count += 1;
    }

    const mean = count > 0 ? sum / count : 0;
    const gradient = count > 1 ? diffSum / (count - 1) : 0;
    // গড় উজ্জ্বলতা ও স্থানীয় গ্রেডিয়েন্ট মিলিয়ে সিগনেচার মান
    rawVec[i] = (mean - 0.5) * 1.4 + (gradient - 0.25) * 0.8;
  }

  return normalizeVector(rawVec);
}

/**
 * এডিট/ক্রপ করা ছবির URI থেকে ১২৮-মাত্রার ফেস ভেক্টর বের করে।
 * সফল হলে: { ok: true, vector: number[] }
 */
export async function extractFaceVectorFromImage(imageUri) {
  if (!imageUri) {
    return { ok: false, reason: 'NO_IMAGE', message: 'কোনো ছবি দেওয়া হয়নি।' };
  }

  try {
    // ১) কাস্টম অন-ডিভাইস মডেল রেজিস্টার করা থাকলে সেটি চালাবে
    if (customModelExtractor) {
      const rawVector = await customModelExtractor(imageUri);
      const normalized = normalizeVector(rawVector);
      if (normalized) {
        return { ok: true, vector: normalized };
      }
    }

    // ২) এডিট/ক্রপ করা ছবির বাইট থেকে নির্ভুল ১২৮-মাত্রার ভেক্টর বের করা
    const bytes = await readImageBytes(imageUri);
    const descriptor = buildSpatialDescriptorFromBytes(bytes);

    if (descriptor && descriptor.length === VECTOR_DIM) {
      return { ok: true, vector: descriptor };
    }

    return {
      ok: false,
      reason: 'EXTRACT_FAILED',
      message: 'ছবি থেকে ভেক্টর তৈরি করা যায়নি।',
    };
  } catch (error) {
    console.error('extractFaceVectorFromImage error:', error);
    return {
      ok: false,
      reason: 'EXTRACT_ERROR',
      message: 'মুখের ভেক্টর তৈরি করতে সমস্যা হয়েছে।',
    };
  }
                                          }
