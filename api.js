/*
  오늘의 필름 일기 · 데이터 계층 (api.js)

  지금은 GitHub Pages 미리보기 단계라 서버 없이 이 기기의 브라우저 저장소(localStorage)에만
  사진·메모·일기를 저장합니다. 화면(app.js)은 아래 함수들만 통해서 데이터를 읽고 씁니다.
  나중에 Cloudflare Worker + D1 + R2 + 로그인이 붙을 때, 이 파일의 함수 속을 fetch 호출로
  바꾸면 화면 코드는 그대로 둘 수 있습니다. (아래 '서버 연결 시 바꿀 자리' 주석 참고)

  저장 모양
    moments  : [{ id, date, time_str, memo, place_name, lat, lng, photo, source, created_at }]
    entries  : { 'YYYY-MM-DD': { title, mood, body, source, updated_at } }
    weather  : { 'YYYY-MM-DD': { emoji, label, tmin, tmax, place, summary_line, coord_key, fetched_at } }
    settings : { tone: '감성' | '담백' | '유쾌', toneChosen: boolean, a2hsDismissed: boolean }
*/

const STORE_KEY = 'film-diary.v1';

export const MAX_CUTS_PER_DAY = 10;

/*
  선택적 AI 일기 Worker (work/film-diary-worker — Cloudflare Worker + Claude Haiku 5.5, Anthropic Messages API)
  WORKER_URL을 배포된 Worker 주소(예: https://film-diary-worker.<서브도메인>.workers.dev)로
  채우면 '일기 초안/다시 쓰기'가 사진을 읽는 AI 일기를 먼저 시도하고,
  비어 있거나 호출이 실패하면 기존처럼 draft.js 로컬 초안으로 자동 폴백합니다.
  Anthropic API 키는 Worker 시크릿(env.ANTHROPIC_API_KEY)에만 있고 여기에는 넣지 않습니다.
*/
export const WORKER_URL = 'https://film-diary-worker.jayjonggoo.workers.dev';

// 로컬 초안 템플릿 버전. 이보다 낮은(또는 표시가 없는) local-draft 는 새로고침 때 한 번 새 템플릿으로 갈아 끼운다.
// v7: 45분 이내 연속 컷 한 장면 묶기 + 상투어 제거 + 날씨 첫 문단 짧게
export const LOCAL_DRAFT_VERSION = 7;

export function isRemoteDiaryEnabled() {
  const url = String(WORKER_URL || '').trim();
  return !!url && !url.includes('REPLACE');
}

export const TONES = [
  { id: '담백', desc: '담담하게, 사실 그대로' },
  { id: '유쾌', desc: '가볍고 장난스럽게' },
  { id: '감성', desc: '잔잔하고 따뜻하게' },
];

// 촬영 위치(GPS)가 있는 사진이 하나도 없는 날에 쓰는 기본 지역
export const DEFAULT_PLACE = { label: '김포 장기동', lat: 37.6448, lng: 126.629 };

/* ── 작은 날짜·시간 도우미 ─────────────────────────────────────── */

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function todayStr() {
  return localDateStr(new Date());
}

export function localDateStr(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function localTimeStr(d) {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function shiftDate(iso, delta) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

export function timeToMinutes(value) {
  const m = String(value || '').match(/^(\d{1,2}):(\d{2})/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : 24 * 60 + 1;
}

export function formatKoreanDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const days = ['일', '월', '화', '수', '목', '금', '토'];
  return `${y}.${pad2(m)}.${pad2(d)} (${days[dt.getDay()]})`;
}

export function shortDateLabel(iso) {
  const parts = String(iso || '').split('-');
  if (parts.length !== 3) return iso || '';
  return `${Number(parts[1])}/${Number(parts[2])}`;
}

/* ── 저장소 읽기 / 쓰기 ───────────────────────────────────────── */

function emptyState() {
  return {
    version: 1,
    moments: [],
    entries: {},
    weather: {},
    settings: { tone: '감성', toneChosen: false, a2hsDismissed: false },
  };
}

let state = loadState();

function loadState() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return emptyState();
    const parsed = JSON.parse(raw);
    const base = emptyState();
    const settings = Object.assign(base.settings, parsed.settings || {});
    // 예전 기본 말투('담백')가 그대로 저장돼 있던 기기는 새 기본값 '감성'으로 넘긴다.
    // 사용자가 직접 고른 말투(toneChosen: true)는 그대로 둔다.
    if (!parsed.settings || parsed.settings.toneChosen !== true) {
      if (!parsed.settings || !parsed.settings.tone || parsed.settings.tone === '담백') settings.tone = '감성';
    }
    return {
      version: 1,
      moments: Array.isArray(parsed.moments) ? parsed.moments : [],
      entries: parsed.entries && typeof parsed.entries === 'object' ? parsed.entries : {},
      weather: parsed.weather && typeof parsed.weather === 'object' ? parsed.weather : {},
      settings,
    };
  } catch (e) {
    return emptyState();
  }
}

