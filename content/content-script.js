/**
 * Summ — Content Script
 *
 * Responsibilities:
 * - Listen for EXTRACT_CONTENT messages from service worker
 * - Extract readable page content using heuristic filtering
 * - Prefer main article content over nav/sidebar/footer clutter
 * - Return structured content object
 *
 * Security: Only responds to messages from own extension.
 * Does NOT inject anything into the page unless asked to highlight.
 */

(function () {
  "use strict";

  // Prevent double-injection
  if (window.__summContentScriptLoaded) return;
  window.__summContentScriptLoaded = true;

  // ─── Message Listener ──────────────────────────────────────────────────────

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // Only respond to messages from our own extension
    if (sender.id !== chrome.runtime.id) return false;

    if (message.type === "EXTRACT_CONTENT") {
      try {
        const data = extractContent();
        sendResponse({ success: true, data });
      } catch (err) {
        sendResponse({ success: false, error: err.message });
      }
      return true;
    }

    return false;
  });

  // ─── Content Extraction ────────────────────────────────────────────────────

  function extractContent() {
    const title = getCleanTitle();
    const metaDesc = getMetaDescription();
    const { text, usedSelector } = getMainContent();
    const wordCount = countWords(text);
    const url = window.location.href;

    return {
      title,
      metaDesc,
      text,
      wordCount,
      url,
      usedSelector,
      extractedAt: Date.now(),
    };
  }

  // ─── Title Extraction ──────────────────────────────────────────────────────

  function getCleanTitle() {
    // Try og:title first (cleaner, no site name suffix)
    const ogTitle = document.querySelector('meta[property="og:title"]')?.content;
    if (ogTitle && ogTitle.trim()) return ogTitle.trim();

    // Try twitter:title
    const twitterTitle = document.querySelector('meta[name="twitter:title"]')?.content;
    if (twitterTitle && twitterTitle.trim()) return twitterTitle.trim();

    // Try H1 (article headline)
    const h1 = document.querySelector("h1");
    if (h1 && h1.textContent.trim()) return h1.textContent.trim();

    // Fall back to document.title (strip common site name patterns: "Title | Site" or "Title - Site")
    const raw = document.title || "";
    return raw.replace(/\s*[\|\-–—]\s*.+$/, "").trim() || raw;
  }

  // ─── Meta Description ──────────────────────────────────────────────────────

  function getMetaDescription() {
    return (
      document.querySelector('meta[name="description"]')?.content ||
      document.querySelector('meta[property="og:description"]')?.content ||
      ""
    ).trim();
  }

  // ─── Main Content Extraction ───────────────────────────────────────────────

  // Ordered priority list — first match with enough content wins
  const CONTENT_SELECTORS = [
    "article",
    '[role="article"]',
    "main article",
    "main",
    '[role="main"]',
    ".post-content",
    ".article-content",
    ".article-body",
    ".entry-content",
    ".post-body",
    ".story-body",
    ".story-content",
    ".article__body",
    ".content-body",
    ".page-content",
    ".main-content",
    "#article-body",
    "#article-content",
    "#main-content",
    "#content",
    "#main",
  ];

  // Elements to always strip from extracted content
  const NOISE_SELECTORS = [
    "nav",
    "header",
    "footer",
    "aside",
    '[role="navigation"]',
    '[role="banner"]',
    '[role="contentinfo"]',
    '[role="complementary"]',
    ".nav",
    ".navbar",
    ".navigation",
    ".menu",
    ".sidebar",
    ".side-bar",
    ".widget",
    ".ad",
    ".ads",
    ".advertisement",
    ".promo",
    ".related",
    ".related-posts",
    ".recommended",
    ".comments",
    ".comment-section",
    "#comments",
    ".social-share",
    ".share-buttons",
    ".newsletter",
    ".subscribe",
    ".cookie-notice",
    ".cookie-banner",
    ".popup",
    ".modal",
    ".overlay",
    "script",
    "style",
    "noscript",
    "iframe",
    "svg",
    "[aria-hidden='true']",
  ];

  function getMainContent() {
    // Try each selector in priority order
    for (const selector of CONTENT_SELECTORS) {
      const el = document.querySelector(selector);
      if (el) {
        const text = extractTextFromElement(el);
        const words = countWords(text);
        // Must have meaningful content (at least 100 words)
        if (words >= 100) {
          return { text: text.slice(0, 15000), usedSelector: selector };
        }
      }
    }

    // Heuristic fallback: score all block elements and pick the richest
    const candidate = findContentByHeuristic();
    if (candidate) {
      return { text: candidate.slice(0, 15000), usedSelector: "heuristic" };
    }

    // Last resort: full body with noise stripped
    const bodyText = extractTextFromElement(document.body);
    return { text: bodyText.slice(0, 15000), usedSelector: "body" };
  }

  function extractTextFromElement(el) {
    const cloned = el.cloneNode(true);

    // Remove all noise elements from the clone
    NOISE_SELECTORS.forEach((sel) => {
      try {
        cloned.querySelectorAll(sel).forEach((node) => node.remove());
      } catch (_) {}
    });

    // Preserve paragraph structure with newlines
    // Replace block elements with newlines before getting text
    cloned.querySelectorAll("p, h1, h2, h3, h4, h5, h6, li, br, div").forEach((node) => {
      const tag = node.tagName.toLowerCase();
      if (["h1", "h2", "h3", "h4", "h5", "h6"].includes(tag)) {
        node.insertAdjacentText("afterbegin", "\n\n");
        node.insertAdjacentText("beforeend", "\n");
      } else if (tag === "p" || tag === "div") {
        node.insertAdjacentText("beforeend", "\n");
      } else if (tag === "li") {
        node.insertAdjacentText("afterbegin", "• ");
        node.insertAdjacentText("beforeend", "\n");
      }
    });

    return (cloned.innerText || cloned.textContent || "")
      .replace(/\t/g, " ")
      .replace(/ {2,}/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  // Score page sections by text density to find the main content block
  function findContentByHeuristic() {
    const candidates = document.querySelectorAll("div, section");
    let bestScore = 0;
    let bestText = null;

    candidates.forEach((el) => {
      // Skip tiny or deeply nested elements
      if (el.children.length < 2) return;

      const rect = el.getBoundingClientRect();
      if (rect.width < 200) return;

      const text = extractTextFromElement(el);
      const words = countWords(text);
      if (words < 80) return;

      // Score: reward paragraph count and penalize link density
      const paragraphs = el.querySelectorAll("p").length;
      const links = el.querySelectorAll("a").length;
      const linkDensity = links / Math.max(words, 1);
      const score = words + paragraphs * 10 - linkDensity * 100;

      if (score > bestScore) {
        bestScore = score;
        bestText = text;
      }
    });

    return bestText;
  }

  // ─── Utilities ─────────────────────────────────────────────────────────────

  function countWords(text) {
    return (text || "").split(/\s+/).filter(Boolean).length;
  }
})();
