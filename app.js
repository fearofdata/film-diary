/*
  오늘의 필름 일기 · 화면 (app.js)
  GitHub Pages 미리보기 단계 — 데이터는 api.js(localStorage)에만 저장합니다.
*/

import * as store from './api.js';
import { buildLocalDraft } from './draft.js';

const $ = (id) => document.getElementById(id);

/* ── 화면 상태 ─────────────────────────────────────────────── */

let currentDate = store.todayStr();
let activeTab = 'today';
let calMonth = currentDate.slice(0, 7);
let mcalMonth = currentDate.slice(0, 7);   // 오늘 탭 상단 월간 달력이 보고 있는 달

let confirmDeleteMomentId = null;
let confirmDeleteEntry = false;
let confirmRewrite = false;
let editingEntry = false;
let draftBusy = false;

let pendingPhoto = null;     // { dataUrl, meta } — 한 장 올리기 미리보기
let pendingDateMode = 'view';

let batchUploading = false;
let batchQueue = [];
let batchSeenSignatures = new Set();
let batchSeenAt = 0;

let selectedStopId = null;
let weatherStatus = 'idle';  // 'idle' | 'loading' | 'ok' | 'fail'
let weatherSeq = 0;
let dayLoadSeq = 0;
let deferredPrompt = null;

/* ── DOM ──────────────────────────────────────────────────── */

const mcalTitle = $('mcalTitle');
const mcalGrid = $('mcalGrid');
const mcalCard = $('mcalCard');
const mcalMonthBtn = $('mcalMonthBtn');
const framesGrid = $('framesGrid');
const sheetLabel = $('sheetLabel');
const sheetCount = $('sheetCount');
const sheetStamp = $('sheetStamp');
const sheetStampDate = $('sheetStampDate');
const journalContent = $('journalContent');
const photoInput = $('photoInput');
const composer = $('composer');
const composerImg = $('composerImg');
const composerExif = $('composerExif');
const memoInput = $('memoInput');
const saveMomentBtn = $('saveMomentBtn');
const cancelComposeBtn = $('cancelComposeBtn');
const uploadProgress = $('uploadProgress');
const uploadProgressText = $('uploadProgressText');
const uploadProgressFill = $('uploadProgressFill');
const toastEl = $('toast');

const routeCard = $('routeCard');
const routeTitle = $('routeTitle');
const routeCount = $('routeCount');
const routeBar = $('routeBar');
const routeMapWrap = $('routeMapWrap');
const routeCanvasWrap = $('routeCanvasWrap');
const routeCanvas = $('routeCanvas');
const routeAttrib = $('routeAttrib');
const routeSvgWrap = $('routeSvgWrap');
const routeSvg = $('routeSvg');
const routeCurrent = $('routeCurrent');

const a2hsBanner = $('a2hsBanner');
const a2hsStatusText = $('a2hsStatusText');
const toneHint = $('toneHint');
const storageSummary = $('storageSummary');

const calTitle = $('calTitle');
const calGrid = $('calGrid');
const searchInput = $('searchInput');
const searchResults = $('searchResults');

const sheetBackdrop = $('sheetBackdrop');
const sheetEl = $('sheet');

/* ── 작은 도우미 ─────────────────────────────────────────── */

let toastTimer = null;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function nowTimeStr() {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

function withRo(word) {
  const code = word.charCodeAt(word.length - 1);
  const hasFinal = (code - 0xac00) % 28 !== 0;
  return `${word}${hasFinal ? '으로' : '로'}`;
}

function storageErrorMessage(err) {
  if (err && err.code === 'quota') return '저장 공간이 부족해요 · 사진 몇 장을 지우거나 설정에서 모든 기록 지우기를 해 주세요';
  return '저장하지 못했어요 · 잠시 뒤 다시 시도해 주세요';
}

function isStandalone() {
  return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
}

/* ── 사진 메타데이터(EXIF): JPEG · HEIC/HEIF(ISOBMFF) · PNG(eXIf) · WebP(EXIF) ──
   work/setlog-ray-diary 검증본에서 그대로 이관 */

function pad2(n) {
  return String(n).padStart(2, '0');
}

function localDateStr(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function localTimeStr(d) {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function tiffEndian(view, tiff) {
  if (tiff < 0 || tiff + 8 > view.byteLength) return null;
  const bo = view.getUint16(tiff);
  if (bo !== 0x4949 && bo !== 0x4d4d) return null;
  const little = bo === 0x4949;
  if (view.getUint16(tiff + 2, little) !== 42) return null;
  const ifd0 = view.getUint32(tiff + 4, little);
  if (ifd0 < 8 || tiff + ifd0 + 2 > view.byteLength) return null;
  return little;
}

function findTiffInBlock(view, start, end) {
  end = Math.min(end, view.byteLength);
  if (start < 0 || start >= end) return -1;
  if (tiffEndian(view, start) !== null) return start;
  if (start + 6 <= end && view.getUint32(start) === 0x45786966 && view.getUint16(start + 4) === 0 &&
      tiffEndian(view, start + 6) !== null) {
    return start + 6;
  }
  for (let p = start + 1; p + 4 <= end; p++) {
    const w = view.getUint32(p);
    if ((w === 0x49492a00 || w === 0x4d4d002a) && tiffEndian(view, p) !== null) return p;
  }
  return -1;
}

function readIsoBoxes(view, start, end) {
  const boxes = [];
  let off = start;
  while (off + 8 <= end) {
    let size = view.getUint32(off);
    const type = String.fromCharCode(view.getUint8(off + 4), view.getUint8(off + 5), view.getUint8(off + 6), view.getUint8(off + 7));
    let header = 8;
    if (size === 1) {
      if (off + 16 > end) break;
      size = view.getUint32(off + 8) * 4294967296 + view.getUint32(off + 12);
      header = 16;
    } else if (size === 0) {
      size = end - off;
    }
    if (size < header || off + size > end) break;
    boxes.push({ type, start: off, dataStart: off + header, end: off + size });
    off += size;
  }
  return boxes;
}

function parseIloc(view, box) {
  const map = new Map();
  let p = box.dataStart;
  if (p + 8 > box.end) return map;
  const version = view.getUint8(p);
  p += 4;
  const b1 = view.getUint8(p++);
  const offsetSize = b1 >> 4;
  const lengthSize = b1 & 0x0f;
  const b2 = view.getUint8(p++);
  const baseOffsetSize = b2 >> 4;
  const indexSize = (version === 1 || version === 2) ? (b2 & 0x0f) : 0;
  let itemCount;
  if (version < 2) { itemCount = view.getUint16(p); p += 2; } else { itemCount = view.getUint32(p); p += 4; }
  const readSized = (size) => {
    let v = 0;
    if (size === 8) {
      v = view.getUint32(p) * 4294967296 + view.getUint32(p + 4);
      p += 8;
      return v;
    }
    for (let i = 0; i < size; i++) v = v * 256 + view.getUint8(p + i);
    p += size;
    return v;
  };
  for (let i = 0; i < itemCount && p < box.end; i++) {
    let itemId;
    if (version < 2) { itemId = view.getUint16(p); p += 2; } else { itemId = view.getUint32(p); p += 4; }
    let construction = 0;
    if (version === 1 || version === 2) {
      construction = view.getUint16(p) & 0x000f;
      p += 2;
    }
    p += 2; // data_reference_index
    const baseOffset = readSized(baseOffsetSize);
    const extentCount = view.getUint16(p);
    p += 2;
    const extents = [];
    for (let k = 0; k < extentCount && p < box.end; k++) {
      if (indexSize) readSized(indexSize);
      const extOffset = readSized(offsetSize);
      const extLength = readSized(lengthSize);
      extents.push({ offset: baseOffset + extOffset, length: extLength, construction });
    }
    map.set(itemId, extents);
  }
  return map;
}

function findExifTiffInHeif(view) {
  const len = view.byteLength;
  const top = readIsoBoxes(view, 0, len);
  const meta = top.find((b) => b.type === 'meta');
  if (!meta) return -1;
  const metaChildren = readIsoBoxes(view, meta.dataStart + 4, meta.end);
  const idat = metaChildren.find((b) => b.type === 'idat');
  const iinf = metaChildren.find((b) => b.type === 'iinf');
  const iloc = metaChildren.find((b) => b.type === 'iloc');

  const exifIds = [];
  if (iinf) {
    const version = view.getUint8(iinf.dataStart);
    const q = iinf.dataStart + 4 + (version === 0 ? 2 : 4);
    for (const infe of readIsoBoxes(view, q, iinf.end)) {
      if (infe.type !== 'infe') continue;
      const v = view.getUint8(infe.dataStart);
      let r = infe.dataStart + 4;
      let itemId;
      if (v >= 3) { itemId = view.getUint32(r); r += 4; } else { itemId = view.getUint16(r); r += 2; }
      r += 2; // item_protection_index
      if (v >= 2 && r + 4 <= infe.end &&
          String.fromCharCode(view.getUint8(r), view.getUint8(r + 1), view.getUint8(r + 2), view.getUint8(r + 3)) === 'Exif') {
        exifIds.push(itemId);
      }
    }
  }
  if (iloc && exifIds.length) {
    const locations = parseIloc(view, iloc);
    for (const id of exifIds) {
      const extents = locations.get(id) || [];
      for (const ext of extents) {
        const abs = ext.construction === 1 && idat ? idat.dataStart + ext.offset : ext.offset;
        const end = Math.min(len, abs + (ext.length || (len - abs)));
        if (abs < 0 || abs >= len || end <= abs) continue;
        const head = view.getUint32(abs);
        const candidates = [abs + 4 + head, abs + 4, abs];
        for (const c of candidates) {
          if (tiffEndian(view, c) !== null) return c;
        }
        const found = findTiffInBlock(view, abs, end);
        if (found >= 0) return found;
      }
    }
  }
  const inMeta = findTiffInBlock(view, meta.dataStart + 4, meta.end);
  if (inMeta >= 0) return inMeta;

  for (const b of top) {
    if (b.type !== 'mdat') continue;
    for (let p = b.dataStart; p + 10 <= b.end; p++) {
      if (view.getUint32(p) === 0x45786966 && view.getUint16(p + 4) === 0 &&
          tiffEndian(view, p + 6) !== null) {
        return p + 6;
      }
    }
  }
  return -1;
}

function parseExif(buffer) {
  const out = { date: '', time: '', lat: null, lng: null };
  try {
    const view = new DataView(buffer);
    const len = view.byteLength;
    if (len < 12) return out;
    let tiff = -1;

    if (view.getUint16(0) === 0xffd8) {
      // JPEG: APP1 Exif\0\0
      let off = 2;
      while (off + 4 <= len) {
        if (view.getUint8(off) !== 0xff) break;
        const marker = view.getUint8(off + 1);
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { off += 2; continue; }
        if (marker === 0xda || marker === 0xd9) break;
        const segLen = view.getUint16(off + 2);
        if (segLen < 2) break;
        if (marker === 0xe1 && off + 10 <= len &&
            view.getUint32(off + 4) === 0x45786966 && view.getUint16(off + 8) === 0) {
          tiff = off + 10;
          break;
        }
        off += 2 + segLen;
      }
    } else if (view.getUint32(0) === 0x89504e47) {
      // PNG: eXIf 청크
      let off = 8;
      while (off + 12 <= len) {
        const chunkLen = view.getUint32(off);
        if (chunkLen > len || off + 12 + chunkLen > len) break;
        const type = view.getUint32(off + 4);
        if (type === 0x65584966) {
          tiff = findTiffInBlock(view, off + 8, off + 8 + chunkLen);
          break;
        }
        if (type === 0x49454e44) break;
        off += 12 + chunkLen;
      }
    } else if (view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) {
      // WebP: RIFF....WEBP, EXIF 청크
      let off = 12;
      while (off + 8 <= len) {
        const chunkLen = view.getUint32(off + 4, true);
        if (off + 8 + chunkLen > len) break;
        if (view.getUint32(off) === 0x45584946) {
          tiff = findTiffInBlock(view, off + 8, off + 8 + chunkLen);
          break;
        }
        off += 8 + chunkLen + (chunkLen & 1);
      }
    } else if (view.getUint32(4) === 0x66747970) {
      // HEIC/HEIF: ISOBMFF ftyp
      tiff = findExifTiffInHeif(view);
    }

    if (tiff < 0) return out;
    const little = tiffEndian(view, tiff);
    if (little === null) return out;
    const ifd0Off = tiff + view.getUint32(tiff + 4, little);
    const typeSize = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8, 12: 8 };

    function readIfd(dirOff) {
      const entries = {};
      if (dirOff < 0 || dirOff + 2 > view.byteLength) return entries;
      const count = view.getUint16(dirOff, little);
      for (let i = 0; i < count; i++) {
        const e = dirOff + 2 + i * 12;
        if (e + 12 > view.byteLength) break;
        const tag = view.getUint16(e, little);
        const type = view.getUint16(e + 2, little);
        const count2 = view.getUint32(e + 4, little);
        entries[tag] = { type, count: count2, pos: e + 8 };
      }
      return entries;
    }
    function dataOff(entry) {
      const size = (typeSize[entry.type] || 1) * entry.count;
      if (size <= 4) return entry.pos;
      return tiff + view.getUint32(entry.pos, little);
    }
    function readAscii(entry) {
      if (!entry) return '';
      const p = dataOff(entry);
      let s = '';
      for (let i = 0; i < entry.count && p + i < view.byteLength; i++) {
        const c = view.getUint8(p + i);
        if (c === 0) break;
        s += String.fromCharCode(c);
      }
      return s.trim();
    }
    function readRationals(entry) {
      if (!entry) return null;
      const p = dataOff(entry);
      const arr = [];
      for (let i = 0; i < Math.min(entry.count, 4); i++) {
        if (p + i * 8 + 8 > view.byteLength) break;
        const num = view.getUint32(p + i * 8, little);
        const den = view.getUint32(p + i * 8 + 4, little);
        arr.push(den ? num / den : 0);
      }
      return arr;
    }
    function readLong(entry) {
      if (!entry) return 0;
      if (entry.type === 3) return view.getUint16(entry.pos, little);
      return view.getUint32(entry.pos, little);
    }

    const ifd0 = readIfd(ifd0Off);
    const exifPtr = readLong(ifd0[0x8769]);
    const exifIfd = exifPtr ? readIfd(tiff + exifPtr) : {};
    const gpsPtr = readLong(ifd0[0x8825]);
    const gpsIfd = gpsPtr ? readIfd(tiff + gpsPtr) : {};

    const dtRaw = readAscii(exifIfd[0x9003]) || readAscii(exifIfd[0x9004]) || readAscii(ifd0[0x0132]);
    const m = dtRaw.match(/^(\d{4})[:\-](\d{2})[:\-](\d{2})[ T](\d{2}):(\d{2})/);
    if (m) {
      const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
      if (y >= 1990 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        out.date = `${m[1]}-${m[2]}-${m[3]}`;
        if (Number(m[4]) <= 23 && Number(m[5]) <= 59) out.time = `${m[4]}:${m[5]}`;
      }
    }

    const latArr = readRationals(gpsIfd[0x0002]);
    const lngArr = readRationals(gpsIfd[0x0004]);
    if (latArr && lngArr && latArr.length >= 2 && lngArr.length >= 2) {
      let lat = latArr[0] + (latArr[1] || 0) / 60 + (latArr[2] || 0) / 3600;
      let lng = lngArr[0] + (lngArr[1] || 0) / 60 + (lngArr[2] || 0) / 3600;
      const latRef = readAscii(gpsIfd[0x0001]).toUpperCase();
      const lngRef = readAscii(gpsIfd[0x0003]).toUpperCase();
      if (latRef === 'S') lat = -lat;
      if (lngRef === 'W') lng = -lng;
      if (isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 &&
          !(Math.abs(lat) < 1e-6 && Math.abs(lng) < 1e-6)) {
        out.lat = Number(lat.toFixed(6));
        out.lng = Number(lng.toFixed(6));
      }
    }
  } catch (e) {
    /* malformed EXIF — fall back to defaults */
  }
  return out;
}

// 사진 파일 → 촬영 일시·좌표. EXIF 가 없으면 lastModified 가 현재 시각과 2분 이상 차이 날 때만 보조값으로 쓰고,
// 그 밖에는 지금 시각으로 기록한다. source: 'exif' | 'mtime' | 'now'
function extractPhotoMeta(file, buffer) {
  let ex = {};
  if (buffer) ex = parseExif(buffer);
  const lat = typeof ex.lat === 'number' ? ex.lat : null;
  const lng = typeof ex.lng === 'number' ? ex.lng : null;
  if (ex.time) {
    return { date: ex.date || '', time: ex.time, lat, lng, source: 'exif' };
  }
  const lm = file && typeof file.lastModified === 'number' ? file.lastModified : NaN;
  const nowMs = Date.now();
  if (isFinite(lm) && lm > 0 && Math.abs(nowMs - lm) >= 2 * 60 * 1000) {
    const d = new Date(lm);
    if (!isNaN(d.getTime()) && d.getFullYear() >= 1990) {
      return { date: localDateStr(d), time: localTimeStr(d), lat, lng, source: 'mtime' };
    }
  }
  return { date: ex.date || '', time: nowTimeStr(), lat, lng, source: 'now' };
}

/* ── 사진 압축 (EXIF 추출 후, 브라우저 저장 공간을 아끼려 줄여서 보관) ── */

function fileToDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (ev) => resolve(ev.target.result);
    reader.onerror = () => reject(new Error('read_failed'));
    reader.readAsDataURL(file);
  });
}

