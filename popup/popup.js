/**
 * Summ — Popup Script
 *
 * State machine with 5 states: no-key | ready | loading | error | summary
 * Handles all UI interactions and communicates with service worker.
 */

"use strict";

// ─── DOM Refs ──────────────────────────────────────────────────────────────────

const $ = (id) => document.getElementById(id);

const states = {
  noKey:   $("state-no-key"),
  ready:   $("state-ready"),
  loading: $("state-loading"),
  error:   $("state-error"),
  summary: $("state-summary"),
};

const els = {
  pageTitle:       $("page-title"),
  pageFavicon:     $("page-favicon"),
  loadingStep:     $("loading-step"),
  errorTitle:      $("error-title"),
  errorMessage:    $("error-message"),
  summaryText:     $("summary-text"),
  bulletsList:     $("bullets-list"),
  insightsList:    $("insights-list"),
  topicsList:      $("topics-list"),
  badgeType:       $("badge-type"),
  metaReadingTime: $("meta-reading-time"),
  metaWords:       $("meta-words"),
  cacheBadge:      $("cache-badge"),
  summaryFooter:   $("summary-footer"),
  sectionInsights: $("section-insights-wrapper"),
  sectionTopics:   $("section-topics-wrapper"),

  btnSummarize:    $("btn-summarize"),
  btnSettings:     $("btn-settings"),
  btnGoSettings:   $("btn-go-settings"),
  btnRetry:        $("btn-retry"),
  btnErrorSettings:$("btn-error-settings"),
  btnCopy:         $("btn-copy"),
  btnRefresh:      $("btn-refresh"),
  btnClear:        $("btn-clear"),
};

// ─── App State ─────────────────────────────────────────────────────────────────

let currentTab = null;
let currentSummary = null;

// ─── Init ──────────────────────────────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", init);

async function init() {
  // Bind events first — always, unconditionally, before any async work or early returns
  bindEvents();

  try {
    // Get current active tab
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    currentTab = tab;

    // Populate page info bar
    renderPageBar(tab);

    // Check if API key is configured
    const { summ_api_key } = await chrome.storage.local.get("summ_api_key");
    if (!summ_api_key) {
      showState("noKey");
      return;
    }

    // Check if we have a cached summary for this URL
    const cached = await getCachedSummaryFromStorage(tab.url);
    if (cached) {
      renderSummary(cached, true);
      showState("summary");
      return;
    }

    showState("ready");
  } catch (err) {
    showError("Initialization Error", "Could not load the extension. Try closing and reopening.");
    console.error("[Summ popup] init error:", err);
  }
}

// ─── Page Bar ──────────────────────────────────────────────────────────────────

function renderPageBar(tab) {
  // Title
  const title = tab.title || tab.url || "Untitled page";
  els.pageTitle.textContent = title;
  els.pageTitle.title = title;

  // Favicon
  if (tab.favIconUrl) {
    els.pageFavicon.style.backgroundImage = `url(${sanitizeUrl(tab.favIconUrl)})`;
  } else {
    // Default globe icon as data URI
    els.pageFavicon.style.backgroundImage = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23555860' stroke-width='2'%3E%3Ccircle cx='12' cy='12' r='10'/%3E%3Cline x1='2' y1='12' x2='22' y2='12'/%3E%3Cpath d='M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z'/%3E%3C/svg%3E")`;
  }
}

// ─── State Machine ─────────────────────────────────────────────────────────────

function showState(name) {
  // Hide all states
  Object.values(states).forEach((el) => el && (el.hidden = true));
  els.summaryFooter.hidden = true;

  // Show requested state
  if (states[name]) {
    states[name].hidden = false;
  }

  if (name === "summary") {
    els.summaryFooter.hidden = false;
  }
}

// ─── Summarize Flow ────────────────────────────────────────────────────────────

