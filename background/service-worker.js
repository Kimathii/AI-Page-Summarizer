/**
 * Summ — Background Service Worker
 *
 * Responsibilities:
 * - Receive summarize requests from popup
 * - Relay content extraction requests to content script
 * - Call Anthropic API securely (key never in frontend)
 * - Cache summaries per URL in chrome.storage.local
 * - Return structured results back to popup
 * - Handle all errors gracefully
 */

const CACHE_PREFIX = "summ_cache_";
const CACHE_TTL_MS = 1000 * 60 * 60 * 24; // 24 hours
const API_ENDPOINT = "https://api.anthropic.com/v1/messages";
const MODEL = "claude-sonnet-4-20250514";
const MAX_CONTENT_CHARS = 12000; // Trim to avoid token limits

// ─── Message Router ────────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Validate message origin — must come from our own extension
  if (sender.id !== chrome.runtime.id && !sender.tab) {
    console.warn("[Summ] Rejected message from unknown sender:", sender);
    return false;
  }

  if (message.type === "SUMMARIZE_PAGE") {
    handleSummarizeRequest(message, sendResponse);
    return true; // Keep channel open for async response
  }

  if (message.type === "CLEAR_CACHE_FOR_URL") {
    clearCacheForUrl(message.url).then(() => sendResponse({ success: true }));
    return true;
  }

  if (message.type === "CLEAR_ALL_CACHE") {
    clearAllCache().then(() => sendResponse({ success: true }));
    return true;
  }

  return false;
});

// ─── Main Summarize Handler ────────────────────────────────────────────────────

async function handleSummarizeRequest(message, sendResponse) {
  const { tabId, url } = message;

  try {
    // 1. Check cache first
    const cached = await getCachedSummary(url);
    if (cached) {
      sendResponse({ success: true, data: cached, fromCache: true });
      return;
    }

    // 2. Get API key from storage
    const apiKey = await getApiKey();
    if (!apiKey) {
      sendResponse({
        success: false,
        error: "NO_API_KEY",
        message: "Please set your Anthropic API key in the extension settings.",
      });
      return;
    }

    // 3. Extract page content via content script
    let pageContent;
    try {
      pageContent = await extractPageContent(tabId);
    } catch (err) {
      sendResponse({
        success: false,
        error: "EXTRACTION_FAILED",
        message: "Could not extract page content. Try refreshing the page.",
      });
      return;
    }

    if (!pageContent || pageContent.text.trim().length < 100) {
      sendResponse({
        success: false,
        error: "INSUFFICIENT_CONTENT",
        message: "This page doesn't have enough text content to summarize.",
      });
      return;
    }

    // 4. Call AI API
    const summary = await callAnthropicAPI(apiKey, pageContent);

    // 5. Cache result
    await cacheSummary(url, summary);

    // 6. Return to popup
    sendResponse({ success: true, data: summary, fromCache: false });
  } catch (err) {
    console.error("[Summ] Unhandled error:", err);
    sendResponse({
      success: false,
      error: "UNKNOWN_ERROR",
      message: err.message || "An unexpected error occurred.",
    });
  }
}

// ─── Content Extraction ────────────────────────────────────────────────────────

function extractPageContent(tabId) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error("Content extraction timed out"));
    }, 8000);

    chrome.tabs.sendMessage(
      tabId,
      { type: "EXTRACT_CONTENT" },
      (response) => {
        clearTimeout(timeout);

        if (chrome.runtime.lastError) {
          // Content script may not be injected yet — try scripting API as fallback
          chrome.scripting
            .executeScript({
              target: { tabId },
              func: fallbackExtract,
            })
            .then((results) => {
              if (results && results[0] && results[0].result) {
                resolve(results[0].result);
              } else {
                reject(new Error("Fallback extraction returned no content"));
              }
            })
            .catch(reject);
          return;
        }

        if (!response || !response.success) {
          reject(new Error(response?.error || "Content script returned failure"));
          return;
        }

        resolve(response.data);
      }
    );
  });
}

// Fallback extraction injected directly — no dependencies allowed
function fallbackExtract() {
  const title = document.title || "";
  const metaDesc =
    document.querySelector('meta[name="description"]')?.content || "";

  // Try to get main content
  const selectors = ["article", "main", '[role="main"]', ".post-content", ".article-body", ".entry-content", "#content", "#main"];
  let mainEl = null;
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el) { mainEl = el; break; }
  }

  const target = mainEl || document.body;
  // Remove noise
  const cloned = target.cloneNode(true);
  const removeSelectors = ["nav", "header", "footer", "aside", ".sidebar", ".nav", ".menu", ".ad", ".advertisement", "script", "style", "noscript"];
  removeSelectors.forEach((sel) => {
    cloned.querySelectorAll(sel).forEach((el) => el.remove());
  });

  const text = (cloned.innerText || cloned.textContent || "").replace(/\s+/g, " ").trim();
  const wordCount = text.split(/\s+/).filter(Boolean).length;

  return { title, metaDesc, text: text.slice(0, 12000), wordCount, url: location.href };
}

