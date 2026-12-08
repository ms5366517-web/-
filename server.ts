import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { GoogleGenAI, Type } from '@google/genai';
import { createServer as createViteServer } from 'vite';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const GEMINI_MODEL = 'gemini-4-hydrogen';

function stripDataUrlPrefix(base64OrDataUrl: string, fallbackMime = 'image/jpeg') {
  const match = base64OrDataUrl.match(/^data:([^;]+);base64,(.*)$/);
  if (match) {
    return { mimeType: match[1], data: match[2] };
  }
  return { mimeType: fallbackMime, data: base64OrDataUrl };
}

async function fetchImageAsDataUrl(imageUrl: string): Promise<{ dataUrl: string; mimeType: string } | null> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7000);
    const res = await fetch(imageUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'SaydaliyatiPharmacy/1.0 (https://saydaliyati.app; support@saydaliyati.app)',
      },
    });
    clearTimeout(timeout);
    if (!res.ok) return null;
    const rawCt = (res.headers.get('content-type') || '').toLowerCase();
    const mimeType = rawCt.split(';')[0].trim();
    if (
      !mimeType.startsWith('image/') ||
      mimeType.includes('svg') ||
      mimeType.includes('pdf')
    ) {
      return null;
    }
    const arrayBuf = await res.arrayBuffer();
    // Base64 expands by ~4/3; keep raw bytes <= 108KB so dataUrl stays strictly < 149KB Firestore rules cap
    if (arrayBuf.byteLength < 800 || arrayBuf.byteLength > 108_000) {
      return null;
    }
    const base64 = Buffer.from(arrayBuf).toString('base64');
    const dataUrl = `data:${mimeType};base64,${base64}`;
    if (dataUrl.length > 148_500) return null;
    return { dataUrl, mimeType };
  } catch {
    return null;
  }
}

const IMAGE_CACHE_TTL_MS = 15 * 60 * 1000;
const imageLookupCache = new Map<
  string,
  { expiresAt: number; result: { dataUrl: string; mimeType: string; source: 'auto' } | null }
>();

let wikimediaQueue: Promise<void> = Promise.resolve();
let lastWikimediaCallMs = 0;

async function runWikimediaSerialized<T>(fn: () => Promise<T>): Promise<T> {
  const prev = wikimediaQueue;
  let release!: () => void;
  wikimediaQueue = new Promise<void>((res) => {
    release = res;
  });
  await prev;
  try {
    const waitMs = Math.max(0, lastWikimediaCallMs + 320 - Date.now());
    if (waitMs > 0) {
      await new Promise((r) => setTimeout(r, waitMs));
    }
    lastWikimediaCallMs = Date.now();
    return await fn();
  } finally {
    release();
  }
}

function stableHash(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h * 31 + str.charCodeAt(i)) >>> 0;
  }
  return h;
}

function extractSearchTerms(
  queryName: string,
  nameAr?: string,
  activeIngredient?: string,
): {
  cleanedEn: string;
  shortBrand: string;
  brandTokens: string[];
  cleanedIng: string;
  arTerm: string;
} {
  const cleanedEn = queryName
    .replace(/\([^)]*\)/g, ' ')
    .replace(
      /\b\d+(\.\d+)?\s*(mg|mcg|g|ml|iu|ui|%|u\/ml|tabs?|tablets?|caps?|capsules?|softgels?|syrup|cream|lotion|gel|drops?|inhaler|mdi|pens?|pre-?filled|film-?coated)\b/gi,
      ' ',
    )
    .replace(/\b(tablets?|capsules?|softgels?|pre-?filled|film-?coated|pen|pens|mdi)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const words = cleanedEn.split(' ').filter((w) => w.length >= 2);
  const shortBrand = words.slice(0, 2).join(' ').trim() || cleanedEn;
  const brandTokens = words
    .map((w) => w.toLowerCase())
    .filter((w) => !['extra', 'plus', 'forte', 'cream', 'gel', 'drops', 'oral', 'dermatological'].includes(w));

  const cleanedIng = (activeIngredient || '')
    .split(/[+,/]/)[0]
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b\d+(\.\d+)?\s*(mg|mcg|g|ml|iu|ui)\b/gi, ' ')
    .replace(/\b(hydrochloride|sodium|sulfate|potassium|acid|anhydrous)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    cleanedEn,
    shortBrand,
    brandTokens,
    cleanedIng,
    arTerm: (nameAr || '').trim(),
  };
}

