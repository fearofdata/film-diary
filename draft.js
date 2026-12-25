/*
  오늘의 필름 일기 · 감성 일기 초안 만들기 (draft.js)

  서버의 사진 판독 AI(Gemini Vision)가 아직 연결되지 않아,
  올린 사진의 '시간 · 장소 · 날씨 · 메모'만으로 손글씨 일기 초안을 만듭니다.

  문장 규칙
  - 하루는 오늘 날씨(최저·최고 기온, 하늘 상태, 장소, 요일, 시간대)로 연다.
  - 사진 컷은 시각(shoot_at 또는 time_str) 오름차순으로 이어 쓴다.
  - 근무일지처럼 '12:16, 장소에서 메모.' 로 나열하지 않고,
    시간대와 자연스러운 말(~했다)로 감성 일기체를 만든다.
  - 사진에 메모가 있으면 그 메모를 중심으로 문장을 완성하고,
    메모가 없으면 시간과 장소만으로 조용한 한 장면을 남긴다.
  - 사진 속에 없는 사물·사건은 지어내지 않는다.

  buildLocalDraft({ date, moments, weather, tone, avoid }) → { title, mood, body }
*/

const DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];
const KO_NUM = ['', '한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉', '열'];

function koCount(n) {
  return KO_NUM[n] || String(n);
}

function dateParts(date) {
  const [y, m, d] = String(date || '').split('-').map(Number);
  const dt = new Date(y || 1970, (m || 1) - 1, d || 1);
  return { y: y || 1970, m: m || 1, d: d || 1, weekday: DAY_NAMES[dt.getDay()] };
}

function seasonOf(month) {
  if (month === 12 || month <= 2) return '겨울';
  if (month <= 5) return '봄';
  if (month <= 8) return '여름';
  return '가을';
}

function seasonAdjective(season) {
  return { 겨울: '한겨울', 봄: '봄날', 여름: '한여름', 가을: '가을날' }[season] || season;
}

/* ── 시각 ─────────────────────────────────────────────────── */

function timeMinutesOf(m) {
  // shot_at 우선: ISO 문자열 안에 적힌 시각을 그대로 읽는다(시간대 변환 없이).
  const shot = String((m && m.shot_at) || '');
  const sm = shot.match(/T(\d{1,2}):(\d{2})/) || shot.match(/^\d{4}-\d{2}-\d{2}[ T](\d{1,2}):(\d{2})/);
  if (sm) return Number(sm[1]) * 60 + Number(sm[2]);
  const ts = String((m && m.time_str) || '');
  const tm = ts.match(/^(\d{1,2}):(\d{2})/);
  if (tm) return Number(tm[1]) * 60 + Number(tm[2]);
  if (shot) {
    const dt = new Date(shot);
    if (!isNaN(dt.getTime())) return dt.getHours() * 60 + dt.getMinutes();
  }
  return null;
}

function sortMoments(list) {
  return list
    .map((m, i) => ({ m, i, t: timeMinutesOf(m) }))
    .sort((a, b) => {
      const at = a.t === null ? 24 * 60 + 1 : a.t;
      const bt = b.t === null ? 24 * 60 + 1 : b.t;
      if (at !== bt) return at - bt;
      return a.i - b.i;
    })
    .map((x) => x.m);
}

function bucketOf(min) {
  if (min === null || min === undefined) return null;
  if (min < 300) return { id: '새벽', phrase: '새벽', lead: '새벽에는', opening: '새벽', morning: true };
  if (min < 480) return { id: '이른 아침', phrase: '이른 아침', lead: '이른 아침에는', opening: '아침', morning: true };
  if (min < 660) return { id: '오전', phrase: '오전', lead: '오전에는', opening: '오전', morning: true };
  if (min < 810) return { id: '점심 무렵', phrase: '점심 무렵', lead: '점심 무렵에는', opening: '낮' };
  if (min < 1020) return { id: '오후', phrase: '오후', lead: '오후에는', opening: '오후' };
  if (min < 1110) return { id: '해 질 녘', phrase: '해 질 녘', lead: '해 질 녘에는', opening: '저녁 무렵' };
  if (min < 1260) return { id: '저녁', phrase: '저녁', lead: '저녁에는', opening: '저녁' };
  return { id: '밤', phrase: '밤', lead: '밤에는', opening: '밤' };
}

const NO_BUCKET = { id: '', phrase: '그 순간', lead: '그 순간', opening: '하루', morning: false };

function exactTimeKo(min) {
  if (min === null || min === undefined) return '';
  const h = Math.floor(min / 60);
  const mm = min % 60;
  let pfx = '';
  if (h < 5) pfx = '새벽 ';
  else if (h < 8) pfx = '아침 ';
  else if (h < 12) pfx = '오전 ';
  else if (h < 18) pfx = h === 12 ? '' : '오후 ';
  else if (h < 21) pfx = '저녁 ';
  else pfx = '밤 ';
  const h12 = h > 12 ? h - 12 : h;
  return `${pfx}${h12}시${mm ? ` ${mm}분` : ''}쯤`;
}

// 정각·30분 단위가 아닌 시각은 가끔 문장에 자연스럽게 곁들인다 (12시 16분쯤 ...)
function canUseExact(min) {
  return min !== null && min !== undefined && min % 30 !== 0;
}

/* ── 메모 다듬기 ──────────────────────────────────────────── */

function cleanMemo(memo) {
  return String(memo || '').replace(/\s+/g, ' ').trim();
}