function loadImageEl(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('decode_failed'));
    img.src = src;
  });
}

async function compressPhoto(file) {
  const dataUrl = await fileToDataURL(file);
  const img = await loadImageEl(dataUrl);
  const maxSide = 700;
  let w = img.naturalWidth || img.width;
  let h = img.naturalHeight || img.height;
  if (!w || !h) throw new Error('decode_failed');
  if (w > maxSide || h > maxSide) {
    if (w >= h) { h = Math.round(h * maxSide / w); w = maxSide; }
    else { w = Math.round(w * maxSide / h); h = maxSide; }
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  let q = 0.72;
  let out = canvas.toDataURL('image/jpeg', q);
  while (out.length > 120000 && q > 0.36) {
    q -= 0.08;
    out = canvas.toDataURL('image/jpeg', q);
  }
  if (!out || !out.startsWith('data:image') || out.length < 200) throw new Error('decode_failed');
  return out;
}

async function compressPhotoWithRetry(file) {
  try {
    return await compressPhoto(file);
  } catch (e) {
    await new Promise((r) => setTimeout(r, 250));
    return compressPhoto(file);
  }
}

/* ── 하단 시트(모달) ──────────────────────────────────────── */

let sheetCloseTimer = null;

function openSheet(html, onOpen) {
  clearTimeout(sheetCloseTimer);
  sheetEl.innerHTML = html;
  sheetBackdrop.hidden = false;
  document.body.style.overflow = 'hidden';
  requestAnimationFrame(() => sheetBackdrop.classList.add('open'));
  sheetEl.querySelectorAll('[data-sheet-close]').forEach((b) => b.addEventListener('click', closeSheet));
  if (onOpen) onOpen();
}

function closeSheet() {
  sheetBackdrop.classList.remove('open');
  document.body.style.overflow = '';
  sheetCloseTimer = setTimeout(() => {
    if (!sheetBackdrop.classList.contains('open')) sheetBackdrop.hidden = true;
  }, 220);
}

function isSheetOpen() {
  return !sheetBackdrop.hidden && sheetBackdrop.classList.contains('open');
}

sheetBackdrop.addEventListener('click', (e) => {
  if (e.target === sheetBackdrop) closeSheet();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && isSheetOpen()) closeSheet();
});

/* ── 탭 전환 ──────────────────────────────────────────────── */