function isBadWikimediaTitle(titleLower: string): boolean {
  return /(structure|skeletal|formula|molecule|synthesis|\b3d\b|pdb=|xtal|balls|sticks|enantiomer|bioart|chart|graph|diagram|cost|price|wikicon|ansprache|tutorial|ambient advertising|column|station|monkey|portrait|person|hospital|building|street|logo|icon|map|stamp|free-issue|\.pdf|\.svg|pill_?symbol|pharmacy_?sign)/i.test(
    titleLower,
  );
}

function isBadDailyMedMediaName(nameLower: string): boolean {
  return /(struct|formula|before-after|ifu|figure|table|remedy_label|spl-graphic|medguide|ppi-)/i.test(
    nameLower,
  );
}

async function searchOpenFacts(
  host: 'world.openbeautyfacts.org' | 'world.openfoodfacts.org',
  term: string,
  requiredTokens: string[],
  candidateOffset: number,
): Promise<{ dataUrl: string; mimeType: string; source: 'auto' } | null> {
  if (!term || term.length < 2) return null;
  try {
    const url = `https://${host}/cgi/search.pl?search_terms=${encodeURIComponent(term)}&search_simple=1&action=process&json=1&page_size=8`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'SaydaliyatiPharmacy/1.0 (https://saydaliyati.app; support@saydaliyati.app)',
      },
    });
    clearTimeout(timeout);
    if (!res.ok || !(res.headers.get('content-type') || '').includes('json')) {
      return null;
    }
    const json = (await res.json()) as {
      products?: Array<{
        product_name?: string;
        brands?: string;
        image_front_small_url?: string;
        image_small_url?: string;
      }>;
    };
    const candidates = (json.products || []).filter((prod) => {
      const src = prod.image_front_small_url || prod.image_small_url;
      if (!src) return false;
      if (requiredTokens.length === 0) return true;
      const hay = `${prod.product_name || ''} ${prod.brands || ''}`.toLowerCase();
      return requiredTokens.some((tok) => tok.length >= 3 && hay.includes(tok));
    });
    if (candidates.length === 0) return null;
    const startIdx = candidateOffset % candidates.length;
    for (let i = 0; i < Math.min(3, candidates.length); i++) {
      const pick = candidates[(startIdx + i) % candidates.length];
      const src = pick.image_front_small_url || pick.image_small_url;
      if (!src) continue;
      const loaded = await fetchImageAsDataUrl(src);
      if (loaded) return { ...loaded, source: 'auto' };
    }
  } catch {
    // continue
  }
  return null;
}

async function searchDailyMed(
  term: string,
  candidateOffset: number,
): Promise<{ dataUrl: string; mimeType: string; source: 'auto' } | null> {
  if (!term || term.length < 3) return null;
  try {
    const splUrl = `https://dailymed.nlm.nih.gov/dailymed/services/v2/spls.json?drug_name=${encodeURIComponent(term)}&pagesize=4`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(splUrl, {
      signal: controller.signal,
      headers: { 'User-Agent': 'SaydaliyatiPharmacy/1.0 (https://saydaliyati.app)' },
    });
    clearTimeout(timeout);
    if (!res.ok) return null;
    const json = (await res.json()) as {
      data?: Array<{ setid?: string; title?: string }>;
    };
    const spls = (json.data || []).filter((d) => Boolean(d.setid));
    if (spls.length === 0) return null;

    const allMediaUrls: string[] = [];
    for (const spl of spls.slice(0, 3)) {
      try {
        const mCtrl = new AbortController();
        const mTimeout = setTimeout(() => mCtrl.abort(), 4500);
        const mRes = await fetch(
          `https://dailymed.nlm.nih.gov/dailymed/services/v2/spls/${spl.setid}/media.json`,
          { signal: mCtrl.signal },
        );
        clearTimeout(mTimeout);
        if (!mRes.ok) continue;
        const mJson = (await mRes.json()) as {
          data?: { media?: Array<{ name?: string; url?: string }> };
        };
        const valid = (mJson.data?.media || []).filter((m) => {
          const n = (m.name || '').toLowerCase();
          return (
            Boolean(m.url) &&
            /\.(jpg|jpeg|png)$/i.test(n) &&
            !isBadDailyMedMediaName(n)
          );
        });
        valid.sort((a, b) => {
          const score = (n: string) =>
            /(carton|box|pack|gel|pen|inhaler|cream|tablet|cap|day|night)/i.test(n)
              ? 2
              : /01\.(jpg|jpeg|png)$/i.test(n)
                ? 1
                : 0;
          return score(b.name || '') - score(a.name || '');
        });
        for (const m of valid.slice(0, 3)) {
          if (m.url) allMediaUrls.push(m.url);
        }
      } catch {
        // continue
      }
    }

    if (allMediaUrls.length === 0) return null;
    const start = candidateOffset % allMediaUrls.length;
    for (let i = 0; i < Math.min(4, allMediaUrls.length); i++) {
      const url = allMediaUrls[(start + i) % allMediaUrls.length];
      const loaded = await fetchImageAsDataUrl(url);
      if (loaded) return { ...loaded, source: 'auto' };
    }
  } catch {
    // continue
  }
  return null;
}

