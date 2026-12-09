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

const PRIMARY_GEMINI_MODEL = 'gemini-4-hydrogen';
const FALLBACK_GEMINI_MODEL = 'gemini-3.1-flash-lite';

function isQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return (
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.toLowerCase().includes('quota') ||
    msg.toLowerCase().includes('rate limit')
  );
}

async function generateWithQuotaFallback(
  params: Omit<Parameters<typeof ai.models.generateContent>[0], 'model'>,
) {
  try {
    return await ai.models.generateContent({
      ...params,
      model: PRIMARY_GEMINI_MODEL,
    });
  } catch (err) {
    if (isQuotaError(err)) {
      return await ai.models.generateContent({
        ...params,
        model: FALLBACK_GEMINI_MODEL,
      });
    }
    throw err;
  }
}

function sendAiErrorResponse(
  res: express.Response,
  error: unknown,
  fallbackMessage: string,
) {
  if (isQuotaError(error)) {
    return res.status(429).json({
      error:
        'تم الوصول للحد اليومي المجاني لخدمة الذكاء الاصطناعي مؤقتاً. يمكنك استخدام قارئ الباركود الفوري أو البحث المباشر بالاسم دون أي قيود، وإعادة المحاولة لاحقاً.',
      quotaExceeded: true,
    });
  }
  const raw = error instanceof Error ? error.message : '';
  const safeMsg =
    raw && !raw.startsWith('{') && raw.length < 180 ? raw : fallbackMessage;
  return res.status(500).json({ error: safeMsg });
}

function stripDataUrlPrefix(base64OrDataUrl: string, fallbackMime = 'image/jpeg') {
  const match = base64OrDataUrl.match(/^data:([^;]+);base64,(.*)$/);
  if (match) {
    return { mimeType: match[1], data: match[2] };
  }
  return { mimeType: fallbackMime, data: base64OrDataUrl };
}

async function fetchImageAsDataUrl(
  imageUrl: string,
): Promise<{ dataUrl: string; mimeType: string } | null> {
  if (!imageUrl || !/^https?:\/\//i.test(imageUrl)) return null;
  if (
    /(placeholder|no[-_]?image|default[-_]?img|avatar|logo|icon|svg|diagram|formula|struct|molecule)/i.test(
      imageUrl,
    )
  ) {
    return null;
  }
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
    if (arrayBuf.byteLength < 1200 || arrayBuf.byteLength > 750_000) {
      return null;
    }
    const base64 = Buffer.from(arrayBuf).toString('base64');
    const dataUrl = `data:${mimeType};base64,${base64}`;
    if (dataUrl.length > 1_020_000) return null;
    return { dataUrl, mimeType };
  } catch {
    return null;
  }
}

const IMAGE_CACHE_TTL_MS = 30 * 60 * 1000;
const imageLookupCache = new Map<
  string,
  { expiresAt: number; result: { dataUrl: string; mimeType: string; source: 'auto' } | null }
>();

function extractExactBoxTerms(queryName: string): {
  cleanedEn: string;
  shortBrand: string;
  firstBrandWord: string;
  matchTokens: string[];
} {
  const cleanedEn = queryName
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\bglycerine\b/gi, 'glycerin')
    .replace(/\bamoxycillin\b/gi, 'amoxicillin')
    .replace(/\bsupp\.?\b/gi, 'suppository')
    .replace(/\b(pediat\.?|paed\.?|pediatric|adult)\b/gi, ' ')
    .replace(
      /\b\d+(\.\d+)?\s*(mg|mcg|g|ml|iu|ui|%|u\/ml|s|tabs?|tablets?|caps?|capsules?|caplets?|softgels?|syrup|suspension|solution|cream|lotion|gel|drops?|inhaler|mdi|pens?|pre-?filled|film-?coated|sachets?|vials?|ampoules?)\b/gi,
      ' ',
    )
    .replace(
      /\b(oral|suspension|solution|tablets?|capsules?|caplets?|softgels?|pre-?filled|film-?coated|sachets?|vials?|ampoules?|pet\s*bottle|glass\s*bottle|bottle|pen|pens|mdi|evohaler|turbuhaler|turbohaler|diskus|handihaler|respimat|kwikpen|flexpen|ellipta|accuhaler|autohaler|easibreathe|nexthaler|breezhaler)\b/gi,
      ' ',
    )
    .replace(/[^a-zA-Z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const words = cleanedEn.split(' ').filter((w) => w.length >= 2);
  const shortBrand = words.slice(0, 2).join(' ').trim() || cleanedEn;
  const firstBrandWord = words[0] || '';
  const matchTokens = words
    .slice(0, 2)
    .map((w) => w.toLowerCase())
    .filter((w) => w.length >= 3);

  return { cleanedEn, shortBrand, firstBrandWord, matchTokens };
}

async function lookupBarcodeUpcItemDb(
  cleanBarcode: string,
): Promise<{ dataUrl: string; mimeType: string; source: 'auto' } | null> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(
      `https://api.upcitemdb.com/prod/trial/lookup?upc=${encodeURIComponent(cleanBarcode)}`,
      {
        signal: controller.signal,
        headers: {
          'User-Agent': 'SaydaliyatiPharmacy/1.0 (https://saydaliyati.app)',
          Accept: 'application/json',
        },
      },
    );
    clearTimeout(timeout);
    if (!res.ok) return null;
    const json = (await res.json()) as {
      items?: Array<{ title?: string; images?: string[] }>;
    };
    const imgs = json.items?.[0]?.images || [];
    for (const src of imgs.slice(0, 4)) {
      const loaded = await fetchImageAsDataUrl(src);
      if (loaded) return { ...loaded, source: 'auto' };
    }
  } catch {
    // ignore
  }
  return null;
}