function switchTab(name, { initial = false } = {}) {
  if (!['today', 'calendar', 'settings'].includes(name)) name = 'today';
  activeTab = name;
  document.querySelectorAll('.tab-panel').forEach((el) => { el.hidden = el.dataset.tab !== name; });
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    const on = btn.dataset.tab === name;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  document.querySelectorAll('.itab').forEach((btn) => {
    const on = btn.dataset.itab === name;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  if (name === 'calendar') renderCalendar();
  if (name === 'settings') renderSettings();
  if (name === 'today') refreshRouteMap();
  try { history.replaceState(null, '', `#${name}`); } catch (e) { /* file:// 등 */ }
  if (!initial) window.scrollTo(0, 0);
}

/* ── 오늘 탭: 날짜 · 날씨 ─────────────────────────────────── */

function renderMonthCal() {
  if (!mcalGrid) return;
  const [y, mo] = mcalMonth.split('-').map(Number);
  if (mcalTitle) mcalTitle.textContent = `${y}년 ${mo}월`;
  const summary = store.getDatesSummary();
  const recorded = new Set();
  for (const s of summary) if (s.count > 0 || s.hasEntry) recorded.add(s.date);
  const today = store.todayStr();
  const firstDow = new Date(y, mo - 1, 1).getDay();
  const daysInMonth = new Date(y, mo, 0).getDate();
  const dowFull = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];

  let html = '';
  for (let i = 0; i < firstDow; i++) html += '<span class="mcal-cell blank" aria-hidden="true"></span>';
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${y}-${pad2(mo)}-${pad2(d)}`;
    const dow = dowFull[(firstDow + d - 1) % 7];
    const rec = recorded.has(iso);
    const cls = ['mcal-cell'];
    if (iso === currentDate) cls.push('active');
    if (iso === today) cls.push('is-today');
    if (iso > today) cls.push('future');
    if (rec) cls.push('rec');
    html += `<button class="${cls.join(' ')}" type="button" data-mcal-date="${iso}" aria-label="${mo}월 ${d}일 ${dow}${rec ? ' 기록 있음' : ''}" aria-pressed="${iso === currentDate}"${iso === today ? ' aria-current="date"' : ''}>`
      + `<span class="mcal-num">${d}</span><span class="mcal-dot" aria-hidden="true"></span></button>`;
  }
  const tail = (7 - ((firstDow + daysInMonth) % 7)) % 7;
  for (let i = 0; i < tail; i++) html += '<span class="mcal-cell blank" aria-hidden="true"></span>';
  mcalGrid.innerHTML = html;
  mcalGrid.querySelectorAll('[data-mcal-date]').forEach((btn) => {
    btn.addEventListener('click', () => loadDay(btn.dataset.mcalDate));
  });
  if (mcalCard) mcalCard.setAttribute('aria-label', `${y}년 ${mo}월 달력`);
  if (mcalMonthBtn) mcalMonthBtn.setAttribute('aria-label', `${y}년 ${mo}월 · 다른 달 고르기`);
}

function shiftMcalMonth(delta) {
  const [y, m] = mcalMonth.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  mcalMonth = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
  renderMonthCal();
}

function openMonthPicker() {
  let pickYear = Number(mcalMonth.slice(0, 4));
  const todayMonth = store.todayStr().slice(0, 7);
  const paint = () => {
    let cells = '';
    for (let m = 1; m <= 12; m++) {
      const ym = `${pickYear}-${pad2(m)}`;
      cells += `<button class="month-pick-btn ${ym === mcalMonth ? 'active' : ''} ${ym === todayMonth ? 'this-month' : ''}" data-pick-month="${ym}" type="button" aria-pressed="${ym === mcalMonth}">${m}월</button>`;
    }
    sheetEl.innerHTML = `
      <div class="sheet-grab"></div>
      <h3 class="sheet-title">달 고르기</h3>
      <p class="sheet-desc">보고 싶은 달을 누르면 그 달 달력으로 옮겨 가요.</p>
      <div class="month-pick-year">
        <button class="icon-btn" id="pickYearPrev" type="button" aria-label="이전 해">‹</button>
        <span class="month-pick-year-label">${pickYear}년</span>
        <button class="icon-btn" id="pickYearNext" type="button" aria-label="다음 해">›</button>
      </div>
      <div class="month-pick-grid">${cells}</div>
      <div class="sheet-actions">
        <button class="btn btn-primary" data-sheet-close type="button">닫기</button>
      </div>`;
    sheetEl.querySelectorAll('[data-sheet-close]').forEach((b) => b.addEventListener('click', closeSheet));
    $('pickYearPrev').addEventListener('click', () => { pickYear -= 1; paint(); });
    $('pickYearNext').addEventListener('click', () => { pickYear += 1; paint(); });
    sheetEl.querySelectorAll('[data-pick-month]').forEach((btn) => {
      btn.addEventListener('click', () => {
        mcalMonth = btn.dataset.pickMonth;
        closeSheet();
        renderMonthCal();
      });
    });
  };
  openSheet('', paint);
}

async function ensureWeather(date) {
  const moments = store.getMoments(date);
  const firstGeo = moments.find((m) => typeof m.lat === 'number' && typeof m.lng === 'number');
  const coords = firstGeo
    ? { lat: firstGeo.lat, lng: firstGeo.lng, label: firstGeo.place_name || '촬영 위치' }
    : { lat: store.DEFAULT_PLACE.lat, lng: store.DEFAULT_PLACE.lng, label: store.DEFAULT_PLACE.label };
  const key = store.weatherCoordKey(coords);
  const cached = store.getWeather(date);
  const labelStale = cached && cached.place === '촬영 위치' && coords.label !== '촬영 위치';
  const fresh = cached && cached.coord_key === key && !labelStale &&
    (Date.now() - Date.parse(cached.fetched_at || 0) < 6 * 3600 * 1000);
  if (fresh) {
    if (date === currentDate) weatherStatus = 'ok';
    return cached;
  }
  const seq = ++weatherSeq;
  if (date === currentDate) {
    weatherStatus = cached ? 'ok' : 'loading';
    if (!editingEntry) renderJournal();
  }
  const data = await store.loadWeather(date, coords, key);
  if (seq === weatherSeq && date === currentDate) {
    weatherStatus = data ? 'ok' : 'fail';
    renderDateHero();
    if (!editingEntry) renderJournal();
  }
  return data;
}

function weatherLineText(weather) {
  return String((weather && weather.summary_line) || '')
    .replace(/^[\p{Extended_Pictographic}\uFE0F\u2600-\u27BF]+\s*/u, '');
}

function weatherBlockHtml(weather) {
  if (weather && weather.summary_line) {
    return `
      <div class="journal-weather">
        <div class="journal-weather-line">${escapeHtml(weatherLineText(weather))}</div>
        <div class="journal-weather-attr">날씨 데이터 <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a></div>
      </div>`;
  }
  if (weatherStatus === 'loading') {
    return '<div class="journal-weather"><div class="journal-weather-line journal-weather-muted">날씨를 불러오는 중…</div></div>';
  }
  if (weatherStatus === 'fail') {
    return '<div class="journal-weather"><div class="journal-weather-line journal-weather-muted">날씨 정보를 지금은 불러오지 못했어요</div></div>';
  }
  return '';
}

/* ── 오늘 탭: 필름 시트(사진 컷) ──────────────────────────── */

function renderFrames() {
  const moments = store.getMoments(currentDate);
  sheetLabel.textContent = '오늘의 필름';
  sheetCount.textContent = `${moments.length} / ${store.MAX_CUTS_PER_DAY}컷`;
  if (sheetStamp && sheetStampDate) {
    sheetStamp.hidden = moments.length === 0;
    sheetStampDate.textContent = currentDate.replace(/-/g, '. ');
  }

  const cards = moments.map((m, idx) => {
    const num = String(idx + 1).padStart(2, '0');
    const isConfirm = confirmDeleteMomentId === m.id;
    const placeBit = m.place_name ? `<span class="frame-place">${escapeHtml(m.place_name)}</span>` : '';
    return `
      <div class="frame">
        <span class="frame-num">${num}</span>
        <button class="frame-del ${isConfirm ? 'confirming' : ''}" data-del="${escapeHtml(m.id)}" type="button" aria-label="사진 삭제">${isConfirm ? '삭제?' : '×'}</button>
        <div class="frame-img-wrap"><img src="${m.photo}" alt="기록 사진 ${num}" loading="lazy"></div>
        <div class="frame-meta">
          <button class="frame-when" data-edit-id="${escapeHtml(m.id)}" type="button" aria-label="촬영 시간과 장소 고치기">
            <span class="frame-time">${escapeHtml(m.time_str)}</span>
            <span class="frame-edit-pencil" aria-hidden="true">✎</span>
          </button>
          ${placeBit}
          <input type="text" class="frame-memo-input" maxlength="80" placeholder="메모 없음 · 눌러서 입력" value="${escapeHtml(m.memo || '')}" data-memo-id="${escapeHtml(m.id)}" data-prev-memo="${escapeHtml(m.memo || '')}" enterkeyhint="done" autocomplete="off" aria-label="사진 메모">
        </div>
      </div>`;
  });

  const emptySlots = Math.min(3, Math.max(0, store.MAX_CUTS_PER_DAY - moments.length));
  for (let i = 0; i < emptySlots; i++) {
    const num = String(moments.length + i + 1).padStart(2, '0');
    cards.push(`
      <button class="frame-empty" data-add="1" type="button">
        <div class="plus">+</div>
        <span>${num}번 컷 추가</span>
      </button>`);
  }

  framesGrid.innerHTML = cards.join('');

  framesGrid.querySelectorAll('[data-add]').forEach((btn) => {
    btn.addEventListener('click', () => photoInput.click());
  });

  framesGrid.querySelectorAll('.frame-when').forEach((btn) => {
    btn.addEventListener('click', () => openEditMomentSheet(btn.dataset.editId));
  });

  framesGrid.querySelectorAll('.frame-memo-input').forEach((inp) => {
    inp.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        inp.blur();
      } else if (ev.key === 'Escape') {
        inp.value = inp.dataset.prevMemo || '';
        inp.blur();
      }
    });
    inp.addEventListener('blur', () => { saveMemoInput(inp); });
  });

  framesGrid.querySelectorAll('[data-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.del;
      if (confirmDeleteMomentId !== id) {
        confirmDeleteMomentId = id;
        renderFrames();
        return;
      }
      confirmDeleteMomentId = null;
      try {
        store.deleteMoment(id);
        renderToday();
        ensureWeather(currentDate);
        showToast('사진 컷을 지웠어요');
      } catch (e) {
        showToast('삭제하지 못했어요');
      }
    });
  });
}

function saveMemoInput(input) {
  const id = input.dataset.memoId;
  if (!id) return;
  const prev = input.dataset.prevMemo || '';
  const next = (input.value || '').trim().slice(0, 80);
  if (next === prev) {
    if (input.value !== prev) input.value = prev;
    return;
  }
  if (input.dataset.saving === '1') return;
  input.dataset.saving = '1';
  try {
    store.updateMoment(id, { memo: next });
    input.value = next;
    input.dataset.prevMemo = next;
    input.classList.add('saved');
    setTimeout(() => input.classList.remove('saved'), 1200);
    renderRoute();
    if (!editingEntry) renderJournal();
    showToast('메모를 저장했어요');
  } catch (e) {
    input.value = prev;
    showToast('메모를 저장하지 못했어요');
  } finally {
    input.dataset.saving = '0';
  }
}

function openEditMomentSheet(id) {
  const m = store.getMomentById(id);
  if (!m) return;
  openSheet(`
    <div class="sheet-grab"></div>
    <h3 class="sheet-title">촬영 시간·장소 고치기</h3>
    <p class="sheet-desc">사진에 시간·장소 정보가 없거나 다르면 여기서 직접 고칠 수 있어요.</p>
    <div class="form-grid">
      <div class="form-row">
        <label class="form-label">날짜<input type="date" class="field-input" id="editMomentDate" value="${m.date}"></label>
        <label class="form-label">시각<input type="time" class="field-input" id="editMomentTime" value="${escapeHtml(m.time_str)}"></label>
      </div>
      <label class="form-label">장소<input type="text" class="field-input" id="editMomentPlace" value="${escapeHtml(m.place_name || '')}" placeholder="예: 성수동 카페" maxlength="40" autocomplete="off"></label>
    </div>
    <div class="sheet-actions">
      <button class="btn" data-sheet-close type="button">취소</button>
      <button class="btn btn-primary" id="editMomentSave" type="button">저장</button>
    </div>
  `, () => {
    $('editMomentSave').addEventListener('click', () => {
      const dateVal = $('editMomentDate').value;
      const timeVal = $('editMomentTime').value;
      const placeVal = $('editMomentPlace').value.trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateVal)) { showToast('날짜를 골라 주세요'); return; }
      if (!/^\d{2}:\d{2}/.test(timeVal)) { showToast('시각을 골라 주세요'); return; }
      try {
        store.updateMoment(id, { date: dateVal, time_str: timeVal.slice(0, 5), place_name: placeVal });
      } catch (e) {
        showToast(storageErrorMessage(e));
        return;
      }
      closeSheet();
      if (dateVal !== currentDate) loadDay(dateVal);
      else { renderToday(); ensureWeather(currentDate); }
      showToast('시간·장소를 고쳤어요');
    });
  });
}

/* ── 오늘 탭: 동선 미니맵 (SVG) ───────────────────────────── */

function haversine(a, b) {
  const R = 6371000;
  const rad = (d) => d * Math.PI / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

function formatDist(m) {
  if (m >= 1000) return `${(m / 1000).toFixed(1)}km`;
  return `${Math.round(m)}m`;
}

function geoStops() {
  return store.getMoments(currentDate).filter((m) =>
    typeof m.lat === 'number' && typeof m.lng === 'number' && isFinite(m.lat) && isFinite(m.lng));
}

function renderRoute() {
  const stops = geoStops();
  if (!stops.length) {
    routeCard.style.display = 'none';
    routeBar.innerHTML = '';
    routeSvg.innerHTML = '';
    routeMapSeq++;
    routeMapState = null;
    selectedStopId = null;
    return;
  }
  routeCard.style.display = 'block';
  const isToday = currentDate === store.todayStr();
  routeTitle.textContent = isToday ? '오늘의 동선' : `${store.shortDateLabel(currentDate).replace('/', '.')} 동선`;
  routeCount.textContent = `${stops.length} SPOTS`;
  if (!stops.some((s) => s.id === selectedStopId)) selectedStopId = stops[0].id;

  let html = '';
  stops.forEach((s, i) => {
    if (i > 0) html += `<span class="route-seg">${formatDist(haversine(stops[i - 1], s))}</span>`;
    const label = s.place_name || s.memo || '기록';
    html += `
      <button class="route-stop ${s.id === selectedStopId ? 'active' : ''}" data-stop-id="${escapeHtml(s.id)}" type="button">
        <span class="route-stop-time">${escapeHtml(s.time_str || '')}</span>
        <span class="route-stop-name">${escapeHtml(label)}</span>
      </button>`;
  });
  routeBar.innerHTML = html;
  routeBar.querySelectorAll('.route-stop').forEach((btn) => {
    btn.addEventListener('click', () => selectStop(btn.dataset.stopId));
  });
  updateRouteCurrent(stops);
  renderRouteMap(stops);
}

function selectStop(id) {
  if (!id) return;
  selectedStopId = id;
  routeBar.querySelectorAll('.route-stop').forEach((b) => {
    b.classList.toggle('active', b.dataset.stopId === id);
  });
  routeSvg.querySelectorAll('.route-node').forEach((node) => {
    node.classList.toggle('active', node.dataset.stopId === id);
  });
  updateRouteCurrent(geoStops());
  if (routeMapState && routeMapState.ok) paintRouteMap();
}

// 위경도 비율을 유지해 SVG 박스 안에 투영한다(북쪽=위, 동쪽=오른쪽).
function projectRoutePoints(stops, width, height, pad) {
  const lats = stops.map((s) => s.lat);
  const lngs = stops.map((s) => s.lng);
  const minLat = Math.min.apply(null, lats), maxLat = Math.max.apply(null, lats);
  const minLng = Math.min.apply(null, lngs), maxLng = Math.max.apply(null, lngs);
  const midLat = (minLat + maxLat) / 2;
  const cos = Math.cos(midLat * Math.PI / 180) || 1;
  const spanX = Math.max((maxLng - minLng) * cos, 1e-9);
  const spanY = Math.max(maxLat - minLat, 1e-9);
  const innerW = width - pad * 2;
  const innerH = height - pad * 2;
  const scale = Math.min(innerW / spanX, innerH / spanY);
  const cx = (minLng + maxLng) / 2;
  const cy = (minLat + maxLat) / 2;
  const raw = stops.map((s) => ({
    x: width / 2 + (s.lng - cx) * cos * scale,
    y: height / 2 - (s.lat - cy) * scale,
  }));
  // 같은 자리나 화면에서 겹치는 지점은 작은 원형으로 흩어 번호가 가려지지 않게 한다.
  const grouped = new Array(raw.length).fill(false);
  for (let i = 0; i < raw.length; i++) {
    if (grouped[i]) continue;
    const group = [i];
    grouped[i] = true;
    for (let j = i + 1; j < raw.length; j++) {
      if (grouped[j]) continue;
      if (Math.hypot(raw[i].x - raw[j].x, raw[i].y - raw[j].y) < 18) {
        group.push(j);
        grouped[j] = true;
      }
    }
    if (group.length > 1) {
      const gx0 = group.reduce((sum, k) => sum + raw[k].x, 0) / group.length;
      const gy0 = group.reduce((sum, k) => sum + raw[k].y, 0) / group.length;
      const radius = group.length === 2 ? 11 : 14;
      const gx = Math.min(width - 12 - radius, Math.max(12 + radius, gx0));
      const gy = Math.min(height - 12 - radius, Math.max(12 + radius, gy0));
      group.forEach((k, idx) => {
        const ang = -Math.PI / 2 + (2 * Math.PI * idx) / group.length;
        raw[k] = { x: gx + Math.cos(ang) * radius, y: gy + Math.sin(ang) * radius };
      });
    }
  }
  return raw;
}

// 지도 타일을 못 불러왔을 때(오프라인 등) 쓰는 예전 모눈 격자 SVG 동선.
function renderRouteSvg(stops) {
  if (!stops || !stops.length) {
    routeMapWrap.style.display = 'none';
    routeSvg.innerHTML = '';
    return;
  }
  routeMapWrap.style.display = 'block';
  routeSvgWrap.style.display = 'block';
  const W = 320, H = 78, PAD = 15;
  const pts = projectRoutePoints(stops, W, H, PAD);
  const pointStr = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  let out = '';
  out += `<polyline class="route-line-outline" points="${pointStr}" fill="none" stroke="#FAF9F5" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>`;
  out += `<polyline class="route-line" points="${pointStr}" fill="none" stroke="#26282B" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>`;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const ang = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
    out += `<polygon class="route-arrow" points="0,-4.5 8,0 0,4.5" fill="#26282B" transform="translate(${mx.toFixed(1)},${my.toFixed(1)}) rotate(${ang.toFixed(1)})"/>`;
  }
  stops.forEach((s, i) => {
    const p = pts[i];
    const active = s.id === selectedStopId;
    const tip = `${i + 1}. ${s.time_str || ''} ${s.place_name || s.memo || ''}`.trim();
    out += `
      <g class="route-node ${active ? 'active' : ''}" data-stop-id="${escapeHtml(s.id)}" data-order="${i + 1}" role="button" tabindex="0" aria-label="${escapeHtml(tip)}">
        <title>${escapeHtml(tip)}</title>
        <circle class="route-node-hit" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="15"></circle>
        <circle class="route-node-dot" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="9.5"></circle>
        <text class="route-node-num" x="${p.x.toFixed(1)}" y="${p.y.toFixed(1)}" text-anchor="middle" dominant-baseline="central">${i + 1}</text>
      </g>`;
  });
  routeSvg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  routeSvg.innerHTML = out;
  routeSvg.querySelectorAll('.route-node').forEach((node) => {
    node.addEventListener('click', () => selectStop(node.dataset.stopId));
    node.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        selectStop(node.dataset.stopId);
      }
    });
  });
}

function updateRouteCurrent(stops) {
  const list = stops || [];
  const stop = list.find((s) => s.id === selectedStopId) || list[0];
  routeCurrent.textContent = stop ? `${stop.time_str || ''} ${stop.place_name || stop.memo || ''}`.trim() : '';
}

/* ── 실제 지도 이미지 위의 동선 (OpenStreetMap 타일 · API 키 없음) ──
   타일을 캔버스 한 장에 합성해 모노 페이퍼 그리드 톤의 밝은 회색 지도로 눕히고,
   그 위에 차콜 경로선·방향 화살표·번호 핀을 얹는다.
   타일을 못 받으면(오프라인 등) 모눈 격자 SVG 동선(renderRouteSvg)으로 내려간다. */

const ROUTE_TILE_SIZE = 256;
const ROUTE_TILE_URL = (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
const ROUTE_MAP_HEIGHT = 190;       // CSS px
const routeTileCache = new Map();   // url → Promise<HTMLImageElement | null>
let routeMapSeq = 0;
let routeMapState = null;           // { ok, W, H, dpr, tiles, points, hits }
let routeMapRedrawTimer = null;

// 위경도 → 웹 메르카토르(EPSG:3857) 정규화 좌표(0~1)
function mercatorNorm(lat, lng) {
  const cl = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const s = Math.sin(cl * Math.PI / 180);
  return { x: (lng + 180) / 360, y: 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI) };
}

// 하루의 정차 지점이 화면 안에 다 들어오는 가장 큰 줌(타일 256px 기준)을 고른다.
function fitRouteZoom(normPts, W, H, pad, dpr) {
  const xs = normPts.map((p) => p.x);
  const ys = normPts.map((p) => p.y);
  const spanX = Math.max(...xs) - Math.min(...xs);
  const spanY = Math.max(...ys) - Math.min(...ys);
  const hi = dpr >= 2 ? 1 : 0;
  const maxZ = 16 + hi;
  const minZ = 5;
  if (spanX < 1e-9 && spanY < 1e-9) return 15 + hi;
  for (let z = maxZ; z > minZ; z--) {
    const world = ROUTE_TILE_SIZE * Math.pow(2, z);
    if (spanX * world <= W - pad * 2 && spanY * world <= H - pad * 2) return z;
  }
  return minZ;
}

function loadRouteTile(url) {
  if (routeTileCache.has(url)) return routeTileCache.get(url);
  const p = new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok ? img : null);
    };
    img.onload = () => done(img.naturalWidth > 0);
    img.onerror = () => done(false);
    setTimeout(() => done(false), 8000);
    img.src = url;
  }).then((img) => {
    if (!img) routeTileCache.delete(url);
    return img;
  });
  routeTileCache.set(url, p);
  return p;
}

// 같은 자리·겹치는 핀은 작은 원형으로 흩어 번호가 가려지지 않게 한다.
function spreadRoutePoints(raw, W, H, dpr) {
  const gap = 24 * dpr;
  const out = raw.map((p) => ({ ...p }));
  const used = new Array(out.length).fill(false);
  for (let i = 0; i < out.length; i++) {
    if (used[i]) continue;
    const group = [i];
    used[i] = true;
    for (let j = i + 1; j < out.length; j++) {
      if (used[j]) continue;
      if (Math.hypot(out[i].x - out[j].x, out[i].y - out[j].y) < gap) {
        group.push(j);
        used[j] = true;
      }
    }
    if (group.length > 1) {
      const gx0 = group.reduce((sum, k) => sum + out[k].x, 0) / group.length;
      const gy0 = group.reduce((sum, k) => sum + out[k].y, 0) / group.length;
      const radius = (group.length === 2 ? 13 : 16) * dpr;
      const gx = Math.min(W - 16 * dpr - radius, Math.max(16 * dpr + radius, gx0));
      const gy = Math.min(H - 16 * dpr - radius, Math.max(16 * dpr + radius, gy0));
      group.forEach((k, idx) => {
        const ang = -Math.PI / 2 + (2 * Math.PI * idx) / group.length;
        out[k] = { ...out[k], x: gx + Math.cos(ang) * radius, y: gy + Math.sin(ang) * radius };
      });
    }
  }
  out.forEach((p) => {
    p.x = Math.min(W - 15 * dpr, Math.max(15 * dpr, p.x));
    p.y = Math.min(H - 15 * dpr, Math.max(15 * dpr, p.y));
  });
  return out;
}

function paintRouteMap() {
  const st = routeMapState;
  if (!st || !st.ok) return;
  const { W, H, dpr, tiles, points } = st;
  const ctx = routeCanvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#FAF9F5';
  ctx.fillRect(0, 0, W, H);

  tiles.forEach((t) => {
    if (t.img) ctx.drawImage(t.img, t.dx, t.dy, ROUTE_TILE_SIZE, ROUTE_TILE_SIZE);
  });

  // 모노 페이퍼 그리드의 밝은 회색 지도로: 색을 빼고 흰 부분은 속지색에 맞춘다.
  try {
    const img = ctx.getImageData(0, 0, W, H);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const lum = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
      const v = Math.max(150, Math.min(252, 252 - (255 - lum) * 0.55));
      d[i] = Math.max(0, v - 2);
      d[i + 1] = Math.max(0, v - 3);
      d[i + 2] = Math.max(0, v - 6);
      d[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  } catch (e) { /* 외부 이미지 CORS가 막혀 픽셀을 못 읽으면 색이 있는 지도 그대로 둔다 */ }

  // 경로(2곳 이상): 흰 테두리 + 차콜 잉크 + 방향 화살표
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (points.length >= 2) {
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
    ctx.strokeStyle = '#FAF9F5';
    ctx.lineWidth = 8.5 * dpr;
    ctx.stroke();
    ctx.strokeStyle = '#26282B';
    ctx.lineWidth = 4 * dpr;
    ctx.stroke();

    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      const dx = b.x - a.x, dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len < 52 * dpr) continue;
      ctx.save();
      ctx.translate((a.x + b.x) / 2, (a.y + b.y) / 2);
      ctx.rotate(Math.atan2(dy, dx));
      ctx.beginPath();
      ctx.moveTo(-4.8 * dpr, -4.4 * dpr);
      ctx.lineTo(5.4 * dpr, 0);
      ctx.lineTo(-4.8 * dpr, 4.4 * dpr);
      ctx.closePath();
      ctx.strokeStyle = '#FAF9F5';
      ctx.lineWidth = 3.2 * dpr;
      ctx.stroke();
      ctx.fillStyle = '#26282B';
      ctx.fill();
      ctx.restore();
    }
  }

  // 번호 핀: 선택된 곳을 맨 위에 그린다.
  const activeId = selectedStopId;
  const order = points.map((p, i) => ({ p, i }))
    .sort((a, b) => (a.p.id === activeId ? 1 : 0) - (b.p.id === activeId ? 1 : 0));
  order.forEach(({ p, i }) => {
    const active = p.id === activeId;
    const r = (active ? 11 : 9.5) * dpr;
    ctx.save();
    ctx.shadowColor = 'rgba(30, 30, 30, 0.24)';
    ctx.shadowBlur = 4 * dpr;
    ctx.shadowOffsetY = 1.5 * dpr;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r + 2.4 * dpr, 0, Math.PI * 2);
    ctx.fillStyle = '#FAF9F5';
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    if (active) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = '#26282B';
      ctx.lineWidth = 2.4 * dpr;
      ctx.stroke();
    } else {
      ctx.fillStyle = '#26282B';
      ctx.fill();
    }
    const label = String(i + 1);
    ctx.font = `700 ${(label.length > 1 ? 10 : 11) * dpr}px "IBM Plex Mono", "Noto Sans KR", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = active ? '#26282B' : '#FFFFFF';
    ctx.fillText(label, p.x, p.y + 0.5 * dpr);
  });
}