async function startSummarize(forceRefresh = false) {
  if (!currentTab) return;

  // Block summarizing extension pages, new tab, etc.
  const url = currentTab.url || "";
  if (url.startsWith("chrome://") || url.startsWith("chrome-extension://") || url.startsWith("about:") || url === "") {
    showError("Unsupported Page", "Summ can't summarize browser system pages. Try it on a real website!");
    return;
  }

  showState("loading");
  setLoadingStep("Extracting content...");

  // Clear cache if force refresh
  if (forceRefresh) {
    await sendMessage({ type: "CLEAR_CACHE_FOR_URL", url });
  }

  // Small delay so loading state is visible
  await sleep(200);
  setLoadingStep("Sending to AI...");

  const response = await sendMessage({
    type: "SUMMARIZE_PAGE",
    tabId: currentTab.id,
    url: currentTab.url,
  });

  if (!response) {
    showError("Connection Error", "Could not connect to the extension background. Try reloading the extension.");
    return;
  }

  if (!response.success) {
    handleApiError(response);
    return;
  }

  currentSummary = response.data;
  renderSummary(response.data, response.fromCache);
  showState("summary");
}

// ─── Error Handling ────────────────────────────────────────────────────────────

function handleApiError(response) {
  const code = response.error;

  const errorMap = {
    NO_API_KEY: {
      title: "No API Key",
      message: "Please add your Anthropic API key in the extension settings.",
      action: () => openSettings(),
    },
    INVALID_API_KEY: {
      title: "Invalid API Key",
      message: "Your API key was rejected. Please check it in settings.",
    },
    RATE_LIMITED: {
      title: "Rate Limited",
      message: "You've hit the API rate limit. Wait a moment and try again.",
    },
    OVERLOADED: {
      title: "API Overloaded",
      message: "The Anthropic API is temporarily busy. Please try again in a few seconds.",
    },
    EXTRACTION_FAILED: {
      title: "Extraction Failed",
      message: "Couldn't read this page's content. Try refreshing the page first.",
    },
    INSUFFICIENT_CONTENT: {
      title: "Not Enough Content",
      message: "This page doesn't have enough text to summarize.",
    },
  };

  const err = errorMap[code] || {
    title: "Something went wrong",
    message: response.message || "An unexpected error occurred. Please try again.",
  };

  showError(err.title, err.message);
}

function showError(title, message) {
  els.errorTitle.textContent = title;
  els.errorMessage.textContent = message;
  showState("error");
}

// ─── Render Summary ────────────────────────────────────────────────────────────

function renderSummary(data, fromCache = false) {
  // Overview
  els.summaryText.textContent = data.summary || "";

  // Meta row
  const readingTime = data.readingTimeMinutes || Math.ceil((data.wordCount || 0) / 200);
  els.metaReadingTime.textContent = `${readingTime} min read`;
  els.metaWords.textContent = `${(data.wordCount || 0).toLocaleString()} words`;
  els.badgeType.textContent = formatContentType(data.contentType);
  els.cacheBadge.hidden = !fromCache;

  // Bullets
  els.bulletsList.innerHTML = "";
  const bullets = Array.isArray(data.bullets) ? data.bullets : [];
  bullets.forEach((point) => {
    const li = document.createElement("li");
    li.textContent = sanitizeText(point);
    els.bulletsList.appendChild(li);
  });

  // Insights
  const insights = Array.isArray(data.insights) ? data.insights : [];
  if (insights.length > 0) {
    els.insightsList.innerHTML = "";
    insights.forEach((insight) => {
      const li = document.createElement("li");
      li.textContent = sanitizeText(insight);
      els.insightsList.appendChild(li);
    });
    els.sectionInsights.hidden = false;
  } else {
    els.sectionInsights.hidden = true;
  }

  // Topics
  const topics = Array.isArray(data.keyTopics) ? data.keyTopics : [];
  if (topics.length > 0) {
    els.topicsList.innerHTML = "";
    topics.forEach((topic) => {
      const chip = document.createElement("span");
      chip.className = "topic-chip";
      chip.textContent = sanitizeText(topic);
      els.topicsList.appendChild(chip);
    });
    els.sectionTopics.hidden = false;
  } else {
    els.sectionTopics.hidden = true;
  }
}