// 메모 끝의 웃음·물결 부호만 조용히 걷어낸다. (ㅋㅋ, ㅎㅎ, ^^, ~~, !, ...)
function stripPlayfulTail(s) {
  return String(s || '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s.!?~…^ㅋㅎㅠㅜ]+$/g, '')
    .trim();
}

function hasLaugh(raw) {
  return /[ㅋㅎㅠㅜ]|[\^~]/.test(String(raw || ''));
}

function placeOf(m) {
  const p = String((m && m.place_name) || '').replace(/\s+/g, ' ').trim();
  return p && p !== '촬영 위치' ? p : '';
}

function placeOverlapsMemo(place, memoRaw) {
  if (!place) return false;
  if (memoRaw.includes(place)) return true;
  const pTokens = place.split(/\s+/).filter((t) => t.length >= 2);
  const mTokens = memoRaw.split(/\s+/).filter((t) => t.length >= 2);
  return pTokens.some((pt) => mTokens.some((mt) => mt.includes(pt) || pt.includes(mt)));
}

/* ── 조사 도우미 ──────────────────────────────────────────── */

const PARTICLE_END = /(을|를|이|가|은|는|도|에|에서|로|으로|에게|에게서|한테|와|과|의|만|까지|부터|처럼|보다|쯤|께)$/;

function lastCode(word) {
  const w = String(word || '').trim();
  if (!w) return NaN;
  return w.charCodeAt(w.length - 1);
}

function hasBatchim(word) {
  const code = lastCode(word);
  if (code < 0xac00 || code > 0xd7a3) return false;
  return (code - 0xac00) % 28 !== 0;
}

function withObjParticle(word) {
  const w = String(word || '').trim();
  if (!w || PARTICLE_END.test(w)) return w;
  const code = lastCode(w);
  if (code < 0xac00 || code > 0xd7a3) return w;
  return w + (hasBatchim(w) ? '을' : '를');
}

function withPlaceParticle(word) {
  const w = String(word || '').trim();
  if (!w || PARTICLE_END.test(w)) return w;
  const code = lastCode(w);
  if (code < 0xac00 || code > 0xd7a3) return w;
  return w + '에';
}

// '으로/로' 조사 (라테 한 잔으로 하루를 열었다 / 커피로 하루를 열었다)
function withRoParticle(word) {
  const w = String(word || '').trim();
  if (!w || PARTICLE_END.test(w)) return w;
  const code = lastCode(w);
  if (code < 0xac00 || code > 0xd7a3) return w;
  const batchim = (code - 0xac00) % 28;
  return w + (batchim === 0 || batchim === 8 ? '로' : '으로');
}

/* ── 메모 해석: 줄임말·명사구를 일기 문장(~했다)으로 ───────── */

const NEG_RE = /(안\s|못\s|없|망했|망함|실패|포기|별로|아쉽|최악|노잼|귀찮|힘들|지침|피곤|ㅠ|ㅜ)/;
const NOUN_UM = new Set(['걸음', '마음', '이름', '느낌', '모음', '처음', '주문', '질문', '거품', '구름', '얼음', '나름', '요즘', '여름', '웃음', '고민']);
const NOUN_DA = new Set(['바다', '사이다', '소다', '가다']);
const ADVERBS = new Set(['잘', '많이', '조금', '일찍', '늦게', '열심히', '드디어', '겨우', '그냥', '다시', '몸', '집', '밖', '혼자', '같이', '함께', '푹', '푸욱', '꽉', '천천히', '빠르게', '맛있게', '맛나게', '신나게', '재밌게', '재미있게', '간단히', '대충', '후딱', '슥', '미리', '벌써', '너무', '아주', '좀', '살짝', '살짝씩']);

const VERB_TOKENS = {
  '줌': { past: '줬다', frame: 'give' },
  '줬음': { past: '줬다', frame: 'give' },
  '받음': { past: '받았다', frame: 'obj' },
  '받았음': { past: '받았다', frame: 'obj' },
  '감': { past: '갔다', frame: 'go' },
  '갔음': { past: '갔다', frame: 'go' },
  '옴': { past: '왔다', frame: 'go' },
  '왔음': { past: '왔다', frame: 'go' },
  '봄': { past: '봤다', frame: 'obj' },
  '봤음': { past: '봤다', frame: 'obj' },
  '삼': { past: '샀다', frame: 'obj' },
  '샀음': { past: '샀다', frame: 'obj' },
  '함': { past: '했다', frame: 'obj' },
  '했음': { past: '했다', frame: 'obj' },
  '먹음': { past: '먹었다', frame: 'obj' },
  '먹었음': { past: '먹었다', frame: 'obj' },
  '마심': { past: '마셨다', frame: 'obj' },
  '마셨음': { past: '마셨다', frame: 'obj' },
  '잤음': { past: '잤다', frame: 'obj' },
  '일어남': { past: '일어났다', frame: 'none' },
  '만남': { past: '만났다', frame: 'obj' },
  '나감': { past: '나갔다', frame: 'go' },
  '들어옴': { past: '들어왔다', frame: 'go' },
  '다녀옴': { past: '다녀왔다', frame: 'go' },
  '완료': { past: '끝마쳤다', frame: 'obj' },
  '담음': { past: '담았다', frame: 'obj' },
  '찍음': { past: '찍었다', frame: 'obj' },
  '올림': { past: '올렸다', frame: 'obj' },
  '내림': { past: '내렸다', frame: 'obj' },
  '쳐묵': { past: '맛있게 한 끼를 해치웠다', frame: 'ate' },
  '처묵': { past: '맛있게 한 끼를 해치웠다', frame: 'ate' },
  '쳐먹': { past: '맛있게 한 끼를 해치웠다', frame: 'ate' },
  '처먹': { past: '맛있게 한 끼를 해치웠다', frame: 'ate' },
  '냠냠': { past: '맛있게 한 끼를 해치웠다', frame: 'ate' },
};

const ONO_RE = /^(쉭쉭|쉭|슥삭|후루룩|후룩|냠냠|냐미|와구와구|흡입|흡흡)$/;

function convertVerbToken(last) {
  if (!last) return null;
  if (VERB_TOKENS[last]) return VERB_TOKENS[last];
  if (/했음$/.test(last) && last.length > 2) return { past: last.replace(/했음$/, '했다'), frame: 'token' };
  if (/(었|았|였)음$/.test(last)) return { past: last.replace(/음$/, '다'), frame: 'obj' };
  if (/함$/.test(last) && last.length > 1 && last !== '함') return { past: last.replace(/함$/, '했다'), frame: 'token' };
  if (/줌$/.test(last) && last.length > 1) return { past: last.replace(/줌$/, '줬다'), frame: 'token' };
  if (/음$/.test(last) && last.length >= 2 && !NOUN_UM.has(last)) return { past: last.replace(/음$/, '었다'), frame: 'obj' };
  return null;
}

function convertSpokenSentence(text) {
  const t = String(text || '').trim();
  if (/(었|았|였)어요$/.test(t)) return t.slice(0, -2) + '다';
  if (/해요$/.test(t) && t.length > 2) return t.slice(0, -2) + '했다';
  if (/아요$/.test(t) && t.length > 2) return t.slice(0, -2) + '았다';
  if (/어요$/.test(t) && t.length > 2) return t.slice(0, -2) + '다';
  if (/다$/.test(t)) {
    if (NOUN_DA.has(t)) return null;
    if (/\s/.test(t) || /(했다|었다|았다|였다|갔다|왔다|봤다|줬다|받았다|먹었다|마셨다|샀다|만났다|좋다|같다|이다)$/.test(t)) return t;
  }
  return null;
}

function buildGiveCore(prefix) {
  if (!prefix.length) return '선물을 받았다';
  const first = prefix[0];
  if (/^(내가|나는|내|나)$/.test(first)) {
    const rest = prefix.slice(1);
    if (!rest.length) return '선물을 건넸다';
    const last = rest[rest.length - 1];
    const head = rest.slice(0, -1);
    return [...head, withObjParticle(last), '건넸다'].join(' ');
  }
  if (prefix.length >= 2 && /^(?:[가-힣]+[이가])$/.test(first) && !PARTICLE_END.test(first.slice(0, -1))) {
    const who = first.slice(0, -1);
    const rest = prefix.slice(1);
    const last = rest[rest.length - 1];
    const head = rest.slice(0, -1);
    return [...head, `${who}에게서`, withObjParticle(last), '받았다'].join(' ');
  }
  if (prefix.length >= 2) {
    const last = prefix[prefix.length - 1];
    const head = prefix.slice(0, -1);
    return [...head, withObjParticle(last), '받았다'].join(' ');
  }
  return `${withObjParticle(prefix[0])} 받았다`;
}

function buildAteCore(prefix) {
  const onos = prefix.filter((t) => ONO_RE.test(t));
  const nouns = prefix.filter((t) => !ONO_RE.test(t));
  if (!nouns.length) return `${onos.length ? onos[0] + ' ' : ''}맛있게 한 끼를 해치웠다`;
  const last = nouns[nouns.length - 1];
  const head = nouns.slice(0, -1);
  const phrase = [...head, withObjParticle(last)].join(' ');
  return onos.length ? `${phrase} ${onos[0]} 맛있게 먹었다` : `${phrase} 맛있게 먹었다`;
}

/* ── 메모 분류(감정선 고르기) ─────────────────────────────── */

const DRINK_RE = /(커피|라테|라떼|아메리카노|카푸치노|모카|주스|음료|녹차|홍차|밀크티|차 한 잔|한 잔|와인|맥주|소주|하이볼|위스키|사이다|콜라|스무디|에이드)/;
// '밥'은 낱말 끝(밥·김밥·덮밥)이나 띄어 쓴 밥일 때만 음식으로 본다. ('밥소이' 같은 이름을 음식으로 오해하지 않게)
const FOOD_RE = /(먹|쳐묵|처묵|냠냠|점심|저녁|아침|브런치|파스타|짜파게티|라면|국밥|김밥|초밥|스시|치킨|피자|버거|샐러드|빵|케이크|디저트|과일|고기|삼겹|떡볶이|분식|국수|우동|간식|요거트|계란|토스트|한 끼|(?:^|\s)밥(?![가-힣])|[가-힣]밥(?![가-힣]))/;

// 메모가 "점심 왔다. 우동과 동파육덮밥" 처럼 여러 문장이면 알찬 문장 하나를 고른다.
function mainSentenceOf(text) {
  const rawText = String(text || '').trim();
  const pieces = rawText.split(/[.!?~…]+/).map((s) => s.trim()).filter(Boolean);
  if (pieces.length <= 1) return rawText;
  return pieces.reduce((best, cur) => (cur.length > best.length ? cur : best), pieces[0]);
}

function detectTag(text) {
  const t = String(text || '');
  if (/(선물|기념일|서프라이즈|깜짝|꽃다발|꽃 한|감사|고마)/.test(t)) return 'gift';
  if (/(운동|헬스|어깨|하체|상체|가슴\s?운동|등 운동|러닝|런닝|요가|필라테스|수영|클라이밍|스트레칭|분할|웨이트|땀)/.test(t)) return 'exercise';
  if (/(산책|걷기|걸음|투어|나들이|구경|드라이브)/.test(t)) return 'walk';
  if (DRINK_RE.test(t)) return 'drink';
  if (FOOD_RE.test(t)) return 'food';
  if (/(낮잠|잠|휴식|쉼|멍|휴일|재택|소파)/.test(t)) return 'rest';
  if (/(회의|미팅|업무|공부|작업|발표|보고|프로젝트|기획|문서|이메일|메일|전화)/.test(t)) return 'work';
  if (/(사진|컷|필름|기록|셀카)/.test(t)) return 'photo';
  return 'generic';
}

function parseMemo(raw, text, bucket) {
  const tagRaw = detectTag(text);
  const neg = NEG_RE.test(String(raw || ''));
  text = mainSentenceOf(text) || text;
  const tokens = text.split(/\s+/).filter(Boolean);
  const last = tokens[tokens.length - 1];

  // 1) 이미 ~다 / ~요 로 끝난 문장은 그대로 일기체에 맞춰 쓴다
  const spoken = convertSpokenSentence(text);
  if (spoken) {
    return { primaries: [spoken], openingCore: null, tag: tagRaw, neg };
  }

  // 2) '~함 / ~음 / ~줌' 같은 메모식 줄임말
  const conv = convertVerbToken(last);
  if (conv) {
    const prefix = tokens.slice(0, -1);
    let core = '';
    if (conv.frame === 'give') core = buildGiveCore(prefix);
    else if (conv.frame === 'ate') core = buildAteCore(prefix);
    else if (conv.frame === 'token') core = [...prefix, conv.past].join(' ');
    else if (!prefix.length) core = conv.past;
    else {
      const head = prefix.slice(0, -1);
      const tail = prefix[prefix.length - 1];
      const adv = ADVERBS.has(tail) || /(하게|히|게|서|로|으로|에|부터|까지|만|도|와|과|랑|하고)$/.test(tail);
      let tail2 = tail;
      if (!adv) tail2 = conv.frame === 'go' ? withPlaceParticle(tail) : withObjParticle(tail);
      core = [...head, tail2, conv.past].join(' ');
    }
    if (core && core.length > 1) {
      return { primaries: [core], openingCore: null, tag: tagRaw, neg };
    }
    if (conv.frame === 'ate') return { primaries: ['맛있게 한 끼를 해치웠다'], openingCore: null, tag: tagRaw, neg };
  }

  // 3) 명사구 메모 ("아침 커피", "어깨 운동 70분", "한강 산책" ...)
  let phrase = text;
  const TIME_ALIAS = { '새벽': '새벽', '아침': '이른 아침', '오전': '오전', '점심': '점심 무렵', '점심시간': '점심 무렵', '오후': '오후', '해질녘': '해 질 녘', '저녁': '저녁', '밤': '밤' };
  if (tokens.length > 1 && bucket && TIME_ALIAS[tokens[0]] === bucket.id) {
    phrase = tokens.slice(1).join(' ');
  }
  const tag = detectTag(phrase) || tagRaw;

  if (/중$/.test(phrase)) {
    return { primaries: [`${phrase}이었다`], openingCore: null, tag, neg };
  }
  if (/완료$/.test(phrase)) {
    const stem = phrase.replace(/\s*완료$/, '').trim();
    if (stem) return { primaries: [`${withObjParticle(stem)} 끝마쳤다`], openingCore: null, tag, neg };
  }

  const objP = withObjParticle(phrase);
  const objRo = withRoParticle(phrase);
  const CATS = {
    drink: { primaries: [`${objP} 마셨다`, `${objP} 여유롭게 마셨다`], opening: `${objRo} 하루를 열었다` },
    food: { primaries: [`${objP} 먹었다`, `${objP} 맛있게 먹었다`], opening: `${objRo} 하루를 열었다` },
    walk: { primaries: [`${objP} 하며 느긋한 시간을 보냈다`, `${objP} 하며 한 박자 쉬어 갔다`], opening: null },
    exercise: { primaries: [`${objP} 해냈다`, `${objP} 끝까지 채웠다`, `${objP} 마무리했다`], opening: null },
    rest: { primaries: [`${objP} 여유롭게 즐겼다`, `${objP} 느긋하게 보냈다`], opening: null },
    work: { primaries: [`${objP} 마쳤다`, `${objP} 차분히 해냈다`], opening: null },
    gift: { primaries: [`${objP} 챙겼다`, `${objP} 준비했다`], opening: null },
    photo: { primaries: [`${objP} 남겼다`, `${objP} 오늘의 한 장면으로 담아 두었다`], opening: null },
    generic: { primaries: [`${objP} 남겼다`, `${objP} 오늘의 한 장면으로 남겨 두었다`], opening: null },
  };
  const cat = CATS[tag] || CATS.generic;
  let primaries = cat.primaries;
  if (tag === 'gift' && /준비/.test(phrase)) primaries = primaries.filter((s) => !/준비했다/.test(s));
  if (/완주$/.test(phrase)) {
    const stem = phrase.replace(/\s*완주$/, '').trim();
    if (stem) primaries = [`${withObjParticle(stem)} 끝까지 해냈다`, ...primaries.filter((s) => !/해냈다/.test(s))];
  }
  return { primaries, openingCore: cat.opening, tag, neg };
}

/* ── 날씨 문장 ────────────────────────────────────────────── */

function koTempDegree(n) {
  const v = Math.round(Number(n));
  if (!isFinite(v)) return '';
  return v < 0 ? `영하 ${Math.abs(v)}도` : `${v}도`;
}

function weatherTempRange(weather) {
  if (!weather) return '';
  const hasMin = typeof weather.tmin === 'number' && isFinite(weather.tmin);
  const hasMax = typeof weather.tmax === 'number' && isFinite(weather.tmax);
  if (hasMin && hasMax) return `최저 ${koTempDegree(weather.tmin)}에서 낮 최고 ${koTempDegree(weather.tmax)}`;
  if (hasMax) return `낮 최고 ${koTempDegree(weather.tmax)}`;
  if (hasMin) return `최저 ${koTempDegree(weather.tmin)}`;
  return '';
}

function conditionAdjective(label) {
  const l = String(label || '');
  if (!l) return '';
  if (l.includes('천둥')) return '천둥번개 치는';
  if (l.includes('눈 소나기')) return '눈 소나기 내리는';
  if (l.includes('눈')) return '눈 내리는';
  if (l.includes('소나기')) return '소나기 내리는';
  if (l.includes('이슬비')) return '이슬비 뿌리는';
  if (l.includes('비')) return '비 내리는';
  if (l.includes('안개')) return '안개 낀';
  if (l.includes('대체로 흐림')) return '대체로 흐린';
  if (l.includes('흐림')) return '흐린';
  if (l.includes('구름 많음')) return '구름 많은';
  if (l.includes('구름 조금')) return '구름 조금 낀';
  if (l.includes('대체로 맑음')) return '대체로 맑은';
  if (l.includes('맑음')) return '맑은';
  return l;
}

function weatherGroup(label) {
  const l = String(label || '');
  if (l.includes('천둥')) return 'thunder';
  if (l.includes('눈')) return 'snow';
  if (l.includes('비') || l.includes('소나기') || l.includes('이슬비')) return 'rain';
  if (l.includes('안개')) return 'fog';
  if (l.includes('맑') || l.includes('구름 조금')) return 'clear';
  if (l.includes('흐림') || l.includes('구름')) return 'cloudy';
  return 'any';
}

const MOOD_POOL = {
  감성: {
    clear: [
      '{season} 햇살이 유난히 또렷하게 내려앉아 있었다.',
      '하늘은 맑게 트여 있었고, 공기가 한결 가볍게 느껴졌다.',
      '{season} 햇살이 하루를 천천히 데워 주는 듯했다.',
    ],
    cloudy: [
      '{season} 구름이 하늘에 잔잔하게 내려앉아 있었다.',
      '하늘은 차분하게 흐려 있었고, 공기도 한결 조용하게 가라앉아 있었다.',
      '흐린 하늘 아래로 {season}의 공기가 담담하게 깔려 있었다.',
    ],
    rain: [
      '{season}비가 가늘게 내려앉아 거리의 공기가 한결 촉촉했다.',
      '비 내리는 하늘 아래로 하루의 공기가 차분하게 가라앉아 있었다.',
    ],
    snow: [
      '눈 내리는 하늘 아래 세상이 한결 조용해 보였다.',
      '{season} 눈이 소리 없이 내려앉아 하루 전체가 포근하게 느껴졌다.',
    ],
    fog: [
      '안개가 낀 바깥은 뿌옇게 가라앉아 있었다.',
      '안개 덕분에 하루의 경계가 한층 부드럽게 느껴졌다.',
    ],
    thunder: [
      '천둥이 치는 하늘 아래로 공기가 무겁게 가라앉아 있었다.',
      '천둥번개가 지나간 뒤의 공기는 한결 씻긴 듯했다.',
    ],
    any: [
      '하루의 공기가 잔잔하게 가라앉아 있었다.',
      '바깥 공기가 오늘의 표정을 조용히 만들어 주었다.',
    ],
  },
  담백: {
    clear: ['하늘은 맑았고 바깥은 밝았다.', '날씨는 맑아 하루가 산뜻했다.'],
    cloudy: ['하늘은 흐린 채로 하루가 흘러갔다.', '바깥은 하루 종일 흐려 있었다.'],
    rain: ['비가 내려 바깥 공기는 젖어 있었다.', '하루 종일 비가 오락가락했다.'],
    snow: ['눈이 내려 바깥은 조용했다.', '눈이 쌓일 듯 하늘은 회색이었다.'],
    fog: ['안개가 끼어 앞이 흐릿했다.'],
    thunder: ['천둥이 치는 하루였다.'],
    any: ['오늘은 이 날씨대로 하루가 흘러갔다.', '날씨는 그대로 오늘의 배경이 되어 주었다.'],
  },
  유쾌: {
    clear: ['날씨까지 괜히 기분 좋게 맑아 줬다.', '맑은 하늘 덕분에 발걸음도 절로 가벼웠다.'],
    cloudy: ['하늘은 흐려도 기분만은 맑게 가기로 했다.', '흐린 날치고는 꽤 괜찮은 하루였다.'],
    rain: ['비가 와도 오늘은 나름 부지런히 굴렀다.', '비 소리를 배경음처럼 깔고 하루가 굴러갔다.'],
    snow: ['눈이 내려서 하루가 살짝 포근해 보였다.', '눈 덕분에 평범한 하루가 조금 특별해졌다.'],
    fog: ['안개가 꽤 짙었지만 길은 기억으로 찾아갔다.'],
    thunder: ['천둥까지 끼어들 만큼 오늘은 시끌벅적했다.'],
    any: ['날씨는 참고, 하루는 내 멋대로 흘러갔다.', '날씨까지 내 편은 아니었지만 그럭저럭 좋은 하루였다.'],
  },
};

const COLD_POOL = {
  감성: ['찬 공기가 옷깃 사이로 스몄지만, 하루는 조용히 이어졌다.', '차가운 공기 속에서도 하루의 온기는 잔잔하게 남아 있었다.'],
  담백: ['바깥은 꽤 차가웠다.', '찬 바람이 불었다.'],
  유쾌: ['찬 공기에 코끝이 시릴 만큼 추웠지만 하루는 나름 신나게 굴러갔다.', '쌀쌀한 공기를 뚫고 나름 부지런히 움직였다.'],
};

function moodSentence(tone, weather, season, bias, weatherAvailable) {
  const group = weatherAvailable ? weatherGroup(weather && weather.label) : 'any';
  let pool = (MOOD_POOL[tone][group] || MOOD_POOL[tone].any || []).slice();
  const cold = weather && ((typeof weather.tmin === 'number' && weather.tmin <= 0) || (typeof weather.tmax === 'number' && weather.tmax <= 5));
  if (cold && group !== 'snow') pool = pool.concat(COLD_POOL[tone] || []);
  if (!pool.length) pool = MOOD_POOL[tone].any;
  return pickArr(pool, bias).replace(/\{season\}/g, season);
}

function weatherLeadSentence({ tone, temp, cond, place, weekday, dayPart }) {
  const pOf = place ? `${place}의 ` : '';
  const cOf = cond ? `${cond} ` : '';
  const wd = `${weekday} ${dayPart}`;
  const core1 = `${temp ? temp + ', ' : ''}${cOf}${pOf}${wd}.`;
  const core2 = place ? `${temp ? temp + ', ' : ''}${cOf}${weekday}의 ${place}.` : core1;
  const core3 = temp ? `${temp}. ${wd}, ${cOf}${place || '하루'}.` : `${wd}, ${cOf}${place || '하루'}.`;
  if (tone === '유쾌') {
    return pickArr([core1.replace(/\.$/, '!'), core2.replace(/\.$/, '!'), core3], 0);
  }
  return pickArr([core1, core2, core3], 0);
}

function seasonalLeadSentence({ tone, weekday, dayPart, place, month, season }, bias) {
  const pAt = place ? `${place}에서 ` : '';
  const sAdj = seasonAdjective(season);
  const variants = {
    감성: [
      `${sAdj} ${weekday} ${dayPart}, ${pAt}하루가 천천히 시작됐다.`,
      `${month}월의 ${weekday} ${dayPart}. ${pAt}하루가 조용히 열렸다.`,
      `${weekday} ${dayPart}의 ${place || '하루'}. 바깥 공기가 잔잔하게 가라앉아 있었다.`,
    ],
    담백: [
      `${weekday} ${dayPart}, ${pAt}하루가 평소처럼 흘러갔다.`,
      `${month}월 ${weekday}. ${pAt}오늘의 기록을 적어 보았다.`,
      `${sAdj} ${weekday} ${dayPart}. ${pAt}별다른 일 없이 하루가 시작됐다.`,
    ],
    유쾌: [
      `${weekday} ${dayPart}, ${pAt}하루가 시작됐다!`,
      `${sAdj} ${weekday} ${dayPart}, ${pAt}오늘도 어김없이 하루가 굴러갔다.`,
      `${month}월의 ${weekday}. ${pAt}날씨 기록은 없어도 하루는 내 멋대로 흘러갔다.`,
    ],
  };
  return pickArr(variants[tone], bias);
}

/* ── 문단 만들기 ──────────────────────────────────────────── */

function pickArr(list, bias = 0) {
  if (!Array.isArray(list) || !list.length) return '';
  if (list.length === 1) return list[0];
  const base = Math.floor(Math.random() * list.length);
  const idx = (((base + bias) % list.length) + list.length) % list.length;
  return list[idx];
}

const REFLECT = {
  generic: {
    감성: [
      '그 장면은 오늘의 종이 위에 잔잔하게 남았다.',
      '별일 아닌 듯 지나갔지만, 돌아보면 꽤 다정한 순간이었다.',
      '이 순간의 공기를 오래 기억하고 싶어 한 장 남겨 두었다.',
      '하루가 지나고 나면 더 선명하게 떠오를 것 같은 장면이었다.',
      '한 박자 쉬어 간 듯한 시간이 오늘의 페이지에 조용히 앉았다.',
      '지나고 나니 여운이 꽤 오래 남았다.',
    ],
    담백: [
      '그렇게 오늘의 한 장면이 하나 더 기록됐다.',
      '짧게 적어 둔 메모로도 그때의 분위기는 충분히 남는다.',
      '오늘의 한 컷으로 남겨 두었다.',
      '오늘의 기록은 이렇게 한 줄씩 채워졌다.',
    ],
    유쾌: [
      '오늘의 필름에 또 한 컷을 채워 넣었다.',
      '나중에 다시 봐도 웃음이 날 것 같은 한 컷이다.',
      '꽤 괜찮은 하루의 조각이었다.',
      '오늘의 수집품이 하나 늘었다.',
    ],
  },
  gift: {
    감성: [
      '하루 한가운데서 건네받은 마음 하나에 오후의 공기가 꽤 가벼워졌다.',
      '뜻밖의 온기가 하루의 중간을 부드럽게 채워 주었다.',
    ],
    담백: ['하루 중간에 오간 마음 하나가 꽤 고마웠다.', '평소 같지 않은 한 가지가 하루에 작은 온기를 더했다.'],
    유쾌: ['이런 깜짝 선물은 언제 받아도 기분이 좋다.', '갑자기 생긴 선물 덕분에 오늘 점수가 확 올라갔다.'],
  },
  food: {
    감성: ['한 끼가 속을 든든하게 채워 주었다.', '작은 한 끼가 하루의 한가운데를 부드럽게 받쳐 주었다.'],
    담백: ['한 끼를 챙기고 나니 하루가 조금 더 안정됐다.', '배를 채우고 나니 다시 움직일 힘이 났다.'],
    유쾌: ['역시 먹는 게 제일 좋다.', '한 끼 잘 먹었으면 오늘은 절반은 성공이다.'],
  },
  drink: {
    감성: ['한 잔의 여유가 하루를 부드럽게 만들어 주었다.', '잠깐 기울인 한 잔이 오늘의 속도를 살짝 늦춰 주었다.'],
    담백: ['한 잔을 마시고 나니 잠시 숨을 돌릴 수 있었다.', '잠깐의 여유가 하루에 보탬이 됐다.'],
    유쾌: ['한 잔의 여유는 언제나 옳다.', '이 한 잔 덕분에 오늘의 난이도가 살짝 내려갔다.'],
  },
  exercise: {
    감성: ['몸을 움직이고 나니 하루가 한결 가볍게 느껴졌다.', '땀 흘린 시간이 오늘의 페이지를 꽤 단단하게 채워 주었다.'],
    담백: ['운동을 마치고 나니 몸이 조금 개운했다.', '오늘 할 운동을 해내고 나니 뿌듯했다.'],
    유쾌: ['오늘 운동 인증 완료, 몸이 아주 뿌듯하다.', '역시 땀 흘리면 기분이 확 좋아진다.'],
  },
  walk: {
    감성: ['발걸음이 닿는 대로 걷다 보니 어느새 마음이 가벼워졌다.', '그렇게 발길이 닿은 곳에서 한 박자 쉬어 갔다.'],
    담백: ['천천히 걸으며 주변을 둘러봤다.', '그렇게 한참을 걷고 나니 기분이 괜찮았다.'],
    유쾌: ['산책은 언제나 정답이다.', '걷다 보니 하루가 조금 다르게 보였다.'],
  },
  rest: {
    감성: ['잠시 쉬어 간 시간이 생각보다 넉넉하게 느껴졌다.', '아무것도 하지 않은 시간이 오늘을 조금 더 다정하게 만들었다.'],
    담백: ['잠시 쉬고 나니 한결 편안했다.', '쉬는 시간도 하루의 일부였다.'],
    유쾌: ['쉬는 것도 실력이다. 오늘은 그 실력을 발휘했다.', '잠깐의 휴식으로 오늘의 배터리가 충전됐다.'],
  },
  work: {
    감성: ['해야 할 일의 한 갈래가 이렇게 조용히 지나갔다.', '집중한 시간만큼 하루가 차분하게 쌓였다.'],
    담백: ['해야 할 일을 하나 해내고 나니 마음이 놓였다.', '그렇게 오늘의 할 일 하나가 마무리됐다.'],
    유쾌: ['할 일 하나 처리 완료, 속이 시원하다.', '오늘도 차근차근 잘 굴러갔다.'],
  },
  photo: {
    감성: ['오늘을 잊지 않으려고 한 장 남겨 두었다.', '이 장면을 오래 간직하고 싶어 조용히 한 컷 담았다.'],
    담백: ['오늘의 한 컷으로 남겨 두었다.', '잊지 않도록 사진으로 남겨 두었다.'],
    유쾌: ['오늘의 필름에 한 컷 추가 완료.', '이건 나중에 봐도 재밌을 컷이다.'],
  },
};

function momentFrames({ tone, min, bucket, place, core }) {
  const fromP = place ? `${place}에서 ` : '';
  const atP = place ? `${place}에서의 ` : '';
  const exact = canUseExact(min) ? exactTimeKo(min) : '';
  const ph = bucket.phrase;
  if (tone === '담백') {
    const list = [`${bucket.lead} ${fromP}${core}.`];
    if (exact) list.push(`${exact}, ${fromP}${core}.`);
    list.push(`${ph}${place ? ', ' + place + '에서' : ''} ${core}.`);
    return list;
  }
  if (tone === '유쾌') {
    const list = [`${bucket.lead} ${fromP}${core}.`];
    if (exact) list.push(`${exact}, ${fromP}${core}.`);
    list.push(`${atP}${ph} 한 컷! ${core}.`);
    return list;
  }
  const list = [`${bucket.lead} ${fromP}${core}.`];
  if (exact) list.push(`${exact}, ${fromP}${core}.`);
  if (place) list.push(`${ph}의 ${place}. ${core}.`);
  list.push(`${atP}${ph}, ${core}.`);
  return list;
}

function buildMoment(p, idx, ctx, bias) {
  const { tone, season } = ctx;
  const min = p.min;
  const bucket = p.bucket || NO_BUCKET;
  const raw = p.raw;
  const text = stripPlayfulTail(raw);
  const pPlace = p.place !== undefined ? p.place : placeOf(p.m);
  const place = pPlace && !placeOverlapsMemo(pPlace, raw) ? pPlace : '';
  const isFirst = idx === 0;

  if (!raw) {
    if (tone === '담백') {
      const list = [`${bucket.lead} ${place ? place + '에서 ' : ''}사진 한 장을 남겼다.`];
      if (canUseExact(min)) list.push(`${exactTimeKo(min)}, ${place ? place + '에서 ' : ''}한 컷을 찍어 두었다.`);
      return pickArr(list, bias + idx);
    }
    if (tone === '유쾌') {
      const list = [
        `${bucket.lead} ${place ? place + '에서 ' : ''}한 컷만 슬쩍 남겼다.`,
        `${bucket.phrase}${place ? ', ' + place + '에서' : ''} 말없이 한 컷을 채워 넣었다.`,
      ];
      if (canUseExact(min)) list.push(`${exactTimeKo(min)}의 한 컷, 오늘의 필름에 슬쩍 추가해 두었다.`);
      return pickArr(list, bias + idx);
    }
    const list = [
      `${bucket.phrase}의 한 장은 ${place ? place + '에서 ' : ''}조용히 남겨 두었다.`,
      `${bucket.lead} ${place ? place + '에서 ' : ''}말없이 한 장을 담아 두었다.`,
    ];
    if (canUseExact(min)) list.push(`${exactTimeKo(min)}, ${place ? place + '에서 ' : ''}한 장을 조용히 남겨 두었다.`);
    return pickArr(list, bias + idx);
  }

  if (!text) {
    const coreMap = {
      감성: '그냥 웃음이 나는 한 장면이었다',
      담백: '메모 대신 웃음만 남아 있는 컷이었다',
      유쾌: '이유는 모르겠지만 그냥 웃긴 한 컷이었다',
    };
    const core = coreMap[tone];
    const list = [`${bucket.lead} ${place ? place + '에서 ' : ''}${core}.`, `${bucket.phrase}의 한 장은 ${place ? place + '에서 ' : ''}${core}.`];
    return pickArr(list, bias + idx);
  }

  const parsed = parseMemo(raw, text, bucket);
  let core = pickArr(parsed.primaries, bias + idx);
  if (isFirst && bucket.morning && parsed.openingCore && (bias + idx) % 2 === 0) core = parsed.openingCore;

  const tagPool = !parsed.neg && REFLECT[parsed.tag] && REFLECT[parsed.tag][tone] && bias % 3 !== 2 ? REFLECT[parsed.tag][tone] : REFLECT.generic[tone];
  const reflect = pickArr(tagPool, bias + idx);
  const frames = momentFrames({ tone, min, bucket, place, core });
  let para = `${pickArr(frames, bias + idx)} ${reflect}`;
  if (tone === '유쾌' && hasLaugh(raw) && (bias + idx) % 2 === 0) para += ' ㅋㅋ';
  return para;
}

function buildOpening(ctx, bias) {
  const { tone, weekday, dayPartWord, place, season, weather, month } = ctx;
  const temp = weatherTempRange(weather);
  const cond = conditionAdjective(weather && weather.label);
  const hasWeather = !!(weather && (cond || temp));
  if (hasWeather) {
    const lead = weatherLeadSentence({ tone, temp, cond, place, weekday, dayPart: dayPartWord });
    const mood = moodSentence(tone, weather, season, bias + 1, true);
    return `${lead} ${mood}`;
  }
  const lead = seasonalLeadSentence({ tone, weekday, dayPart: dayPartWord, place, month, season }, bias);
  return lead;
}

const CLOSINGS = {
  감성: [
    ({ ko }) => `하루가 지나도 오늘의 장면은 이 종이 위에 그대로 남아 있을 것이다.`,
    ({ ko }) => `사진 ${ko} 장에 오늘 하루가 가지런히 담겼다.`,
    ({ ko }) => `나중에 이 페이지를 다시 열면, 오늘의 시간이 그대로 떠오를 것이다.`,
    ({ ko }) => `오늘의 필름은 이렇게 한 장씩 채워졌다.`,
  ],
  담백: [
    ({ ko }) => `적어 둔 시간과 메모가 있으니 오늘은 이걸로 기억하기로 했다.`,
    ({ ko }) => `사진 ${ko} 장이 오늘을 짧게 정리해 주었다.`,
    ({ ko }) => `오늘의 기록은 여기까지. 내일의 필름도 천천히 채워 가면 된다.`,
    ({ ko }) => `이 정도면 오늘 하루를 남기기에 충분했다.`,
  ],
  유쾌: [
    ({ ko }) => `사진 ${ko} 장, 오늘 하루 꽤 알차게 담았다.`,
    ({ ko }) => `이 컷들, 나중에 다시 봐도 웃음이 날 것 같다.`,
    ({ ko }) => `오늘의 필름, 현상해 보면 의외로 잘 나왔을지도 모르겠다.`,
    ({ ko }) => `오늘은 여기까지, 내일의 필름도 기대해 보자.`,
  ],
};

function buildClosing(ctx, bias, parsedList) {
  const { tone, ko } = ctx;
  let line = pickArr(CLOSINGS[tone], bias)({ ko });
  const noMemoCount = parsedList.filter((p) => !p.raw).length;
  if (noMemoCount > 0) {
    const notes = {
      감성: '메모 없이 남긴 컷들은 사진만으로 오늘을 대신 기억해 줄 것이다.',
      담백: '메모를 적지 않은 컷은 사진으로만 남겨 두었다.',
      유쾌: '메모 없는 컷들도 필름 위에선 제 몫을 톡톡히 한다.',
    };
    line += ' ' + notes[tone];
  }
  return line;
}

/* ── 제목 · 기분 ─────────────────────────────────────────── */

function titleChunk(memo, max = 16) {
  let s = stripPlayfulTail(cleanMemo(memo));
  if (!s) return '';
  // 문장이 여럿이면(. ! ? ~ …) 가장 알찬 문장 하나만 쓰고, 남은 문장부호는 걷어낸다.
  s = mainSentenceOf(s).replace(/[.!?~…]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const head = s.split(/[,·]/)[0].trim();
  if (head) s = head;
  s = s.replace(/[\s,·.!?~…]+$/g, '').trim();
  if (!s) return '';
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return (sp >= max - 8 ? cut.slice(0, sp) : cut).replace(/[\s,·.!?~…]+$/g, '');
}

function buildTitle(moments, date) {
  const { m, d } = dateParts(date);
  const memos = moments.map((x) => stripPlayfulTail(cleanMemo(x.memo))).filter(Boolean);
  const clean = memos.map((s) => titleChunk(s, 16));
  const place = moments.map(placeOf).find(Boolean) || '';
  if (memos.length >= 3) return `${clean[0]}, ${clean[1]}, 그리고 ${clean[2]}`;
  if (memos.length === 2) return `${clean[0]}, 그리고 ${clean[1]}`;
  if (memos.length === 1) {
    const one = clean[0].length < memos[0].length ? clean[0] : memos[0].length > 28 ? memos[0].slice(0, 28) : memos[0];
    return place && !one.includes(place) ? `${one}, ${place}` : one;
  }
  if (place) return `${place}에서 남긴 ${koCount(moments.length)} 컷`;
  return `${m}월 ${d}일의 ${koCount(moments.length)} 컷`;
}

function buildMood(weather) {
  const label = weather && weather.label ? String(weather.label) : '';
  if (!label) return '잔잔한 하루';
  if (label.includes('천둥')) return '천둥 치는 하루';
  if (label.includes('눈')) return '눈 내리는 하루';
  if (label.includes('비') || label.includes('소나기') || label.includes('이슬비')) return '비 내리는 하루';
  if (label.includes('안개')) return '안개 낀 하루';
  if (label.includes('맑')) return '햇살 맑은 하루';
  if (label.includes('흐림')) return '흐린 하루';
  if (label.includes('구름')) return '구름 낀 하루';
  return '잔잔한 하루';
}

/* ── 공개 API ─────────────────────────────────────────────── */

/* ── 본문 동네 표기: 같은 외출 묶음 정리 ─────────────────── */

// 간격이 이 안이면 한 번의 외출(같은 동네 생활권)로 보고, 첫 컷 동네 하나로 부르고
// 뒤 컷에서는 동네를 다시 말하지 않는다. (moment.place_name·좌표 원본은 건드리지 않는다)
const PLACE_MERGE_MINUTES = 45;

function assignBodyPlaces(list) {
  let i = 0;
  while (i < list.length) {
    let j = i;
    while (j + 1 < list.length) {
      const a = list[j];
      const b = list[j + 1];
      if (a.min === null || b.min === null) break;
      const gap = b.min - a.min;
      if (gap < 0 || gap > PLACE_MERGE_MINUTES) break;
      j++;
    }
    const group = list.slice(i, j + 1);
    if (group.length > 1) {
      const anchor = group.map((p) => p.place).find(Boolean) || '';
      let spoken = false;
      for (const p of group) {
        if (!p.place) continue;
        if (!spoken) { p.place = anchor; spoken = true; }
        else p.place = '';
      }
    }
    i = j + 1;
  }
}

/*
  buildLocalDraft({ date, moments, weather, tone, avoid })
    avoid: 지금 보여 주고 있는 본문(다시 쓰기 때 같은 문장이 나오지 않도록)
    → { title, mood, body }
*/
export function buildLocalDraft({ date, moments, weather, tone, avoid }) {
  const useTone = CLOSINGS[tone] ? tone : '감성';
  const sorted = sortMoments(Array.isArray(moments) ? moments.slice() : []);
  const { m, d, weekday } = dateParts(date);
  const season = seasonOf(m);
  const n = sorted.length;
  const ko = koCount(n);

  const parsedList = sorted.map((mm) => ({
    m: mm,
    min: timeMinutesOf(mm),
    bucket: bucketOf(timeMinutesOf(mm)),
    raw: cleanMemo(mm.memo),
    place: placeOf(mm),
  }));
  assignBodyPlaces(parsedList);

  const firstBucket = parsedList.map((p) => p.bucket).find(Boolean) || null;
  const dayPartWord = firstBucket ? firstBucket.opening : '하루';
  const weatherPlace = weather && weather.place && weather.place !== '촬영 위치' ? String(weather.place).trim() : '';
  const firstPlace = sorted.map(placeOf).find(Boolean) || '';
  const place = weatherPlace || firstPlace || '';

  const ctx = { date, month: m, day: d, weekday: `${weekday}요일`, season, place, dayPartWord, n, ko, weather, tone: useTone };

  let body = '';
  for (let attempt = 0; attempt < 12; attempt++) {
    const bias = attempt;
    const paras = [buildOpening(ctx, bias)];
    parsedList.forEach((p, idx) => paras.push(buildMoment(p, idx, ctx, bias)));
    paras.push(buildClosing(ctx, bias, parsedList));
    body = paras.filter(Boolean).join('\n\n');
    if (!avoid || body !== avoid) break;
  }

  return {
    title: buildTitle(sorted, date),
    mood: buildMood(weather),
    body,
  };
}
