// 치료 후 경과 점수: "지난 치료 받고 어떠셨어요?"를 내원일마다 5단계로 기록한다.
// 입실 중에는 beds의 outcome/outcomeDate에, 방문 저장 시에는 visitHistory[YYYY-MM-DD].outcome에 둔다.
// patientReason true는 환자사유(N): 치료가 아닌 다른 이유로 달라졌다는 표시. 없으면 '표시 안 함'이지 치료 때문이라는 뜻은 아니다.
// score null은 '지움' 기록(나중 기록이 이기도록 남겨 둔다).
// 종결은 같은 방식으로 visitHistory[YYYY-MM-DD].closure = { closed, at, source }에 둔다(입실 중에는 beds의 closure/closureDate).
// closed false는 '종결 취소' 기록이다. 마지막 방문의 종결만 유효하고, 다시 내원하면 새 방문 기준으로 본다.
// 화면들이 환자 레코드를 통째로 PUT하므로, 서버가 저장할 때마다 날짜별 outcome을 더 최근 것으로 합친다.

const OUTCOME_LEVELS = {
  1: '많이 나빠짐',
  2: '조금 나빠짐',
  3: '그대로',
  4: '조금 좋아짐',
  5: '많이 좋아짐'
};

// 신호등 기록을 시작한 날. 그 전 방문은 점수를 넣을 수 없었으므로 '입력 안 한 방문'(빈칸)으로 세지 않는다.
const OUTCOME_START_DATE = '2026-12-09';
const isDateKey = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
const visitsOf = record => (record?.visitHistory && typeof record.visitHistory === 'object' ? record.visitHistory : {});

