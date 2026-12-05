const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Fairness = require('./holiday-leave-fairness');
const Calendar = require('./clinic-calendar');
const source = fs.readFileSync('index.html', 'utf8');
const context = { window: {}, Date };
vm.createContext(context);
vm.runInContext(source.slice(source.indexOf('  function normalizeNurseMonthlyLeaveDates'), source.indexOf('  window.openNurseMonthlySchedule')), context);
const planned = (nurse, day) => context.getNursePlannedDateLeave(nurse, new Date(`${day}T12:00:00`));
const records = nurse => Fairness.records(nurse, Calendar.holidays, planned);
const rank = (entries, week = '2027-03-01', today = '2027-03-01') => Fairness.ranking(entries, week, today, Calendar.holidays, planned);
const nurse = (name, schedule = {}, extra = {}) => ({ name, role: 'treatment', scheduleByDate: schedule, ...extra });

test('actual 2027 Seollal leave gives B and C priority for March 1 week', () => {
  const a = nurse('간호사 A', { '2027-02-10': 'monthly' });
  const entries = [['a', a], ['b', nurse('간호사 B')], ['c', nurse('간호사 C')]];
  const result = rank(entries);
  assert.deepEqual(result.map(r => [r.id, r.rank, r.used]), [['b', 1, 0], ['c', 1, 0], ['a', 3, 1]]);
  entries[1][1].scheduleByDate['2027-03-02'] = 'monthly';
  const next = rank(entries, '2027-05-03', '2027-05-03');
  assert.deepEqual(next.map(r => [r.id, r.rank, r.used]), [['c', 1, 0], ['a', 2, 1], ['b', 3, 1]]);
});

test('future reservations count before the target week, current week does not', () => {
  const rows = rank([['a', nurse('A', { '2027-02-10': 'monthly', '2027-03-02': 'monthly' })]], '2027-03-01', '2026-12-05');
  assert.equal(rows[0].used, 0);
  assert.equal(rows[0].reserved, 1);
});

test('ordinary weeks, clinic closed days and Sundays do not count', () => {
  assert.deepEqual(records(nurse('A', { '2027-02-08': 'monthly', '2027-02-14': 'monthly', '2027-02-17': 'monthly' })), []);
});

test('substitute holiday is open and counts; month boundary uses Monday week', () => {
  assert.equal(records(nurse('A', { '2027-02-09': 'monthly' }))[0].units, 1);
  assert.equal(Fairness.week('2026-10-01'), '2026-09-28');
  assert.equal(Fairness.holidayWeek('2026-10-01', { '2026-09-28': '공휴일' }), true);
});

test('ordinary full leave requires opt in; half leave counts one', () => {
  assert.deepEqual(records(nurse('A', { '2027-02-10': 'full' })), []);
  const a = nurse('A', { '2027-02-10': 'am', '2027-02-11': 'full' }, { holidayExtraLeaveByDate: { '2027-02-10': { included: true }, '2027-02-11': { included: true } } });
  assert.deepEqual(records(a).map(r => r.units), [1, 1]);
});

test('monthly leave can be excluded and cancelled leave stops counting', () => {
  const a = nurse('A', { '2027-02-10': 'monthly' }, { holidayExtraLeaveByDate: { '2027-02-10': { included: false } } });
  assert.deepEqual(records(a), []);
  a.holidayExtraLeaveByDate['2027-02-10'].included = true;
  a.scheduleByDate['2027-02-10'] = 'work';
  assert.deepEqual(records(a), []);
});

test('legacy monthly editor records count only once, date overrides win', () => {
  const a = nurse('A', {}, { leaveByDate: { '2027-02-10': 'monthly' }, monthlyLeaveDates: ['2027-02-10'] });
  assert.equal(records(a).length, 1);
  a.scheduleByDate['2027-02-10'] = 'work';
  assert.deepEqual(records(a), []);
});

test('morning and afternoon roles are ranked separately', () => {
  const rows = rank([['a', nurse('A', { '2027-02-10': 'monthly' })], ['b', nurse('B', {}, { role: 'morning' })], ['c', nurse('C', {}, { role: 'afternoon' })]]);
  assert.deepEqual(rows.map(r => r.rank), [1, 1, 1]);
});

