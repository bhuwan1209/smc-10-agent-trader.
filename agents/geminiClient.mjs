/**
 * Lightweight Gemini Vision REST client using Node's native fetch API.
 * Uses the official x-goog-api-key header and retries transient 429/503 responses once.
 * Never logs or persists API keys.
 */

import { createHash } from 'node:crypto';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const MODEL_CACHE_TTL_MS = 5 * 60 * 1000;
const modelDiscoveryCache = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Strip optional markdown code fences and extract JSON object text.
 * @param {string} rawText
 */
function parseModelJson(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    throw new Error('Empty response text from Gemini API.');
  }

  let cleaned = rawText.trim();
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }

  try {
    return JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      const slice = cleaned.slice(firstBrace, lastBrace + 1);
      return JSON.parse(slice);
    }
    throw new Error('Model response was not valid JSON.');
  }
}

function parseRetryDelayMs(retryAfterHeader, fallbackMs = 3500) {
  if (!retryAfterHeader) return fallbackMs;
  const seconds = Number(retryAfterHeader);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(12000, Math.max(1000, Math.round(seconds * 1000)));
  }
  const dateMs = Date.parse(retryAfterHeader);
  if (Number.isFinite(dateMs)) {
    const diff = dateMs - Date.now();
    if (diff > 0) return Math.min(12000, diff);
  }
  return fallbackMs;
}

async function extractErrorDetail(response) {
  let errorDetail = `HTTP ${response.status}`;
  try {
    const errJson = await response.json();
    if (errJson?.error?.message) {
      errorDetail = `${errorDetail}: ${errJson.error.message}`;
    }
  } catch {
    // Ignore parse failure on error body
  }
  return errorDetail;
}

/**
 * Invoke Gemini generateContent with an inline chart image and structured JSON output.
 * @param {object} params
 */
export async function callGeminiVision({
  apiKey,
  model = 'gemini-flash-latest',
  imageBase64,
  mimeType = 'image/png',
  systemPrompt,
  userPrompt,
  timeoutMs = 55000
}) {
  if (!apiKey) {
    throw new Error('Missing Gemini API key.');
  }
  if (!imageBase64) {
    throw new Error('Missing chart image payload.');
  }

  const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;

  const payload = {
    systemInstruction: {
      parts: [{ text: systemPrompt }]
    },
    contents: [
      {
        role: 'user',
        parts: [
          {
            inlineData: {
              mimeType,
              data: imageBase64
            }
          },
          {
            text: userPrompt
          }
        ]
      }
    ],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: 'application/json'
    }
  };

  const backoffMs = [2000, 4000, 6000];
  let response;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs)
    });

    if (response.ok) {
      break;
    }

    const detail = await extractErrorDetail(response);

    if (response.status === 503 && attempt < 3) {
      const delayMs = parseRetryDelayMs(response.headers.get('retry-after'), backoffMs[attempt]);
      await sleep(delayMs);
      continue;
    }

    if (response.status === 429) {
      if (detail.includes('limit: 0') || attempt > 0) {
        throw new Error(`Gemini API error (${model}): ${detail}`);
      }
      const delayMs = parseRetryDelayMs(response.headers.get('retry-after'), 3500);
      await sleep(delayMs);
      continue;
    }

    throw new Error(`Gemini API error (${model}): ${detail}`);
  }

  const data = await response.json();
  const candidate = data?.candidates?.[0];
  const rawText = candidate?.content?.parts
    ?.map((part) => part?.text || '')
    .join('')
    .trim();

  if (!rawText) {
    const finishReason = candidate?.finishReason || 'UNKNOWN';
    throw new Error(`Gemini returned no text content (finishReason=${finishReason}).`);
  }

  return parseModelJson(rawText);
}

/**
 * Verify a Gemini API key and list available generateContent models.
 * @param {string} apiKey
 */
export async function testGeminiApiKey(apiKey) {
  if (!apiKey || !String(apiKey).trim()) {
    return {
      ok: false,
      models: [],
      error: 'No Gemini API key provided. Enter your key or set GEMINI_API_KEY in .env.'
    };
  }

  try {
    const response = await fetch(GEMINI_API_BASE, {
      method: 'GET',
      headers: {
        'x-goog-api-key': String(apiKey).trim()
      },
      signal: AbortSignal.timeout(15000)
    });

    if (!response.ok) {
      const detail = await extractErrorDetail(response);
      return {
        ok: false,
        models: [],
        error: `Gemini API rejected key: ${detail}`
      };
    }

    const data = await response.json();
    const available = Array.isArray(data?.models)
      ? data.models
          .filter(
            (m) =>
              Array.isArray(m?.supportedGenerationMethods) &&
              m.supportedGenerationMethods.includes('generateContent')
          )
          .map((m) => String(m.name || '').replace(/^models\//, ''))
          .filter(Boolean)
      : [];

    const preferredFlash =
      [
        'gemini-flash-latest',
        'gemini-2.5-flash',
        'gemini-3-flash-preview',
        'gemini-flash-lite-latest',
        'gemini-2.5-flash-lite'
      ].find((id) => available.includes(id)) ||
      available.find((id) => id.includes('flash')) ||
      available[0] ||
      null;

    const fallbackPool = [
      'gemini-2.5-flash',
      'gemini-flash-lite-latest',
      'gemini-2.5-flash-lite',
      'gemini-3-flash-preview',
      'gemini-flash-latest',
      ...available.filter((id) => id.includes('flash'))
    ];

    const preferredFallback =
      fallbackPool.find((id) => id !== preferredFlash && available.includes(id)) ||
      preferredFlash;

    return {
      ok: true,
      models: available,
      recommendedPrimary: preferredFlash,
      recommendedFallback: preferredFallback,
      error: null
    };
  } catch (err) {
    return {
      ok: false,
      models: [],
      error: err?.message || 'Network failure while testing Gemini API key.'
    };
  }
}

/**
 * Resolve verified generateContent models for an API key with a 5-minute cache.
 * @param {string} apiKey
 */
export async function resolveWorkingModels(apiKey) {
  const trimmed = String(apiKey || '').trim();
  if (!trimmed) {
    return { ok: false, models: [], recommendedPrimary: null, recommendedFallback: null, error: 'Missing API key.' };
  }

  const cacheKey = createHash('sha256').update(trimmed).digest('hex');
  const cached = modelDiscoveryCache.get(cacheKey);
  if (cached && Date.now() - cached.cachedAt < MODEL_CACHE_TTL_MS) {
    return cached.value;
  }

  const result = await testGeminiApiKey(trimmed);
  if (result.ok) {
    modelDiscoveryCache.set(cacheKey, { cachedAt: Date.now(), value: result });
  }
  return result;
}