function liveVisitDate(bed) {
  if (isDateKey(bed?.visitDate)) return bed.visitDate;
  const date = new Date(Number(bed?.timestamp));
  if (!Number(bed?.timestamp) || !Number.isFinite(date.getTime())) return '';
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

function liveBedsForPatient(record, beds = {}) {
  const id = String(record?.patientId || '').trim();
  return Object.entries(beds).filter(([, bed]) => id && !bed?.bedCleaning && String(bed?.patientId || '').trim() === id);
}

function setLiveOutcome(bed, date, score, meta = {}) {
  if (date !== liveVisitDate(bed)) throw Error('현재 베드의 내원일과 일치하지 않습니다.');
  const visit = setOutcomeScore({ visitHistory: { [date]: {} } }, date, score, meta).visitHistory[date];
  return { ...bed, outcomeDate: date, outcome: visit.outcome };
}

function setLiveClosure(bed, date, closed, meta = {}) {
  if (date !== liveVisitDate(bed)) throw Error('현재 베드의 내원일과 일치하지 않습니다.');
  const visit = setClosure({ visitHistory: { [date]: {} } }, date, closed, meta).visitHistory[date];
  return { ...bed, closureDate: date, closure: visit.closure };
}

// 실제 방문 저장 때만 이력에 투영한다. 조회용 includeLiveVisits는 가상 방문을 만들며 DB에 저장하지 않는다.
function withLiveOutcomes(record, beds, includeLiveVisits = false) {
  const visitHistory = { ...visitsOf(record) };
  for (const [, bed] of liveBedsForPatient(record, beds)) {
    const date = liveVisitDate(bed);
    if (!date || (!includeLiveVisits && !visitHistory[date])) continue;
    for (const [key, normalize] of VISIT_MARKS) {
      const mark = normalize(bed[key]);
      if (!mark || bed[`${key}Date`] !== date) continue;
      const visit = visitHistory[date] || { treatments: bed.treatments || [], doctorName: bed.doctorName || '' };
      const saved = normalize(visit[key]);
      if (!saved || mark.at >= saved.at) visitHistory[date] = { ...visit, [key]: mark };
    }
  }
  return { ...record, visitHistory };
}

function normalizeOutcome(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const score = entry.score === null ? null : Number(entry.score);
  if (score !== null && !OUTCOME_LEVELS[score]) return null;
  return { score, at: String(entry.at || ''), source: String(entry.source || ''), by: String(entry.by || ''),
    ...(score && entry.patientReason === true ? { patientReason: true } : {}) };
}

function normalizeClosure(entry) {
  if (!entry || typeof entry !== 'object' || typeof entry.closed !== 'boolean') return null;
  return { closed: entry.closed, at: String(entry.at || ''), source: String(entry.source || '') };
}

// 방문 기록 안에서 '더 최근 기록이 이기는' 표시들
const VISIT_MARKS = [['outcome', normalizeOutcome], ['closure', normalizeClosure]];
const isVisitMark = key => VISIT_MARKS.some(([name]) => name === key);

/** 같은 종류의 두 기록 중 at이 늦은 쪽(같으면 b). 형식이 틀린 쪽은 무시한다. */
function laterVisitMark(key, a, b) {
  const normalize = VISIT_MARKS.find(([name]) => name === key)[1];
  const x = normalize(a), y = normalize(b);
  if (!x) return y || undefined;
  if (!y) return x;
  return y.at >= x.at ? y : x;
}

/**
 * 저장 직전에 호출: incoming의 각 방문일 outcome과 closure를 stored와 비교해 at이 늦은 쪽을 남긴다.
 * 방문일 자체가 incoming에서 빠졌으면(방문 기록 삭제) 그날 점수도 함께 없어진다.
 * @returns incoming을 고친 새 레코드 (원본 불변)
 */
function preserveVisitOutcomes(stored, incoming) {
  const storedVisits = visitsOf(stored);
  const incomingVisits = visitsOf(incoming);
  let changed = false;
  const visitHistory = { ...incomingVisits };
  for (const [date, visit] of Object.entries(incomingVisits)) {
    if (!visit || typeof visit !== 'object') continue;
    for (const [key, normalize] of VISIT_MARKS) {
      const mine = normalize(visit[key]);
      const theirs = normalize(storedVisits[date]?.[key]);
      const keep = !mine ? theirs : (!theirs || mine.at >= theirs.at ? mine : theirs);
      const current = visit[key] === undefined ? null : visit[key];
      if (JSON.stringify(keep) === JSON.stringify(current)) continue;
      const next = { ...visitHistory[date] };
      if (keep) next[key] = keep; else delete next[key];
      visitHistory[date] = next;
      changed = true;
    }
  }
  return changed ? { ...incoming, visitHistory } : incoming;
}

function requireVisit(record, date) {
  if (!isDateKey(date)) throw Error('날짜가 올바르지 않습니다.');
  const visit = visitsOf(record)[date];
  if (!visit || typeof visit !== 'object') {
    const error = Error(`${date} 방문 기록이 없습니다. 먼저 내원 입력을 해주세요.`);
    error.code = 'NO_VISIT';
    throw error;
  }
  return visit;
}

/** 그날 방문에 종결(true) 또는 종결 취소(false)를 넣은 새 레코드를 돌려준다. */
function setClosure(record, date, closed, meta = {}) {
  if (typeof closed !== 'boolean') throw Error('종결 여부가 올바르지 않습니다.');
  const visit = requireVisit(record, date);
  const closure = { closed, at: meta.at || new Date().toISOString(), source: String(meta.source || '') };
  return { ...record, visitHistory: { ...visitsOf(record), [date]: { ...visit, closure } } };
}

const isClosedVisit = visit => normalizeClosure(visit?.closure)?.closed === true;

/** 종결로 표시된 방문일 (오름차순) */
function listClosedDates(record) {
  const visits = visitsOf(record);
  return Object.keys(visits).filter(date => isDateKey(date) && isClosedVisit(visits[date])).sort();
}

/** 점수 1건을 그날 방문 기록에 넣은 새 레코드를 돌려준다. 그날 방문 기록이 없으면 거절한다. */
function setOutcomeScore(record, date, score, meta = {}) {
  if (!isDateKey(date)) throw Error('날짜가 올바르지 않습니다.');
  const value = score === null || score === '' || score === undefined ? null : Number(score);
  if (value !== null && !OUTCOME_LEVELS[value]) throw Error('점수는 1~5 중 하나여야 합니다.');
  const visit = requireVisit(record, date);
  const outcome = { score: value, at: meta.at || new Date().toISOString(), source: String(meta.source || ''), by: String(meta.by || ''),
    ...(value && meta.patientReason === true ? { patientReason: true } : {}) };
  return { ...record, visitHistory: { ...visitsOf(record), [date]: { ...visit, outcome } } };
}

/** 화면에 보여줄 점수 목록 (날짜 오름차순, 지운 날 제외). 그날 치료·원장을 함께 담는다. */
function listOutcomes(record) {
  const visits = visitsOf(record);
  return Object.keys(visits)
    .filter(date => isDateKey(date) && normalizeOutcome(visits[date]?.outcome)?.score)
    .sort()
    .map(date => {
      const visit = visits[date];
      const outcome = normalizeOutcome(visit.outcome);
      return {
        date,
        score: outcome.score,
        label: OUTCOME_LEVELS[outcome.score],
        ...(outcome.patientReason ? { patientReason: true } : {}),
        source: outcome.source,
        treatments: Array.isArray(visit.treatments) ? visit.treatments : [],
        doctorName: visit.doctorName || ''
      };
    });
}

const isPrescriptionOnly = value => ['처방', '-처방-'].includes(String(value || '').replace(/\s+/g, ''));

/**
 * 신호등 줄에 쓸 최근 치료 방문일 (오름차순, 최대 count개). 점수 없는 방문은 화면에서 빈칸으로 보인다.
 * 점수가 있는 날은 늘 포함하고, 점수가 없으면 신호등 시작일 이후 + 치료를 받은 방문만 센다 (한약만 받은 날 제외).
 * 지금 베드에 있는 날(입실 중)도 방문으로 센다.
 */
function listOutcomeVisitDates(record, beds = {}, count = 12) {
  const visits = visitsOf(record);
  const dates = new Set();
  for (const [date, visit] of Object.entries(visits)) {
    if (!isDateKey(date) || !visit || typeof visit !== 'object') continue;
    const scored = Boolean(normalizeOutcome(visit.outcome)?.score);
    const treated = Array.isArray(visit.treatments) && visit.treatments.length > 0 && !isPrescriptionOnly(visit.chiefComplaint);
    if (scored || (date >= OUTCOME_START_DATE && treated)) dates.add(date);
  }
  for (const [, bed] of liveBedsForPatient(record, beds)) {
    const date = liveVisitDate(bed);
    if (date && date >= OUTCOME_START_DATE) dates.add(date);
  }
  return [...dates].sort().slice(-count);
}

module.exports = { OUTCOME_LEVELS, OUTCOME_START_DATE, listOutcomeVisitDates, normalizeOutcome, isVisitMark, laterVisitMark, preserveVisitOutcomes, setOutcomeScore, listOutcomes,
  liveVisitDate, liveBedsForPatient, setLiveOutcome, withLiveOutcomes,
  setClosure, setLiveClosure, isClosedVisit, listClosedDates };
