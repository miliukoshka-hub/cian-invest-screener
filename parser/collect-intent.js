'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const INTENT_PATH = path.join(__dirname, '..', 'data', 'collect-intent.json');
const DEFAULT_TTL_MS = 180000;

function pageKeyFromUrl(value) {
  try {
    const u = new URL(String(value || ''));
    u.searchParams.delete('p');
    u.searchParams.delete('page');
    return u.toString();
  } catch (_) {
    return String(value || '');
  }
}

function readIntent() {
  try {
    return JSON.parse(fs.readFileSync(INTENT_PATH, 'utf8'));
  } catch (_) {
    return null;
  }
}

function writeIntent(intent) {
  fs.mkdirSync(path.dirname(INTENT_PATH), { recursive: true });
  fs.writeFileSync(INTENT_PATH, JSON.stringify(intent, null, 2), 'utf8');
}

function isExpired(intent) {
  if (!intent || !intent.expiresAt) return true;
  return Date.now() > new Date(intent.expiresAt).getTime();
}

function createCollectIntent({ targetUrl, filters = {}, investorSettings = {} } = {}) {
  const now = Date.now();
  const intent = {
    id: crypto.randomUUID(),
    status: 'waiting',
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + DEFAULT_TTL_MS).toISOString(),
    targetUrl: String(targetUrl || ''),
    pageKey: pageKeyFromUrl(targetUrl),
    filters,
    investorSettings,
    result: null,
  };
  writeIntent(intent);
  return intent;
}

function getCollectIntent() {
  const intent = readIntent();
  if (!intent) {
    return { active: false, status: 'idle', intent: null };
  }
  if (isExpired(intent) && intent.status === 'waiting') {
    intent.status = 'expired';
    intent.result = { error: 'Время ожидания сбора истекло. Откройте выдачу ЦИАН снова и нажмите сбор.' };
    writeIntent(intent);
  }
  return {
    active: intent.status === 'waiting' && !isExpired(intent),
    status: intent.status,
    intent,
  };
}

function urlMatchesIntent(currentUrl, intent) {
  if (!intent || !intent.pageKey) return false;
  const currentKey = pageKeyFromUrl(currentUrl);
  if (currentKey === intent.pageKey) return true;
  try {
    const target = new URL(intent.pageKey);
    const current = new URL(currentKey);
    if (target.origin !== current.origin || target.pathname !== current.pathname) return false;
    const targetParams = [...target.searchParams.entries()].filter(([k]) => k !== 'p' && k !== 'page');
    return targetParams.every(([k, v]) => current.searchParams.get(k) === v);
  } catch (_) {
    return false;
  }
}

function completeCollectIntent(payload = {}) {
  const intent = readIntent();
  if (!intent) return null;
  intent.status = payload.error ? 'failed' : 'done';
  intent.completedAt = new Date().toISOString();
  intent.result = {
    scannedCount: Number(payload.scannedCount) || 0,
    totalCount: Number(payload.totalCount) || 0,
    sourceUrl: payload.sourceUrl || '',
    error: payload.error || '',
  };
  writeIntent(intent);
  return intent;
}

function clearCollectIntent() {
  try {
    fs.unlinkSync(INTENT_PATH);
  } catch (_) {}
}

module.exports = {
  INTENT_PATH,
  createCollectIntent,
  getCollectIntent,
  urlMatchesIntent,
  completeCollectIntent,
  clearCollectIntent,
  pageKeyFromUrl,
};