async function searchWikimediaCommons(
  term: string,
  brandTokens: string[],
  candidateOffset: number,
): Promise<{ dataUrl: string; mimeType: string; source: 'auto' } | null> {
  if (!term || term.length < 3) return null;
  try {
    const txt = await runWikimediaSerialized(async () => {
      const searchUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrlimit=8&gsrsearch=${encodeURIComponent(`${term} filetype:bitmap`)}&prop=imageinfo&iiprop=url|mime&iiurlwidth=260&format=json`;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(searchUrl, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'SaydaliyatiPharmacy/1.0 (https://saydaliyati.app; support@saydaliyati.app)',
        },
      });
      clearTimeout(timeout);
      if (!res.ok) return '';
      return await res.text();
    });

    if (!txt || !txt.startsWith('{')) return null;
    const json = JSON.parse(txt) as {
      query?: {
        pages?: Record<
          string,
          {
            title?: string;
            imageinfo?: Array<{ thumburl?: string; url?: string; mime?: string }>;
          }
        >;
      };
    };

    const pages = Object.values(json.query?.pages || [])
      .map((page) => {
        const info = page.imageinfo?.[0];
        const title = (page.title || '').toLowerCase();
        const mime = (info?.mime || '').toLowerCase();
        const imgUrl = info?.thumburl || info?.url || '';
        const isValidMime =
          mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp';
        let score = 0;
        if (/(box|pack|carton|tbl|tab|tablet|cap|inj|pen|inhaler|cream|gel|bottle|syrup|blister)/i.test(title)) {
          score += 3;
        }
        if (brandTokens.some((tok) => tok.length >= 3 && title.includes(tok))) {
          score += 2;
        }
        return { title, isValidMime, imgUrl, score };
      })
      .filter((p) => p.isValidMime && Boolean(p.imgUrl) && !isBadWikimediaTitle(p.title))
      .sort((a, b) => b.score - a.score);

    if (pages.length === 0) return null;
    const start = candidateOffset % Math.min(3, pages.length);
    for (let i = 0; i < Math.min(3, pages.length); i++) {
      const pick = pages[(start + i) % Math.min(3, pages.length)];
      const loaded = await fetchImageAsDataUrl(pick.imgUrl);
      if (loaded) return { ...loaded, source: 'auto' };
    }
  } catch {
    // continue
  }
  return null;
}

async function searchWikipediaPageImage(
  term: string,
): Promise<{ dataUrl: string; mimeType: string; source: 'auto' } | null> {
  if (!term || term.length < 3) return null;
  try {
    const wikiUrl = `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrlimit=3&gsrsearch=${encodeURIComponent(term)}&prop=pageimages&pithumbsize=260&format=json`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4500);
    const res = await fetch(wikiUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'SaydaliyatiPharmacy/1.0 (https://saydaliyati.app; support@saydaliyati.app)',
      },
    });
    clearTimeout(timeout);
    if (!res.ok) return null;
    const json = (await res.json()) as {
      query?: {
        pages?: Record<string, { thumbnail?: { source?: string } }>;
      };
    };
    const pages = Object.values(json.query?.pages || {});
    for (const page of pages) {
      const src = page.thumbnail?.source;
      if (
        src &&
        !src.includes('.svg') &&
        !isBadWikimediaTitle(src.toLowerCase())
      ) {
        const loaded = await fetchImageAsDataUrl(src);
        if (loaded) return { ...loaded, source: 'auto' };
      }
    }
  } catch {
    // ignore
  }
  return null;
}

async function lookupMedicineImage(
  queryName: string,
  activeIngredient?: string,
  nameAr?: string,
  barcode?: string,
  forceRefresh = false,
): Promise<{ dataUrl: string; mimeType: string; source: 'auto' } | null> {
  const cacheKey = `${queryName.toLowerCase()}|${(activeIngredient || '').toLowerCase()}|${(barcode || '').trim()}`;
  const cached = imageLookupCache.get(cacheKey);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return cached.result;
  }

  const candidateOffset =
    stableHash(`${queryName}|${nameAr || ''}`) + (forceRefresh ? 1 : 0);
  const { cleanedEn, shortBrand, brandTokens, cleanedIng, arTerm } =
    extractSearchTerms(queryName, nameAr, activeIngredient);

  let found: { dataUrl: string; mimeType: string; source: 'auto' } | null = null;

  // 1. Exact retail EAN/UPC barcode lookup on OpenBeautyFacts / OpenFoodFacts
  const cleanBarcode = (barcode || '').replace(/\D+/g, '');
  if (cleanBarcode.length >= 8 && cleanBarcode.length <= 14) {
    for (const host of ['world.openbeautyfacts.org', 'world.openfoodfacts.org'] as const) {
      try {
        const bRes = await fetch(`https://${host}/api/v2/product/${cleanBarcode}.json`, {
          headers: { 'User-Agent': 'SaydaliyatiPharmacy/1.0 (https://saydaliyati.app)' },
        });
        if (bRes.ok) {
          const bJson = (await bRes.json()) as {
            status?: number;
            product?: { image_front_small_url?: string; image_small_url?: string };
          };
          const src =
            bJson.product?.image_front_small_url || bJson.product?.image_small_url;
          if (src) {
            const loaded = await fetchImageAsDataUrl(src);
            if (loaded) {
              found = { ...loaded, source: 'auto' };
              break;
            }
          }
        }
      } catch {
        // continue
      }
    }
  }

  // 2. Brand-level lookup (OpenBeautyFacts / OpenFoodFacts -> DailyMed -> Wikimedia Commons)
  const brandQueries = Array.from(new Set([shortBrand, cleanedEn].filter((q) => q.length >= 2)));
  for (const term of brandQueries) {
    if (found) break;
    found =
      (await searchOpenFacts('world.openbeautyfacts.org', term, brandTokens, candidateOffset)) ||
      (await searchOpenFacts('world.openfoodfacts.org', term, brandTokens, candidateOffset)) ||
      (await searchDailyMed(term, candidateOffset)) ||
      (await searchWikimediaCommons(term, brandTokens, candidateOffset));
  }

  // 3. Active ingredient pharmaceutical lookup (DailyMed -> Wikimedia packaging -> OBF/OFF -> Wikipedia)
  if (!found && cleanedIng.length >= 3) {
    const ingTokens = cleanedIng
      .toLowerCase()
      .split(' ')
      .filter((w) => w.length >= 3);
    found =
      (await searchDailyMed(cleanedIng, candidateOffset)) ||
      (await searchWikimediaCommons(`${cleanedIng} tablets`, ingTokens, candidateOffset)) ||
      (await searchWikimediaCommons(cleanedIng, ingTokens, candidateOffset)) ||
      (await searchOpenFacts('world.openbeautyfacts.org', cleanedIng, ingTokens, candidateOffset)) ||
      (await searchOpenFacts('world.openfoodfacts.org', cleanedIng, ingTokens, candidateOffset));
  }

  // 4. Final fallback: Arabic name / Wikipedia page image
  if (!found) {
    for (const term of [shortBrand, cleanedIng, arTerm].filter((t) => t.length >= 3)) {
      found = await searchWikipediaPageImage(term);
      if (found) break;
    }
  }

  imageLookupCache.set(cacheKey, {
    expiresAt: Date.now() + IMAGE_CACHE_TTL_MS,
    result: found,
  });
  return found;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, geminiConfigured: Boolean(process.env.GEMINI_API_KEY) });
  });

  // 1. Gemini Box & Barcode Scanner
  app.post('/api/ai/scan-box', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({
          error: 'مفتاح الذكاء الاصطناعي غير مضبوط على الخادم. يرجى التأكد من إعداد GEMINI_API_KEY في لوحة الأسرار.',
        });
      }

      const { imageBase64, mimeType } = req.body as { imageBase64?: string; mimeType?: string };
      if (!imageBase64) {
        return res.status(400).json({ error: 'يرجى إرفاق صورة للعلبة أو الباركود.' });
      }

      const parsed = stripDataUrlPrefix(imageBase64, mimeType || 'image/jpeg');
      const response = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: parsed.mimeType,
                data: parsed.data,
              },
            },
            {
              text: 'حلل صورة علبة الدواء أو المنتج الصيدلاني أو الباركود بدقة. استخرج الاسم التجاري بالإنجليزية والعربية، المادة الفعالة، التركيز، الشكل الصيدلي (أقراص، شراب، كريم، إلخ)، وأي رقم باركود مقروء بوضوح. إذا لم يكن هناك باركود واضح اترك حقل الباركود فارغاً.',
            },
          ],
        },
        config: {
          systemInstruction:
            'You are a clinical pharmacist assistant specialized in reading medicine boxes, skincare packaging, vitamin bottles, and barcodes in Middle East / Kuwait pharmacies. Return strict JSON matching the schema.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              detectedNameEn: { type: Type.STRING, description: 'English commercial product name' },
              detectedNameAr: { type: Type.STRING, description: 'Arabic commercial product name' },
              activeIngredient: { type: Type.STRING, description: 'Scientific / active ingredient name' },
              dosageStrength: { type: Type.STRING, description: 'Strength or concentration e.g. 500mg, 1g' },
              dosageForm: { type: Type.STRING, description: 'Arabic dosage form e.g. أقراص, شراب, كريم, بخاخ' },
              barcode: { type: Type.STRING, description: 'Digits of barcode if clearly visible, otherwise empty string' },
              confidence: { type: Type.INTEGER, description: 'Confidence percentage from 0 to 100' },
              notes: { type: Type.STRING, description: 'Brief Arabic note about what was seen on the package' },
            },
            required: ['detectedNameEn', 'detectedNameAr', 'activeIngredient', 'dosageStrength', 'dosageForm', 'barcode', 'confidence', 'notes'],
          },
        },
      });

      const payload = JSON.parse((response.text ?? '{}').trim());
      return res.json(payload);
    } catch (error) {
      console.error('Error in /api/ai/scan-box:', error);
      const message = error instanceof Error ? error.message : 'تعذر تحليل صورة العلبة.';
      return res.status(500).json({ error: message });
    }
  });

  // 2. Gemini Prescription Analyzer (Printed, Handwritten, and MOH Kuwait Prescriptions)
  app.post('/api/ai/analyze-prescription', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({
          error: 'مفتاح الذكاء الاصطناعي غير مضبوط على الخادم. يرجى التأكد من إعداد GEMINI_API_KEY في لوحة الأسرار.',
        });
      }

      const { imageBase64, mimeType } = req.body as { imageBase64?: string; mimeType?: string };
      if (!imageBase64) {
        return res.status(400).json({ error: 'يرجى إرفاق صورة الوصفة الطبية (الروشتة).' });
      }

      const parsed = stripDataUrlPrefix(imageBase64, mimeType || 'image/jpeg');
      const response = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: parsed.mimeType,
                data: parsed.data,
              },
            },
            {
              text: 'اقرأ هذه الوصفة الطبية بدقة فائقة (سواء كانت وصفة وزارة الصحة الكويتية MOH أو مستشفى خاص، مطبوعة أو مكتوبة بخط اليد بالعربية أو الإنجليزية أو مختلطة). استخرج كل دواء مع الاسم الإنجليزي والعربي الدقيق، المادة الفعالة، التركيز، الشكل الصيدلي، الجرعة اليومية، وتصنيف الصرف (otc / prescription / controlled)، وهل يحتاج إلى حفظ في الثلاجة (2°C-8°C). حدد ما إذا كانت الوصفة لوزارة الصحة أم عادية، وما إذا كانت بخط اليد، مع نسبة الثقة الإجمالية ولكل صنف.',
            },
          ],
        },
        config: {
          systemInstruction:
            'You are a senior Kuwait clinical pharmacist OCR assistant specializing in Ministry of Health (MOH) prescriptions and handwritten/printed Rx orders. Extract every single medication cleanly. Classify dispensingType as otc, prescription, or controlled, and set requiresFridge=true for cold-chain 2-8C drugs (e.g. insulin, GLP-1 pens, vaccines, biologicals, refrigerated drops). Return strict JSON.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              isHandwritten: { type: Type.BOOLEAN, description: 'True if prescription contains handwritten text or unclear handwriting' },
              isMohPrescription: { type: Type.BOOLEAN, description: 'True if it is a Kuwait Ministry of Health (MOH) or government hospital prescription' },
              overallClarityPercent: { type: Type.INTEGER, description: 'Overall reading confidence from 0 to 100' },
              doctorNotes: { type: Type.STRING, description: 'Brief Arabic summary of prescription clarity or doctor instructions' },
              items: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    rawText: { type: Type.STRING, description: 'Raw line text as written on the prescription' },
                    medicationNameEn: { type: Type.STRING, description: 'Extracted medication name in English' },
                    medicationNameAr: { type: Type.STRING, description: 'Extracted medication name in Arabic' },
                    activeIngredient: { type: Type.STRING, description: 'Likely active scientific ingredient' },
                    dosageStrength: { type: Type.STRING, description: 'Strength/concentration e.g. 500mg, 1g' },
                    dosageForm: { type: Type.STRING, description: 'Arabic dosage form e.g. أقراص, شراب, كبسولات' },
                    frequency: { type: Type.STRING, description: 'Dosage frequency and duration in Arabic' },
                    confidencePercent: { type: Type.INTEGER, description: 'Reading confidence for this item (0-100)' },
                    dispensingType: { type: Type.STRING, description: 'otc | prescription | controlled' },
                    requiresFridge: { type: Type.BOOLEAN, description: 'True if 2-8C refrigerated storage required' },
                    possibleAlternatives: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                      description: 'Closest possible medication name candidates if handwriting is ambiguous',
                    },
                  },
                  required: [
                    'rawText',
                    'medicationNameEn',
                    'medicationNameAr',
                    'activeIngredient',
                    'dosageStrength',
                    'dosageForm',
                    'frequency',
                    'confidencePercent',
                    'dispensingType',
                    'requiresFridge',
                    'possibleAlternatives',
                  ],
                },
              },
            },
            required: ['isHandwritten', 'isMohPrescription', 'overallClarityPercent', 'doctorNotes', 'items'],
          },
        },
      });

      const payload = JSON.parse((response.text ?? '{}').trim());
      return res.json(payload);
    } catch (error) {
      console.error('Error in /api/ai/analyze-prescription:', error);
      const message = error instanceof Error ? error.message : 'تعذر تحليل الوصفة الطبية.';
      return res.status(500).json({ error: message });
    }
  });

  // 3. Smart AI Excel Column Auto-Mapper
  app.post('/api/ai/map-excel-columns', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({
          error: 'مفتاح الذكاء الاصطناعي غير مضبوط على الخادم.',
        });
      }

      const { headers, sampleRows } = req.body as {
        headers?: string[];
        sampleRows?: Array<Record<string, unknown>>;
      };

      if (!Array.isArray(headers) || headers.length === 0) {
        return res.status(400).json({ error: 'قائمة أعمدة الملف غير متوفرة.' });
      }

      const response = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: JSON.stringify({
          headers,
          sampleRows: (sampleRows || []).slice(0, 3),
        }),
        config: {
          systemInstruction:
            'You are a pharmacy data engineer. Given an Excel/CSV header list and up to 3 sample rows, map each target pharmacy field strictly to the exact matching header string from the provided headers list (or empty string "" if not present in headers). Target fields: nameAr (Arabic item name or general Arabic/bilingual name), nameEn (English item name), activeIngredient (generic/scientific name), barcode (EAN/UPC/SKU/code), priceKwd (unit selling price), stockQty (stock/quantity/balance), expiryDate (expiry/exp date), dosageForm (form e.g. tablets/syrup), category (department/category), dispensing (OTC/Rx/controlled flag), requiresFridge (fridge/cold chain flag), imageUrl (photo URL). Never invent header names not present in headers.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              nameAr: { type: Type.STRING },
              nameEn: { type: Type.STRING },
              activeIngredient: { type: Type.STRING },
              barcode: { type: Type.STRING },
              priceKwd: { type: Type.STRING },
              stockQty: { type: Type.STRING },
              expiryDate: { type: Type.STRING },
              dosageForm: { type: Type.STRING },
              category: { type: Type.STRING },
              dispensing: { type: Type.STRING },
              requiresFridge: { type: Type.STRING },
              imageUrl: { type: Type.STRING },
            },
            required: [
              'nameAr',
              'nameEn',
              'activeIngredient',
              'barcode',
              'priceKwd',
              'stockQty',
              'expiryDate',
              'dosageForm',
              'category',
              'dispensing',
              'requiresFridge',
              'imageUrl',
            ],
          },
        },
      });

      const payload = JSON.parse((response.text ?? '{}').trim());
      return res.json(payload);
    } catch (error) {
      console.error('Error in /api/ai/map-excel-columns:', error);
      return res.status(500).json({ error: 'تعذر مطابقة الأعمدة بالذكاء الاصطناعي.' });
    }
  });

  // 4. Smart AI Pharmaceutical Classifier (OTC / Prescription / Controlled + 2C-8C Fridge + Category)
  app.post('/api/ai/classify-medicines', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({
          error: 'مفتاح الذكاء الاصطناعي غير مضبوط على الخادم.',
        });
      }

      const { items } = req.body as {
        items?: Array<{
          index: number;
          nameAr?: string;
          nameEn?: string;
          activeIngredient?: string;
          dosageForm?: string;
        }>;
      };

      if (!Array.isArray(items) || items.length === 0) {
        return res.json({ classifications: [] });
      }

      const batch = items.slice(0, 40);
      const response = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: `Classify these pharmacy catalog items:\n${JSON.stringify({ items: batch })}`,
        config: {
          systemInstruction:
            'You are a licensed Kuwait clinical pharmacist classifying inventory items. For each item in items, return index (same integer), dispensingType ("otc" for non-prescription OTC/vitamins/skincare/antacids; "prescription" for antibiotics, antidiabetics, insulins, antihypertensives, hormonal or ophthalmic Rx items; "controlled" for schedule-regulated Rx medications such as pregabalin, gabapentin, benzodiazepines, or schedule pain analgesics), requiresFridge (boolean true ONLY for 2C-8C cold-chain biologics, insulins, GLP-1 pens, vaccines, or refrigerated eye drops), category ("medicines" | "skincare" | "vitamins" | "other"), and a brief Arabic reasonAr.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              classifications: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    index: { type: Type.INTEGER },
                    dispensingType: { type: Type.STRING },
                    requiresFridge: { type: Type.BOOLEAN },
                    category: { type: Type.STRING },
                    reasonAr: { type: Type.STRING },
                  },
                  required: ['index', 'dispensingType', 'requiresFridge', 'category', 'reasonAr'],
                },
              },
            },
            required: ['classifications'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as {
        classifications?: unknown[];
      };
      return res.json({ classifications: parsed.classifications || [] });
    } catch (error) {
      console.error('Error in /api/ai/classify-medicines:', error);
      const detail = error instanceof Error ? error.message : 'تعذر تصنيف الأصناف دوائياً عبر الذكاء الاصطناعي.';
      return res.status(500).json({ error: detail });
    }
  });

  // 5. Automatic Real Medicine Box Image Lookup
  app.post('/api/medicine-image/lookup', async (req, res) => {
    try {
      const { nameEn, nameAr, activeIngredient, barcode, forceRefresh } = req.body as {
        nameEn?: string;
        nameAr?: string;
        activeIngredient?: string;
        barcode?: string;
        forceRefresh?: boolean;
      };
      const queryTerm = (nameEn || nameAr || activeIngredient || '').trim();
      if (!queryTerm) {
        return res.json({ found: false });
      }
      const result = await lookupMedicineImage(
        queryTerm,
        activeIngredient,
        nameAr,
        barcode,
        Boolean(forceRefresh),
      );
      if (!result) {
        return res.json({ found: false });
      }
      return res.json({
        found: true,
        dataUrl: result.dataUrl,
        mimeType: result.mimeType,
        source: result.source,
      });
    } catch {
      return res.json({ found: false });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
