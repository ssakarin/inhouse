const test = require('node:test');
const assert = require('node:assert/strict');
const { preserveVisitOutcomes, setOutcomeScore, listOutcomes } = require('./outcome-scores');
const { setLiveOutcome, withLiveOutcomes, liveVisitDate } = require('./outcome-scores');

const base = () => ({
  patientId: 'p1',
  visitHistory: {
    '2026-12-05': { treatments: ['전침'], doctorName: '허진혁' },
    '2026-12-09': { treatments: ['핫팩'], doctorName: '김상준' }
  }
});

test('점수는 그날 방문 기록 안에 저장되고 목록에 치료·원장이 붙는다', () => {
  const original = base();
  const rec = setOutcomeScore(original, '2026-12-05', 4, { source: 'desk', at: '2026-12-05T01:00:00Z' });
  assert.equal(original.visitHistory['2026-12-05'].outcome, undefined);
  assert.deepEqual(rec.visitHistory['2026-12-05'].outcome, { score: 4, at: '2026-12-05T01:00:00Z', source: 'desk', by: '' });
  assert.deepEqual(rec.visitHistory['2026-12-05'].treatments, ['전침']);
  assert.deepEqual(listOutcomes(rec), [
    { date: '2026-12-05', score: 4, label: '조금 좋아짐', source: 'desk', treatments: ['전침'], doctorName: '허진혁' }
  ]);
});

test('방문 기록이 없는 날, 잘못된 점수·날짜는 거절한다', () => {
  assert.throws(() => setOutcomeScore(base(), '2026-12-08', 3), err => err.code === 'NO_VISIT');
  assert.throws(() => setOutcomeScore(base(), '2026-12-05', 7), /1~5/);
  assert.throws(() => setOutcomeScore(base(), '12/05', 3), /날짜/);
});

test('예전 사본으로 저장해도 점수가 지켜지고, 지운 기록은 되살아나지 않는다', () => {
  const stored = setOutcomeScore(base(), '2026-12-09', 5, { at: '2026-12-09T02:00:00Z' });
  const staleCopy = { ...base(), visitHistory: { ...base().visitHistory, '2026-12-09': { treatments: ['핫팩', '전침'] } } };
  const merged = preserveVisitOutcomes(stored, staleCopy);
  assert.equal(merged.visitHistory['2026-12-09'].outcome.score, 5);
  assert.deepEqual(merged.visitHistory['2026-12-09'].treatments, ['핫팩', '전침']);

  const cleared = setOutcomeScore(stored, '2026-12-09', null, { at: '2026-12-09T03:00:00Z' });
  const afterStale = preserveVisitOutcomes(cleared, stored);
  assert.equal(afterStale.visitHistory['2026-12-09'].outcome.score, null);
  assert.deepEqual(listOutcomes(afterStale), []);
});

test('방문 기록을 지우면 그날 점수도 함께 없어지고, 저장된 기록이 없어도 그대로 저장된다', () => {
  const stored = setOutcomeScore(base(), '2026-12-05', 2, { at: '2026-12-05T01:00:00Z' });
  const removed = { ...base(), visitHistory: { '2026-12-09': base().visitHistory['2026-12-09'] } };
  assert.deepEqual(listOutcomes(preserveVisitOutcomes(stored, removed)), []);
  const fresh = base();
  assert.equal(preserveVisitOutcomes(null, fresh), fresh);
});

test('현재 베드에 먼저 저장하고 방문 저장 시에만 이력으로 옮긴다', () => {
  const patient = { patientId: 'p1', visitHistory: { '2026-12-05': { treatments: ['침'] } } };
  const bed = { patientId: 'p1', timestamp: Date.parse('2026-12-09T09:00:00+09:00'), treatments: ['핫팩'], doctorName: '담당원장' };
  const live = setLiveOutcome(bed, '2026-12-09', 4, { source: 'bed', at: '2026-12-09T01:00:00Z' });
  assert.equal(bed.outcome, undefined);
  assert.equal(live.outcome.score, 4);
  assert.equal(withLiveOutcomes(patient, { 1: live }).visitHistory['2026-12-09'], undefined);
  const preview = withLiveOutcomes(patient, { 1: live }, true);
  assert.equal(listOutcomes(preview)[0].score, 4);
  assert.equal(patient.visitHistory['2026-12-09'], undefined);
  const archived = withLiveOutcomes({ ...patient, visitHistory: { ...patient.visitHistory, '2026-12-09': { treatments: ['핫팩', '전침'], memo2: '현재 메모' } } }, { 8: live });
  assert.equal(archived.visitHistory['2026-12-09'].outcome.score, 4);
  assert.deepEqual(archived.visitHistory['2026-12-09'].treatments, ['핫팩', '전침']);
  assert.equal(archived.visitHistory['2026-12-09'].memo2, '현재 메모');
});