function showRouteSvgFallback(stops) {
  routeMapState = null;
  routeCanvasWrap.style.display = 'none';
  routeSvgWrap.style.display = 'block';
  renderRouteSvg(stops);
}

async function renderRouteMap(stops) {
  const seq = ++routeMapSeq;
  if (!stops || !stops.length) return;
  routeMapWrap.style.display = 'block';
  routeCanvasWrap.style.display = 'block';
  routeSvgWrap.style.display = 'none';

  // 오늘 탭이 화면에 없으면 폭을 잴 수 없어 그리지 않는다. 탭이 보일 때 다시 부른다.
  if (!routeCanvasWrap.clientWidth || routeCanvasWrap.clientWidth < 40) {
    routeMapState = null;
    return;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    showRouteSvgFallback(stops);
    return;
  }

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = Math.round(routeCanvasWrap.clientWidth * dpr);
  const H = Math.round(ROUTE_MAP_HEIGHT * dpr);
  routeCanvas.width = W;
  routeCanvas.height = H;
  routeCanvas.style.height = `${ROUTE_MAP_HEIGHT}px`;

  const norm = stops.map((s) => mercatorNorm(s.lat, s.lng));
  const pad = 36 * dpr;
  const zoom = fitRouteZoom(norm, W, H, pad, dpr);
  const world = ROUTE_TILE_SIZE * Math.pow(2, zoom);
  const n = Math.pow(2, zoom);
  const xs = norm.map((p) => p.x), ys = norm.map((p) => p.y);
  const cx = ((Math.min(...xs) + Math.max(...xs)) / 2) * world;
  const cy = ((Math.min(...ys) + Math.max(...ys)) / 2) * world;
  const raw = norm.map((p, i) => ({
    id: stops[i].id,
    x: p.x * world - cx + W / 2,
    y: p.y * world - cy + H / 2,
  }));
  const points = spreadRoutePoints(raw, W, H, dpr);

  const left = Math.floor((cx - W / 2) / ROUTE_TILE_SIZE);
  const right = Math.floor((cx + W / 2 - 0.001) / ROUTE_TILE_SIZE);
  const top = Math.floor((cy - H / 2) / ROUTE_TILE_SIZE);
  const bottom = Math.floor((cy + H / 2 - 0.001) / ROUTE_TILE_SIZE);
  const defs = [];
  for (let ty = top; ty <= bottom; ty++) {
    for (let tx = left; tx <= right; tx++) {
      if (ty < 0 || ty >= n) continue;
      const wx = ((tx % n) + n) % n;
      defs.push({
        wx, ty,
        dx: Math.round(tx * ROUTE_TILE_SIZE - cx + W / 2),
        dy: Math.round(ty * ROUTE_TILE_SIZE - cy + H / 2),
      });
    }
  }
  if (!defs.length || defs.length > 40) {
    showRouteSvgFallback(stops);
    return;
  }

  const imgs = await Promise.all(defs.map((d) => loadRouteTile(ROUTE_TILE_URL(zoom, d.wx, d.ty))));
  if (seq !== routeMapSeq) return;  // 그사이 다른 날짜로 넘어갔으면 버린다
  const tiles = defs.map((d, i) => ({ ...d, img: imgs[i] }));
  if (!tiles.some((t) => t.img)) {
    showRouteSvgFallback(stops);
    return;
  }
  if (document.fonts && document.fonts.ready) {
    try { await document.fonts.ready; } catch (e) { /* 글꼴이 늦어도 그냥 그린다 */ }
    if (seq !== routeMapSeq) return;
  }

  routeMapState = {
    ok: true, W, H, dpr, zoom, tiles, points,
    hits: points.map((p) => ({ id: p.id, x: p.x, y: p.y })),
  };
  paintRouteMap();
}

function routePinAtEvent(ev) {
  const st = routeMapState;
  if (!st || !st.ok) return null;
  const rect = routeCanvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const x = (ev.clientX - rect.left) * (st.W / rect.width);
  const y = (ev.clientY - rect.top) * (st.H / rect.height);
  let hit = null, best = Infinity;
  st.hits.forEach((h) => {
    const d = Math.hypot(h.x - x, h.y - y);
    if (d < best) { best = d; hit = h; }
  });
  return best <= 22 * st.dpr ? hit : null;
}

function onRouteCanvasClick(ev) {
  const hit = routePinAtEvent(ev);
  if (hit) selectStop(hit.id);
}

function onRouteCanvasMove(ev) {
  routeCanvas.style.cursor = routePinAtEvent(ev) ? 'pointer' : 'default';
}

function refreshRouteMap() {
  if (activeTab !== 'today') return;
  const stops = geoStops();
  if (!stops.length) return;
  renderRouteMap(stops);
}

/* ── 오늘 탭: 손글씨 일기장 ───────────────────────────────── */

function renderJournal() {
  const kDate = store.formatKoreanDate(currentDate);
  const moments = store.getMoments(currentDate);
  const entry = store.getEntry(currentDate);
  const weatherHtml = weatherBlockHtml(store.getWeather(currentDate));

  // 1) 직접 수정 중
  if (editingEntry && entry) {
    journalContent.innerHTML = `
      <div class="journal-top">
        <span class="journal-date">${kDate}</span>
        ${entry.mood ? `<span class="journal-mood">${escapeHtml(entry.mood)}</span>` : ''}
      </div>
      ${weatherHtml}
      <div class="journal-edit">
        <input type="text" class="paper-input title-input" id="editEntryTitle" maxlength="80" value="${escapeHtml(entry.title || '')}" placeholder="일기 제목" aria-label="일기 제목">
        <textarea class="paper-textarea" id="editEntryBody" maxlength="4000" placeholder="오늘 하루를 적어 보세요" aria-label="일기 본문">${escapeHtml(entry.body || '')}</textarea>
      </div>
      <div class="journal-footer">
        <button class="paper-btn" id="cancelEntryEditBtn" type="button">취소</button>
        <button class="paper-btn primary" id="saveEntryEditBtn" type="button">저장</button>
      </div>`;
    $('cancelEntryEditBtn').addEventListener('click', () => { editingEntry = false; renderJournal(); });
    $('saveEntryEditBtn').addEventListener('click', () => {
      const title = $('editEntryTitle').value.trim();
      const body = $('editEntryBody').value.trim();
      if (!title && !body) { showToast('제목이나 본문을 적어 주세요'); return; }
      try {
        store.saveEntry(currentDate, {
          ...entry,
          title: title || store.formatKoreanDate(currentDate),
          body,
          source: 'manual',
        });
        editingEntry = false;
        renderJournal();
        renderMonthCal();
        showToast('일기를 저장했어요');
      } catch (e) {
        showToast(storageErrorMessage(e));
      }
    });
    return;
  }

  // 2) 일기가 있을 때
  if (entry) {
    const inlinePhotos = moments.length ? `
      <div class="journal-photos-inline">
        ${moments.map((m) => `
          <div class="polaroid-mini">
            <img src="${m.photo}" alt="">
            <div class="cap">${escapeHtml(m.memo || m.time_str)}</div>
          </div>`).join('')}
      </div>` : '';

    const rewriteButtons = confirmRewrite
      ? `<button class="paper-btn confirm-danger" id="confirmRewriteBtn" type="button">정말 다시 쓸까요?</button>
         <button class="paper-btn" id="cancelRewriteBtn" type="button">취소</button>`
      : `<button class="paper-btn" id="rewriteBtn" type="button">다시 쓰기</button>`;

    const deleteButtons = confirmDeleteEntry
      ? `<button class="paper-btn confirm-danger" id="confirmDeleteEntryBtn" type="button">정말 지울까요?</button>
         <button class="paper-btn" id="cancelDeleteEntryBtn" type="button">취소</button>`
      : `<button class="paper-btn danger" id="deleteEntryBtn" type="button">삭제</button>`;

    journalContent.innerHTML = `
      <div class="journal-top">
        <span class="journal-date">${kDate}</span>
        ${entry.mood ? `<span class="journal-mood">${escapeHtml(entry.mood)}</span>` : ''}
      </div>
      ${weatherHtml}
      <h2 class="journal-title"><span class="mark">${escapeHtml(entry.title)}</span></h2>
      ${inlinePhotos}
      <div class="journal-body">${escapeHtml(entry.body)}</div>
      ${entry.source === 'local-draft' ? `<div class="journal-note">${store.isRemoteDiaryEnabled() ? '사진을 읽는 AI가 잠시 응답하지 않아 시간·장소·날씨·메모로 초안을 만들었어요.' : '지금은 사진의 시간·장소·날씨·메모만으로 초안을 만들었어요. 사진 속을 직접 읽는 AI 일기는 서버가 연결되면 켜져요.'}</div>` : ''}
      ${entry.source === 'ai-draft' ? '<div class="journal-note">사진 속 장면과 메모를 읽어 AI가 쓴 일기예요. 마음에 안 드는 부분은 직접 수정하거나 다시 쓰기로 다듬어 보세요.</div>' : ''}
      <div class="journal-footer">
        <button class="paper-btn" id="editEntryBtn" type="button">✎ 직접 수정</button>
        ${rewriteButtons}
        <button class="paper-btn" id="shareEntryBtn" type="button">필름 스트립 저장</button>
        ${deleteButtons}
      </div>`;

    $('editEntryBtn').addEventListener('click', () => {
      editingEntry = true;
      confirmRewrite = false;
      confirmDeleteEntry = false;
      renderJournal();
    });
    if (confirmRewrite) {
      $('confirmRewriteBtn').addEventListener('click', () => generateDraft());
      $('cancelRewriteBtn').addEventListener('click', () => { confirmRewrite = false; renderJournal(); });
    } else {
      $('rewriteBtn').addEventListener('click', () => {
        if (moments.length === 0) { showToast('사진이 있어야 일기를 다시 쓸 수 있어요'); return; }
        confirmRewrite = true;
        confirmDeleteEntry = false;
        renderJournal();
      });
    }
    $('shareEntryBtn').addEventListener('click', saveFilmStrip);
    if (confirmDeleteEntry) {
      $('confirmDeleteEntryBtn').addEventListener('click', () => {
        try {
          store.deleteEntry(currentDate);
          confirmDeleteEntry = false;
          renderJournal();
          renderMonthCal();
          showToast('일기를 지웠어요');
        } catch (e) {
          showToast('지우지 못했어요');
        }
      });
      $('cancelDeleteEntryBtn').addEventListener('click', () => { confirmDeleteEntry = false; renderJournal(); });
    } else {
      $('deleteEntryBtn').addEventListener('click', () => {
        confirmDeleteEntry = true;
        confirmRewrite = false;
        renderJournal();
      });
    }
    return;
  }

  // 3) 사진은 있는데 일기가 아직 없을 때
  if (moments.length > 0) {
    journalContent.innerHTML = `
      <div class="journal-top">
        <span class="journal-date">${kDate}</span>
        <span class="journal-mood">사진 ${moments.length}장 대기 중</span>
      </div>
      ${weatherHtml}
      <div class="journal-empty">
        <div class="journal-empty-title">오늘의 컷이 모였어요</div>
        <div class="journal-empty-desc">버튼을 누르면 그날의 시간·장소·날씨와 적어 둔 메모를 읽고, 이 종이 위에 손글씨 일기 초안을 적어 드려요.</div>
      </div>
      <div class="journal-footer">
        <button class="paper-btn primary" id="draftBtn" type="button">일기 초안 만들기</button>
      </div>
      <div class="journal-note">${store.isRemoteDiaryEnabled() ? '사진 속 장면을 AI가 함께 읽어 일기를 써요. 연결이 안 되면 시간·장소·날씨·메모로 초안을 만들어요.' : '지금은 사진의 시간·장소·날씨·메모만으로 초안을 써요. 사진 속을 직접 읽는 AI 일기는 서버가 연결되면 켜져요.'}</div>`;
    $('draftBtn').addEventListener('click', () => generateDraft());
    return;
  }

  // 4) 아무것도 없을 때
  journalContent.innerHTML = `
    <div class="journal-top">
      <span class="journal-date">${kDate}</span>
      <span class="journal-mood">기록 전</span>
    </div>
    ${weatherHtml}
    <div class="journal-empty">
      <div class="journal-empty-title">오늘 첫 컷을 남겨보세요</div>
      <div class="journal-empty-desc">위 필름 칸에서 사진을 고르면 오늘의 기록이 시작돼요. 하루 최대 10컷까지 올릴 수 있어요.</div>
      <div><button class="paper-btn primary" id="emptyUploadBtn" type="button">첫 사진 올리기</button></div>
    </div>`;
  $('emptyUploadBtn').addEventListener('click', () => photoInput.click());
}