type OpenFactsHost =
  | 'world.openproductsfacts.org'
  | 'world.openbeautyfacts.org'
  | 'world.openfoodfacts.org';

async function searchOpenFactsBoxOnly(
  host: OpenFactsHost,
  term: string,
  matchTokens: string[],
): Promise<{ dataUrl: string; mimeType: string; source: 'auto' } | null> {
  if (!term || term.length < 3 || matchTokens.length === 0) return null;
  try {
    const url = `https://${host}/cgi/search.pl?search_terms=${encodeURIComponent(term)}&search_simple=1&action=process&json=1&page_size=8`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7000);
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

    const requiredSubset = matchTokens.slice(0, 2);
    const candidates = (json.products || []).filter((prod) => {
      const src = prod.image_front_small_url || prod.image_small_url;
      if (!src) return false;
      const hay = `${prod.product_name || ''} ${prod.brands || ''}`.toLowerCase();
      return requiredSubset.every((tok) => hay.includes(tok));
    });

    for (const pick of candidates.slice(0, 3)) {
      const src = pick.image_front_small_url || pick.image_small_url;
      if (!src) continue;
      const loaded = await fetchImageAsDataUrl(src);
      if (loaded) return { ...loaded, source: 'auto' };
    }
  } catch {
    // ignore
  }
  return null;
}

