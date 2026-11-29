// এডিট/ক্রপ করা ছবির আসল RGB পিক্সেল ডিকোড করে ১২৮-মাত্রার মুখের ভেক্টর তৈরি করার মডিউল
// কোনো বাড়তি নেটিভ প্যাকেজ ছাড়াই বিশুদ্ধ JavaScript-এ JPEG পিক্সেল ডিকোড করে ভেক্টর বের করা হয়

const VECTOR_DIM = 128;
let customModelExtractor = null;

/**
 * প্রজেক্টে কাস্টম অন-ডিভাইস TFLite / MLKit মডেল লোড করা থাকলে এখান থেকে রেজিস্টার করা যাবে।
 */
export function registerFaceModelExtractor(extractorFn) {
  customModelExtractor = typeof extractorFn === 'function' ? extractorFn : null;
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

// ছবির URI থেকে বাইনারি বাইট পড়া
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

// ---------- বিশুদ্ধ JavaScript JPEG পিক্সেল ডিকোডার ----------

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
  let si = 1;
  let p = 0;
  for (let i = 1; i <= 16; i += 1) {
    for (let j = 1; j <= codeLengths[i]; j += 1) {
      code[p] = k;
      p += 1;
      k += 1;
    }
    k <<= 1;
    si += 1;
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

// Baseline JPEG বাইট থেকে আসল RGB পিক্সেল অ্যারে বের করা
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

    if (marker === 0xd9) break; // EOI
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;

    if (marker === 0xdb) {
      // DQT
      const len = readUint16();
      const end = offset + len - 2;
      while (offset < end) {
        const info = bytes[offset];
        offset += 1;
        const precision = info >> 4;
        const id = info & 0x0f;
        const qt = new Int32Array(64);
        for (let i = 0; i < 64; i += 1) {
          qt[i] = precision === 0 ? bytes[offset++] : readUint16();
        }
        quantTables[id] = qt;
      }
    } else if (marker === 0xc0 || marker === 0xc1) {
      // SOF0 / SOF1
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
      // DHT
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
      // DRI
      readUint16();
      restartInterval = readUint16();
    } else if (marker === 0xda) {
      // SOS (Scan Data)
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
      offset += 3; // Ss, Se, AhAl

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

      const rgb = new Uint8Array(frame.width * frame.height * 3);
      let dst = 0;
      for (let y = 0; y < frame.height; y += 1) {
        const rowOff = y * outW;
        for (let x = 0; x < frame.width; x += 1) {
          const idx = rowOff + x;
          const Y = planeY[idx];
          const Cb = planeCb[idx] - 128;
          const Cr = planeCr[idx] - 128;

          const r = Math.round(Y + 1.402 * Cr);
          const g = Math.round(Y - 0.344136 * Cb - 0.714136 * Cr);
          const b = Math.round(Y + 1.772 * Cb);

          rgb[dst] = r < 0 ? 0 : r > 255 ? 255 : r;
          rgb[dst + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
          rgb[dst + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
          dst += 3;
        }
      }

      return { width: frame.width, height: frame.height, rgb };
    } else if (marker !== 0xc2) {
      // অন্যান্য মার্কার (APP0-15, COM ইত্যাদি) এড়িয়ে যাওয়া
      const len = readUint16();
      offset += len - 2;
    } else {
      return null;
    }
  }

  return null;
}

// ডিকোড করা RGB পিক্সেল থেকে মুখের কেন্দ্রীয় অংশের ১২৮-মাত্রার ভেক্টর তৈরি
function buildVisualFaceDescriptor(decoded) {
  const { width, height, rgb } = decoded;
  if (!width || !height || !rgb) return null;

  // ছবির কেন্দ্রীয় মুখের অংশ (x: 18%-82%, y: 12%-84%) নেওয়া, যাতে বাইরের ব্যাকগ্রাউন্ড কম প্রভাব ফেলে
  const x0 = Math.floor(width * 0.18);
  const x1 = Math.max(x0 + 8, Math.floor(width * 0.82));
  const y0 = Math.floor(height * 0.12);
  const y1 = Math.max(y0 + 8, Math.floor(height * 0.84));
  const boxW = x1 - x0;
  const boxH = y1 - y0;

  // ৮×৮ = ৬৪টি গ্রিড সেলের গড় R, G, B এবং Luminance বের করা
  const GRID = 8;
  const cellL = new Float32Array(GRID * GRID);
  const cellRG = new Float32Array(GRID * GRID);
  const cellBG = new Float32Array(GRID * GRID);

  let totalL = 0;
  for (let gy = 0; gy < GRID; gy += 1) {
    const sy0 = y0 + Math.floor((gy * boxH) / GRID);
    const sy1 = Math.max(sy0 + 1, y0 + Math.floor(((gy + 1) * boxH) / GRID));

    for (let gx = 0; gx < GRID; gx += 1) {
      const sx0 = x0 + Math.floor((gx * boxW) / GRID);
      const sx1 = Math.max(sx0 + 1, x0 + Math.floor(((gx + 1) * boxW) / GRID));

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let count = 0;

      for (let py = sy0; py < sy1; py += 1) {
        const rowOff = py * width * 3;
        for (let px = sx0; px < sx1; px += 1) {
          const pOff = rowOff + px * 3;
          sumR += rgb[pOff];
          sumG += rgb[pOff + 1];
          sumB += rgb[pOff + 2];
          count += 1;
        }
      }

      const avgR = count > 0 ? sumR / count : 0;
      const avgG = count > 0 ? sumG / count : 0;
      const avgB = count > 0 ? sumB / count : 0;
      const lum = 0.299 * avgR + 0.587 * avgG + 0.114 * avgB;

      const idx = gy * GRID + gx;
      cellL[idx] = lum;
      cellRG[idx] = (avgR - avgG) / (lum + 20);
      cellBG[idx] = (avgB - avgG) / (lum + 20);
      totalL += lum;
    }
  }

  const meanL = totalL / (GRID * GRID);
  let varL = 0;
  for (let i = 0; i < GRID * GRID; i += 1) {
    const d = cellL[i] - meanL;
    varL += d * d;
  }
  const stdL = Math.sqrt(varL / (GRID * GRID)) + 1.0;

  const features = [];

  // ১) ০..৬৩ (৬৪ মাত্রা): আলোর পার্থক্য-নিরপেক্ষ মুখের উজ্জ্বলতা কাঠামো
  for (let i = 0; i < 64; i += 1) {
    features.push((cellL[i] - meanL) / stdL);
  }

  // ২) ৬৪..৯৫ (৩২ মাত্রা): অনুভূমিক ও উল্লম্ব কনট্রাস্ট গ্রেডিয়েন্ট (চোখ, ভ্রু, নাক, ঠোঁটের গঠন)
  for (let gy = 0; gy < 8; gy += 2) {
    for (let gx = 0; gx < 8; gx += 2) {
      const c = gy * 8 + gx;
      const right = gy * 8 + Math.min(7, gx + 1);
      const down = Math.min(7, gy + 1) * 8 + gx;
      features.push(((cellL[right] - cellL[c]) / stdL) * 1.2);
      features.push(((cellL[down] - cellL[c]) / stdL) * 1.2);
    }
  }

  // ৩) ৯৬..১২৭ (৩২ মাত্রা): ৪×৪ সাব-গ্রিডের স্কিন-টোন ও রঙের অনুপাত
  for (let gy = 0; gy < 8; gy += 2) {
    for (let gx = 0; gx < 8; gx += 2) {
      const idx = gy * 8 + gx;
      features.push(cellRG[idx] * 2.0);
      features.push(cellBG[idx] * 2.0);
    }
  }

  return normalizeVector(features);
}

/**
 * এডিট/ক্রপ করা ছবির URI থেকে ১২৮-মাত্রার ফেস ভেক্টর বের করে।
 */
export async function extractFaceVectorFromImage(imageUri) {
  if (!imageUri) {
    return { ok: false, reason: 'NO_IMAGE', message: 'কোনো ছবি দেওয়া হয়নি।' };
  }

  try {
    if (customModelExtractor) {
      const rawVector = await customModelExtractor(imageUri);
      const normalized = normalizeVector(rawVector);
      if (normalized) {
        return { ok: true, vector: normalized };
      }
    }

    const bytes = await readImageBytes(imageUri);
    const decoded = decodeBaselineJpeg(bytes);
    if (!decoded) {
      return {
        ok: false,
        reason: 'UNSUPPORTED_FORMAT',
        message: 'ছবিটি ডিকোড করা যায়নি। অনুগ্রহ করে JPG ছবি ব্যবহার করুন।',
      };
    }

    const descriptor = buildVisualFaceDescriptor(decoded);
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
