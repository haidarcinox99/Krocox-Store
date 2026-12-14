import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import pino from 'pino';
import QRCode from 'qrcode';
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
} from '@whiskeysockets/baileys';
import { config } from './config.js';

const logger = pino({ level: process.env.LOG_LEVEL || 'warn' });
const DATA_DIR = path.resolve(process.env.DATA_DIR || '.');
const AUTH_DIR = path.resolve(DATA_DIR, 'auth_info');
const LOG_DIR = path.resolve(DATA_DIR, config.log.dir);
const ADD_LIST_FILE = path.resolve(DATA_DIR, config.addList.file);
const STATE_FILE = path.resolve(DATA_DIR, config.receipt.file);
const QR_FILE = path.resolve(DATA_DIR, 'qr.png');
const lastReplyAt = new Map();

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(LOG_DIR, { recursive: true });

let sock = null;
let reconnectTimer = null;
let isConnected = false;

function format(text, name, storeName = config.storeName) {
  return String(text)
    .replaceAll('{store}', storeName)
    .replaceAll('{name}', name || 'Pelanggan');
}

function logEntry(direction, jid, name, text) {
  const day = new Date().toISOString().slice(0, 10);
  const file = path.join(LOG_DIR, `${config.log.fileName}-${day}.jsonl`);
  const row = JSON.stringify({
    time: new Date().toISOString(),
    direction,
    jid,
    name,
    text,
  });
  fs.appendFileSync(file, `${row}\n`, 'utf8');
}

function extractText(msg) {
  const m = msg.message || {};
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    ''
  ).trim();
}

function normalize(text) {
  return String(text).toLowerCase().replace(/\s+/g, ' ').trim();
}

function matches(value, list) {
  return list.some((item) => value === normalize(item));
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesKeyword(value, word) {
  return new RegExp(`\\b${escapeRegex(normalize(word))}\\b`, 'iu').test(value);
}

function levenshtein(a, b) {
  const distances = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i += 1) distances[i][0] = i;
  for (let j = 0; j <= b.length; j += 1) distances[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      distances[i][j] = Math.min(
        distances[i - 1][j] + 1,
        distances[i][j - 1] + 1,
        distances[i - 1][j - 1] + cost,
      );
    }
  }
  return distances[a.length][b.length];
}

function closestKeyword(value, store) {
  const words = value.split(' ').filter(Boolean);
  if (words.length !== 1) return null;
  const word = words[0];
  const candidates = new Set([
    config.list.keyword,
    ...getAppNames(store),
    ...config.keywords.flatMap((item) => item.match),
    ...(store.keywords || []).flatMap((item) => item.match),
  ]);
  let best = null;
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    const normalized = normalize(candidate);
    if (!normalized || normalized === word) continue;
    const distance = levenshtein(word, normalized);
    if (distance < bestDistance || (distance === bestDistance && normalized < best)) {
      best = normalized;
      bestDistance = distance;
    }
  }
  const maxDistance = word.length <= 4 ? 1 : 2;
  return bestDistance <= maxDistance ? best : null;
}

function matchCommand(text, names) {
  for (const name of names) {
    const match = text.match(new RegExp(`^${escapeRegex(name)}(?:\\s+([\\s\\S]*))?$`, 'i'));
    if (match) return { command: name, rest: (match[1] || '').trim() };
  }
  return null;
}

function readTextFile(file) {
  try {
    return fs.readFileSync(path.resolve(file), 'utf8').trim();
  } catch {
    return '';
  }
}

let catalogWiped = false;

function emptyStore() {
  return {
    active: false,
    storeId: null,
    name: config.storeName,
    catalog: [],
    keywords: [],
    listTemplate: config.list.template,
    done: { ...config.receipt.done },
    proses: { ...config.receipt.proses },
    expiresAt: null,
    expiredNotified: false,
    lastReminded: '',
    restoredLegacy: false,
  };
}

function defaultState() {
  return {
    listFile: config.list.file,
    schemaVersion: 3,
    nextStoreSeq: 1,
    defaultStore: { ...emptyStore(), active: true },
    groups: {},
  };
}

function loadState() {
  try {
    const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (saved.schemaVersion === 3 && saved.defaultStore && saved.groups) {
      return { ...defaultState(), ...saved };
    }
    const migrated = defaultState();
    migrated.listFile = saved.listFile || config.list.file;
    migrated.defaultStore = {
      ...emptyStore(),
      active: true,
      catalog: Array.isArray(saved.catalog) ? saved.catalog : [],
      keywords: loadCustomKeywords(),
      listTemplate: saved.listTemplate || config.list.template,
      done: { ...config.receipt.done, ...saved.done },
      proses: { ...config.receipt.proses, ...saved.proses },
    };
    migrated.groups =
      saved.groups && typeof saved.groups === 'object' ? saved.groups : {};
    catalogWiped = true;
    return migrated;
  } catch {
    return defaultState();
  }
}

const state = loadState();

function saveState() {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
}

