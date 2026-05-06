# Summ — AI Page Summarizer

A Chrome Extension (Manifest V3) that extracts content from any webpage and generates a structured AI summary using the Anthropic Claude API.

---

## Features

- **One-click summarization** of any webpage
- **Structured output**: overview paragraph, bullet-point key points, deeper insights, key topics
- **Reading time** and word count estimates
- **24-hour summary caching** per URL — no redundant API calls
- **Clean dark UI** with loading states, error handling, and keyboard accessibility
- **Copy summary** to clipboard with one click
- **Re-summarize** to force a fresh summary (clears cache for current URL)
- **Secure API key storage** — key lives in `chrome.storage.local`, never in source code

---

## Installation (Local / Developer Mode)

This extension is not on the Chrome Web Store. Install it locally:

**Step 1 — Download**

Clone or download this repository:

```bash
git clone [https://github.com/yourusername/ai-page-summarizer.git](https://github.com/Kimathii/AI-Page-Summarizer)
```

Or download the ZIP and extract it.

**Step 2 — Open Chrome Extensions**

Go to `chrome://extensions` in your browser.

**Step 3 — Enable Developer Mode**

Toggle **Developer mode** on (top-right corner).

**Step 4 — Load the Extension**

Click **Load unpacked** and select the `ai-page-summarizer` folder (the one containing `manifest.json`).

The Summ icon will appear in your Chrome toolbar.

**Step 5 — Add Your API Key**

Click the Summ icon → Click the ⚙ settings icon (top right of popup) → Enter your Anthropic API key → Click **Save Key**.

Get an API key at any chose LLM organization of your choice, availanle for free and paid versions.

**Step 6 — Summarize**

Navigate to any article or webpage → Click the Summ icon → Click **Summarize this page**.

---

## Project Structure

```
ai-page-summarizer/
├── manifest.json                  # MV3 manifest — permissions, entry points
├── background/
│   └── service-worker.js          # API calls, caching, message routing
├── content/
│   └── content-script.js          # Page content extraction
├── popup/
│   ├── popup.html                 # Extension popup UI
│   ├── popup.css                  # Popup styles
│   └── popup.js                   # Popup logic and state machine
├── options/
│   ├── options.html               # Settings page
│   ├── options.css                # Settings styles
│   └── options.js                 # Settings logic
├── icons/
│   ├── icon16.png
│   ├── icon48.png
│   └── icon128.png
└── README.md
```

---

## Architecture

### Message Flow

```
User clicks "Summarize"
        │
        ▼
  popup.js
  sendMessage(SUMMARIZE_PAGE, { tabId, url })
        │
        ▼
  service-worker.js
  ├── Check chrome.storage.local cache for this URL
  │   └── Cache hit → return cached data immediately
  │
  ├── Read API key from chrome.storage.local
  │   └── No key → return error (NO_API_KEY)
  │
  ├── sendMessage(EXTRACT_CONTENT) → content-script.js
  │   └── Returns: { title, text, wordCount, metaDesc, url }
  │
  ├── POST to api.anthropic.com/v1/messages
  │   └── Returns structured JSON summary
  │
  ├── Store result in chrome.storage.local with TTL
  │
  └── Return summary to popup.js
        │
        ▼
  popup.js renders summary UI
```

### Component Responsibilities

**`manifest.json`**
Declares MV3 compliance. Specifies only the minimum required permissions: `activeTab` (read current tab info), `storage` (cache + settings), `scripting` (fallback injection). The only host permission is `https://api.anthropic.com/*` to allow the service worker to make API calls.

**`background/service-worker.js`**
The brain of the extension. Runs as a MV3 service worker (no persistent background page). Owns all external communication — the only file that ever touches the API key or calls the Anthropic API. Implements URL-based caching with a 24-hour TTL. Routes all inter-component messages.

**`content/content-script.js`**
Injected into every page at `document_idle`. Listens for `EXTRACT_CONTENT` messages and responds with structured page content. Uses a prioritized selector strategy to find the main article content before falling back to heuristic density scoring. Strips navigation, sidebars, ads, comments, and other noise.

**`popup/popup.*`**
The user-facing UI. Implements a 5-state machine: `no-key | ready | loading | error | summary`. Communicates only with the service worker — never directly with external APIs. All user-facing content is set via `textContent` (never `innerHTML`) to prevent XSS.

