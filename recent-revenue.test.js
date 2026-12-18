const test = require('node:test'),
  assert = require('node:assert/strict'),
  R = require('./recent-revenue');
const row = (date, v = 100, extra = {}) => ({
  date,
  insuredCopay: v,
  claimAmount: v,
  nonCoveredAmount: v,
  autoAmount: v,
  revenue: v * 4,
  patients: 10,
  newPatients: 1,
  ...extra
});
const closed = ['2026-10-03', '2026-10-09'];
test('months total their days and group the non-covered detail', () => {
  const breakdown = { 녹용한약: 10, 일반한약: 15, 다이어트한약: 5, '경옥고·공진단': 20, '약침(1회성)': 10, 약침패키지: 15, 기타: 5 };
  const [september, october] = R.monthly([
    row('2026-10-02', 0, { newPatients: null }),
    row('2026-10-01', 100, { nonCoveredBreakdown: breakdown }),
    row('2026-09-30', 100, { nonCoveredBreakdown: { 일반한약: 200 }, newPatients: null })
  ]);
  assert.deepEqual([october.month, october.days, october.revenue, october.unpaid], ['2026-10', 2, 400, 1]);
  assert.deepEqual([october.newPatients, october.newMissing], [1, 1]);
  assert.deepEqual(october.amounts, { 한약: 30, '경옥고·공진단': 20, 약침: 25, 기타: 25 });
  // September's detail exceeds its total, so it is unknown rather than zero.
  assert.equal(september.amounts['한약'], null);
  assert.equal(september.newPatients, null);
});
test('months cross years and the schedule skips Sundays and closures', () => {
  assert.deepEqual(R.months('2027-01-02'), ['2026-11', '2026-12', '2027-01']);
  assert.equal(R.addMonths('2026-01', -12), '2025-01');
  assert.equal(R.schedule('2026-10', closed).length, 25);
});
test('forecast leaves out today, excluded days and days without money', () => {
  const detail = { nonCoveredBreakdown: { 일반한약: 75, 기타: 25 } };
  const days = [row('2026-10-01', 100, detail), row('2026-10-02', 100, detail), row('2026-10-05'), row('2026-10-10', 0), row('2026-10-12', 9000)];
  const r = R.forecast(days, '2026-10-12', closed, [], ['2026-10-05']);
  assert.deepEqual([r.completed, r.days, r.revenue, r.patients], [2, 25, 10000, 250]);
  assert.equal(r.actual.revenue, 800);
  assert.deepEqual([r.amounts['한약'], r.amounts['기타']], [1875, 625]);
  assert.deepEqual(r.excluded, ['2026-10-05', '2026-10-10']);
});
test('no completed money yields no forecast rather than zero', () => {
  const r = R.forecast([row('2026-10-10', 0)], '2026-10-12');
  assert.deepEqual([r.revenue, r.patients, r.amounts['한약']], [null, null, null]);
});
test('last month supplies the Saturday mix and missing new counts stay unavailable', () => {
  const days = [row('2026-09-01'), row('2026-09-05', 50), row('2026-10-01', 100, { newPatients: null })];
  const r = R.forecast(days, '2026-10-12', closed);
  assert.equal(r.revenue, 9200);
  assert.equal(r.newPatients, null);
});
