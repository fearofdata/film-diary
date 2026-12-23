/*
  오늘의 필름 일기 · 일기 초안 만들기 (draft.js)

  지금은 서버의 사진 판독 AI(Gemini Vision)가 아직 연결되지 않아,
  올린 사진의 '시간 · 장소 · 날씨 · 메모'만으로 초안을 만듭니다.
  사진 속 내용을 지어내지 않고, 적어 둔 사실만으로 문장을 이어 붙입니다.
  서버가 연결되면 이 파일 대신 /api/diary/generate 를 부르면 됩니다.
*/

const DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];
const KO_NUM = ['', '한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉', '열'];

function koCount(n) {
  return KO_NUM[n] || String(n);
}

function dateParts(date) {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return { y, m, d, weekday: DAY_NAMES[dt.getDay()] };
}

function cleanMemo(memo) {
  return String(memo || '').replace(/\s+/g, ' ').trim();
}

function shortMemo(memo, max = 16) {
  const s = cleanMemo(memo);
  return s.length > max ? s.slice(0, max) : s;
}

function buildTitle(moments, date) {
  const { m, d } = dateParts(date);
  const memos = moments.map((x) => cleanMemo(x.memo)).filter(Boolean);
  if (memos.length >= 3) return `${shortMemo(memos[0])}, ${shortMemo(memos[1])}, 그리고 ${shortMemo(memos[2])}`;
  if (memos.length === 2) return `${shortMemo(memos[0])}, 그리고 ${shortMemo(memos[1])}`;
  if (memos.length === 1) return shortMemo(memos[0], 28);
  const places = moments.map((x) => String(x.place_name || '').trim()).filter(Boolean);
  if (places.length) return `${places[0]}에서 남긴 ${koCount(moments.length)} 컷`;
  return `${m}월 ${d}일의 ${koCount(moments.length)} 컷`;
}

function buildMood(weather) {
  const label = weather && weather.label ? String(weather.label) : '';
  if (!label) return '기록한 하루';
  if (label.includes('천둥')) return '천둥 치는 하루';
  if (label.includes('눈')) return '눈 오는 하루';
  if (label.includes('비') || label.includes('소나기') || label.includes('이슬비')) return '비 오는 하루';
  if (label.includes('안개')) return '안개 낀 하루';
  if (label.includes('맑')) return '맑은 하루';
  if (label.includes('흐림') || label.includes('구름')) return '흐린 하루';
  return '기록한 하루';
}

function weatherSentence(weather, tone) {
  if (!weather) return '';
  const label = weather.label || '';
  const hasTemp = typeof weather.tmin === 'number' && typeof weather.tmax === 'number';
  if (!label && !hasTemp) return '';
  const temp = hasTemp ? `최저 ${weather.tmin}° / 최고 ${weather.tmax}°` : '';
  const core = [label, temp].filter(Boolean).join(', ');
  if (tone === '감성') return `그날 날씨는 ${core}였어요.`;
  return `날씨는 ${core}였어요.`;
}

function momentClause(m, tone) {
  const memo = cleanMemo(m.memo);
  const place = String(m.place_name || '').trim();
  const time = m.time_str || '';
  if (tone === '유쾌') {
    return memo ? `${time}, ${place ? place + '에서 ' : ''}${memo}!` : `${time}, ${place ? place + ' ' : ''}사진 한 컷!`;
  }
  return memo ? `${time}, ${place ? place + '에서 ' : ''}${memo}.` : `${time}에는 ${place ? place + '에서 ' : ''}사진 한 컷.`;
}