**`options/options.*`**
Settings page for API key management. Validates key format before saving, masks the stored key in the UI, and provides cache clearing functionality.

---

## AI Integration

### Model

`claude-sonnet-4-20250514` — chosen for its strong comprehension, structured output reliability, and speed.

### Prompt Strategy

The service worker sends a system prompt establishing the summarizer role, then a user prompt with:
- The page URL, title, and meta description
- Up to 12,000 characters of extracted body text (trimmed to stay within token budget)
- A strict JSON schema that Claude must return

The model is asked to return **only** a JSON object — no markdown fences, no preamble. The response is parsed and validated before being sent to the popup.

### Content Truncation

Page content is capped at 12,000 characters before being sent to the API. This keeps costs low and stays well within context limits while capturing the vast majority of article content.

### Structured Output Schema

```json
{
  "title": "Clean readable title",
  "summary": "2-3 sentence overview",
  "bullets": ["Key point 1", "..."],
  "insights": ["Deeper observation 1", "..."],
  "readingTimeMinutes": 4,
  "wordCount": 850,
  "contentType": "article|news|product|documentation|blog|video|other",
  "sentiment": "positive|neutral|negative|mixed",
  "keyTopics": ["topic1", "topic2"]
}
```

---

## Security Decisions

### API Key Never in Source Code

The API key is entered by the user at runtime and stored in `chrome.storage.local`. It is never:
- Hardcoded anywhere in the extension files
- Committed to source control
- Sent to any server other than `api.anthropic.com`
- Accessible from content scripts (only the service worker reads it)

### API Calls Only from Service Worker

Content scripts and the popup UI cannot make API calls directly. All external communication is funneled through the background service worker, which validates the request origin before acting.

### Message Validation

All `chrome.runtime.onMessage` listeners validate `sender.id === chrome.runtime.id` to reject messages from unexpected origins.

### XSS Prevention

All user-facing content from the AI response is set via `element.textContent`, never `innerHTML`. URLs (favicons) are validated to allow only `http://`, `https://`, and `data:image/` schemes before being used in CSS.

### Minimal Permissions

The extension requests only:
- `activeTab` — to get the current tab's URL and inject content scripts on demand
- `storage` — for API key and summary cache
- `scripting` — for fallback content extraction only

No `tabs`, no `webRequest`, no broad host permissions beyond the Anthropic API endpoint.

### Content Security

The content script only reads from the page — it never writes to the DOM unless a future highlight feature is enabled. It runs in an isolated world and cannot access page JavaScript variables.

---

## Caching

Summaries are cached in `chrome.storage.local` keyed by a normalized, base64-encoded URL (fragment stripped, trailing slash removed). Each cache entry has a `cachedAt` timestamp. On retrieval, if the entry is older than 24 hours it is deleted and a fresh summary is fetched. Users can clear all cached summaries from the Settings page, or force a re-summarize (which clears only the current URL's cache) via the popup footer.

---

## Trade-offs

| Decision | Trade-off |
|----------|-----------|
| Anthropic API called directly from service worker | Simpler architecture — no proxy server to deploy or maintain. The key is as safe as the user's browser profile. A proxy would add true server-side security but requires infrastructure. |
| Content capped at 12,000 chars | Keeps API costs low and latency short. Very long documents may lose tail content. A future "deep summarize" mode could chunk and summarize in passes. |
| 24-hour cache TTL | Avoids redundant calls for static content. Live news pages or dashboards may serve stale summaries. TTL is configurable in the service worker constant. |
| JSON-only AI response | Reliable parsing but slightly more brittle than free-form text. If the model returns malformed JSON, the user sees a clear error. |
| MV3 service worker (no persistent background) | Chrome requirement for new extensions. The service worker may be terminated between requests — this is fine because all state lives in `chrome.storage`, not memory. |

---

## Development Notes

To reload after making changes:
1. Go to `chrome://extensions`
2. Click the refresh icon on the Summ card

To view service worker logs:
1. Go to `chrome://extensions`
2. Click **Service Worker** link under Summ

To view popup logs:
1. Right-click the Summ popup → Inspect

---

## Requirements

- Google Chrome 88+ (Manifest V3 support)
- An Anthropic API key with access to Claude Sonnet

---

## License

MIT
