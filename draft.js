/*
  오늘의 필름 일기 · 일기 초안 만들기 (draft.js · film-diary-shell-v7)

  서버의 사진 판독 AI(Claude Haiku 5.5)가 아직 연결되지 않았을 때,
  올린 사진의 '시간 · 장소 · 날씨 · 메모'만으로 손글씨 일기 초안을 만듭니다.

  문장 규칙 (2026-12-25 개편)
  - 첫 문단은 오늘 날씨(최저·최고 기온, 하늘 상태, 요일)로 짧고 담백하게 연다.
    예: "최저 영하 6도, 낮에도 2도에 머문 흐린 월요일."
  - 45분 이내의 연속 컷은 반드시 하나의 장면(1문단)으로 묶고,
    "7분 뒤", "잠시 후", "밥을 먹고 나서"처럼 실제 시간 간격과 흐름으로 잇는다.
  - 같은 외출 안에서 동네가 바뀌어도 첫 동네 하나로 통일한다.
  - "점심 무렵" 같은 시간대 단어를 문단마다 반복하지 않는다.
  - 복붙형 감성 클리셰("하루가 지나고 나면…", "작은 한 끼가 하루의 한가운데를…",
    "별일 아닌 듯 지나갔지만…")를 쓰지 않는다. 담백하고 훅하는 ~했다 일기체.
  - 사진 속에 없는 사물·사건은 지어내지 않는다.

  buildLocalDraft({ date, moments, weather, tone, avoid }) → { title, mood, body }
*/

const DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];
const KO_NUM = ['', '한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉', '열'];
const SCENE_MERGE_MINUTES = 45; // 이 간격 안의 연속 컷은 한 장면(1문단)으로 묶는다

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
  if (min < 300) return { id: '새벽', word: '새벽', opening: '새벽', morning: true };
  if (min < 480) return { id: '이른 아침', word: '이른 아침', opening: '아침', morning: true };
  if (min < 660) return { id: '오전', word: '오전', opening: '오전', morning: true };
  if (min < 810) return { id: '점심', word: '점심', opening: '낮', morning: false };
  if (min < 1020) return { id: '오후', word: '오후', opening: '오후', morning: false };
  if (min < 1110) return { id: '해 질 녘', word: '해 질 녘', opening: '저녁 무렵', morning: false };
  if (min < 1260) return { id: '저녁', word: '저녁', opening: '저녁', morning: false };
  return { id: '밤', word: '밤', opening: '밤', morning: false };
}

const NO_BUCKET = { id: '', word: '그날', opening: '하루', morning: false };

