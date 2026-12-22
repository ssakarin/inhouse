const test = require('node:test');
const assert = require('node:assert/strict');
const { buildTodayBrief } = require('./today-brief');

const date = '2026-12-18';
const score = (value, at) => ({ score: value, at, source: 'desk', by: '' });
const patients = {
  a: { patientId: 'a', memo1: ' 침 무서워함 ', visitHistory: { '2026-12-10': { memo2: '㉧허리 확인' }, '2026-12-01': { memo2: '예전' } } },
  // The previous visit has no note, so the older one must not be shown.
  b: { patientId: 'b', visitHistory: { '2026-12-10': { memo2: '' }, '2026-12-01': { memo2: '예전' } } },
  c: { patientId: 'c', visitHistory: { '2026-12-10': { outcome: score(4, '1') }, '2026-12-14': { outcome: score(2, '2') } } },
  d: { patientId: 'd', visitHistory: { '2026-12-10': { outcome: score(1, '1') }, '2026-12-14': { outcome: score(4, '2') } } },
  e: { patientId: 'e', memo2: '이력 없는 메모', visitHistory: { '2026-12-14': { outcome: score(1, '1') } } }
};
const brief = (ids, extra = {}) => buildTodayBrief({
  date, patientOf: (id) => patients[id], ...extra,
  group: { count: ids.length, patients: ids.map((id, i) => ({ patientId: id, name: `환자${i}`, time: `1${i}:00` })) }
});

test('notes show memo 1 and only the latest visit memo 2, in booking order', () => {
  const { memos } = brief(['e', 'b', 'a']);
  assert.deepEqual(memos.map((m) => [m.memo1, m.memo2, m.memo2Date]), [
    ['', '이력 없는 메모', ''],
    ['침 무서워함', '㉧허리 확인', '2026-12-10']
  ]);
});

test('only patients whose latest score is worse are listed, red first', () => {
  assert.deepEqual(brief(['c', 'd', 'e']).worse.map((w) => [w.name, w.score, w.scoreDate]), [
    ['환자2', 1, '2026-12-14'],
    ['환자0', 2, '2026-12-14']
  ]);
});

test('unlinked bookings are counted, and a missing roster is not zero bookings', () => {
  assert.equal(brief(['a', '', 'x']).unmatched, 2);
  const none = buildTodayBrief({ date, group: undefined, patientOf: () => null });
  assert.equal(none.known, false);
  assert.equal(none.count, null);
});

test('a worse score marked as patient reason stays listed and carries the mark', () => {
  const marked = { patientId: 'n', visitHistory: { '2026-12-14': { outcome: { ...score(2, '1'), patientReason: true } } } };
  const { worse } = buildTodayBrief({ date, patientOf: () => marked, group: { count: 1, patients: [{ patientId: 'n', name: '환자' }] } });
  assert.equal(worse[0].patientReason, true);
});