test('현재 점수 삭제·다른 환자·다른 날짜·과거 베드·최신 기록을 구분한다', () => {
  const live = setLiveOutcome({ patientId: 'p1', visitDate: '2026-12-09' }, '2026-12-09', null, { at: '2026-12-09T02:00:00Z' });
  const patient = setOutcomeScore(base(), '2026-12-09', 5, { at: '2026-12-09T01:00:00Z' });
  assert.equal(withLiveOutcomes(patient, { 1: live }).visitHistory['2026-12-09'].outcome.score, null);
  assert.equal(listOutcomes(withLiveOutcomes(patient, { 1: live })).length, 0);
  for (const other of [{ ...live, patientId: 'p2' }, { ...live, bedCleaning: true }, { ...live, outcomeDate: '2026-12-08' }]) {
    assert.equal(withLiveOutcomes(patient, { 1: other }).visitHistory['2026-12-09'].outcome.score, 5);
  }
  const latest = setOutcomeScore(patient, '2026-12-09', 3, { at: '2026-12-09T03:00:00Z' });
  assert.equal(withLiveOutcomes(latest, { 1: live }).visitHistory['2026-12-09'].outcome.score, 3);
  assert.equal(liveVisitDate({ timestamp: Date.parse('2026-12-08T16:00:00Z') }), '2026-12-09');
  assert.throws(() => setLiveOutcome(live, '2026-12-10', 4), /내원일/);
  assert.throws(() => setLiveOutcome(live, '2026-12-09', 6), /1~5/);
});

test('가져오기 합치기는 점수 칸을 섞지 않고 더 최근 기록을 통째로 고른다', () => {
  const { laterVisitMark } = require('./outcome-scores');
  const laterOutcome = (a, b) => laterVisitMark('outcome', a, b);
  const old = { score: 4, at: '2026-12-09T01:00:00Z', source: 'bed' };
  const cleared = { score: null, at: '2026-12-09T02:00:00Z', source: 'desk' };
  assert.deepEqual(laterOutcome(old, cleared), { ...cleared, by: '' });
  assert.deepEqual(laterOutcome(cleared, old), { ...cleared, by: '' });
  assert.equal(laterOutcome(undefined, old).score, 4);
  assert.equal(laterOutcome({ score: 9 }, undefined), undefined);
});

test('신호등 줄 방문일: 시작일 이후 치료 방문·점수 있는 날·입실 중인 날만, 한약만 받은 날 제외', () => {
  const { listOutcomeVisitDates, OUTCOME_START_DATE } = require('./outcome-scores');
  assert.equal(OUTCOME_START_DATE, '2026-12-09');
  const record = { patientId: 'p1', visitHistory: {
    '2026-11-30': { treatments: ['침'] },                                         // 시작 전, 점수 없음 → 제외
    '2026-12-01': { treatments: ['침'], outcome: { score: 4, at: 'x' } },          // 시작 전이라도 점수 있으면 포함
    '2026-12-09': { treatments: ['침', '전침'] },                                  // 점수 없는 치료 방문 → 빈칸
    '2026-12-10': { treatments: [], chiefComplaint: '- 처방 -' },                 // 한약만 → 제외
    '2026-12-11': { treatments: ['침'], chiefComplaint: '처방' },                  // 처방 주소증 → 제외
    '2026-12-12': { treatments: ['침'], outcome: { score: null, at: 'x' } },       // 지운 점수 → 빈칸
    '2026-12-14': {},                                                             // 치료 없음 → 제외
    'bad': { treatments: ['침'] },
  } };
  const beds = { 3: { patientId: 'p1', visitDate: '2026-12-16', treatments: ['침'] }, 4: { patientId: 'other', visitDate: '2026-12-15' } };
  assert.deepEqual(listOutcomeVisitDates(record, beds), ['2026-12-01', '2026-12-09', '2026-12-12', '2026-12-16']);
  assert.deepEqual(listOutcomeVisitDates(record, beds, 2), ['2026-12-12', '2026-12-16']);
  assert.deepEqual(listOutcomeVisitDates({ patientId: 'p1', visitHistory: {} }, { 1: { patientId: 'p1', bedCleaning: true, visitDate: '2026-12-16' } }), []);
});

test('환자사유 표시는 점수와 함께 저장되고, 점수를 지우거나 표시를 빼면 사라진다', () => {
  const base = { visitHistory: { '2026-12-10': { treatments: ['침'] } } };
  const marked = setOutcomeScore(base, '2026-12-10', 2, { at: '1', source: 'desk', patientReason: true });
  assert.equal(marked.visitHistory['2026-12-10'].outcome.patientReason, true);
  assert.equal(listOutcomes(marked)[0].patientReason, true);
  // 환자사유를 모르는 예전 사본으로 저장해도 남는다.
  assert.equal(preserveVisitOutcomes(marked, base).visitHistory['2026-12-10'].outcome.patientReason, true);
  for (const [score, patientReason] of [[2, false], [null, true], [2, 'yes']]) {
    const next = setOutcomeScore(marked, '2026-12-10', score, { at: '2', patientReason });
    assert.equal('patientReason' in next.visitHistory['2026-12-10'].outcome, false);
  }
});