test('record updates persist exclusion and reason without changing work schedule', async () => {
  const a = nurse('A', { '2027-02-10': 'monthly' });
  const staff = new Map([['a', a]]);
  const writes = [];
  const c = { window: {}, console, HolidayLeaveFairness: Fairness, getClinicPublicHolidays: () => Calendar.holidays,
    staffByType: { nurses: staff }, staffScheduleSaving: new Set(), showToast() {}, renderStaffSchedule() {},
    updateLocalNodeChild: async (...args) => writes.push(args) };
  vm.createContext(c);
  const start = source.indexOf('  window.saveHolidayExtraLeave =');
  vm.runInContext(source.slice(start, source.indexOf('  function renderStaffSchedule(', start)), c);
  await c.window.saveHolidayExtraLeave('a', '2027-02-10', false, 'B에게 양보');
  assert.equal(writes[0][0], 'staff/nurses');
  assert.equal(staff.get('a').holidayExtraLeaveByDate['2027-02-10'].reason, 'B에게 양보');
  assert.deepEqual(records(staff.get('a')), []);
  assert.deepEqual(staff.get('a').scheduleByDate, a.scheduleByDate);
});

test('failed save keeps previous record and releases saving lock', async () => {
  const a = nurse('A', { '2027-02-10': 'monthly' });
  const locks = new Set();
  const staff = new Map([['a', a]]);
  const messages = [];
  const c = { window: {}, console: { error() {} }, HolidayLeaveFairness: Fairness, getClinicPublicHolidays: () => Calendar.holidays,
    staffByType: { nurses: staff }, staffScheduleSaving: locks, showToast: msg => messages.push(msg), renderStaffSchedule() {},
    updateLocalNodeChild: async () => { throw new Error('offline'); } };
  vm.createContext(c);
  const start = source.indexOf('  window.saveHolidayExtraLeave =');
  vm.runInContext(source.slice(start, source.indexOf('  function renderStaffSchedule(', start)), c);
  await c.window.saveHolidayExtraLeave('a', '2027-02-10', false);
  assert.equal(staff.get('a'), a);
  assert.equal(locks.size, 0);
  assert.match(messages[0], /저장 실패/);
});

test('all inline application scripts parse', () => {
  for (const match of source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (/\bsrc=/.test(match[1]) || /application\/ld\+json/.test(match[1])) continue;
    const code = match[2].replace(/^\s*import\s.+?;\s*$/gm, '');
    new vm.Script(code);
  }
});

test('calendar renders actual March priorities, explicit exclusion and escaped reasons', () => {
  const entries = [['a', nurse('A', { '2027-02-10': 'monthly', '2027-03-02': 'monthly' }, { holidayExtraLeaveByDate: { '2027-03-02': { included: true, reason: '<사유>' } } })], ['b', nurse('B')]];
  const escapeHtml = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
  const c = { window: {}, Date, HolidayLeaveFairness: Fairness, getClinicPublicHolidays: () => Calendar.holidays,
    getSortedStaff: () => entries, getNurseRole: data => data.role, getTodayKey: () => '2026-12-05', getNursePlannedDateLeave: context.getNursePlannedDateLeave,
    staffByType: { nurses: new Map(entries) }, formatNurseLeaveDate: context.formatNurseLeaveDate, escapeHtml };
  vm.createContext(c);
  const start = source.indexOf('  function getHolidayLeaveRecords');
  vm.runInContext(source.slice(start, source.indexOf('  window.saveHolidayExtraLeave =', start)), c);
  const html = c.renderHolidayLeaveFairness(2027, 3, '2026-12-05');
  assert.match(html, /2027-03-01 ~ 2027-03-06/);
  assert.match(html, /<summary>공휴일 주간 월차 우선순위<\/summary>/);
  assert.doesNotMatch(html, /<p>/);
  const december = c.renderHolidayLeaveFairness(2026, 12, '2026-12-05');
  assert.match(december, /12-25 크리스마스/);
  assert.match(december, /2026-12-28 ~ 2027-01-02/);
  assert.match(december, /01-01 새해첫날/);
  assert.match(html, /<td>1순위<\/td><td title="기록 없음">B<\/td>/);
  assert.match(html, /&lt;사유&gt;/);
  assert.doesNotMatch(html, /<사유>/);
  const editor = c.renderHolidayLeaveEditor('nurses', 'a', entries[0][1], '2027-03-02');
  assert.match(editor, /우선 대상: B/);
  assert.match(editor, /type="checkbox" checked/);
  entries[0][1].holidayExtraLeaveByDate['2027-03-02'].included = false;
  assert.doesNotMatch(c.renderHolidayLeaveEditor('nurses', 'a', entries[0][1], '2027-03-02'), /type="checkbox" checked/);
});