async function generateDraft() {
  if (draftBusy) return;
  const moments = store.getMoments(currentDate);
  if (!moments.length) { showToast('사진을 먼저 올려 주세요'); return; }
  const settings = store.getSettings();
  const weather = store.getWeather(currentDate);
  const prev = store.getEntry(currentDate);
  const dateForDraft = currentDate;
  let draft = null;
  if (store.isRemoteDiaryEnabled()) {
    draftBusy = true;
    showToast('사진을 읽어 일기를 쓰는 중…');
    try {
      draft = await store.requestRemoteDiary({
        date: dateForDraft,
        tone: settings.tone,
        weather,
        moments,
        avoid: prev ? prev.body : '',
      });
    } finally {
      draftBusy = false;
    }
    if (dateForDraft !== currentDate) return; // 기다리는 사이 다른 날짜로 옮겨감
  }
  // WORKER_URL이 없거나 실패하면 기존처럼 시간·장소·날씨·메모 로컬 초안으로 폴백
  if (!draft) {
    draft = buildLocalDraft({
      date: dateForDraft,
      moments,
      weather,
      tone: settings.tone,
      avoid: prev ? prev.body : '',
    });
  }
  const source = draft.source || 'local-draft';
  const toSave = { ...draft, source };
  if (source === 'local-draft') toSave.draft_version = store.LOCAL_DRAFT_VERSION;
  try {
    store.saveEntry(dateForDraft, toSave);
  } catch (e) {
    showToast(storageErrorMessage(e));
    return;
  }
  confirmRewrite = false;
  confirmDeleteEntry = false;
  editingEntry = false;
  renderJournal();
  renderMonthCal();
  const msg = source === 'ai-draft' ? (prev ? '사진을 읽어 일기를 다시 썼어요' : '사진을 읽어 일기를 썼어요') : (prev ? '일기를 다시 썼어요' : '일기 초안을 만들었어요');
  showToast(msg);
}

// 기기에 남아 있는 v7 이전 localStorage 초안(v2 근무일지 문구 + v3~v6 상투어·문단 쪼개짐)은
// 새로고침 때 새 템플릿(v7)으로 한 번 갈아 끼운다.
// 사용자가 직접 수정한 일기(source: 'manual')와 ai-draft·sample 은 isLegacyLocalDraft 가 걸러 건드리지 않는다.
function upgradeLegacyDrafts() {
  try {
    for (const date of store.getEntryDates()) {
      const entry = store.getEntry(date);
      if (!store.isLegacyLocalDraft(entry)) continue;
      const moments = store.getMoments(date);
      if (!moments.length) continue;
      const draft = buildLocalDraft({
        date,
        moments,
        weather: store.getWeather(date),
        tone: store.getSettings().tone,
        avoid: entry.body,
      });
      store.saveEntry(date, { ...draft, source: 'local-draft', draft_version: store.LOCAL_DRAFT_VERSION });
    }
  } catch (e) { /* 저장 공간 부족 등은 조용히 넘어간다 */ }
}

/* ── 오늘 탭: 필름 스트립 이미지 저장 (Canvas) ────────────── */

function roundedRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function wrapCanvasText(ctx, text, maxWidth) {
  const paragraphs = String(text || '').split('\n');
  const lines = [];
  for (const para of paragraphs) {
    if (!para.trim()) { lines.push(''); continue; }
    const words = para.trim().split(/\s+/);
    let line = '';
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width <= maxWidth) { line = test; continue; }
      if (line) { lines.push(line); line = ''; }
      let chunk = '';
      for (const ch of word) {
        if (ctx.measureText(chunk + ch).width <= maxWidth) chunk += ch;
        else { if (chunk) lines.push(chunk); chunk = ch; }
      }
      line = chunk;
    }
    if (line) lines.push(line);
  }
  return lines;
}

function fitCanvasText(ctx, text, maxWidth) {
  let t = String(text || '');
  if (ctx.measureText(t).width <= maxWidth) return t;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > maxWidth) t = t.slice(0, -1);
  return `${t}…`;
}

/* ── 공유 카드: 모노 페이퍼 그리드 6공 필름 스트립 (1080×1920) ── */

function drawShareBackdrop(ctx, W, H) {
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#E6E6E2');
  g.addColorStop(0.46, '#D6D6D2');
  g.addColorStop(1, '#C2C2BD');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

function drawGridPaper(ctx, x, y, w, h, r, { cell = 36, line = 'rgba(70, 74, 80, 0.11)', bg = '#FAF9F5' } = {}) {
  ctx.save();
  roundedRectPath(ctx, x, y, w, h, r);
  ctx.clip();
  ctx.fillStyle = bg;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = line;
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let gx = x + cell; gx < x + w; gx += cell) {
    ctx.moveTo(gx, y);
    ctx.lineTo(gx, y + h);
  }
  for (let gy = y + cell; gy < y + h; gy += cell) {
    ctx.moveTo(x, gy);
    ctx.lineTo(x + w, gy);
  }
  ctx.stroke();
  ctx.restore();
}

function drawRings(ctx, pageX, pageY, pageH) {
  const holeX = pageX + 46;
  const ringLeft = 8;
  const ringW = 112;
  const ringH = 28;
  const knobR = 16;
  for (let i = 0; i < 6; i++) {
    const cy = pageY + 136 + i * ((pageH - 272) / 5);
    // punched hole
    ctx.save();
    const hg = ctx.createRadialGradient(holeX - 5, cy - 5, 2, holeX, cy, 16);
    hg.addColorStop(0, '#4A4B4E');
    hg.addColorStop(1, '#1B1B1D');
    ctx.fillStyle = hg;
    ctx.beginPath();
    ctx.arc(holeX, cy, 15, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.55)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    // matte black ring bar
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.42)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 5;
    const rg = ctx.createLinearGradient(0, cy - ringH / 2, 0, cy + ringH / 2);
    rg.addColorStop(0, '#6C6D70');
    rg.addColorStop(0.24, '#3B3C3F');
    rg.addColorStop(0.54, '#17181A');
    rg.addColorStop(0.78, '#4C4D50');
    rg.addColorStop(1, '#26272A');
    roundedRectPath(ctx, ringLeft, cy - ringH / 2, ringW, ringH, ringH / 2);
    ctx.fillStyle = rg;
    ctx.fill();
    ctx.restore();

    // knob
    ctx.save();
    const kg = ctx.createRadialGradient(ringLeft + ringW - knobR + 4, cy - 5, 2, ringLeft + ringW, cy, knobR);
    kg.addColorStop(0, '#8E8F92');
    kg.addColorStop(0.45, '#48494C');
    kg.addColorStop(1, '#1C1D1F');
    ctx.fillStyle = kg;
    ctx.beginPath();
    ctx.arc(ringLeft + ringW, cy, knobR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

function drawTape(ctx, cx, cy, w, h, rot, kind = 'gray') {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rot);
  ctx.beginPath();
  ctx.rect(-w / 2, -h / 2, w, h);
  ctx.clip();
  if (kind === 'charcoal') {
    ctx.fillStyle = 'rgba(32, 33, 36, 0.88)';
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
    for (let x = -w / 2; x < w / 2; x += 16) ctx.fillRect(x, -h / 2, 2, h);
  } else if (kind === 'diag') {
    ctx.fillStyle = 'rgba(160, 163, 165, 0.42)';
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.fillStyle = 'rgba(90, 94, 98, 0.55)';
    for (let x = -w - h; x < w + h; x += 24) {
      ctx.beginPath();
      ctx.moveTo(x, h / 2);
      ctx.lineTo(x + h, -h / 2);
      ctx.lineTo(x + h + 12, -h / 2);
      ctx.lineTo(x + 12, h / 2);
      ctx.closePath();
      ctx.fill();
    }
  } else {
    ctx.fillStyle = 'rgba(150, 150, 144, 0.66)';
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
    for (let x = -w / 2; x < w / 2; x += 14) ctx.fillRect(x, -h / 2, 2, h);
  }
  ctx.restore();
}

function drawSeal(ctx, cx, cy, size, rot = -0.1, topText = '기록 완료', bottomText = '') {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rot);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
  roundedRectPath(ctx, -size / 2, -size / 2, size, size, 8);
  ctx.fill();
  ctx.strokeStyle = 'rgba(35, 37, 40, 0.82)';
  ctx.lineWidth = 5;
  roundedRectPath(ctx, -size / 2, -size / 2, size, size, 8);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(35, 37, 40, 0.45)';
  ctx.lineWidth = 2;
  roundedRectPath(ctx, -size / 2 + 8, -size / 2 + 8, size - 16, size - 16, 3);
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(35, 37, 40, 0.86)';
  ctx.font = '900 29px "Noto Sans KR", sans-serif';
  ctx.fillText(topText, 0, bottomText ? -13 : 0);
  if (bottomText) {
    ctx.font = '600 17px "IBM Plex Mono", "Noto Sans KR", monospace';
    ctx.fillText(bottomText, 0, 24);
  }
  ctx.restore();
}