if (catalogWiped) saveState();

function legacySnapshot() {
  const keywords = [];
  const customs = loadCustomKeywords();
  const hasAm = customs.some((item) =>
    (item.match || []).some((word) => ['am', 'alight motion', 'alight'].includes(normalize(word))),
  );
  if (!hasAm) {
    keywords.push({
      name: 'alight motion',
      match: ['am', 'alight motion', 'alight'],
      replyFile: 'data/──〔 ALIGHT MOTION 〕──.txt',
    });
  }
  keywords.push(...customs);
  return {
    name: config.storeName,
    catalog: parseAppNames(readListFile()),
    keywords,
    listTemplate: config.list.template,
    done: { ...config.receipt.done },
    proses: { ...config.receipt.proses },
  };
}

function restoreLegacyGroups() {
  let changed = false;
  for (const jid of config.legacyGroupJids || []) {
    const store = ensureGroupStore(jid);
    if (store.restoredLegacy) continue;
    const snapshot = legacySnapshot();
    store.name = snapshot.name;
    store.catalog = snapshot.catalog;
    store.keywords = snapshot.keywords;
    store.listTemplate = snapshot.listTemplate;
    store.done = snapshot.done;
    store.proses = snapshot.proses;
    store.active = true;
    store.expiresAt = null;
    store.expiredNotified = false;
    store.lastReminded = '';
    store.restoredLegacy = true;
    changed = true;
  }
  if (changed) saveState();
}

restoreLegacyGroups();


function readListFile() {
  return readTextFile(state.listFile);
}

