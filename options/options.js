/**
 * Summ — Options Page Script
 *
 * Handles:
 * - Saving/removing API key to chrome.storage.local
 * - Showing key status (set/not set)
 * - Toggling key visibility
 * - Clearing all cached summaries
 */

"use strict";

const $ = (id) => document.getElementById(id);

const els = {
  apiKeyInput:    $("api-key-input"),
  btnSave:        $("btn-save"),
  btnRemove:      $("btn-remove"),
  btnToggleKey:   $("btn-toggle-key"),
  iconEye:        $("icon-eye"),
  iconEyeOff:     $("icon-eye-off"),
  keyStatus:      $("key-status"),
  statusDot:      $("status-dot"),
  statusText:     $("status-text"),
  alertSave:      $("alert-save"),
  alertText:      $("alert-text"),
  btnClearCache:  $("btn-clear-cache"),
  alertCache:     $("alert-cache"),
  alertCacheText: $("alert-cache-text"),
};

// ─── Init ──────────────────────────────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", init);

async function init() {
  await loadCurrentKey();
  bindEvents();
}

async function loadCurrentKey() {
  const { summ_api_key } = await chrome.storage.local.get("summ_api_key");

  if (summ_api_key) {
    // Show masked key — show first 10 chars then asterisks
    const masked = summ_api_key.slice(0, 14) + "•".repeat(16);
    els.apiKeyInput.value = masked;
    els.apiKeyInput.dataset.hasKey = "true";
    showKeyStatus(true);
    els.btnRemove.hidden = false;
  } else {
    els.apiKeyInput.value = "";
    els.apiKeyInput.dataset.hasKey = "false";
    showKeyStatus(false);
    els.btnRemove.hidden = true;
  }
}

// ─── Key Status ────────────────────────────────────────────────────────────────

function showKeyStatus(isSet) {
  els.keyStatus.hidden = false;
  if (isSet) {
    els.statusDot.className = "status-dot active";
    els.statusText.textContent = "API key is configured";
  } else {
    els.statusDot.className = "status-dot";
    els.statusText.textContent = "No API key set";
  }
}

// ─── Save Key ──────────────────────────────────────────────────────────────────

async function saveKey() {
  const value = els.apiKeyInput.value.trim();

  // If input shows masked key and user hasn't changed it, nothing to save
  if (els.apiKeyInput.dataset.hasKey === "true" && value.includes("•")) {
    showAlert("alertSave", "alertText", "No changes to save.", "error");
    return;
  }

  if (!value) {
    showAlert("alertSave", "alertText", "Please enter an API key.", "error");
    return;
  }

  // Basic format validation — Anthropic keys start with sk-ant-
  if (!value.startsWith("sk-ant-")) {
    showAlert("alertSave", "alertText", "That doesn't look like an Anthropic API key (should start with sk-ant-).", "error");
    return;
  }

  if (value.length < 40) {
    showAlert("alertSave", "alertText", "API key seems too short. Please double-check it.", "error");
    return;
  }

  await chrome.storage.local.set({ summ_api_key: value });
  await loadCurrentKey();
  showAlert("alertSave", "alertText", "API key saved successfully.", "success");
}

// ─── Remove Key ────────────────────────────────────────────────────────────────

async function removeKey() {
  if (!confirm("Are you sure you want to remove your API key? Summ won't be able to generate summaries until you add a new one.")) {
    return;
  }

  await chrome.storage.local.remove("summ_api_key");
  els.apiKeyInput.value = "";
  els.apiKeyInput.dataset.hasKey = "false";
  els.btnRemove.hidden = true;
  showKeyStatus(false);
  showAlert("alertSave", "alertText", "API key removed.", "success");
}

// ─── Toggle Key Visibility ─────────────────────────────────────────────────────

function toggleKeyVisibility() {
  const isPassword = els.apiKeyInput.type === "password";
  els.apiKeyInput.type = isPassword ? "text" : "password";
  els.iconEye.hidden = isPassword;
  els.iconEyeOff.hidden = !isPassword;
}

// ─── Clear Cache ───────────────────────────────────────────────────────────────

async function clearAllCache() {
  // When input is focused, clear masked key so user can type new one
  const all = await chrome.storage.local.get(null);
  const cacheKeys = Object.keys(all).filter((k) => k.startsWith("summ_cache_"));

  if (cacheKeys.length === 0) {
    showAlert("alertCache", "alertCacheText", "No cached summaries to clear.", "error");
    return;
  }

  await chrome.storage.local.remove(cacheKeys);
  showAlert("alertCache", "alertCacheText", `Cleared ${cacheKeys.length} cached summary${cacheKeys.length !== 1 ? "ies" : ""}.`, "success");
}

// ─── Alert Helper ──────────────────────────────────────────────────────────────

let alertTimers = {};

function showAlert(alertId, textId, message, type) {
  const alertEl = $(alertId);
  const textEl = $(textId);
  if (!alertEl || !textEl) return;

  textEl.textContent = message;
  alertEl.className = `alert ${type}`;
  alertEl.hidden = false;

  if (alertTimers[alertId]) clearTimeout(alertTimers[alertId]);
  alertTimers[alertId] = setTimeout(() => {
    alertEl.hidden = true;
  }, 4000);
}

// ─── Input Focus: Clear Mask ───────────────────────────────────────────────────

function onKeyInputFocus() {
  // If showing a masked key, clear it so user can type fresh
  if (els.apiKeyInput.dataset.hasKey === "true" && els.apiKeyInput.value.includes("•")) {
    els.apiKeyInput.value = "";
    els.apiKeyInput.dataset.hasKey = "false";
  }
}

// ─── Events ────────────────────────────────────────────────────────────────────

function bindEvents() {
  els.btnSave.addEventListener("click", saveKey);
  els.btnRemove.addEventListener("click", removeKey);
  els.btnToggleKey.addEventListener("click", toggleKeyVisibility);
  els.btnClearCache.addEventListener("click", clearAllCache);
  els.apiKeyInput.addEventListener("focus", onKeyInputFocus);

  // Allow Enter to save
  els.apiKeyInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") saveKey();
  });
}