function clipImageCover(ctx, img, x, y, w, h) {
  if (!img || !img.naturalWidth) return;
  const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  const dw = img.naturalWidth * scale;
  const dh = img.naturalHeight * scale;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

async function renderShareCard({ date, entry, moments, weather }) {
  try {
    await Promise.all([
      document.fonts.load('800 50px "Noto Sans KR"'),
      document.fonts.load('400 34px "Gowun Batang"'),
      document.fonts.load('600 30px "IBM Plex Mono"'),
    ]);
  } catch (e) { /* 글꼴이 없으면 기본 글꼴로 그린다 */ }

  const W = 1080, H = 1920;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // 1) 매트 그레이 커버 + 오프화이트 모눈 속지
  drawShareBackdrop(ctx, W, H);
  const pageX = 66, pageY = 44, pageW = W - pageX - 40, pageH = H - pageY * 2;
  ctx.save();
  ctx.shadowColor = 'rgba(30, 30, 30, 0.26)';
  ctx.shadowBlur = 40;
  ctx.shadowOffsetY = 16;
  roundedRectPath(ctx, pageX, pageY, pageW, pageH, 18);
  ctx.fillStyle = '#FAF9F5';
  ctx.fill();
  ctx.restore();
  drawGridPaper(ctx, pageX, pageY, pageW, pageH, 18, { cell: 36 });
  ctx.save();
  roundedRectPath(ctx, pageX, pageY, pageW, pageH, 18);
  ctx.strokeStyle = 'rgba(40, 40, 40, 0.14)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();

  // 상단 차콜 테이프 + 6공 매트 블랙 링
  drawTape(ctx, W / 2, pageY + 6, 280, 46, -0.02, 'charcoal');
  drawRings(ctx, pageX, pageY, pageH);

  const photos = moments.slice(0, 10);
  const marginX = pageX + 74;
  const [yy, mo, da] = date.split('-').map(Number);
  const dt = new Date(yy, mo - 1, da);
  const dowName = ['일', '월', '화', '수', '목', '금', '토'][dt.getDay()];
  const dowEn = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][dt.getDay()];
  const headline = `${mo}월 ${da}일 ${dowName}요일`;

  // 2) 헤더 — 브랜드 · 날짜 · 서브
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#232528';
  ctx.fillRect(marginX, 96, 18, 18);
  ctx.fillStyle = '#222427';
  ctx.font = '800 34px "Noto Sans KR", sans-serif';
  ctx.fillText('오늘의 필름 일기', marginX + 32, 106);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#8A8E92';
  ctx.font = '600 22px "IBM Plex Mono", "Noto Sans KR", monospace';
  ctx.fillText(`${yy}. ${String(mo).padStart(2, '0')}. ${String(da).padStart(2, '0')} · ${dowEn}`, W - 104, 106);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#1C1E20';
  ctx.font = '800 66px "Noto Sans KR", sans-serif';
  ctx.fillText(headline, marginX, 206);

  ctx.font = '500 24px "IBM Plex Mono", "Noto Sans KR", monospace';
  ctx.fillStyle = '#7A7F84';
  const subBits = [String(yy)];
  if (weather && weather.place && weather.place !== '촬영 위치') subBits.push(weather.place);
  subBits.push(photos.length ? `${photos.length}컷의 순간` : '사진 기록');
  ctx.fillText(subBits.join('  ·  '), marginX, 256);

  // 3) 폴라로이드 콜라주
  const n = photos.length;
  const areaY = 300, areaH = 760;
  const perRow = n <= 1 ? 1 : n === 2 ? 2 : n <= 6 ? 3 : 4;
  const rows = Math.max(1, Math.ceil(n / perRow));
  const gapX = 26, gapY = 26;
  const sideMargin = 124;
  const colW = (W - sideMargin * 2 - gapX * (perRow - 1)) / perRow;
  const rowBudget = (areaH - gapY * (rows - 1)) / rows;
  const capH = n <= 2 ? 58 : (perRow >= 4 ? 44 : 52);
  const cardPad = perRow >= 4 ? 11 : 14;
  let cardW = colW;
  let imgH = rowBudget - capH - cardPad;
  if (n === 1) { cardW = Math.min(560, colW); imgH = Math.min(imgH, cardW * 1.12); }
  else { imgH = Math.min(imgH, cardW * 1.16); }
  imgH = Math.max(80, imgH);
  const cardH = imgH + capH + cardPad;
  const totalH = rows * cardH + (rows - 1) * gapY;
  const startY = areaY + Math.max(0, (areaH - totalH) / 2);
  const totalW = perRow * cardW + (perRow - 1) * gapX;
  const startX = (W - totalW) / 2;

  const loaded = await Promise.all(photos.map((p) => loadImageEl(p.photo).catch(() => null)));
  const angles = [-0.052, 0.046, -0.024, 0.05];
  const tapeKinds = ['gray', 'charcoal', 'diag'];
  photos.forEach((m, i) => {
    const r = Math.floor(i / perRow);
    const c = i % perRow;
    const cx = startX + c * (cardW + gapX) + cardW / 2;
    const cy = startY + r * (cardH + gapY) + cardH / 2;
    const img = loaded[i];

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angles[i % angles.length]);

    // 흰 폴라로이드 카드
    ctx.save();
    ctx.shadowColor = 'rgba(30, 30, 30, 0.20)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 12;
    roundedRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, 4);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = 'rgba(30, 30, 30, 0.08)';
    ctx.lineWidth = 2;
    roundedRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, 4);
    ctx.stroke();

    // 사진
    const ix = -cardW / 2 + cardPad;
    const iy = -cardH / 2 + cardPad;
    const iw = cardW - cardPad * 2;
    ctx.save();
    roundedRectPath(ctx, ix, iy, iw, imgH, 2);
    ctx.clip();
    ctx.fillStyle = '#E8E9E6';
    ctx.fillRect(ix, iy, iw, imgH);
    clipImageCover(ctx, img, ix, iy, iw, imgH);
    ctx.restore();

    // 캡션 (시각 · 메모)
    const capY = iy + imgH + capH / 2 + 1;
    const capSize = perRow >= 4 ? 21 : (n <= 2 ? 30 : 26);
    const timeTxt = m.time_str || '';
    const memoTxt = m.memo || m.place_name || '';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = `600 ${capSize}px "IBM Plex Mono", "Noto Sans KR", monospace`;
    const gapC = 10;
    const availW = cardW - cardPad * 2 - 10;
    const timeW = ctx.measureText(timeTxt).width;
    ctx.font = `700 ${capSize}px "Noto Sans KR", sans-serif`;
    const memoFit = memoTxt ? fitCanvasText(ctx, memoTxt, Math.max(30, availW - timeW - gapC)) : '';
    const memoW = memoFit ? ctx.measureText(memoFit).width : 0;
    const totW = timeW + (memoFit ? gapC + memoW : 0);
    const sx = Math.max(-cardW / 2 + cardPad + 4, -totW / 2);
    ctx.font = `600 ${capSize}px "IBM Plex Mono", "Noto Sans KR", monospace`;
    ctx.fillStyle = '#1E1F21';
    ctx.fillText(timeTxt, sx, capY);
    if (memoFit) {
      ctx.font = `700 ${capSize}px "Noto Sans KR", sans-serif`;
      ctx.fillStyle = '#4A4D51';
      ctx.fillText(memoFit, sx + timeW + gapC, capY);
    }

    // 마스킹테이프 (그레이 / 차콜 / 대각 그레이)
    const tapeW = Math.min(104, cardW * 0.38);
    drawTape(ctx, 0, -cardH / 2 + 1, tapeW, 28, i % 2 ? 0.1 : -0.09, tapeKinds[i % 3]);

    ctx.restore();
  });

  if (!n) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '400 32px "Gowun Batang", serif';
    ctx.fillStyle = '#7A7F84';
    ctx.fillText('오늘 남긴 사진은 없어요', W / 2, areaY + areaH / 2);
    ctx.textAlign = 'left';
  }

  // 직각 잉크 스탬프 — 기록 완료
  drawSeal(ctx, W - 236, areaY + areaH - 56, 140, -0.1, '기록 완료', `${yy}. ${String(mo).padStart(2, '0')}. ${String(da).padStart(2, '0')}`);

  // 4) 일기 모눈 메모지
  const cardX = 110;
  const cardY = 1088;
  const cardW2 = W - 220;
  const cardH2 = H - cardY - 92;

  ctx.save();
  ctx.shadowColor = 'rgba(30, 30, 30, 0.16)';
  ctx.shadowBlur = 30;
  ctx.shadowOffsetY = 12;
  roundedRectPath(ctx, cardX, cardY, cardW2, cardH2, 8);
  ctx.fillStyle = '#FAF9F5';
  ctx.fill();
  ctx.restore();
  drawGridPaper(ctx, cardX, cardY, cardW2, cardH2, 8, { cell: 36, line: 'rgba(70, 74, 80, 0.07)' });
  ctx.save();
  roundedRectPath(ctx, cardX, cardY, cardW2, cardH2, 8);
  ctx.strokeStyle = 'rgba(40, 40, 40, 0.18)';
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.restore();

  drawTape(ctx, W / 2, cardY + 2, 200, 38, -0.035, 'diag');

  const left = cardX + 54;
  const maxTextW = cardW2 - 108;
  let cy = cardY + 62;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  // 날짜 + 기분 스탬프
  ctx.fillStyle = '#5A5F63';
  ctx.font = '600 26px "IBM Plex Mono", "Noto Sans KR", monospace';
  ctx.fillText(store.formatKoreanDate(date), left, cy + 4);

  if (entry && entry.mood) {
    ctx.font = '700 26px "Noto Sans KR", sans-serif';
    const moodTxt = fitCanvasText(ctx, entry.mood, 280);
    const mw = ctx.measureText(moodTxt).width + 40;
    const mh = 46;
    roundedRectPath(ctx, cardX + cardW2 - 54 - mw, cy, mw, mh, 4);
    ctx.fillStyle = '#E8E9E6';
    ctx.fill();
    ctx.strokeStyle = 'rgba(35, 37, 40, 0.55)';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.fillStyle = '#2B2D30';
    ctx.fillText(moodTxt, cardX + cardW2 - 54 - mw + 20, cy + 9);
  }
  cy += 64;

  // 날씨 칩
  if (weather && weather.summary_line) {
    ctx.font = '500 23px "Noto Sans KR", sans-serif';
    const label = fitCanvasText(ctx, weatherLineText(weather), maxTextW - 44);
    const tw = Math.min(maxTextW, ctx.measureText(label).width + 40);
    roundedRectPath(ctx, left, cy, tw, 48, 4);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = '#3D4145';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.fillStyle = '#3D4145';
    ctx.fillText(label, left + 20, cy + 12);
    cy += 66;
  }

  if (entry) {
    // 제목 (차콜 형광펜 밑줄)
    ctx.font = '800 42px "Noto Sans KR", sans-serif';
    const titleLines = wrapCanvasText(ctx, entry.title, maxTextW).slice(0, 2);
    for (const t of titleLines) {
      const tw = Math.min(maxTextW, ctx.measureText(t).width);
      ctx.fillStyle = 'rgba(43, 45, 48, 0.16)';
      ctx.fillRect(left - 4, cy + 27, tw + 8, 19);
      ctx.fillStyle = '#1C1E20';
      ctx.fillText(t, left, cy);
      cy += 58;
    }
    cy += 10;

    // 본문 (Gowun Batang)
    ctx.fillStyle = '#34373B';
    ctx.font = '400 30px "Gowun Batang", "Noto Sans KR", serif';
    const bodyLine = 48;
    const footerY = cardY + cardH2 - 70;
    const remaining = footerY - 22 - cy;
    const maxLines = Math.max(1, Math.floor(remaining / bodyLine));
    const bodyLines = wrapCanvasText(ctx, entry.body, maxTextW);
    const shown = bodyLines.slice(0, maxLines);
    if (bodyLines.length > maxLines && shown.length) {
      let last = shown[shown.length - 1];
      while (last.length > 1 && ctx.measureText(`${last}…`).width > maxTextW) last = last.slice(0, -1);
      shown[shown.length - 1] = `${last}…`;
    }
    for (const line of shown) {
      ctx.fillText(line, left, cy);
      cy += bodyLine;
    }
  } else if (photos.length) {
    ctx.fillStyle = '#34373B';
    ctx.font = '400 30px "Gowun Batang", "Noto Sans KR", serif';
    ctx.fillText(`사진 ${photos.length}컷을 남긴 날`, left, cy + 10);
  }

  // 푸터
  ctx.fillStyle = '#5A5F63';
  ctx.font = '600 20px "IBM Plex Mono", "Noto Sans KR", monospace';
  ctx.fillText('FILM DIARY', left, cardY + cardH2 - 62);
  ctx.textAlign = 'right';
  ctx.fillText(`${photos.length}컷`, cardX + cardW2 - 54, cardY + cardH2 - 62);
  ctx.textAlign = 'left';

  return canvas;
}

async function saveFilmStrip() {
  const entry = store.getEntry(currentDate);
  const moments = store.getMoments(currentDate);
  if (!entry && !moments.length) { showToast('저장할 기록이 없어요'); return; }
  showToast('필름 스트립을 만들고 있어요…');
  try {
    const canvas = await renderShareCard({ date: currentDate, entry, moments, weather: store.getWeather(currentDate) });
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) { showToast('이미지를 만들지 못했어요'); return; }
    const filename = `film-diary-${currentDate}.png`;
    const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent || '');
    if (isIOS && navigator.canShare) {
      const file = new File([blob], filename, { type: 'image/png' });
      if (navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: '오늘의 필름 일기' });
          showToast('공유 창에서 사진에 저장하거나 보낼 수 있어요');
          return;
        } catch (e) {
          if (e && e.name === 'AbortError') return;
        }
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 8000);
    showToast('필름 스트립 이미지를 저장했어요');
  } catch (e) {
    showToast('이미지를 만들지 못했어요');
  }
}

/* ── 오늘 탭: 사진 선택 · 한 장 올리기 · 여러 장 한 번에 ──── */

function renderComposerMeta() {
  const ex = (pendingPhoto && pendingPhoto.meta) || {};
  const bits = [];
  if (ex.time && ex.source === 'mtime') bits.push(`${ex.time} 파일 시각`);
  else if (ex.time && ex.source === 'exif') bits.push(`${ex.time} 촬영`);
  else bits.push('지금 시각으로 기록');
  if (typeof ex.lat === 'number' && typeof ex.lng === 'number') bits.push('촬영 위치 감지');
  let html = `<div class="exif-line">${bits.join(' · ')}</div>`;
  if (ex.date && ex.date !== currentDate) {
    const dateChipLabel = ex.source === 'mtime' ? '파일 날짜' : '촬영일';
    html += `<div class="exif-date-choice">
      <button type="button" class="exif-chip ${pendingDateMode === 'exif' ? 'active' : ''}" data-date-mode="exif">${dateChipLabel} ${ex.date.slice(5).replace('-', '.')}</button>
      <button type="button" class="exif-chip ${pendingDateMode === 'view' ? 'active' : ''}" data-date-mode="view">보던 날 ${currentDate.slice(5).replace('-', '.')}</button>
    </div>`;
  }
  composerExif.innerHTML = html;
  composerExif.querySelectorAll('.exif-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      pendingDateMode = chip.dataset.dateMode;
      renderComposerMeta();
    });
  });
}