const OPENINGS = {
  담백: [
    ({ headline, ko }) => `${headline}. 사진 ${ko} 장을 남겼어요.`,
    ({ headline, ko }) => `${headline}. 오늘은 사진 ${ko} 장을 정리해 봤어요.`,
  ],
  유쾌: [
    ({ headline, ko }) => `${headline}! 오늘은 사진 ${ko} 장을 채웠어요.`,
    ({ headline, ko }) => `${headline}! 필름 ${ko} 컷, 한 장도 안 빠졌어요.`,
  ],
  감성: [
    ({ headline, ko }) => `${headline}. 오늘은 사진 ${ko} 장을 남겼어요.`,
    ({ headline, ko }) => `${headline}. 사진 ${ko} 장을 천천히 펼쳐 봐요.`,
  ],
};

const CLOSINGS = {
  담백: [
    ({ ko }) => `적어 둔 시간과 메모가 있으니, 오늘은 이걸로 기억하기로 해요.`,
    ({ ko }) => `사진 ${ko} 장이 오늘을 짧게 정리해 줬어요.`,
    ({ ko }) => `오늘의 기록은 여기까지. 내일의 필름도 천천히 채워 봐요.`,
  ],
  유쾌: [
    ({ ko }) => `사진 ${ko} 장, 오늘 하루 꽤 알차게 담았네요.`,
    ({ ko }) => `이 컷들, 나중에 다시 봐도 웃음 나올 것 같아요.`,
    ({ ko }) => `오늘의 필름, 현상해 보면 의외로 잘 나왔을지도요.`,
  ],
  감성: [
    ({ ko }) => `하루가 지나도 오늘의 장면은 이 종이 위에 그대로 남아 있을 거예요.`,
    ({ ko }) => `사진 ${ko} 장에 오늘 하루가 가지런히 담겼어요.`,
    ({ ko }) => `나중에 이 페이지를 다시 열면, 오늘의 시간이 그대로 떠오를 거예요.`,
  ],
};

const NO_MEMO_HINT = '아직 메모를 붙이지 않은 컷이에요. 사진 칸에 한 줄씩 적어 두면 일기가 더 구체로워져요.';

let closeIdxLast = -1;

function pick(list, avoidIndex) {
  if (list.length <= 1) return 0;
  for (let i = 0; i < 5; i++) {
    const idx = Math.floor(Math.random() * list.length);
    if (idx !== avoidIndex) return idx;
  }
  return (avoidIndex + 1) % list.length;
}

/*
  buildLocalDraft({ date, moments, weather, tone, avoid })
    avoid: 지금 보여 주고 있는 본문(다시 쓰기 때 같은 문장이 나오지 않도록)
    → { title, mood, body }
*/
export function buildLocalDraft({ date, moments, weather, tone, avoid }) {
  closeIdxLast = -1;
  const useTone = OPENINGS[tone] ? tone : '담백';
  const list = Array.isArray(moments) ? moments.slice() : [];
  const { m, d, weekday } = dateParts(date);
  const n = list.length;
  const ko = koCount(n);
  const headline = `${m}월 ${d}일 ${weekday}요일`;

  const hasMemo = list.some((x) => cleanMemo(x.memo)) || list.some((x) => String(x.place_name || '').trim());

  let body = '';
  for (let attempt = 0; attempt < 6; attempt++) {
    const openIdx = pick(OPENINGS[useTone].length ? OPENINGS[useTone] : OPENINGS['담백']);
    const closeIdx = pick(CLOSINGS[useTone], attempt > 0 ? closeIdxLast : -1);
    closeIdxLast = closeIdx;
    const open = OPENINGS[useTone][openIdx]({ headline, ko });
    const clauses = list.map((x) => momentClause(x, useTone)).join(' ');
    const weatherLine = weatherSentence(weather, useTone);
    const close = CLOSINGS[useTone][closeIdx]({ ko });
    const lines = [open, clauses, !hasMemo ? NO_MEMO_HINT : '', weatherLine, close].filter(Boolean);
    body = lines.join('\n');
    if (!avoid || body !== avoid) break;
  }

  return {
    title: buildTitle(list, date),
    mood: buildMood(weather),
    body,
  };
}


