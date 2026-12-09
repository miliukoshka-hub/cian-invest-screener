'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PROJECT_DIR = path.resolve(__dirname, '..');
const ARCHIVE_DIR = path.join(PROJECT_DIR, 'Архив');
const ARCHIVE_JSON = path.join(ARCHIVE_DIR, 'объекты.json');
const ARCHIVE_CSV = path.join(ARCHIVE_DIR, 'объекты.csv');

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}

function isRealCianListing(item) {
  return item && /^\d{6,}$/.test(String(item.id || '')) &&
    /^https:\/\/www\.cian\.ru\/sale\/flat\/\d{6,}\/?$/i.test(item.url || '');
}

function csvCell(value) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`;
}

function writeArchive(records) {
  fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
  const snapshot = { updatedAt: new Date().toISOString(), uniqueCount: records.length, items: records };
  fs.writeFileSync(ARCHIVE_JSON, JSON.stringify(snapshot, null, 2), 'utf8');

  const columns = [
    ['Дата первого сбора', 'firstSeenAt'], ['ID ЦИАН', 'id'], ['Объект', 'title'], ['Тип', 'propertyType'],
    ['Рынок', 'marketType'], ['Комнатность', 'rooms'], ['Площадь, м²', 'area'], ['Этаж', 'floor'],
    ['Этажей в доме', 'floorsTotal'], ['Адрес', 'address'], ['Метро', 'metro'], ['Пешком до метро, мин', 'metroTime'],
    ['Цена, ₽', 'price'], ['Цена за м², ₽', 'pricePerSqm'], ['Ремонт', 'repairState'], ['Ссылка', 'url'],
  ];
  const lines = [columns.map(([label]) => csvCell(label)).join(';')];
  for (const item of records) lines.push(columns.map(([, key]) => csvCell(item[key])).join(';'));
  fs.writeFileSync(ARCHIVE_CSV, '\uFEFF' + lines.join('\r\n'), 'utf8');
}

function seedExistingRecords() {
  const files = [
    path.join(PROJECT_DIR, 'data', 'live-cian-cards.json'),
    path.join(PROJECT_DIR, 'data', 'live-cian-flip-cards.json'),
    path.join(PROJECT_DIR, 'data', 'cian-browser-page-cache.json'),
    path.join(PROJECT_DIR, 'data', 'cian-parsed-results.json'),
  ];
  const seeded = new Map();
  for (const file of files) {
    const doc = readJson(file);
    const items = Array.isArray(doc) ? doc : Array.isArray(doc?.items) ? doc.items : [];
    for (const item of items) {
      if (!isRealCianListing(item)) continue;
      const captured = item.snapshotAt || doc?.updatedAt || item.updatedAt || new Date().toISOString();
      if (!seeded.has(String(item.id))) seeded.set(String(item.id), { ...item, firstSeenAt: captured, isNew: false });
    }
  }
  return [...seeded.values()];
}

const DAILY_NEW_LIMIT = 20;

function localDay(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function readArchiveDailyState(now = new Date()) {
  const existing = readJson(ARCHIVE_JSON);
  const items = Array.isArray(existing?.items) ? existing.items : [];
  const ids = [];
  const today = localDay(now);
  let todayNewCount = 0;
  for (const item of items) {
    if (!isRealCianListing(item)) continue;
    ids.push(String(item.id));
    if (localDay(item.firstSeenAt) === today) todayNewCount += 1;
  }
  return {
    ids,
    todayNewCount,
    slots: Math.max(0, DAILY_NEW_LIMIT - todayNewCount),
    dailyNewLimit: DAILY_NEW_LIMIT,
  };
}

function selectDailyListings(items, records, now = new Date()) {
  const today = localDay(now);
  const stamp = now.toISOString();
  const alreadyToday = [...records.values()].filter((item) => localDay(item.firstSeenAt) === today).length;
  let slots = Math.max(0, DAILY_NEW_LIMIT - alreadyToday);
  const kept = [];
  const newIds = [];
  const deferredIds = [];
  for (const item of items) {
    if (!isRealCianListing(item)) continue;
    const key = String(item.id);
    const existing = records.get(key);
    if (existing) {
      kept.push({
        ...item,
        isNew: localDay(existing.firstSeenAt) === today,
        firstSeenAt: existing.firstSeenAt,
      });
      continue;
    }
    if (slots <= 0) {
      deferredIds.push(key);
      continue;
    }
    slots -= 1;
    newIds.push(key);
    records.set(key, { ...item, firstSeenAt: stamp, isNew: true });
    kept.push({ ...item, isNew: true, firstSeenAt: stamp });
  }
  return {
    kept,
    newIds,
    deferredIds,
    todayNewCount: alreadyToday + newIds.length,
    dailyNewLimit: DAILY_NEW_LIMIT,
  };
}

function archiveListings(items = []) {
  fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
  const existing = readJson(ARCHIVE_JSON);
  const records = new Map();
  const initialItems = Array.isArray(existing?.items) ? existing.items : seedExistingRecords();
  for (const item of initialItems) {
    if (isRealCianListing(item)) records.set(String(item.id), { ...item, isNew: false });
  }

  const selected = selectDailyListings(items, records, new Date());
  writeArchive([...records.values()]);
  return {
    items: selected.kept,
    newCount: selected.newIds.length,
    deferredCount: selected.deferredIds.length,
    todayNewCount: selected.todayNewCount,
    dailyNewLimit: selected.dailyNewLimit,
    archiveCount: records.size,
    archiveDir: ARCHIVE_DIR,
  };
}

module.exports = {
  archiveListings,
  selectDailyListings,
  readArchiveDailyState,
  DAILY_NEW_LIMIT,
  ARCHIVE_DIR,
  ARCHIVE_JSON,
  ARCHIVE_CSV,
};