async function resolvePlaceForMoment(m) {
  if (!m || typeof m.lat !== 'number' || typeof m.lng !== 'number' || m.place_name) return;
  const name = await store.reverseGeocode(m.lat, m.lng);
  if (!name) return;
  try {
    store.updateMoment(m.id, { place_name: name });
    if (currentDate === m.date) {
      renderFrames();
      renderRoute();
      if (!editingEntry) renderJournal();
      ensureWeather(m.date);
    }
  } catch (e) { /* 이름을 못 붙여도 괜찮다 */ }
}

function setUploadProgress(index, total) {
  if (!total) {
    uploadProgress.classList.remove('open');
    uploadProgressText.textContent = '';
    uploadProgressFill.style.width = '0%';
    return;
  }
  uploadProgressText.textContent = `올리는 중 (${index + 1}/${total})…`;
  uploadProgressFill.style.width = `${Math.round((index / total) * 100)}%`;
  uploadProgress.classList.add('open');
}

function fileSignature(f) {
  return [f.name || '', f.size || 0, f.lastModified || 0].join('|');
}

async function uploadBatch(files) {
  const viewedDate = currentDate;
  try {
    pendingPhoto = null;
    pendingDateMode = 'view';
    composer.classList.remove('open');

    const planned = [];
    const counts = {};
    for (let idx = 0; idx < files.length; idx++) {
      const file = files[idx];
      let ex = {};
      try {
        const buf = await file.arrayBuffer();
        ex = extractPhotoMeta(file, buf);
      } catch (e) {
        ex = extractPhotoMeta(file, null);
      }
      const targetDate = ex && ex.date ? ex.date : currentDate;
      const used = Object.prototype.hasOwnProperty.call(counts, targetDate)
        ? counts[targetDate]
        : store.countMoments(targetDate);
      if (used >= store.MAX_CUTS_PER_DAY) continue;
      counts[targetDate] = used + 1;
      planned.push({ file, ex, targetDate, timeStr: ex.time || nowTimeStr(), order: idx });
    }
    const skipped = files.length - planned.length;

    if (!planned.length) {
      showToast(`하루 ${store.MAX_CUTS_PER_DAY}컷까지라 더 올릴 수 없어요`);
      return;
    }

    planned.sort((a, b) => {
      if (a.targetDate !== b.targetDate) return a.targetDate < b.targetDate ? -1 : 1;
      const d = store.timeToMinutes(a.timeStr) - store.timeToMinutes(b.timeStr);
      return d !== 0 ? d : a.order - b.order;
    });

    let failedDecode = 0;
    let saveErr = null;
    const items = [];
    for (let i = 0; i < planned.length; i++) {
      const item = planned[i];
      setUploadProgress(i, planned.length);
      let dataUrl = null;
      try {
        dataUrl = await compressPhotoWithRetry(item.file);
      } catch (e) {
        failedDecode += 1;
        uploadProgressFill.style.width = `${Math.round(((i + 1) / planned.length) * 100)}%`;
        continue;
      }
      items.push({
        date: item.targetDate,
        time_str: item.timeStr,
        memo: '',
        place_name: '',
        lat: typeof item.ex.lat === 'number' ? item.ex.lat : null,
        lng: typeof item.ex.lng === 'number' ? item.ex.lng : null,
        photo: dataUrl,
        source: item.ex.source || 'now',
      });
      uploadProgressFill.style.width = `${Math.round(((i + 1) / planned.length) * 100)}%`;
    }

    let added = [];
    if (items.length) {
      try {
        added = store.addMoments(items).added;
      } catch (e) {
        saveErr = e;
      }
    }
    const uploaded = added.length;
    const uploadedByDate = {};
    added.forEach((m) => { uploadedByDate[m.date] = (uploadedByDate[m.date] || 0) + 1; });

    let nextDate = viewedDate;
    if (uploaded > 0) {
      if (uploadedByDate[viewedDate]) {
        nextDate = viewedDate;
      } else {
        const dates = Object.keys(uploadedByDate).sort((a, b) => {
          const diff = uploadedByDate[b] - uploadedByDate[a];
          return diff !== 0 ? diff : (a < b ? -1 : 1);
        });
        nextDate = dates[0];
      }
      if (nextDate !== currentDate) { currentDate = nextDate; selectedStopId = null; mcalMonth = nextDate.slice(0, 7); }
      renderToday();
      ensureWeather(currentDate);
      added.forEach((m) => resolvePlaceForMoment(m));
    }

    const parts = [];
    if (uploaded > 0) {
      const uploadedDates = Object.keys(uploadedByDate).sort();
      if (uploadedDates.length > 1) {
        parts.push(`${uploadedDates.map((d) => `${store.shortDateLabel(d)}에 ${uploadedByDate[d]}장`).join(', ')} 올렸어요`);
        if (nextDate !== viewedDate) parts.push(`${store.shortDateLabel(nextDate)} 화면으로 이동`);
      } else if (nextDate !== viewedDate) {
        parts.push(`${store.shortDateLabel(nextDate)}에 ${uploaded}장 올렸어요`);
      } else if (failedDecode === 0 && skipped === 0) {
        parts.push(`${uploaded}장 한 번에 올렸어요`);
      }
      if (skipped > 0) parts.push(`하루 ${store.MAX_CUTS_PER_DAY}컷 한도라 ${skipped}장은 건너뛰었어요`);
      if (failedDecode > 0) parts.push(`${failedDecode}장은 사진을 읽지 못했어요`);
    } else if (saveErr) {
      parts.push(storageErrorMessage(saveErr));
    } else if (failedDecode > 0) {
      parts.push(`${failedDecode}장 사진을 읽지 못했어요 · 아이폰 사파리에서 다시 시도해 주세요`);
    } else if (skipped > 0) {
      parts.push(`하루 ${store.MAX_CUTS_PER_DAY}컷까지라 더 올릴 수 없어요`);
    }
    showToast(parts.join(' · ') || '사진을 올리지 못했어요');
  } finally {
    setUploadProgress(0, 0);
  }
}

async function enqueueBatch(files) {
  if (!batchUploading && batchSeenAt && Date.now() - batchSeenAt > 8000) {
    batchSeenSignatures = new Set();
  }
  const queuedSigs = new Set(batchQueue.map(fileSignature));
  const fresh = [];
  for (const f of files) {
    const sig = fileSignature(f);
    if (batchSeenSignatures.has(sig) || queuedSigs.has(sig)) continue;
    queuedSigs.add(sig);
    batchSeenSignatures.add(sig);
    fresh.push(f);
  }
  if (!fresh.length) return;
  batchQueue.push(...fresh);
  if (batchUploading) return;
  batchUploading = true;
  try {
    while (batchQueue.length) {
      const wave = batchQueue.splice(0, batchQueue.length);
      await uploadBatch(wave);
    }
  } finally {
    batchUploading = false;
    batchQueue = [];
    batchSeenAt = Date.now();
    photoInput.value = '';
  }
}

photoInput.addEventListener('change', async (event) => {
  const files = event.target.files ? Array.from(event.target.files) : [];
  if (!files.length) return;
  if (batchUploading || files.length > 1) {
    await enqueueBatch(files);
    return;
  }
  const file = files[0];
  try {
    let buf = null;
    try { buf = await file.arrayBuffer(); } catch (e) { buf = null; }
    const meta = extractPhotoMeta(file, buf);
    const dataUrl = await compressPhoto(file);
    pendingPhoto = { dataUrl, meta };
    pendingDateMode = (meta.date && meta.date !== currentDate) ? 'exif' : 'view';
    composerImg.src = dataUrl;
    memoInput.value = '';
    renderComposerMeta();
    composer.classList.add('open');
    memoInput.focus();
  } catch (e) {
    showToast('사진을 읽지 못했어요 · 아이폰 사파리에서 다시 시도해 주세요');
  } finally {
    photoInput.value = '';
  }
});

cancelComposeBtn.addEventListener('click', () => {
  pendingPhoto = null;
  pendingDateMode = 'view';
  composer.classList.remove('open');
});

saveMomentBtn.addEventListener('click', () => {
  if (!pendingPhoto) return;
  const ex = pendingPhoto.meta || {};
  const targetDate = (pendingDateMode === 'exif' && ex.date) ? ex.date : currentDate;
  if (store.countMoments(targetDate) >= store.MAX_CUTS_PER_DAY) {
    showToast(`하루 ${store.MAX_CUTS_PER_DAY}컷까지라 더 올릴 수 없어요`);
    return;
  }
  saveMomentBtn.disabled = true;
  saveMomentBtn.textContent = '올리는 중…';
  try {
    const item = {
      date: targetDate,
      time_str: ex.time || nowTimeStr(),
      memo: memoInput.value.trim(),
      place_name: '',
      lat: typeof ex.lat === 'number' ? ex.lat : null,
      lng: typeof ex.lng === 'number' ? ex.lng : null,
      photo: pendingPhoto.dataUrl,
      source: ex.source || 'now',
    };
    const res = store.addMoments([item]);
    if (!res.added.length) {
      showToast(`하루 ${store.MAX_CUTS_PER_DAY}컷까지라 더 올릴 수 없어요`);
      return;
    }
    const added = res.added[0];
    pendingPhoto = null;
    pendingDateMode = 'view';
    composer.classList.remove('open');
    if (targetDate !== currentDate) { currentDate = targetDate; selectedStopId = null; mcalMonth = targetDate.slice(0, 7); }
    confirmDeleteMomentId = null;
    renderToday();
    ensureWeather(currentDate);
    resolvePlaceForMoment(added);
    showToast('오늘의 컷이 올라갔어요');
  } catch (e) {
    showToast(storageErrorMessage(e));
  } finally {
    saveMomentBtn.disabled = false;
    saveMomentBtn.textContent = '이 컷 올리기';
  }
});

/* ── 날짜 불러오기 ─────────────────────────────────────────── */

function renderDateHero() {
  const hero = $('dateHeadline');
  if (!hero) return;
  const [y, m, d] = currentDate.split('-').map(Number);
  const dows = ['일', '월', '화', '수', '목', '금', '토'];
  const dow = dows[new Date(y, m - 1, d).getDay()];
  hero.innerHTML = `${m}월 ${d}일 <span class="dow">${dow}요일</span>`;
  const moments = store.getMoments(currentDate);
  const weather = store.getWeather(currentDate);
  const bits = [String(y)];
  if (weather && weather.place && weather.place !== '촬영 위치') bits.push(weather.place);
  bits.push(moments.length ? `${moments.length}컷의 순간` : '첫 컷을 기다려요');
  const sub = $('dateSub');
  if (sub) sub.textContent = bits.join(' · ');
}

function renderToday() {
  renderMonthCal();
  renderDateHero();
  renderFrames();
  renderRoute();
  renderJournal();
  renderA2HSBanner();
}

function loadDay(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return;
  const seq = ++dayLoadSeq;
  if (dateStr !== currentDate) {
    selectedStopId = null;
    confirmDeleteMomentId = null;
    confirmDeleteEntry = false;
    confirmRewrite = false;
    editingEntry = false;
    if (pendingPhoto) { pendingPhoto = null; pendingDateMode = 'view'; composer.classList.remove('open'); }
  }
  currentDate = dateStr;
  mcalMonth = dateStr.slice(0, 7);
  weatherStatus = store.getWeather(dateStr) ? 'ok' : 'loading';
  renderToday();
  ensureWeather(dateStr).then(() => {
    if (seq === dayLoadSeq && dateStr === currentDate && !editingEntry) renderJournal();
  });
}

/* ── 캘린더 탭 ────────────────────────────────────────────── */

function renderCalendar() {
  const [y, mo] = calMonth.split('-').map(Number);
  calTitle.textContent = `${y}년 ${mo}월`;
  const summary = store.getDatesSummary();
  const map = new Map(summary.map((s) => [s.date, s]));
  const firstDow = new Date(y, mo - 1, 1).getDay();
  const daysInMonth = new Date(y, mo, 0).getDate();
  const today = store.todayStr();

  let html = '';
  for (let i = 0; i < firstDow; i++) html += '<div class="cal-cell empty"></div>';
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const info = map.get(iso);
    const hasMoments = !!(info && info.count > 0 && info.cover);
    const hasEntry = !!(info && info.hasEntry);
    html += `
      <button class="cal-cell ${iso === today ? 'today' : ''} ${hasMoments ? 'has-photo' : ''} ${hasEntry ? 'has-entry' : ''}" data-cal-date="${iso}" type="button" aria-label="${mo}월 ${d}일${hasEntry ? ' 일기 있음' : ''}">
        ${hasMoments ? `<img src="${info.cover}" alt="">` : ''}
        <span class="cal-daynum">${d}</span>
        ${hasEntry ? '<span class="cal-pen" aria-hidden="true">✎</span>' : ''}
      </button>`;
  }
  calGrid.innerHTML = html;
  calGrid.querySelectorAll('[data-cal-date]').forEach((btn) => {
    btn.addEventListener('click', () => {
      loadDay(btn.dataset.calDate);
      switchTab('today');
    });
  });
  renderSearchResults();
}

function shiftCalMonth(delta) {
  const [y, m] = calMonth.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  calMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  renderCalendar();
}

function highlightText(text, q) {
  const s = String(text || '');
  const idx = s.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return escapeHtml(s);
  return escapeHtml(s.slice(0, idx)) + '<mark>' + escapeHtml(s.slice(idx, idx + q.length)) + '</mark>' + escapeHtml(s.slice(idx + q.length));
}

function renderSearchResults() {
  const q = searchInput.value.trim();
  if (!q) { searchResults.innerHTML = ''; return; }
  const results = store.searchRecords(q);
  if (!results.length) {
    searchResults.innerHTML = `<div class="search-empty">'${escapeHtml(q)}'에 해당하는 기록이 없어요</div>`;
    return;
  }
  const byDate = new Map();
  results.forEach((r) => {
    if (!byDate.has(r.date)) byDate.set(r.date, []);
    byDate.get(r.date).push(r);
  });
  let html = `<div class="search-summary">검색 결과 ${results.length}개</div>`;
  for (const [date, items] of byDate.entries()) {
    const shown = items.slice(0, 4);
    html += `
      <button class="search-day" data-cal-date="${date}" type="button">
        <div class="search-day-head">
          <span class="search-date">${store.formatKoreanDate(date)}</span>
          <span class="search-more">열어보기 ›</span>
        </div>
        ${shown.map((it) => `
          <div class="search-item">
            <span class="search-kind">${it.label}</span>
            <span class="search-text">${highlightText(it.text, q)}</span>
          </div>`).join('')}
        ${items.length > 4 ? `<div class="search-item more">+ ${items.length - 4}개 더 있어요</div>` : ''}
      </button>`;
  }
  searchResults.innerHTML = html;
  searchResults.querySelectorAll('[data-cal-date]').forEach((btn) => {
    btn.addEventListener('click', () => {
      loadDay(btn.dataset.calDate);
      switchTab('today');
    });
  });
}