// ─── Anthropic API Call ────────────────────────────────────────────────────────

async function callAnthropicAPI(apiKey, pageContent) {
  const { title, text, wordCount, metaDesc, url } = pageContent;
  const trimmedText = text.slice(0, MAX_CONTENT_CHARS);

  const systemPrompt = `You are Summ, a precise and intelligent web page summarizer. 
You extract the most valuable information from web content and present it in a clean, structured format.
Always respond with a valid JSON object — no markdown fences, no extra text, just the JSON.`;

  const userPrompt = `Summarize this web page content. Return ONLY a JSON object with this exact structure:

{
  "title": "A clean, readable version of the page title",
  "summary": "2-3 sentence overview of what this page is about",
  "bullets": [
    "Key point one",
    "Key point two",
    "Key point three",
    "Key point four",
    "Key point five"
  ],
  "insights": [
    "Deeper insight or notable detail one",
    "Deeper insight or notable detail two",
    "Deeper insight or notable detail three"
  ],
  "readingTimeMinutes": 4,
  "wordCount": ${wordCount},
  "contentType": "article|news|product|documentation|blog|video|other",
  "sentiment": "positive|neutral|negative|mixed",
  "keyTopics": ["topic1", "topic2", "topic3"]
}

Rules:
- bullets: 4-6 concise, informative bullet points (not vague)
- insights: 2-4 deeper observations, patterns, or notable facts
- readingTimeMinutes: calculate from wordCount at 200wpm average reading speed
- contentType: best match for the page type
- keyTopics: 2-5 main subjects/themes
- Keep all text clean — no markdown, no asterisks inside values

Page URL: ${url}
Page Title: ${title}
Meta Description: ${metaDesc}

Page Content:
${trimmedText}`;

  const response = await fetch(API_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 1000,
      system: systemPrompt,
      messages: [{ role: "user", content: userPrompt }],
    }),
  });

  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}));
    if (response.status === 401) {
      throw Object.assign(new Error("Invalid API key. Please check your settings."), { code: "INVALID_API_KEY" });
    }
    if (response.status === 429) {
      throw Object.assign(new Error("Rate limit reached. Please wait a moment and try again."), { code: "RATE_LIMITED" });
    }
    if (response.status === 529 || response.status === 503) {
      throw Object.assign(new Error("Anthropic API is temporarily overloaded. Please try again shortly."), { code: "OVERLOADED" });
    }
    throw new Error(errBody?.error?.message || `API error ${response.status}`);
  }

  const data = await response.json();
  const rawText = data.content?.[0]?.text || "";

  // Parse JSON response
  let parsed;
  try {
    // Strip any accidental markdown fences
    const cleaned = rawText.replace(/^```json\s*/i, "").replace(/```\s*$/, "").trim();
    parsed = JSON.parse(cleaned);
  } catch (e) {
    throw new Error("AI returned an unexpected response format. Please try again.");
  }

  // Validate required fields
  if (!parsed.bullets || !Array.isArray(parsed.bullets)) {
    throw new Error("AI response missing required fields. Please try again.");
  }

  return {
    ...parsed,
    generatedAt: Date.now(),
  };
}

// ─── Cache Helpers ─────────────────────────────────────────────────────────────

function getCacheKey(url) {
  // Normalize URL — strip fragment, trailing slash
  try {
    const u = new URL(url);
    u.hash = "";
    const normalized = u.toString().replace(/\/$/, "");
    return CACHE_PREFIX + btoa(normalized).slice(0, 64);
  } catch {
    return CACHE_PREFIX + btoa(url).slice(0, 64);
  }
}

async function getCachedSummary(url) {
  const key = getCacheKey(url);
  const result = await chrome.storage.local.get(key);
  const entry = result[key];
  if (!entry) return null;

  // Check TTL
  if (Date.now() - entry.cachedAt > CACHE_TTL_MS) {
    await chrome.storage.local.remove(key);
    return null;
  }

  return entry.data;
}

async function cacheSummary(url, data) {
  const key = getCacheKey(url);
  await chrome.storage.local.set({
    [key]: { data, cachedAt: Date.now(), url },
  });
}

async function clearCacheForUrl(url) {
  const key = getCacheKey(url);
  await chrome.storage.local.remove(key);
}

async function clearAllCache() {
  const all = await chrome.storage.local.get(null);
  const cacheKeys = Object.keys(all).filter((k) => k.startsWith(CACHE_PREFIX));
  if (cacheKeys.length > 0) {
    await chrome.storage.local.remove(cacheKeys);
  }
}

// ─── API Key Helper ────────────────────────────────────────────────────────────

async function getApiKey() {
  const result = await chrome.storage.local.get("summ_api_key");
  return result.summ_api_key || null;
}