// ─── Copy to Clipboard ─────────────────────────────────────────────────────────

async function copySummary() {
  if (!currentSummary) return;

  const lines = [];
  lines.push(`📄 ${currentSummary.title || currentTab?.title || "Summary"}`);
  lines.push("");
  lines.push("Overview");
  lines.push(currentSummary.summary || "");
  lines.push("");
  lines.push("Key Points");
  (currentSummary.bullets || []).forEach((b) => lines.push(`• ${b}`));

  if (currentSummary.insights?.length) {
    lines.push("");
    lines.push("Insights");
    currentSummary.insights.forEach((i) => lines.push(`→ ${i}`));
  }

  if (currentSummary.keyTopics?.length) {
    lines.push("");
    lines.push(`Topics: ${currentSummary.keyTopics.join(", ")}`);
  }

  lines.push("");
  lines.push(`Source: ${currentTab?.url || ""}`);
  lines.push(`Summarized by Summ`);

  try {
    await navigator.clipboard.writeText(lines.join("\n"));
    els.btnCopy.classList.add("copied");
    els.btnCopy.innerHTML = `
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="20 6 9 17 4 12"/>
      </svg>
      Copied!`;
    setTimeout(() => {
      els.btnCopy.classList.remove("copied");
      els.btnCopy.innerHTML = `
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
        </svg>
        Copy`;
    }, 2000);
  } catch (err) {
    console.error("[Summ] Clipboard write failed:", err);
  }
}

// ─── Event Bindings ────────────────────────────────────────────────────────────

function bindEvents() {
  els.btnSummarize?.addEventListener("click", () => startSummarize(false));
  els.btnRetry?.addEventListener("click", () => startSummarize(false));
  els.btnRefresh?.addEventListener("click", () => startSummarize(true));
  els.btnClear?.addEventListener("click", () => {
    currentSummary = null;
    showState("ready");
  });
  els.btnCopy?.addEventListener("click", copySummary);
  els.btnSettings?.addEventListener("click", openSettings);
  els.btnGoSettings?.addEventListener("click", openSettings);
  els.btnErrorSettings?.addEventListener("click", openSettings);

  // Keyboard shortcut: Enter on ready state
  document.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !states.ready.hidden) {
      startSummarize(false);
    }
  });
}

// ─── Helpers ───────────────────────────────────────────────────────────────────

function openSettings() {
  chrome.runtime.openOptionsPage();
  window.close();
}

function setLoadingStep(text) {
  if (els.loadingStep) els.loadingStep.textContent = text;
}

function sendMessage(payload) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(payload, (response) => {
        if (chrome.runtime.lastError) {
          console.error("[Summ popup] sendMessage error:", chrome.runtime.lastError);
          resolve(null);
          return;
        }
        resolve(response);
      });
    } catch (err) {
      console.error("[Summ popup] sendMessage threw:", err);
      resolve(null);
    }
  });
}

async function getCachedSummaryFromStorage(url) {
  // We ask the service worker to check — it has the cache logic
  // But for speed, we just trigger a normal summarize which checks cache internally
  return null; // Cache is handled in service worker
}

function formatContentType(type) {
  const map = {
    article: "Article",
    news: "News",
    product: "Product",
    documentation: "Docs",
    blog: "Blog",
    video: "Video",
    other: "Page",
  };
  return map[type] || "Page";
}

// Prevent XSS — only use textContent, never innerHTML with user data
function sanitizeText(str) {
  return String(str || "").slice(0, 500);
}

// Only allow http/https/data favicon URLs
function sanitizeUrl(url) {
  if (!url) return "";
  if (url.startsWith("http://") || url.startsWith("https://") || url.startsWith("data:image/")) {
    return url;
  }
  return "";
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ─── Boot ──────────────────────────────────────────────────────────────────────
// bindEvents is called from init() after tab is loaded