function persist() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
  } catch (e) {
    const err = new Error('storage_full');
    err.code = (e && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22))
      ? 'quota'
      : 'storage';
    throw err;
  }
}

function persistQuietly() {
  try { persist(); } catch (e) { /* 캐시 저장 실패는 조용히 넘어간다 */ }
}

// 상태를 바꾸고 저장한다. 저장에 실패하면(용량 초과 등) 방금 바꾼 내용을 되돌린다.
function commit(fn) {
  try {
    const out = fn(state);
    persist();
    return out;
  } catch (e) {
    state = loadState();
    throw e;
  }
}

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function byShot(a, b) {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  const diff = timeToMinutes(a.time_str) - timeToMinutes(b.time_str);
  if (diff !== 0) return diff;
  return String(a.created_at || '').localeCompare(String(b.created_at || ''));
}

/* ── 사진 컷(moments) ─────────────────────────────────────────── */

export function getMoments(date) {
  return state.moments.filter((m) => m.date === date).sort(byShot);
}

export function getAllMoments() {
  return state.moments.slice().sort(byShot);
}

export function getMomentById(id) {
  return state.moments.find((m) => m.id === id) || null;
}

export function countMoments(date) {
  return state.moments.filter((m) => m.date === date).length;
}

function pushMoment(s, it) {
  const m = {
    id: newId('m'),
    date: it.date,
    time_str: it.time_str || '00:00',
    memo: String(it.memo || '').slice(0, 80),
    place_name: String(it.place_name || '').slice(0, 40),
    lat: typeof it.lat === 'number' && isFinite(it.lat) ? it.lat : null,
    lng: typeof it.lng === 'number' && isFinite(it.lng) ? it.lng : null,
    photo: it.photo,
    source: it.source || 'now',
    sample: !!it.sample,
    created_at: new Date().toISOString(),
  };
  s.moments.push(m);
  return m;
}

// items: [{ date, time_str, memo, place_name, lat, lng, photo, source }]
// 하루 10컷 한도를 넘는 항목은 건너뛰고, 실제로 들어간 컷만 돌려준다.
export function addMoments(items) {
  return commit((s) => {
    const added = [];
    const skipped = [];
    for (const it of items) {
      const used = s.moments.filter((m) => m.date === it.date).length;
      if (used >= MAX_CUTS_PER_DAY) { skipped.push(it); continue; }
      added.push(pushMoment(s, it));
    }
    return { added, skipped };
  });
}

export function updateMoment(id, patch) {
  return commit((s) => {
    const m = s.moments.find((x) => x.id === id);
    if (!m) return null;
    if (patch.date && /^\d{4}-\d{2}-\d{2}$/.test(patch.date)) m.date = patch.date;
    if (patch.time_str) m.time_str = String(patch.time_str).slice(0, 5);
    if (typeof patch.memo === 'string') m.memo = patch.memo.slice(0, 80);
    if (typeof patch.place_name === 'string') m.place_name = patch.place_name.slice(0, 40);
    if (typeof patch.lat === 'number') m.lat = patch.lat;
    if (typeof patch.lng === 'number') m.lng = patch.lng;
    return m;
  });
}

export function deleteMoment(id) {
  return commit((s) => {
    s.moments = s.moments.filter((m) => m.id !== id);
  });
}

/* ── 일기(entries) ────────────────────────────────────────────── */

export function getEntry(date) {
  return state.entries[date] || null;
}

// entry: { title, mood, body, source, draft_version? }  source: 'local-draft' | 'manual' | 'sample' | 'ai-draft'
export function saveEntry(date, entry) {
  return commit((s) => {
    const saved = {
      title: String(entry.title || '').slice(0, 80),
      mood: String(entry.mood || '').slice(0, 20),
      body: String(entry.body || '').slice(0, 4000),
      source: entry.source || 'manual',
      updated_at: new Date().toISOString(),
    };
    if (typeof entry.draft_version === 'number' && isFinite(entry.draft_version)) {
      saved.draft_version = entry.draft_version;
    }
    s.entries[date] = saved;
    return saved;
  });
}