function loadCustomKeywords() {
  try {
    const data = JSON.parse(fs.readFileSync(ADD_LIST_FILE, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function ensureSeed(storagePath, seedPath) {
  try {
    if (!fs.existsSync(storagePath) && storagePath !== seedPath && fs.existsSync(seedPath)) {
      fs.mkdirSync(path.dirname(storagePath), { recursive: true });
      fs.copyFileSync(seedPath, storagePath);
    }
  } catch {}
}

ensureSeed(ADD_LIST_FILE, path.resolve('./custom-keywords.json'));
ensureSeed(STATE_FILE, path.resolve('./bot-state.json'));

function jidKey(jid) {
  return String(jid || '').split(':')[0].split('@')[0];
}

async function isGroupAdmin(jid, msg) {
  if (!jid.endsWith('@g.us')) return false;
  try {
    const metadata = await sock.groupMetadata(jid);
    const adminKeys = new Set();
    for (const participant of metadata.participants) {
      if (!participant.admin) continue;
      for (const value of [participant.id, participant.phoneNumber, participant.lid]) {
        const key = jidKey(value);
        if (key) adminKeys.add(key);
      }
    }
    const senderIds = [
      msg.key?.participant,
      msg.key?.participantAlt,
      msg.author,
      msg.key?.author,
    ];
    return senderIds.some((value) => adminKeys.has(jidKey(value)));
  } catch {
    return false;
  }
}

function normalizePhone(value) {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.startsWith('0')) digits = `62${digits.slice(1)}`;
  return digits;
}

function isOwner(msg) {
  const owners = new Set(
    [...(config.ownerNumbers || []), process.env.OWNER_NUMBER || '']
      .map((number) => normalizePhone(number))
      .filter(Boolean),
  );
  if (!owners.size) return false;
  return [msg.key?.participant, msg.key?.participantAlt, msg.author, msg.key?.author]
    .map((value) => normalizePhone(jidKey(value)))
    .some((key) => owners.has(key));
}

function ensureGroupStore(jid) {
  if (!state.groups[jid]) state.groups[jid] = emptyStore();
  return state.groups[jid];
}

function addListUsage() {
  const command = config.addList.command;
  return [
    `Cara pakai ${command} (khusus admin grup) 🍿`,
    ``,
    `${command} keyword | jawaban`,
    `Contoh: ${command} am | Harga AM 3.000, cek stok ke admin 🧸`,
    `Beberapa keyword: ${command} am, alight | jawaban`,
    `Dari file: ${command} am | file:C:/path/ke/file.txt`,
    `Keyword pertama otomatis masuk katalog list 🍿`,
  ].join('\n');
}

async function handleAddList(matched, jid, msg, name, store) {
  const payload = matched.rest;
  const separator = payload.indexOf('|');
  const keywordPart = separator === -1 ? '' : payload.slice(0, separator).trim();
  const answer = separator === -1 ? '' : payload.slice(separator + 1).trim();
  const words = keywordPart.split(',').map((word) => word.trim()).filter(Boolean);

  if (!words.length || !answer) {
    await reply(jid, addListUsage(), msg, name, {}, store.name);
    return;
  }

  const entry = { name: words[0], match: words };
  if (answer.toLowerCase().startsWith('file:')) {
    const file = answer.slice(5).trim();
    if (!readTextFile(file)) {
      await reply(jid, `File tidak terbaca. Cek path-nya ya, {name} 🍿`, msg, name, {}, store.name);
      return;
    }
    entry.replyFile = file;
  } else {
    entry.reply = answer;
  }

  const existing = store.keywords.findIndex((item) =>
    item.match.some((word) => words.some((added) => normalize(added) === normalize(word))),
  );
  if (existing >= 0) store.keywords[existing] = entry;
  else store.keywords.push(entry);

  const catalog = ensureCatalog(store);
  if (!catalog.some((app) => normalize(app) === normalize(words[0]))) {
    catalog.push(words[0]);
  }
  saveState();

  await reply(
    jid,
    `✅ Keyword *${words.join(', ')}* tersimpan dan masuk list, {name}! Ketik *${words[0]}* untuk keterangan 🍿 KROCOX.STORE 🧸`,
    msg,
    name,
    {},
    store.name,
  );
}

async function handleDeleteList(matched, jid, msg, name, store) {
  const word = normalize(matched.rest);
  if (!word) {
    await reply(jid, `Contoh: deletelist am 🍿`, msg, name, {}, store.name);
    return;
  }
  const removedNames = new Set([word]);
  const before = store.keywords.length;
  for (let i = store.keywords.length - 1; i >= 0; i -= 1) {
    if (store.keywords[i].match.some((item) => normalize(item) === word)) {
      removedNames.add(normalize(store.keywords[i].name || store.keywords[i].match[0] || ''));
      store.keywords.splice(i, 1);
    }
  }
  store.catalog = ensureCatalog(store).filter((app) => !removedNames.has(normalize(app)));
  saveState();
  await reply(jid, `✅ ${before - store.keywords.length} keyword dihapus 🍿`, msg, name, {}, store.name);
}

async function handleRenameList(matched, jid, msg, name, store) {
  const parts = matched.rest.split('|');
  const oldWord = normalize(parts[0] || '');
  const newWords = (parts[1] || '').split(',').map((word) => word.trim()).filter(Boolean);
  if (!oldWord || !newWords.length) {
    await reply(jid, `Contoh: renamelist am | alight, alight motion 🍿`, msg, name, {}, store.name);
    return;
  }
  const entry = store.keywords.find((item) =>
    item.match.some((word) => normalize(word) === oldWord),
  );
  if (!entry) {
    await reply(jid, `Keyword *${oldWord}* tidak ditemukan 🍿`, msg, name, {}, store.name);
    return;
  }
  entry.match = entry.match.map((word) => (normalize(word) === oldWord ? newWords[0] : word));
  entry.name = entry.match[0];
  saveState();
  await reply(jid, `✅ Keyword diubah jadi *${entry.match.join(', ')}* 🍿`, msg, name, {}, store.name);
}

async function handleResetList(matched, jid, msg, name, store) {
  store.keywords.length = 0;
  store.catalog = [];
  saveState();
  await reply(jid, `✅ Semua keyword dan isi list dihapus 🍿`, msg, name, {}, store.name);
}

async function handleSetList(matched, jid, msg, name, store) {
  if (!matched.rest) {
    await reply(
      jid,
      [
        `Contoh: setlist <template> 🍿`,
        `Parameter: @x @name @date @day @desc @group @greeting @size @time`,
        `Reset: setlist reset`,
      ].join('\n'),
      msg,
      name,
      {},
      store.name,
    );
    return;
  }
  if (normalize(matched.rest) === 'reset') {
    store.listTemplate = config.list.template;
    saveState();
    await reply(jid, `✅ Template list direset 🍿`, msg, name, {}, store.name);
    return;
  }
  store.listTemplate = matched.rest;
  saveState();
  await reply(jid, `✅ Template list tersimpan. Pakai @x untuk daftar app 🍿`, msg, name, {}, store.name);
}

async function handleUpdateList(matched, jid, msg, name, store) {
  if (store === state.defaultStore) {
    const fresh = loadCustomKeywords();
    store.keywords.length = 0;
    store.keywords.push(...fresh);
    saveState();
  }
  await reply(
    jid,
    `✅ List diperbarui: ${getAppNames(store).length} app, ${store.keywords.length} keyword custom 🍿`,
    msg,
    name,
    {},
    store.name,
  );
}

async function handleAddItem(matched, jid, msg, name, store) {
  const item = matched.rest.trim();
  if (!item) {
    await reply(jid, `Contoh: additem nama app 🍿`, msg, name, {}, store.name);
    return;
  }
  const catalog = ensureCatalog(store);
  if (catalog.some((app) => normalize(app) === normalize(item))) {
    await reply(jid, `*${item}* sudah ada di list 🍿`, msg, name, {}, store.name);
    return;
  }
  catalog.push(item);
  saveState();
  await reply(
    jid,
    `✅ *${item}* ditambahkan ke list (${catalog.length} app). Ketik *list* untuk melihat 🍿`,
    msg,
    name,
    {},
    store.name,
  );
}

async function handleDeleteItem(matched, jid, msg, name, store) {
  const item = normalize(matched.rest);
  if (!item) {
    await reply(jid, `Contoh: deleteitem nama app 🍿`, msg, name, {}, store.name);
    return;
  }
  const catalog = ensureCatalog(store);
  const index = catalog.findIndex((app) => normalize(app) === item);
  if (index === -1) {
    await reply(jid, `*${matched.rest.trim()}* tidak ditemukan di list 🍿`, msg, name, {}, store.name);
    return;
  }
  const [removed] = catalog.splice(index, 1);
  const removedKey = normalize(removed);
  for (let i = store.keywords.length - 1; i >= 0; i -= 1) {
    if (store.keywords[i].match.some((item) => normalize(item) === removedKey)) {
      store.keywords.splice(i, 1);
    }
  }
  saveState();
  await reply(
    jid,
    `✅ *${removed}* dihapus dari list dan keyword-nya (${catalog.length} app) 🍿`,
    msg,
    name,
    {},
    store.name,
  );
}

async function handleRenameItem(matched, jid, msg, name, store) {
  const parts = matched.rest.split('|');
  const oldItem = normalize(parts[0] || '');
  const newItem = (parts[1] || '').trim();
  if (!oldItem || !newItem) {
    await reply(jid, `Contoh: renameitem nama lama | nama baru 🍿`, msg, name, {}, store.name);
    return;
  }
  const catalog = ensureCatalog(store);
  const index = catalog.findIndex((app) => normalize(app) === oldItem);
  if (index === -1) {
    await reply(jid, `*${parts[0].trim()}* tidak ditemukan di list 🍿`, msg, name, {}, store.name);
    return;
  }
  if (catalog.some((app, i) => i !== index && normalize(app) === normalize(newItem))) {
    await reply(jid, `*${newItem}* sudah ada di list 🍿`, msg, name, {}, store.name);
    return;
  }
  catalog[index] = newItem;
  saveState();
  await reply(jid, `✅ List diubah: *${newItem}* (${catalog.length} app) 🍿`, msg, name, {}, store.name);
}

async function groupSubject(jid) {
  if (!jid.endsWith('@g.us')) return 'Chat Pribadi';
  try {
    return (await sock.groupMetadata(jid)).subject || 'Grup';
  } catch {
    return 'Grup';
  }
}

function receiptTarget(msg, jid) {
  const info = msg.message?.extendedTextMessage?.contextInfo;
  return (
    info?.participant ||
    info?.participantAlt ||
    msg.key?.participant ||
    msg.key?.participantAlt ||
    msg.author ||
    jid
  );
}

function renderReceipt(kind, status, note, jid, msg, groupName, store) {
  const date = new Date();
  return store[kind].template
    .replaceAll('@status', status || store[kind].status)
    .replaceAll('@time', formatListTime(date))
    .replaceAll('@tanggal', formatListDate(date))
    .replaceAll('@date', formatListDate(date))
    .replaceAll('@grub', groupName)
    .replaceAll('@catatan', note || '-')
    .replaceAll('@sender', `@${jidKey(receiptTarget(msg, jid))}`);
}

async function sendReceipt(kind, status, note, jid, msg, name, store) {
  const groupName = await groupSubject(jid);
  await reply(jid, renderReceipt(kind, status, note, jid, msg, groupName, store), msg, name, {
    mentions: [receiptTarget(msg, jid)],
  }, store.name);
}

function receiptUsage(kind) {
  const command = kind === 'done' ? config.commands.setDone[0] : config.commands.setProses[0];
  const example = kind === 'done' ? 'SUCCESS' : 'PROCESS';
  const closing = kind === 'done' ? 'Terima kasih sudah order' : 'Pesanan sedang di proses';
  return [
    `⚠️ *Format Penggunaan:*`,
    ``,
    `💬 *Contoh:* _${command} ${example}_`,
    ``,
    `Jam : @time`,
    `Tanggal : @date`,
    `Grub : @grub`,
    `Catatan : @catatan`,
    ``,
    `@sender ${closing}`,
    ``,
    `${command} status <status> | ubah status`,
    `${command} template <teks> | ubah template`,
  ].join('\n');
}

async function handleSetTemplate(matched, kind, jid, msg, name, store) {
  const rest = matched.rest;
  if (!rest) {
    await reply(jid, receiptUsage(kind), msg, name, {}, store.name);
    return;
  }
  const sub = matchCommand(rest, ['status', 'template']);
  if (sub && sub.rest) {
    store[kind][sub.command] = sub.rest;
    saveState();
    await reply(jid, `✅ ${sub.command} ${kind} tersimpan: *${sub.rest}* 🍿`, msg, name, {}, store.name);
    return;
  }
  const status = rest.split(/\s+/)[0];
  await sendReceipt(kind, status, rest.slice(status.length).trim(), jid, msg, name, store);
}

async function handleDone(matched, kind, jid, msg, name, store) {
  await sendReceipt(kind, store[kind].status, matched.rest, jid, msg, name, store);
}

async function handleSetStore(matched, jid, msg, name, store) {
  const source = state.defaultStore;
  store.name = source.name;
  store.catalog = [...source.catalog];
  store.keywords = JSON.parse(JSON.stringify(source.keywords));
  store.listTemplate = source.listTemplate;
  store.done = { ...source.done };
  store.proses = { ...source.proses };
  store.active = true;
  saveState();
  await reply(
    jid,
    `✅ Grup ini sekarang memakai data *${store.name}* (${store.catalog.length} app) 🍿`,
    msg,
    name,
    {},
    store.name,
  );
}

async function handleSetName(matched, jid, msg, name, store) {
  const storeName = matched.rest.trim();
  if (!storeName) {
    await reply(jid, `Contoh: setname Nama Toko 🍿`, msg, name, {}, store.name);
    return;
  }
  store.name = storeName;
  saveState();
  await reply(jid, `✅ Nama toko grup ini: *${storeName}* 🍿`, msg, name, {}, store.name);
}

function expiryText(store) {
  if (!store.expiresAt) return `Masa sewa *${store.name}* tanpa batas 🍿`;
  const days = Math.max(0, Math.ceil((store.expiresAt - Date.now()) / 86400000));
  return `Sisa masa sewa *${store.name}*: ${days} hari (berakhir ${formatListDate(new Date(store.expiresAt))}) 🍿`;
}

async function handleCekExpiry(matched, jid, msg, name, store) {
  await reply(jid, expiryText(store), msg, name, {}, store.name);
}

async function handleAcc(text, jid, msg, name) {
  if (normalize(text) !== 'acc') return false;
  if (!jid.endsWith('@g.us')) return false;
  if (!isOwner(msg)) return true;
  const store = ensureGroupStore(jid);
  store.active = true;
  if (!store.storeId) {
    const seq = Number.isInteger(state.nextStoreSeq) && state.nextStoreSeq > 0 ? state.nextStoreSeq : 1;
    store.storeId = `KCX-${String(seq).padStart(3, '0')}`;
    state.nextStoreSeq = seq + 1;
  }
  saveState();
  await reply(jid, `✅ Grup diaktifkan (ID Toko: ${store.storeId}) untuk *${store.name}*. Silakan atur list dan keyword-nya 🍿`, msg, name, {}, store.name);
  return true;
}

async function handleSetExpiry(text, jid, msg, name) {
  const matched = matchCommand(text, config.commands.setDurasi);
  if (!matched) return false;
  if (!jid.endsWith('@g.us')) return false;
  if (!isOwner(msg)) return true;
  const store = ensureGroupStore(jid);
  const rest = matched.rest.trim().toLowerCase();
  if (rest === 'off' || rest === 'nonaktif' || rest === '0') {
    store.expiresAt = null;
    store.expiredNotified = false;
    saveState();
    await reply(jid, `✅ Masa sewa *${store.name}* tanpa batas 🍿`, msg, name, {}, store.name);
    return true;
  }
  const days = Number.parseInt(rest, 10);
  if (!Number.isInteger(days) || days <= 0 || String(days) !== rest) {
    await reply(jid, `Contoh: setdurasi 30 atau setdurasi off 🍿`, msg, name, {}, store.name);
    return true;
  }
  const now = Date.now();
  const base = store.expiresAt && store.expiresAt > now ? store.expiresAt : now;
  store.expiresAt = base + days * 86400000;
  store.expiredNotified = false;
  store.lastReminded = '';
  saveState();
  await reply(jid, expiryText(store), msg, name, {}, store.name);
  return true;
}

async function handleIdGrup(text, jid, msg, name) {
  const command = normalize(text);
  if (command !== 'idgrup' && command !== 'idgroup') return false;
  if (!jid.endsWith('@g.us')) return false;
  if (!isOwner(msg) && !(await isGroupAdmin(jid, msg))) return true;
  const subject = await groupSubject(jid);
  const store = state.groups[jid];
  await reply(
    jid,
    `Nama grup: ${subject}\nJID: ${jid}\nID Toko: ${store?.storeId || '- (belum aktif)'}`,
    msg,
    name,
  );
  return true;
}

async function sweepExpiredGroups() {
  if (!sock) return;
  const now = Date.now();
  const todayKey = new Date().toLocaleDateString('en-CA', { timeZone: config.list.timeZone });
  for (const [jid, store] of Object.entries(state.groups || {})) {
    if (!store.active || !store.expiresAt) continue;
    if (now >= store.expiresAt) {
      if (!store.expiredNotified) {
        store.expiredNotified = true;
        saveState();
        try {
          await reply(jid, `⏰ Masa sewa *${store.name}* habis. Terima kasih sudah menyewa 🍿`, null, '');
        } catch {}
        try {
          await sock.groupLeave(jid);
        } catch {}
      }
      continue;
    }
    const daysLeft = Math.ceil((store.expiresAt - now) / 86400000);
    if (daysLeft <= 3 && store.lastReminded !== todayKey) {
      store.lastReminded = todayKey;
      saveState();
      try {
        await reply(
          jid,
          `⏰ Sisa masa sewa *${store.name}* ${daysLeft} hari lagi (berakhir ${formatListDate(new Date(store.expiresAt))}). Perbarui ke pemilik bot ya 🍿`,
          null,
          '',
        );
      } catch {}
    }
  }
}

async function handleCommands(text, jid, msg, name, store) {
  const commands = config.commands;
  const routes = [
    [commands.addList, handleAddList],
    [commands.deleteList, handleDeleteList],
    [commands.renameList, handleRenameList],
    [commands.resetList, handleResetList],
    [commands.setList, handleSetList],
    [commands.updateList, handleUpdateList],
    [commands.addItem, handleAddItem],
    [commands.deleteItem, handleDeleteItem],
    [commands.renameItem, handleRenameItem],
    [commands.setStore, handleSetStore],
    [commands.setName, handleSetName],
    [commands.cekExpiry, handleCekExpiry],
    [commands.setDone, (matched, j, m, n, s) => handleSetTemplate(matched, 'done', j, m, n, s)],
    [commands.setProses, (matched, j, m, n, s) => handleSetTemplate(matched, 'proses', j, m, n, s)],
    [commands.done, (matched, j, m, n, s) => handleDone(matched, 'done', j, m, n, s)],
    [commands.proses, (matched, j, m, n, s) => handleDone(matched, 'proses', j, m, n, s)],
  ];
  for (const [names, handler] of routes) {
    const matched = matchCommand(text, names);
    if (!matched) continue;
    if (!(await isGroupAdmin(jid, msg))) {
      await reply(jid, `Maaf {name}, perintah *${matched.command}* hanya untuk admin grup 🍿`, msg, name, {}, store.name);
      return true;
    }
    await handler(matched, jid, msg, name, store);
    return true;
  }
  return false;
}

async function handleGroupToggle(text, jid, msg, name) {
  const lower = text.toLowerCase();
  const openCommand = config.groupToggle.open.toLowerCase();
  const closeCommand = config.groupToggle.close.toLowerCase();
  if (lower !== openCommand && lower !== closeCommand) return false;

  if (!jid.endsWith('@g.us')) {
    await reply(jid, `Perintah ini hanya bisa dipakai di grup 🍿`, msg, name);
    return true;
  }

  if (!(await isGroupAdmin(jid, msg))) {
    await reply(jid, `Maaf {name}, hanya admin grup yang bisa mengubah grup 🔒🍿`, msg, name);
    return true;
  }

  const opening = lower === openCommand;
  try {
    await sock.groupSettingUpdate(jid, opening ? 'not_announcement' : 'announcement');
    await reply(
      jid,
      opening
        ? `Grup dibuka, {name}! Semua anggota bisa kirim pesan 🍿 KROCOX.STORE 🧸`
        : `Grup ditutup, {name}! Hanya admin yang bisa kirim pesan 🔒 KROCOX.STORE 🧸`,
      msg,
      name,
    );
  } catch {
    await reply(jid, `Gagal mengubah grup. Pastikan bot jadi admin grup ya, {name} 🍿`, msg, name);
  }
  return true;
}

async function handleKick(text, jid, msg, name) {
  const value = normalize(text);
  if (value !== 'kick' && !value.startsWith('kick@')) return false;

  if (!jid.endsWith('@g.us')) {
    await reply(jid, `Perintah kick hanya bisa dipakai di grup 🍿`, msg, name);
    return true;
  }

  if (!(await isGroupAdmin(jid, msg))) {
    await reply(jid, `Maaf {name}, hanya admin grup yang bisa kick anggota 🔒🍿`, msg, name);
    return true;
  }

  let targetJid = '';
  if (value.startsWith('kick@')) {
    let digits = value.slice(5).replace(/\D/g, '');
    if (digits.startsWith('0')) digits = `62${digits.slice(1)}`;
    if (digits.length < 9 || digits.length > 15) {
      await reply(jid, `Contoh: kick@6281234567890 atau balas pesan anggota lalu kick 🍿`, msg, name);
      return true;
    }
    targetJid = `${digits}@s.whatsapp.net`;
  } else {
    const info = msg.message?.extendedTextMessage?.contextInfo;
    targetJid = info?.participant || info?.participantAlt || '';
    if (!targetJid) {
      await reply(jid, `Balas pesan anggota dulu, lalu kirim kick. Atau kick@6281234567890 🍿`, msg, name);
      return true;
    }
  }

  let metadata;
  try {
    metadata = await sock.groupMetadata(jid);
  } catch {
    await reply(jid, `Gagal membaca data grup. Coba lagi ya, {name} 🍿`, msg, name);
    return true;
  }

  const targetKey = jidKey(targetJid);
  const participant = metadata.participants.find((item) =>
    [item.id, item.phoneNumber, item.lid].some((candidate) => jidKey(candidate) === targetKey),
  );
  if (!participant) {
    await reply(jid, `Nomor @${targetKey} tidak ditemukan di grup 🍿`, msg, name);
    return true;
  }

  const botKeys = [sock.authState.creds.me?.id, sock.authState.creds.me?.lid]
    .map((candidate) => jidKey(candidate))
    .filter(Boolean);
  if (botKeys.includes(targetKey)) {
    await reply(jid, `Tidak bisa mengeluarkan bot sendiri 🍿`, msg, name);
    return true;
  }

  if (participant.admin) {
    await reply(jid, `Maaf {name}, tidak bisa mengeluarkan admin grup 🔒🍿`, msg, name);
    return true;
  }

  try {
    await sock.groupParticipantsUpdate(jid, [participant.id], 'remove');
    await reply(jid, `✅ @${targetKey} dikeluarkan dari grup 🍿`, msg, name);
  } catch {
    await reply(jid, `Gagal mengeluarkan anggota. Pastikan bot jadi admin grup ya, {name} 🍿`, msg, name);
  }
  return true;
}

function parseAppNames(text) {
  return String(text)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith(config.list.appPrefix))
    .map((line) => line.slice(config.list.appPrefix.length).trim())
    .filter(Boolean);
}

function ensureCatalog(store) {
  if (!Array.isArray(store.catalog)) {
    store.catalog = [];
  }
  return store.catalog;
}

function getAppNames(store) {
  return Array.isArray(store.catalog) ? [...store.catalog] : [];
}

function matchesApp(value, app) {
  return ` ${value} `.includes(` ${normalize(app)} `);
}

function formatListDate(date) {
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: config.list.timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(date);
}

function formatListTime(date) {
  const parts = new Intl.DateTimeFormat('id-ID', {
    timeZone: config.list.timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const value = (type) => parts.find((part) => part.type === type)?.value || '00';
  return `${value('hour')}:${value('minute')}:${value('second')}`;
}

function formatListDay(date) {
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: config.list.timeZone,
    weekday: 'long',
  }).format(date);
}

function greetingFor(date) {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: config.list.timeZone,
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(date),
  );
  if (hour >= 4 && hour < 11) return 'pagi';
  if (hour >= 11 && hour < 15) return 'siang';
  if (hour >= 15 && hour < 19) return 'sore';
  return 'malam';
}

function renderList(senderName, groupName, store) {
  const date = new Date();
  const apps = [...getAppNames(store)].sort((a, b) => normalize(a).localeCompare(normalize(b)));
  const title = (readListFile().split('\n')[0] || config.storeName)
    .replace(/[「」]/g, '')
    .trim();
  const rendered = store.listTemplate
    .replaceAll('@x', apps.map((app, index) => `${index + 1}. ${app}`).join('\n'))
    .replaceAll('@name', senderName)
    .replaceAll('@date', formatListDate(date))
    .replaceAll('@day', formatListDay(date))
    .replaceAll('@desc', title)
    .replaceAll('@group', groupName)
    .replaceAll('@greeting', greetingFor(date))
    .replaceAll('@size', String(apps.length))
    .replaceAll('@time', formatListTime(date));
  return rendered.trim() ? rendered : 'List masih kosong.';
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function reply(jid, text, quoted, name, options = {}, storeName) {
  const now = Date.now();
  const last = lastReplyAt.get(jid) || 0;
  const delay = Math.max(
    config.typingDelayMs,
    config.minReplyIntervalMs - (now - last),
  );
  if (delay > 0) await sleep(delay);

  const finalText = format(typeof text === 'function' ? text() : text, name, storeName);
  await sock.sendMessage(jid, { text: finalText, ...options }, quoted ? { quoted } : {});
  lastReplyAt.set(jid, Date.now());
  logEntry('out', jid, name, finalText);
}

async function handleMessage(msg) {
  if (!sock || !msg.message) return;

  const jid = msg.key?.remoteJid;
  if (!jid || jid === 'status@broadcast') return;
  if (jid.endsWith('@g.us') && !config.replyInGroups) return;

  const text = extractText(msg);
  if (!text) return;

  if (msg.key?.fromMe) {
    const ownerCommand =
      normalize(text) === 'acc' ||
      normalize(text) === 'idgrup' ||
      normalize(text) === 'idgroup' ||
      matchCommand(text, config.commands.setDurasi);
    if (!ownerCommand || !isOwner(msg)) return;
  }

  const senderName = msg.pushName || 'Pelanggan';
  const name = senderName.split(' ')[0];
  const value = normalize(text);
  logEntry('in', jid, name, text);

  if (await handleAcc(text, jid, msg, name)) return;
  if (await handleIdGrup(text, jid, msg, name)) return;
  if (await handleSetExpiry(text, jid, msg, name)) return;

  const isGroup = jid.endsWith('@g.us');
  if (isGroup) {
    const existing = state.groups[jid];
    const setupMatch = matchCommand(text, config.commands.setStore);
    if (!existing?.active && !setupMatch) return;
    if (existing?.expiresAt && Date.now() >= existing.expiresAt) {
      if (!existing.expiredNotified) {
        existing.expiredNotified = true;
        saveState();
        await reply(
          jid,
          `⏰ Masa sewa *${existing.name}* habis. Terima kasih sudah menyewa 🍿`,
          null,
          '',
          {},
          existing.name,
        );
        try {
          await sock.groupLeave(jid);
        } catch {}
      }
      return;
    }
  }
  const store = isGroup ? ensureGroupStore(jid) : state.defaultStore;

  if (await handleGroupToggle(text, jid, msg, name)) return;
  if (await handleKick(text, jid, msg, name)) return;
  if (await handleCommands(text, jid, msg, name, store)) return;

  if (matches(value, [config.list.keyword])) {
    const groupName = await groupSubject(jid);
    await reply(jid, () => renderList(senderName, groupName, store), msg, name, {}, store.name);
    return;
  }

  const keyword = [...config.keywords, ...(store.keywords || [])].find((item) =>
    item.match.some((word) => matchesKeyword(value, word)),
  );
  if (keyword) {
    const answer = keyword.replyFile ? readTextFile(keyword.replyFile) : keyword.reply;
    if (answer) {
      await reply(jid, answer, msg, name, {}, store.name);
      return;
    }
  }

  const app = getAppNames(store).find((item) => matchesApp(value, item));
  if (app) {
    await reply(jid, config.list.replyPerApp.replaceAll('{app}', app), msg, name, {}, store.name);
    return;
  }

  const suggestion = closestKeyword(value, store);
  if (suggestion) {
    await reply(jid, `Maksudmu *${suggestion}*? 🍿`, msg, name, {}, store.name);
    return;
  }

  if (config.autoReplyAll.enabled) {
    await reply(jid, config.autoReplyAll.reply, msg, name, {}, store.name);
  }
}

async function startBot() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  try {
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);

    let version;
    try {
      version = (await fetchLatestBaileysVersion()).version;
    } catch {
      version = undefined;
    }

    const options = {
      auth: state,
      logger,
      browser: ['Haidar Store Bot', 'Chrome', '1.0.0'],
      markOnlineOnConnect: true,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
    };
    if (version) options.version = version;

    sock = makeWASocket(options);

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
      if (qr) {
        isConnected = false;
        QRCode.toFile(QR_FILE, qr, {
          margin: 2,
          width: 512,
          errorCorrectionLevel: 'M',
        })
          .then(() => console.log('\nQR tersimpan di qr.png - scan dengan WhatsApp > Perangkat Tertaut.\n'))
          .catch((err) => console.error('Gagal menyimpan QR:', err?.message || err));
        QRCode.toString(qr, { type: 'terminal', small: true })
          .then((text) => console.log(`\n${text}\n`))
          .catch((err) => console.error('Gagal membuat QR:', err?.message || err));
      }
      if (connection === 'open') {
        isConnected = true;
        console.log(`[${config.storeName}] Bot tersambung dan siap membalas pesan.`);
      }
      if (connection === 'close') {
        isConnected = false;
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        if (statusCode === DisconnectReason.loggedOut) {
          console.log('Sesi logout. Hapus folder auth_info lalu jalankan ulang untuk scan QR baru.');
          process.exit(0);
        }
        console.log('Koneksi terputus, mencoba menyambung ulang...');
        reconnectTimer = setTimeout(startBot, 3000);
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const msg of messages) {
        try {
          await handleMessage(msg);
        } catch (err) {
          console.error('Gagal memproses pesan:', err?.message || err);
        }
      }
    });
  } catch (err) {
    console.error('Gagal memulai bot:', err?.message || err);
    reconnectTimer = setTimeout(startBot, 5000);
  }
}

process.on('SIGINT', () => {
  console.log('Bot dihentikan.');
  process.exit(0);
});

const QR_TOKEN = process.env.QR_TOKEN || crypto.randomBytes(16).toString('hex');
if (!process.env.QR_TOKEN) {
  console.log(`[QR] QR_TOKEN=${QR_TOKEN} (simpan untuk akses /qr)`);
}
const PORT = Number(process.env.PORT) || 3000;
const httpServer = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  if (url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, connected: isConnected }));
    return;
  }
  if (url.pathname === '/qr') {
    if (url.searchParams.get('token') !== QR_TOKEN) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Forbidden');
      return;
    }
    if (isConnected) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bot sudah tersambung.');
      return;
    }
    fs.readFile(QR_FILE, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'QR belum tersedia' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      res.end(data);
    });
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true, connected: isConnected }));
});
httpServer.listen(PORT, () => console.log(`[HTTP] Listen di port ${PORT}`));

setTimeout(() => {
  sweepExpiredGroups().catch(() => {});
}, 60000);
setInterval(() => {
  sweepExpiredGroups().catch(() => {});
}, 3600000);

startBot();