async function searchDailyMedBoxOnly(
  term: string,
  matchTokens: string[],
): Promise<{ dataUrl: string; mimeType: string; source: 'auto' } | null> {
  if (!term || term.length < 3 || matchTokens.length === 0) return null;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    const splRes = await fetch(
      `https://dailymed.nlm.nih.gov/dailymed/services/v2/spls.json?drug_name=${encodeURIComponent(term)}&page=1&pagesize=4`,
      {
        signal: controller.signal,
        headers: { 'User-Agent': 'SaydaliyatiPharmacy/1.0 (https://saydaliyati.app)' },
      },
    );
    clearTimeout(timeout);
    if (!splRes.ok) return null;
    const splJson = (await splRes.json()) as {
      data?: Array<{ setid?: string; title?: string }>;
    };

    const requiredSubset = matchTokens.slice(0, 2);
    const matchingSpls = (splJson.data || []).filter((spl) => {
      const titleLower = (spl.title || '').toLowerCase();
      return spl.setid && requiredSubset.every((tok) => titleLower.includes(tok));
    });

    for (const spl of matchingSpls.slice(0, 2)) {
      try {
        const mCtrl = new AbortController();
        const mTimeout = setTimeout(() => mCtrl.abort(), 5000);
        const mediaRes = await fetch(
          `https://dailymed.nlm.nih.gov/dailymed/services/v2/spls/${spl.setid}/media.json`,
          {
            signal: mCtrl.signal,
            headers: { 'User-Agent': 'SaydaliyatiPharmacy/1.0 (https://saydaliyati.app)' },
          },
        );
        clearTimeout(mTimeout);
        if (!mediaRes.ok) continue;
        const mediaJson = (await mediaRes.json()) as {
          data?: { media?: Array<{ name?: string; url?: string }> };
        };
        const files = (mediaJson.data?.media || []).filter((f) => {
          const n = (f.name || '').toLowerCase();
          if (!f.url || /\.(pdf|gif)$/i.test(n)) return false;
          if (
            /(structure|table|chart|fig|formula|molecule|rxonly|barcode|logo|icon|image-0|pill|tablet|capsule|split)/i.test(
              n,
            )
          ) {
            return false;
          }
          return true;
        });

        // Prefer carton / box / front packaging files first
        files.sort((a, b) => {
          const score = (name = '') => {
            const l = name.toLowerCase();
            if (/(carton|box|pkg|package|front|outer|bottle|tube|pdp)/i.test(l)) return 3;
            if (requiredSubset.some((tok) => l.includes(tok))) return 2;
            return 1;
          };
          return score(b.name) - score(a.name);
        });

        for (const f of files.slice(0, 2)) {
          if (!f.url) continue;
          const loaded = await fetchImageAsDataUrl(f.url);
          if (loaded) return { ...loaded, source: 'auto' };
        }
      } catch {
        // continue
      }
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * Strict Commercial Product Box Packaging Lookup ONLY:
 * Searches exact EAN/UPC barcode and exact commercial brand packaging
 * across OpenProductsFacts (medicines/OTC), OpenBeautyFacts (skincare),
 * OpenFoodFacts (vitamins/supplements), UPCitemdb, and verified DailyMed cartons.
 */
async function lookupMedicineImage(
  queryName: string,
  _activeIngredient?: string,
  _nameAr?: string,
  barcode?: string,
  forceRefresh = false,
): Promise<{ dataUrl: string; mimeType: string; source: 'auto' } | null> {
  const cacheKey = `${queryName.toLowerCase()}|${(barcode || '').trim()}`;
  const cached = imageLookupCache.get(cacheKey);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return cached.result;
  }

  let found: { dataUrl: string; mimeType: string; source: 'auto' } | null = null;

  // 1. Exact retail EAN/UPC barcode lookup in parallel across all 3 Open*Facts hosts + UPCitemdb
  const cleanBarcode = (barcode || '').replace(/\D+/g, '');
  if (cleanBarcode.length >= 8 && cleanBarcode.length <= 14) {
    const hosts: OpenFactsHost[] = [
      'world.openproductsfacts.org',
      'world.openbeautyfacts.org',
      'world.openfoodfacts.org',
    ];
    const barcodeHits = await Promise.all(
      hosts.map(async (host) => {
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 5000);
          const bRes = await fetch(`https://${host}/api/v2/product/${cleanBarcode}.json`, {
            signal: controller.signal,
            headers: { 'User-Agent': 'SaydaliyatiPharmacy/1.0 (https://saydaliyati.app)' },
          });
          clearTimeout(timeout);
          if (!bRes.ok) return null;
          const bJson = (await bRes.json()) as {
            product?: { image_front_small_url?: string; image_small_url?: string };
          };
          const src =
            bJson.product?.image_front_small_url || bJson.product?.image_small_url;
          if (!src) return null;
          const loaded = await fetchImageAsDataUrl(src);
          return loaded ? { ...loaded, source: 'auto' as const } : null;
        } catch {
          return null;
        }
      }),
    );
    found = barcodeHits.find(Boolean) || (await lookupBarcodeUpcItemDb(cleanBarcode));
  }

  // 2. Parallel strict commercial box lookup across OpenProductsFacts + OpenBeautyFacts + OpenFoodFacts
  if (!found) {
    const effectiveName =
      /[a-zA-Z]{3,}/.test(queryName)
        ? queryName
        : /[a-zA-Z]{3,}/.test(_activeIngredient || '')
          ? (_activeIngredient || '').trim()
          : queryName;
    const { cleanedEn, shortBrand, firstBrandWord, matchTokens } =
      extractExactBoxTerms(effectiveName);
    const queries = Array.from(
      new Set([shortBrand, cleanedEn].filter((q) => q.length >= 3)),
    );
    for (const term of queries) {
      if (found) break;
      const results = await Promise.all([
        searchOpenFactsBoxOnly('world.openproductsfacts.org', term, matchTokens),
        searchOpenFactsBoxOnly('world.openbeautyfacts.org', term, matchTokens),
        searchOpenFactsBoxOnly('world.openfoodfacts.org', term, matchTokens),
      ]);
      found = results.find(Boolean) || null;
    }

    // 3. Verified DailyMed commercial carton/bottle packaging fallback (strict title & filename check)
    if (!found && cleanedEn.length >= 3) {
      found =
        (await searchDailyMedBoxOnly(cleanedEn, matchTokens)) ||
        (shortBrand !== cleanedEn
          ? await searchDailyMedBoxOnly(shortBrand, matchTokens)
          : null);
    }

    // 4. Single core brand fallback (e.g. "Ventolin Evohaler" -> "Ventolin" matched cleanly in title)
    if (!found && firstBrandWord.length >= 5 && firstBrandWord.toLowerCase() !== shortBrand.toLowerCase()) {
      const singleToken = [firstBrandWord.toLowerCase()];
      const results = await Promise.all([
        searchOpenFactsBoxOnly('world.openproductsfacts.org', firstBrandWord, singleToken),
        searchOpenFactsBoxOnly('world.openbeautyfacts.org', firstBrandWord, singleToken),
        searchOpenFactsBoxOnly('world.openfoodfacts.org', firstBrandWord, singleToken),
        searchDailyMedBoxOnly(firstBrandWord, singleToken),
      ]);
      found = results.find(Boolean) || null;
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
      const response = await generateWithQuotaFallback({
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
      return sendAiErrorResponse(res, error, 'تعذر تحليل صورة العلبة.');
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
      const response = await generateWithQuotaFallback({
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
      return sendAiErrorResponse(res, error, 'تعذر تحليل الوصفة الطبية.');
    }
  });

  // 3. Smart AI Excel Column Auto-Mapper (supports both Cost Price and Public Selling Price)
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

      const response = await generateWithQuotaFallback({
        contents: JSON.stringify({
          headers,
          sampleRows: (sampleRows || []).slice(0, 3),
        }),
        config: {
          systemInstruction:
            'You are a pharmacy data engineer. Map each target pharmacy field strictly to the exact header string from headers (or "" if absent). Distinctly separate costPriceKwd (Cost_Price_KD / supplier / company cost / wholesale cost) from priceKwd (public retail selling price). Never map a Cost_Price column into priceKwd.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              nameAr: { type: Type.STRING },
              nameEn: { type: Type.STRING },
              activeIngredient: { type: Type.STRING },
              barcode: { type: Type.STRING },
              costPriceKwd: { type: Type.STRING },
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
              'costPriceKwd',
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
      return sendAiErrorResponse(res, error, 'تعذر مطابقة الأعمدة بالذكاء الاصطناعي.');
    }
  });

  // 4. Smart AI Pharmaceutical Classifier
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
      const response = await generateWithQuotaFallback({
        contents: `Classify these pharmacy catalog items:\n${JSON.stringify({ items: batch })}`,
        config: {
          systemInstruction:
            'You are a licensed Kuwait clinical pharmacist classifying inventory items. For each item in items, return index (same integer), dispensingType ("otc" | "prescription" | "controlled"), requiresFridge (boolean true ONLY for 2C-8C cold-chain biologics, insulins, GLP-1 pens, vaccines, or refrigerated eye drops), category ("medicines" | "skincare" | "vitamins" | "other"), and a brief Arabic reasonAr.',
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
      return sendAiErrorResponse(res, error, 'تعذر تصنيف الأصناف دوائياً عبر الذكاء الاصطناعي.');
    }
  });

  // 5. Strict Commercial Product Box Packaging Lookup
  app.post('/api/medicine-image/lookup', async (req, res) => {
    try {
      const { nameEn, nameAr, activeIngredient, barcode, forceRefresh } = req.body as {
        nameEn?: string;
        nameAr?: string;
        activeIngredient?: string;
        barcode?: string;
        forceRefresh?: boolean;
      };
      const queryTerm = (nameEn || nameAr || '').trim();
      if (!queryTerm && !barcode) {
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
    const swKillSwitch = `
self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => caches.delete(k)));
    await self.registration.unregister();
    const clients = await self.clients.matchAll({ type: 'window' });
    for (const client of clients) {
      client.navigate(client.url);
    }
  })());
});
`;
    app.get(['/sw.js', '/dev-dist/sw.js'], (_req, res) => {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.type('application/javascript').send(swKillSwitch);
    });

    app.get('/@vite/client', (_req, res) => {
      res.type('application/javascript').send(`
const sheetsMap = new Map();
let lastInsertedStyle;
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    if (!lastInsertedStyle) {
      document.head.appendChild(style);
      setTimeout(() => { lastInsertedStyle = undefined; }, 0);
    } else {
      lastInsertedStyle.insertAdjacentElement('afterend', style);
    }
    lastInsertedStyle = style;
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (!url || (url[0] !== '.' && url[0] !== '/')) return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return \`\${pathname}?\${queryToInject}\${search ? '&' + search.slice(1) : ''}\${hash || ''}\`;
}
export class ErrorOverlay extends HTMLElement {
  close() { this.remove(); }
}
`);
    });

    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    app.use((req, res, next) => {
      if (req.method === 'GET' && !req.path.startsWith('/api/')) {
        res.setHeader('Cache-Control', 'no-store');
      }
      next();
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distPath, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html') || filePath.endsWith('sw.js')) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          }
        },
      }),
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