function exactTimeKo(min) {
  if (min === null || min === undefined) return '';
  const h = Math.floor(min / 60);
  const mm = min % 60;
  let pfx = '';
  if (h < 5) pfx = '새벽 ';
  else if (h < 8) pfx = '아침 ';
  else if (h < 12) pfx = '오전 ';
  else if (h === 12) pfx = '낮 ';
  else if (h < 18) pfx = '오후 ';
  else if (h < 21) pfx = '저녁 ';
  else pfx = '밤 ';
  const h12 = h > 12 ? h - 12 : h;
  return `${pfx}${h12}시${mm ? ` ${mm}분` : ''}쯤`;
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

// "~기" 활동 명사구 → "~며" (음식 기다리기 → 음식을 기다리며, 산책하기 → 산책하며)
const GI_ENDINGS = ['하기', '기다리기', '마시기', '먹기', '찍기', '읽기', '듣기', '보기', '달리기', '걷기', '자기', '일어나기', '씻기'];
const GI_IRREGULAR = { '걷': '걸', '듣': '들', '묻': '물' };

function parseGiLead(tokens) {
  if (!tokens.length) return null;
  const last = tokens[tokens.length - 1];
  if (last.length < 3) return null;
  const ending = GI_ENDINGS.find((e) => last.endsWith(e));
  if (!ending) return null;
  let stem = last.slice(0, -1); // ~기 제거
  if (GI_IRREGULAR[stem]) stem = GI_IRREGULAR[stem];
  const verb = `${stem}며`; // 하며 / 기다리며 / 마시며 / 찍으며 …
  const prefix = tokens.slice(0, -1);
  if (!prefix.length) return verb;
  const head = prefix.slice(0, -1);
  const tail = withObjParticle(prefix[prefix.length - 1]);
  return [...head, tail, verb].join(' ');
}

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

  // 0) "~기" 활동 명사구 (음식 기다리기 / 산책하기 / 커피 마시기) → "음식을 기다리며"
  const giLead = parseGiLead(tokens);
  if (giLead) {
    return { primaries: [], openingCore: null, tag: tagRaw, neg, giLead };
  }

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
  const TIME_ALIAS = { '새벽': '새벽', '아침': '이른 아침', '오전': '오전', '점심': '점심', '점심시간': '점심', '오후': '오후', '해질녘': '해 질 녘', '저녁': '저녁', '밤': '밤' };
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
    drink: { primaries: [`${objP} 마셨다`, `${objP} 천천히 마셨다`, `${objP} 맛있게 마셨다`], opening: `${objRo} 하루를 열었다` },
    food: { primaries: [`${objP} 먹었다`, `${objP} 맛있게 먹었다`, `${objP} 든든히 먹었다`], opening: `${objRo} 하루를 열었다` },
    walk: { primaries: [`${objP} 했다`, `${objP} 천천히 했다`, `${objP} 하고 왔다`], opening: null },
    exercise: { primaries: [`${objP} 해냈다`, `${objP} 끝까지 마쳤다`, `${objP} 마무리했다`], opening: null },
    rest: { primaries: [`${objP} 즐겼다`, `${objP} 느긋하게 보냈다`, `${objP} 하고 왔다`], opening: null },
    work: { primaries: [`${objP} 마쳤다`, `${objP} 끝냈다`, `${objP} 해냈다`], opening: null },
    gift: { primaries: [`${objP} 챙겼다`, `${objP} 준비했다`, `${objP} 마련했다`], opening: null },
    photo: { primaries: [`${objP} 남겼다`, `${objP} 담았다`, `${objP} 찍었다`], opening: null },
    generic: { primaries: [`${objP} 남겼다`, `${objP} 적어 두었다`, `${objP} 그대로 남겼다`], opening: null },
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

/* ── 날씨 · 첫 문단 (짧고 담백하게) ───────────────────────── */

function koTempDegree(n) {
  const v = Math.round(Number(n));
  if (!isFinite(v)) return '';
  return v < 0 ? `영하 ${Math.abs(v)}도` : `${v}도`;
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

function buildOpening(ctx, bias) {
  const { tone, weekday, place, season, weather, month } = ctx;
  const label = String((weather && weather.label) || '').trim();
  const tmin = weather && typeof weather.tmin === 'number' && isFinite(weather.tmin) ? Math.round(weather.tmin) : null;
  const tmax = weather && typeof weather.tmax === 'number' && isFinite(weather.tmax) ? Math.round(weather.tmax) : null;
  const cond = conditionAdjective(label);
  const condBit = cond ? `${cond} ` : '';
  const cold = tmax !== null && tmax <= 5;

  let pool;
  if (tmin !== null && tmax !== null) {
    const a = `최저 ${koTempDegree(tmin)}, ${cold ? '낮에도' : '낮 최고'} ${koTempDegree(tmax)}에 머문 ${condBit}${weekday}.`;
    const b = `최저 ${koTempDegree(tmin)}, 최고 ${koTempDegree(tmax)}. ${condBit}${weekday}.`;
    const c = `${condBit}${weekday}, 기온은 최저 ${koTempDegree(tmin)}에서 최고 ${koTempDegree(tmax)}까지.`;
    pool = tone === '담백' ? [b, c, a] : tone === '유쾌' ? [c, a, b] : [a, b, c];
  } else if (tmax !== null) {
    const a = `낮에도 ${koTempDegree(tmax)}에 머문 ${condBit}${weekday}.`;
    const b = `최고 ${koTempDegree(tmax)}까지 오른 ${condBit}${weekday}.`;
    pool = tone === '담백' ? [b, a] : [a, b];
  } else if (tmin !== null) {
    const a = `최저 ${koTempDegree(tmin)}까지 내려간 ${condBit}${weekday}.`;
    const b = `아침 최저 ${koTempDegree(tmin)}의 ${condBit}${weekday}.`;
    pool = tone === '담백' ? [b, a] : [a, b];
  } else if (cond) {
    const a = `하늘은 ${cond} ${weekday}.`;
    const b = `${cond} ${weekday}.`;
    pool = tone === '유쾌' ? [b, a] : [a, b];
  } else {
    // 날씨 정보가 없을 때: 날짜·계절로 담백하게
    const a = place ? `${seasonAdjective(season)} ${weekday}, ${place}의 하루.` : `${seasonAdjective(season)} ${weekday}.`;
    const b = place ? `${month}월의 ${weekday}, ${place}.` : `${month}월의 ${weekday}.`;
    pool = tone === '담백' ? [b, a] : [a, b];
  }
  return pickArr(pool, bias);
}

/* ── 장면(문단) 만들기 ─────────────────────────────────────── */

// seed 를 그대로 리스트 인덱스로 쓴다: 첫 초안(bias 0)은 늘 0번 문형 → 문장이 예측 가능하고,
// '다시 쓰기'(avoid 재시도)에서는 bias 가 올라가며 다른 문형으로 바뀐다.
function pickArr(list, seed = 0) {
  if (!Array.isArray(list) || !list.length) return '';
  const n = list.length;
  const idx = ((Math.floor(seed) % n) + n) % n;
  return list[idx];
}

const WORD_TENS = ['', '열', '스무', '서른', '마흔', '쉰'];
const WORD_TENS_WITH = ['', '열', '스물', '서른', '마흔', '쉰'];
const WORD_ONES = ['', '한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉'];

function wordUnder60(n) {
  if (n <= 0) return '';
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  if (tens === 0) return WORD_ONES[ones];
  if (ones === 0) return WORD_TENS[tens];
  return WORD_TENS_WITH[tens] + WORD_ONES[ones];
}

// 20 → "스무 분", 7 → "일곱 분", 90 → "한 시간 반"·"1시간 30분" 대신 자연스러운 말로
function koreanMinuteDuration(n) {
  n = Math.round(n);
  if (n <= 0) return '';
  if (n < 60) return `${wordUnder60(n)} 분`;
  const h = Math.floor(n / 60);
  const m = n % 60;
  if (n === 60) return '한 시간';
  if (n === 90) return '한 시간 반';
  return m ? `${h}시간 ${wordUnder60(m)} 분` : `${h}시간`;
}

const WRAP_TAILS = {
  food: {
    감성: ['꽤 알찬 한 끼였다.', '배를 든든히 채운 외출이었다.'],
    담백: ['짧게 먹고 나온 한 끼였다.', '한 끼를 챙기고 나온 짧은 외출이었다.'],
    유쾌: ['배부르니 만사가 다 좋다.', '짧게 먹고 제대로 채웠다.'],
  },
  drink: {
    감성: ['잠깐이었지만 괜찮은 한 잔이었다.', '짧은 틈에 챙긴 한 잔이었다.'],
    담백: ['짧게 한 잔을 마시고 나왔다.', '잠깐 들러 한 잔을 마셨다.'],
    유쾌: ['한 잔의 여유는 언제나 옳다.', '잠깐이지만 기분은 올라갔다.'],
  },
  gift: {
    감성: ['짧은 사이 마음까지 챙긴 외출이었다.', '짧게 다녀왔지만 선물까지 챙겼다.'],
    담백: ['짧게 다녀와 선물을 챙겼다.', '짧은 외출이었다.'],
    유쾌: ['이런 건 짧아도 기분이 좋다.', '선물 하나 챙겨 돌아왔다.'],
  },
  walk: {
    감성: ['짧아도 제대로 걸어 본 산책이었다.', '잠깐이지만 바람을 쐬고 왔다.'],
    담백: ['짧게 걸었다.', '잠깐 걸어 보고 돌아왔다.'],
    유쾌: ['짧아도 걷길 잘했다.', '바람 쐬고 오니 기분이 낫다.'],
  },
  exercise: {
    감성: ['짧게 몰아친 운동이었다.', '짧은 시간에 땀까지 챙겼다.'],
    담백: ['짧게 운동했다.', '간단하지만 운동했다.'],
    유쾌: ['짧게 한 판, 땀은 제대로 났다.', '운동 인증 완료.'],
  },
  work: {
    감성: ['짧게 끝낸 볼일이었다.', '금방 마친 짧은 일정이었다.'],
    담백: ['짧게 볼일을 봤다.', '잠깐 다녀온 볼일이었다.'],
    유쾌: ['일 하나 처리 완료.', '짧게 끝내고 나오니 속이 시원하다.'],
  },
  rest: {
    감성: ['짧게 쉬어 간 시간이었다.', '잠깐이지만 제대로 쉬었다.'],
    담백: ['잠깐 쉬었다.', '짧게 쉬어 갔다.'],
    유쾌: ['짧게 쉬는 것도 실력이다.', '잠깐 충전 완료.'],
  },
  photo: {
    감성: ['짧은 외출에 한 장을 제대로 남겼다.', '잠깐이었지만 한 컷은 충실했다.'],
    담백: ['짧은 외출에서 한 장을 남겼다.', '한 컷을 남기고 왔다.'],
    유쾌: ['한 컷 건지고 왔다.', '짧은 외출에 한 컷 추가 완료.'],
  },
  generic: {
    감성: ['짧았지만 알찬 외출이었다.', '잠깐이었지만 헛걸음은 아니었다.'],
    담백: ['짧은 외출이었다.', '잠깐 다녀왔다.'],
    유쾌: ['짧고 굵게 다녀왔다.', '금방 다녀왔지만 내용은 있었다.'],
  },
};

const SCENE_TAG_RANK = { food: 1, exercise: 2, gift: 3, walk: 4, drink: 5, work: 6, rest: 7, photo: 8, generic: 9 };

function pickSceneTag(tags) {
  const present = tags.filter((t) => t && t !== 'generic');
  if (!present.length) return 'generic';
  return present.slice().sort((a, b) => (SCENE_TAG_RANK[a] || 99) - (SCENE_TAG_RANK[b] || 99))[0];
}

// 45분 이내 연속 컷끼리 한 장면(1문단)으로 묶는다.
function buildScenes(list) {
  const scenes = [];
  for (const p of list) {
    const last = scenes[scenes.length - 1];
    if (last && p.min !== null && p.min !== undefined) {
      const prev = last[last.length - 1];
      if (prev.min !== null && prev.min !== undefined) {
        const gap = p.min - prev.min;
        if (gap >= 0 && gap <= SCENE_MERGE_MINUTES) {
          last.push(p);
          continue;
        }
      }
    }
    scenes.push([p]);
  }
  return scenes;
}

function timePhraseFor(p, bias) {
  if (p.min === null || p.min === undefined) return '';
  const b = p.bucket || NO_BUCKET;
  const cand = [`${b.word}쯤`, exactTimeKo(p.min)];
  return pickArr(cand, bias);
}

function connectorFor(prevTag, gap, seed) {
  let pool;
  if (prevTag === 'food') pool = ['밥을 먹고 나서는', '한 끼를 먹고 나서', gap !== null ? `${gap}분 뒤` : '잠시 후'];
  else if (prevTag === 'drink') pool = ['한 잔을 마시고 나서는', '커피를 마시고 나서', gap !== null ? `${gap}분 뒤` : '잠시 후'];
  else if (prevTag === 'walk') pool = ['걷고 나서는', '산책을 마치고', gap !== null ? `${gap}분 뒤` : '잠시 후'];
  else if (prevTag === 'exercise') pool = ['운동을 마치고', gap !== null ? `${gap}분 뒤` : '잠시 후'];
  else if (gap !== null && gap <= 1) pool = ['곧바로', '이어서', '바로'];
  else if (gap !== null) pool = [`${gap}분 뒤`, `${gap}분 뒤에는`, '잠시 후'];
  else pool = ['잠시 후', '이어서'];
  return pickArr(pool, seed);
}

function coreForCut(p, ctx, bias, idx, groupLen) {
  const raw = p.raw;
  const text = stripPlayfulTail(raw);
  if (!raw) {
    const pool = idx === 0 && groupLen > 1
      ? ['첫 컷을 남겼다', '사진 한 장을 남겼다', '한 컷을 찍었다']
      : ['한 컷을 남겼다', '사진 한 장을 남겼다', '한 컷을 찍었다'];
    return { core: pickArr(pool, bias), tag: 'photo' };
  }
  if (!text) {
    return {
      core: pickArr(['그냥 웃음이 나오는 한 장면이었다', '웃음만 남은 한 컷이었다', '이유 없이 웃긴 한 컷이었다'], bias),
      tag: 'generic',
    };
  }
  const parsed = parseMemo(raw, text, p.bucket);
  if (parsed.giLead) {
    const tailPool = idx === 0 && groupLen > 1
      ? ['첫 컷을 남겼다', '한 컷을 담았다', '한 장을 찍었다']
      : ['한 컷을 남겼다', '한 장을 담았다', '한 컷을 더했다'];
    return { core: `${parsed.giLead} ${pickArr(tailPool, bias)}`, tag: parsed.tag };
  }
  let core = pickArr(parsed.primaries, bias);
  // 첫 컷이 아침·오전이고 drink/food 면 "~로 하루를 열었다" 로 연다.
  if (idx === 0 && p.bucket && p.bucket.morning && parsed.openingCore && bias % 2 === 0) {
    core = parsed.openingCore;
  }
  return { core, tag: parsed.tag };
}

function sceneWrapLine(group, tags, anchorPlace, ctx, bias) {
  const first = group[0];
  const last = group[group.length - 1];
  if (first.min === null || first.min === undefined || last.min === null || last.min === undefined) return '';
  const dur = last.min - first.min;
  if (dur <= 0) return '';
  const durKo = koreanMinuteDuration(dur);
  const isHome = /(^|\s)집($|\s)/.test(anchorPlace || '');
  const noun = anchorPlace && !isHome ? '외출' : '시간';
  const lead = dur <= 30 ? `${durKo} 남짓한 짧은 ${noun}` : `${durKo} 남짓 이어진 ${noun}`;
  const tag = pickSceneTag(tags);
  const tone = ctx.tone === '담백' || ctx.tone === '유쾌' ? ctx.tone : '감성';
  const tail = pickArr((WRAP_TAILS[tag] || WRAP_TAILS.generic)[tone], bias);
  return `${lead}이었지만, ${tail}`;
}

function buildScene(group, ctx, bias) {
  const first = group[0];
  const anchorPlace = group.map((p) => p.place).find(Boolean) || '';
  const timePhrase = timePhraseFor(first, bias);
  const cores = [];
  const tags = [];
  group.forEach((p, i) => {
    const info = coreForCut(p, ctx, bias, i, group.length);
    cores.push(info.core);
    tags.push(info.tag);
  });

  const placePrefix = anchorPlace ? `${anchorPlace}에서 ` : '';
  let para = timePhrase ? `${timePhrase} ${placePrefix}${cores[0]}.` : `${placePrefix}${cores[0]}.`;
  para = para.replace(/\s+/g, ' ').trim();

  for (let i = 1; i < group.length; i++) {
    const prev = group[i - 1];
    const cur = group[i];
    const gap = prev.min !== null && prev.min !== undefined && cur.min !== null && cur.min !== undefined ? cur.min - prev.min : null;
    const conn = connectorFor(tags[i - 1], gap, bias);
    para += ` ${conn} ${cores[i].replace(/\.$/, '')}.`;
  }

  if (group.length > 1) {
    const wrap = sceneWrapLine(group, tags, anchorPlace, ctx, bias);
    if (wrap) para += ` ${wrap}`;
  }

  if (ctx.tone === '유쾌' && group.some((p) => hasLaugh(p.raw))) para += ' ㅋㅋ';
  return para;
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

/*
  buildLocalDraft({ date, moments, weather, tone, avoid })
    avoid: 지금 보여 주고 있는 본문(다시 쓰기 때 같은 문장이 나오지 않도록)
    → { title, mood, body }
*/
export function buildLocalDraft({ date, moments, weather, tone, avoid }) {
  const useTone = tone === '담백' || tone === '유쾌' ? tone : '감성';
  const sorted = sortMoments(Array.isArray(moments) ? moments.slice() : []);
  const { m, d, weekday } = dateParts(date);
  const season = seasonOf(m);
  const n = sorted.length;
  const ko = koCount(n);

  const parsedList = sorted.map((mm) => {
    const min = timeMinutesOf(mm);
    const raw = cleanMemo(mm.memo);
    const pl = placeOf(mm);
    return {
      m: mm,
      min,
      bucket: bucketOf(min),
      raw,
      place: pl && !placeOverlapsMemo(pl, raw) ? pl : '',
    };
  });

  const weatherPlace = weather && weather.place && weather.place !== '촬영 위치' ? String(weather.place).trim() : '';
  const firstPlace = sorted.map(placeOf).find(Boolean) || '';
  const place = weatherPlace || firstPlace || '';
  const ctx = { date, month: m, day: d, weekday: `${weekday}요일`, season, place, n, ko, weather, tone: useTone };

  const scenes = buildScenes(parsedList);

  let body = '';
  for (let attempt = 0; attempt < 24; attempt++) {
    const bias = attempt;
    const paras = [buildOpening(ctx, bias)];
    for (const scene of scenes) paras.push(buildScene(scene, ctx, bias));
    body = paras.filter(Boolean).join('\n\n');
    if (!avoid || body !== avoid) break;
  }

  return {
    title: buildTitle(sorted, date),
    mood: buildMood(weather),
    body,
  };
}
