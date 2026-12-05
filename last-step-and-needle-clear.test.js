const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('index.html', 'utf8');

function extractFrom(marker) {
  const at = source.indexOf(marker);
  assert.ok(at >= 0, marker);
  const rest = source.slice(at);
  for (const match of rest.matchAll(/^\s*};?\r?$/gm)) {
    const code = rest.slice(0, match.index + match[0].length);
    try { new vm.Script(code); return code; } catch {}
  }
  throw new Error(`Cannot extract ${marker}`);
}

function load(bed, { confirm = true } = {}) {
  const calls = { updates: [], toasts: [], confirms: [], cleared: [] };
  const ctx = {
    console,
    window: { confirm: message => { calls.confirms.push(message); return confirm; } },
    getBedData: () => bed,
    updateBedRecord: async (bedNo, patch) => { calls.updates.push({ bedNo, patch }); Object.assign(bed, patch); },
    clearLocalTimerAlertsForBed: () => {},
    showToast: message => calls.toasts.push(message),
    getBedLabel: no => `${no}번`,
    formatTreatmentNames: names => names.filter(Boolean).join(', '),
    getConcurrentTreatmentNames: (treatments, index) => [treatments[index]],
    getConcurrentTreatmentEndIndex: (treatments, index) => index,
    getConcurrentTreatmentStartIndex: (treatments, index) => index,
    getConcurrentTreatmentSeconds: () => 180,
    getNextPendingTreatmentIndex: (treatments, start) => (start < treatments.length ? start : -1),
    getActiveNeedleSafety: b => b?.needleSafety || null,
    maybeAutoMoveBedForNextTreatment: async () => {},
    clearingBedNumbers: new Set(),
    clearBed: async no => { calls.cleared.push(no); return true; },
    toLocalDateInputValue: () => '2026-12-03',
  };
  ctx.window.clearBed = ctx.clearBed;
  vm.createContext(ctx);
  vm.runInContext([
    extractFrom('async function completeLastTreatmentManually('),
    extractFrom('window.moveTreatment = async'),
    extractFrom('window.confirmClearBedNumber = async'),
  ].join('\n'), ctx);
  return { ctx, calls };
}

test("'이후 치료' on the last treatment completes the bed without confirmation", async () => {
  const bed = { treatments: ['전침', '핫팩', '물리치료', '습부항'], currentIndex: 3, running: false, complete: false, remaining: 180 };
  const { ctx, calls } = load(bed);
  await ctx.window.moveTreatment(5, 1);
  assert.equal(calls.confirms.length, 0);
  assert.equal(bed.complete, true);
  assert.equal(bed.running, false);
  assert.equal(bed.remaining, 0);
  assert.equal(bed.currentIndex, 3);
});

test("last treatment completes immediately even when confirmation would be declined", async () => {
  const bed = { treatments: ['핫팩', '습부항'], currentIndex: 1, running: false, complete: false, remaining: 180 };
  const { ctx, calls } = load(bed, { confirm: false });
  await ctx.window.moveTreatment(5, 1);
  assert.equal(calls.confirms.length, 0);
  assert.equal(calls.updates.length, 1);
  assert.equal(bed.complete, true);
});

test("'이후 치료' in the middle still just moves to the next treatment without asking", async () => {
  const bed = { treatments: ['전침', '핫팩', '습부항'], currentIndex: 0, running: false, complete: false };
  const { ctx, calls } = load(bed);
  await ctx.window.moveTreatment(5, 1);
  assert.equal(calls.confirms.length, 0);
  assert.equal(bed.currentIndex, 1);
  assert.equal(bed.complete, false);
});

test("the 이후 치료 button is no longer disabled on the last treatment", () => {
  assert.match(source, /<button class="timer-btn" onclick="moveTreatment\(\$\{bedNo\}, 1\)">이후 치료<\/button>/);
  assert.doesNotMatch(source, /moveTreatment\(\$\{bedNo\}, 1\)" \$\{concurrentEndIndex >= bed\.treatments\.length - 1/);
});

test('manual 베드 비우기 still waits for the needle count confirmation', async () => {
  const bed = { treatments: ['전침'], currentIndex: 0, complete: true,
    needleSafety: { insertedCount: 20, status: 'pending', treatmentIndex: 0 } };
  const { ctx, calls } = load(bed);
  assert.equal(await ctx.window.confirmClearBedNumber(7), false);
  assert.deepEqual(calls.cleared, []);
  assert.match(calls.toasts.at(-1), /침 20개 회수 확인 후 베드를 비워주세요/);
});

test('the nightly auto-clear does not look at the needle count', () => {
  const nightly = source.slice(source.indexOf('async function clearBedsLeftFromPreviousDate('), source.indexOf('let lastMidnightBedClearDate'));
  assert.match(nightly, /clearBed\(bedNo, visitDate\)/);
  assert.doesNotMatch(nightly, /needle|confirmClearBedNumber/i);
  const clearBedCode = extractFrom('window.clearBed = async');
  assert.doesNotMatch(clearBedCode, /needleSafety/);
});

test('beds with confirmed needles clear with the usual message', async () => {
  const bed = { treatments: ['전침'], currentIndex: 0, complete: true,
    needleSafety: { insertedCount: 20, status: 'matched', treatmentIndex: 0 } };
  const { ctx, calls } = load(bed);
  assert.equal(await ctx.window.confirmClearBedNumber(7), true);
  assert.equal(calls.toasts.at(-1), '7번 비우기 완료');
});