/* ── 설정 탭 ──────────────────────────────────────────────── */

function renderSettings() {
  const settings = store.getSettings();
  document.querySelectorAll('.tone-chip').forEach((chip) => {
    const on = chip.dataset.tone === settings.tone;
    chip.classList.toggle('active', on);
    chip.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  const tone = store.TONES.find((t) => t.id === settings.tone);
  toneHint.textContent = tone ? `${tone.id} — ${tone.desc}` : '';
  const stats = store.getStats();
  storageSummary.textContent = `이 기기에 저장된 기록 · 사진 ${stats.momentCount}컷 · 일기 ${stats.entryCount}편 · 기록한 날 ${stats.dayCount}일`;
  a2hsStatusText.textContent = isStandalone()
    ? '지금은 앱처럼 열려 있어요.'
    : '홈 화면에 추가하면 주소창 없이 앱처럼 열려요.';
}

/* ── 홈 화면에 추가(A2HS) 안내 ────────────────────────────── */

function renderA2HSBanner() {
  const settings = store.getSettings();
  a2hsBanner.hidden = isStandalone() || !!settings.a2hsDismissed;
}

function openA2HSSheet() {
  const settings = store.getSettings();
  const ua = navigator.userAgent || '';
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);
  const standalone = isStandalone();

  let html = `
    <div class="sheet-grab"></div>
    <h3 class="sheet-title">홈 화면에 추가하기</h3>
    <p class="sheet-desc">홈 화면에 추가하면 주소창 없이 앱처럼 열려요.</p>`;

  if (standalone) html += '<div class="a2hs-done">이미 앱처럼 열려 있어요</div>';
  if (deferredPrompt) html += '<button class="btn btn-primary btn-block" id="a2hsInstallBtn" type="button" style="margin-bottom:10px">홈 화면에 추가하기</button>';

  html += `
    <div class="a2hs-steps ${isIOS || !isAndroid ? '' : 'dim'}">
      <div class="a2hs-step-title">아이폰 사파리에서</div>
      <ol class="a2hs-list">
        <li><span class="step-ico">↑</span><span>화면 아래 <b>공유</b> 버튼을 눌러요</span></li>
        <li><span class="step-ico">+</span><span>목록에서 <b>홈 화면에 추가</b>를 골라요</span></li>
        <li><span class="step-ico">✓</span><span>오른쪽 위 <b>추가</b>를 누르면 끝!</span></li>
      </ol>
    </div>
    <div class="a2hs-steps ${isAndroid ? '' : 'dim'}">
      <div class="a2hs-step-title">안드로이드 크롬에서</div>
      <ol class="a2hs-list">
        <li><span class="step-ico">⋮</span><span>오른쪽 위 <b>점 세 개</b> 메뉴를 눌러요</span></li>
        <li><span class="step-ico">+</span><span><b>홈 화면에 추가</b> 또는 <b>앱 설치</b>를 골라요</span></li>
        <li><span class="step-ico">✓</span><span><b>추가</b>를 누르면 끝!</span></li>
      </ol>
    </div>
    <div class="sheet-actions">
      <button class="btn" id="a2hsNeverBtn" type="button">다시 보지 않기</button>
      <button class="btn btn-primary" data-sheet-close type="button">좋아요</button>
    </div>`;

  openSheet(html, () => {
    const installBtn = $('a2hsInstallBtn');
    if (installBtn) {
      installBtn.addEventListener('click', async () => {
        if (!deferredPrompt) return;
        deferredPrompt.prompt();
        try { await deferredPrompt.userChoice; } catch (e) { /* 무시 */ }
        deferredPrompt = null;
        closeSheet();
      });
    }
    $('a2hsNeverBtn').addEventListener('click', () => {
      try { store.updateSettings({ a2hsDismissed: true }); } catch (e) { /* 무시 */ }
      renderA2HSBanner();
      renderSettings();
      closeSheet();
      showToast('홈 화면 추가 안내를 다시 보여드리지 않을게요');
    });
  });
}

/* ── 약관 모달 ────────────────────────────────────────────── */

function openPrivacySheet() {
  openSheet(`
    <div class="sheet-grab"></div>
    <h3 class="sheet-title">개인정보처리방침</h3>
    <p class="sheet-desc">미리보기 버전 기준 · 서버가 연결되면 새로 안내해요</p>
    <div class="sheet-body">
      <p>지금 오늘의 필름 일기는 서버 없이 <b>내 기기의 브라우저 저장 공간에만</b> 사진·메모·일기를 저장해요. 다른 곳으로 보내지 않아요.</p>
      <h4>기기에 저장하는 것</h4>
      <ul>
        <li>내가 올린 사진, 사진별 메모</li>
        <li>쓴 일기(제목·본문·기분 한 줄)</li>
        <li>사진에서 읽은 촬영 시간·위치 좌표(있을 때만)</li>
        <li>말투 같은 앱 설정</li>
      </ul>
      <h4>외부로 보내는 것</h4>
      <ul>
        <li>날씨를 불러올 때: 사진의 위치 좌표(없으면 기본 지역 좌표)를 Open-Meteo에 보내요.</li>
        <li>장소 이름을 찾을 때: 사진의 위치 좌표를 BigDataCloud에 보내요.</li>
        <li>글꼴을 불러올 때: Google Fonts·jsDelivr에 접속해요. (기록 내용은 보내지 않아요)</li>
        ${store.isRemoteDiaryEnabled() ? '<li>일기 초안을 AI로 만들 때: 사진(압축본)과 촬영 시각·장소·메모·날씨를 Cloudflare Worker를 거쳐 Anthropic Claude API로 보내 일기를 써요.</li>' : ''}
      </ul>
      <h4>지우고 싶을 때</h4>
      <p>설정 → 모든 기록 지우기를 누르면 이 기기에 저장된 사진·메모·일기가 모두 지워져요. 브라우저 데이터를 지워도 함께 사라져요.</p>
      <h4>서버·로그인이 연결되면</h4>
      <p>계정별 보관, 기기 간 동기화, 회원탈퇴 시 기록과 사진의 영구 삭제 내용을 이 방침에 새로 적어 안내할게요.</p>
    </div>
    <div class="sheet-actions">
      <button class="btn btn-primary" data-sheet-close type="button">닫기</button>
    </div>`);
}

function openTermsSheet() {
  openSheet(`
    <div class="sheet-grab"></div>
    <h3 class="sheet-title">이용약관</h3>
    <p class="sheet-desc">미리보기 버전 기준</p>
    <div class="sheet-body">
      <p>오늘의 필름 일기는 사진과 짧은 메모로 하루 일기를 남기는 개인용 앱이에요.</p>
      <ul>
        <li>아직 정식 출시 전 미리보기 버전이에요. 기능과 화면이 바뀔 수 있어요.</li>
        <li>기록은 내 기기의 브라우저에만 저장돼요. 브라우저 데이터를 지우거나 기기를 바꾸면 기록은 이어지지 않아요.</li>
        <li>로그인, 기기 간 동기화${store.isRemoteDiaryEnabled() ? '' : ', 사진 속을 직접 읽는 AI 일기'}는 서버가 연결되면 열려요.</li>
        <li>${store.isRemoteDiaryEnabled() ? '일기 초안은 사진 속 장면과 메모, 시간·장소·날씨를 바탕으로 AI가 써요. 보이지 않는 사실은 지어내지 않도록 지시해요.' : '지금 일기 초안은 올린 사진의 시간·장소·날씨·메모만으로 만들어요. 사진 속 내용을 지어내지 않아요.'}</li>
        <li>다른 사람의 사진이나 글을 올릴 때는 권리를 확인해 주세요.</li>
      </ul>
    </div>
    <div class="sheet-actions">
      <button class="btn btn-primary" data-sheet-close type="button">닫기</button>
    </div>`);
}

/* ── 초기화 · 이벤트 연결 ─────────────────────────────────── */

function init() {
  // 탭 (하단 탭바 + 우측 세로 인덱스 탭)
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  document.querySelectorAll('.itab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.itab));
  });

  // 동선 지도: 번호 핀 클릭 + 화면 폭이 바뀌면 다시 그리기
  routeCanvas.addEventListener('click', onRouteCanvasClick);
  routeCanvas.addEventListener('pointermove', onRouteCanvasMove);
  window.addEventListener('resize', () => {
    clearTimeout(routeMapRedrawTimer);
    routeMapRedrawTimer = setTimeout(refreshRouteMap, 160);
  });
  window.addEventListener('online', () => {
    if (!routeMapState || !routeMapState.ok) refreshRouteMap();
  });

  // 날짜 이동 (오늘 탭 상단 월간 달력)
  $('mcalPrev').addEventListener('click', () => shiftMcalMonth(-1));
  $('mcalNext').addEventListener('click', () => shiftMcalMonth(1));
  mcalMonthBtn.addEventListener('click', openMonthPicker);
  $('todayBtn').addEventListener('click', () => {
    const today = store.todayStr();
    mcalMonth = today.slice(0, 7);
    loadDay(today);
  });

  // 홈 화면에 추가
  $('a2hsOpenBtn').addEventListener('click', openA2HSSheet);
  $('a2hsOpenBtn2').addEventListener('click', openA2HSSheet);
  $('a2hsCloseBtn').addEventListener('click', () => {
    try { store.updateSettings({ a2hsDismissed: true }); } catch (e) { /* 무시 */ }
    renderA2HSBanner();
    renderSettings();
    showToast('홈 화면 추가 안내를 다시 보여드리지 않을게요');
  });

  // 캘린더
  $('calPrev').addEventListener('click', () => shiftCalMonth(-1));
  $('calNext').addEventListener('click', () => shiftCalMonth(1));
  searchInput.addEventListener('input', renderSearchResults);

  // 설정: 말투
  document.querySelectorAll('.tone-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      try {
        store.updateSettings({ tone: chip.dataset.tone, toneChosen: true });
      } catch (e) {
        showToast('설정을 저장하지 못했어요');
        return;
      }
      renderSettings();
      showToast(`일기 말투를 '${withRo(chip.dataset.tone)}' 바꿨어요`);
    });
  });

  // 설정: 로그인 미리보기
  document.querySelectorAll('[data-login]').forEach((btn) => {
    btn.addEventListener('click', () => {
      showToast('로그인은 아직 준비 중이에요 · 지금은 이 기기에만 저장돼요');
    });
  });

  // 설정: 샘플 하루
  $('seedSampleBtn').addEventListener('click', () => {
    try {
      const res = store.seedSampleDay();
      if (!res.seeded || !res.date) {
        showToast('샘플을 넣을 빈 날이 없어요');
        return;
      }
      calMonth = res.date.slice(0, 7);
      loadDay(res.date);
      switchTab('today');
      showToast('샘플 하루를 불러왔어요');
    } catch (e) {
      showToast(storageErrorMessage(e));
    }
  });

  // 설정: 모든 기록 지우기 (페이지 안 확인 시트)
  $('resetAllBtn').addEventListener('click', () => {
    openSheet(`
      <div class="sheet-grab"></div>
      <h3 class="sheet-title">모든 기록을 지울까요?</h3>
      <p class="sheet-desc">이 기기에 저장된 사진·메모·일기가 모두 사라져요. 되돌릴 수 없어요.</p>
      <div class="sheet-actions">
        <button class="btn" data-sheet-close type="button">취소</button>
        <button class="btn btn-danger-solid" id="confirmResetBtn" type="button">지우기</button>
      </div>`, () => {
      $('confirmResetBtn').addEventListener('click', () => {
        try {
          store.resetAll();
        } catch (e) {
          showToast('지우지 못했어요');
          return;
        }
        editingEntry = false;
        confirmRewrite = false;
        confirmDeleteEntry = false;
        confirmDeleteMomentId = null;
        pendingPhoto = null;
        closeSheet();
        currentDate = store.todayStr();
        calMonth = currentDate.slice(0, 7);
        weatherStatus = 'idle';
        loadDay(currentDate);
        renderSettings();
        showToast('모든 기록을 지웠어요');
      });
    });
  });

  // 설정: 약관
  $('privacyBtn').addEventListener('click', openPrivacySheet);
  $('termsBtn').addEventListener('click', openTermsSheet);

  // 설치 프롬프트 (안드로이드 크롬)
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    renderA2HSBanner();
    renderSettings();
    showToast('홈 화면에 추가했어요');
  });

  // 서비스 워커
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => { /* 오프라인 캐시는 있으면 좋은 것 */ });
    });
  }

  // 기기에 남은 옛(v3 이전) localStorage 초안은 새 초안으로 갈아 끼운다
  upgradeLegacyDrafts();

  // 시작 화면
  const hash = (location.hash || '').replace('#', '');
  const startTab = ['calendar', 'settings'].includes(hash) ? hash : 'today';
  renderSettings();
  loadDay(currentDate);
  switchTab(startTab, { initial: true });

  // 첫 방문: 홈 화면에 추가 안내 시트를 한 번만 살짝 띄운다
  const settings = store.getSettings();
  let autoSeen = false;
  try { autoSeen = sessionStorage.getItem('fd.a2hs.auto') === '1'; } catch (e) { /* 사파리 프라이빗 등 */ }
  if (!isStandalone() && !settings.a2hsDismissed && !autoSeen) {
    setTimeout(() => {
      if (activeTab === 'today' && !isSheetOpen()) {
        try { sessionStorage.setItem('fd.a2hs.auto', '1'); } catch (e) { /* 무시 */ }
        openA2HSSheet();
      }
    }, 1400);
  }
}

init();