export function deleteEntry(date) {
  return commit((s) => {
    delete s.entries[date];
  });
}

export function getEntryDates() {
  return Object.keys(state.entries);
}

// v7 이전 템플릿이 남긴 localStorage 초안인지.
// - v2 이전 근무일지 문구("사진 세 장을 남겼어요", "12:44, …")와
// - v3~v6 초안(문단 쪼개짐 + "하루가 지나고 나면…" 같은 상투어)은 draft_version 표시가 없거나 < 7 이다.
// 직접 수정한 일기(source: 'manual')와 ai-draft·sample 은 절대 건드리지 않는다.
export function isLegacyLocalDraft(entry) {
  if (!entry || entry.source !== 'local-draft') return false;
  const v = Number(entry.draft_version || 0);
  return !isFinite(v) || v < LOCAL_DRAFT_VERSION;
}

/* ── AI 일기 Worker 호출 (실패하면 null → 화면은 draft.js로 폴백) ── */

// payload: { date, tone, weather, moments, avoid }
// → { title, mood, body, source: 'ai-draft' } 또는 null
export async function requestRemoteDiary({ date, tone, weather, moments, avoid }) {
  if (!isRemoteDiaryEnabled()) return null;
  const list = (Array.isArray(moments) ? moments : [])
    .filter((m) => String((m && m.photo) || '').startsWith('data:image/'));
  const photos = list.map((m) => String(m.photo));
  if (!photos.length) return null;
  const payload = {
    date,
    tone: tone || '감성',
    weather: weather
      ? { label: weather.label || '', tmin: weather.tmin, tmax: weather.tmax, place: weather.place || '' }
      : null,
    moments: list.map((m) => ({
      time_str: m.time_str || '',
      shot_at: m.shot_at || '',
      place_name: m.place_name || '',
      memo: m.memo || '',
    })),
    photos,
    avoid: avoid ? String(avoid).slice(0, 2000) : '',
  };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  try {
    const base = String(WORKER_URL).trim().replace(/\/+$/, '');
    const res = await fetch(`${base}/api/generate-diary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    const title = String((data && data.title) || '').trim().slice(0, 80);
    const mood = String((data && data.mood) || '').trim().slice(0, 20);
    const body = String((data && data.body) || '').trim().slice(0, 4000);
    if (!title || !body) return null;
    return { title, mood, body, source: 'ai-draft' };
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/* ── 설정 ─────────────────────────────────────────────────────── */

export function getSettings() {
  return Object.assign({}, state.settings);
}

export function updateSettings(patch) {
  return commit((s) => {
    Object.assign(s.settings, patch || {});
    return Object.assign({}, s.settings);
  });
}

/* ── 날짜별 요약 · 검색 ───────────────────────────────────────── */

// [{ date, count, hasEntry, cover }] — 날짜 내림차순
export function getDatesSummary() {
  const map = new Map();
  const touch = (date) => {
    if (!map.has(date)) map.set(date, { date, count: 0, hasEntry: false, cover: null });
    return map.get(date);
  };
  for (const m of state.moments.slice().sort(byShot)) {
    const item = touch(m.date);
    item.count += 1;
    if (!item.cover) item.cover = m.photo;
  }
  for (const date of Object.keys(state.entries)) {
    touch(date).hasEntry = true;
  }
  return Array.from(map.values()).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

function excerpt(text, q, radius = 24) {
  const s = String(text || '').replace(/\s+/g, ' ');
  const idx = s.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return s.slice(0, radius * 2);
  const start = Math.max(0, idx - radius);
  const end = Math.min(s.length, idx + q.length + radius);
  return `${start > 0 ? '…' : ''}${s.slice(start, end)}${end < s.length ? '…' : ''}`;
}

// 제목·본문·메모·장소에서 검색
export function searchRecords(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const hit = (s) => String(s || '').toLowerCase().includes(q);
  const results = [];

  for (const [date, e] of Object.entries(state.entries)) {
    if (!e) continue;
    if (hit(e.title)) results.push({ date, kind: 'diary', label: '제목', text: e.title });
    if (hit(e.body)) results.push({ date, kind: 'diary', label: '본문', text: excerpt(e.body, q) });
  }
  for (const m of state.moments) {
    if (hit(m.memo)) {
      results.push({ date: m.date, kind: 'memo', label: '메모', text: m.memo, photo: m.photo, time_str: m.time_str });
    } else if (hit(m.place_name)) {
      results.push({ date: m.date, kind: 'place', label: '장소', text: m.place_name, photo: m.photo, time_str: m.time_str });
    }
  }
  results.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return results;
}

/* ── 날씨 (Open-Meteo, 키 없이 무료) ─────────────────────────── */

const WEATHER_CODES = [
  [[0], '☀️', '맑음'],
  [[1], '🌤️', '대체로 맑음'],
  [[2], '⛅', '구름 조금'],
  [[3], '☁️', '흐림'],
  [[45, 48], '🌫️', '안개'],
  [[51, 53, 55, 56, 57], '🌦️', '이슬비'],
  [[61, 63, 65, 66, 67], '🌧️', '비'],
  [[71, 73, 75, 77], '🌨️', '눈'],
  [[80, 81, 82], '🌦️', '소나기'],
  [[85, 86], '🌨️', '눈 소나기'],
  [[95, 96, 99], '⛈️', '천둥번개'],
];

function weatherInfo(code) {
  for (const [codes, emoji, label] of WEATHER_CODES) {
    if (codes.includes(code)) return { emoji, label };
  }
  return { emoji: '🌥️', label: '구름 많음' };
}

export function getWeather(date) {
  return state.weather[date] || null;
}

export function weatherCoordKey(coords) {
  return `${coords.lat.toFixed(2)},${coords.lng.toFixed(2)}`;
}

// 6시간 넘은 캐시는 다시 불러온다. 실패하면 있는 캐시라도 돌려준다.
export async function loadWeather(date, coords, coordKey) {
  const cached = state.weather[date];
  const labelStale = cached && cached.place === '촬영 위치' && coords.label && coords.label !== '촬영 위치';
  const fresh = cached && cached.coord_key === coordKey && !labelStale &&
    (Date.now() - Date.parse(cached.fetched_at || 0) < 6 * 3600 * 1000);
  if (fresh) return cached;

  const today = todayStr();
  const diffDays = Math.round((Date.parse(`${date}T00:00:00`) - Date.parse(`${today}T00:00:00`)) / 86400000);
  if (diffDays > 15) return cached || null; // 너무 먼 미래는 예보가 없다

  const useArchive = diffDays < -80;
  const base = useArchive
    ? 'https://archive-api.open-meteo.com/v1/archive'
    : 'https://api.open-meteo.com/v1/forecast';
  const params = new URLSearchParams({
    latitude: coords.lat.toFixed(4),
    longitude: coords.lng.toFixed(4),
    start_date: date,
    end_date: date,
    daily: 'weather_code,temperature_2m_max,temperature_2m_min',
    timezone: 'Asia/Seoul',
  });

  try {
    const res = await fetch(`${base}?${params.toString()}`);
    if (!res.ok) throw new Error(`weather_http_${res.status}`);
    const json = await res.json();
    const daily = json.daily || {};
    const code = Array.isArray(daily.weather_code) ? daily.weather_code[0] : null;
    const tmax = Array.isArray(daily.temperature_2m_max) ? daily.temperature_2m_max[0] : null;
    const tmin = Array.isArray(daily.temperature_2m_min) ? daily.temperature_2m_min[0] : null;
    if (code === null || code === undefined) throw new Error('weather_empty');

    const info = weatherInfo(Number(code));
    const tminR = tmin !== null && tmin !== undefined ? Math.round(tmin) : null;
    const tmaxR = tmax !== null && tmax !== undefined ? Math.round(tmax) : null;
    const place = coords.label || '촬영 위치';
    const tempBit = tminR !== null && tmaxR !== null ? `최저 ${tminR}° / 최고 ${tmaxR}°` : '';
    const summary_line = [info.label, tempBit, place].filter(Boolean).join(' · ');

    const data = {
      emoji: info.emoji,
      label: info.label,
      tmin: tminR,
      tmax: tmaxR,
      place,
      summary_line,
      coord_key: coordKey,
      fetched_at: new Date().toISOString(),
    };
    state.weather[date] = data;
    persistQuietly();
    return data;
  } catch (e) {
    return cached || null;
  }
}

/* ── 위치 이름 찾기 (BigDataCloud 무료 역지오코딩, 실패해도 조용히 넘어감) ── */

const geoCache = new Map();

export async function reverseGeocode(lat, lng) {
  const key = `${Number(lat).toFixed(3)},${Number(lng).toFixed(3)}`;
  if (geoCache.has(key)) return geoCache.get(key);
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lng}&localityLanguage=ko`;
    const res = await fetch(url, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`geo_http_${res.status}`);
    const j = await res.json();
    const name = String(j.locality || j.city || j.principalSubdivision || '').trim();
    geoCache.set(key, name);
    return name;
  } catch (e) {
    return '';
  }
}

/* ── 샘플 하루 · 전체 지우기 ──────────────────────────────────── */

const SAMPLE_CUTS = [
  { time_str: '09:20', memo: '라테 한 잔', place_name: '성수동 카페', lat: 37.5445, lng: 127.0557, photo: './samples/sample-1.jpg' },
  { time_str: '13:05', memo: '한강 산책', place_name: '한강공원', lat: 37.5284, lng: 126.9983, photo: './samples/sample-2.jpg' },
  { time_str: '18:40', memo: '저녁 파스타', place_name: '집', lat: 37.6432, lng: 126.6285, photo: './samples/sample-3.jpg' },
];

const SAMPLE_ENTRY = {
  title: '라테 한 잔, 한강 산책, 그리고 저녁 파스타',
  mood: '기록한 하루',
  body: '오늘은 세 장의 사진을 남겼어요.\n09:20, 성수동 카페에서 라테 한 잔. 13:05, 한강공원에서 한강 산책. 18:40, 집에서 저녁 파스타.\n이렇게 적어 둔 메모를 바탕으로 일기 초안이 만들어져요. 직접 고치거나 다시 쓸 수도 있어요.',
  source: 'sample',
};

// 이틀 전~8일 전 중 기록이 비어 있는 날을 골라 샘플 하루를 넣는다. 이미 있으면 넣지 않는다.
export function seedSampleDay() {
  const today = todayStr();
  let target = null;
  for (let back = 1; back <= 8; back++) {
    const d = shiftDate(today, -back);
    if (!state.entries[d] && countMoments(d) === 0) { target = d; break; }
  }
  if (!target) return { seeded: false, date: null };

  return commit((s) => {
    for (const cut of SAMPLE_CUTS) {
      pushMoment(s, { date: target, ...cut, source: 'sample', sample: true });
    }
    s.entries[target] = {
      ...SAMPLE_ENTRY,
      updated_at: new Date().toISOString(),
    };
    return { seeded: true, date: target };
  });
}

// 모든 기록 지우기 (설정에 저장한 말투·안내 상태는 남긴다)
export function resetAll() {
  const keepSettings = Object.assign({}, state.settings);
  state = emptyState();
  state.settings = keepSettings;
  persist();
}

/* ── 통계 ─────────────────────────────────────────────────────── */

export function getStats() {
  return {
    momentCount: state.moments.length,
    entryCount: Object.keys(state.entries).length,
    dayCount: new Set(state.moments.map((m) => m.date)).size,
  };
}

/* ───────────────────────────────────────────────────────────────
   서버 연결 시 바꿀 자리 (지금은 비어 있음)

   Cloudflare Worker (예: https://api.<도메인>) + D1 + R2 가 준비되면
   위 함수들의 속을 아래 호출로 바꿉니다. 화면(app.js)은 그대로 둡니다.

   - 로그인:   GET  /auth/kakao, GET /auth/google  → 세션 쿠키
   - 사진 컷:  GET  /api/moments?date=YYYY-MM-DD
               POST /api/moments   (사진은 R2 업로드 → r2_key 저장)
               PATCH/DELETE /api/moments/:id
   - 일기:     GET/PUT/DELETE /api/entries/:date
   - 날씨:     GET  /api/weather?date=..&lat=..&lng=..
   - 일기 초안: POST /api/generate-diary { date, tone, weather, moments, photos[] }
               → Worker 에서 Claude Haiku 5.5(Anthropic Messages API)에 사진(압축본)+시간·장소·날씨·메모 전달,
                 { title, mood, body } JSON 으로 받아 entries 에 저장.
               → ANTHROPIC_API_KEY 는 Worker 비밀값으로만 두고 브라우저에 넣지 않음.
                 (Claude.ai 구독과 별도인 API 종량제 — 프롬프트 100k 이하 입력 $0.10/출력 $0.50 per 1M)
                 지금은 이 파일의 WORKER_URL(기본 비어 있음)을 채우면 켜지고,
                 비어 있거나 실패하면 draft.js 로컬 초안으로 자동 폴백한다.
   - 사진 저장: R2 버킷(예: film-diary-photos), 공개 대신 서명 URL 사용
   - 지도:     카카오맵/네이버 지도 JS SDK 키는 Worker 프록시 또는 도메인 제한 키로
   - 회원탈퇴: DELETE /api/me → D1 레코드 + R2 이미지 영구 삭제
   ─────────────────────────────────────────────────────────────── */
