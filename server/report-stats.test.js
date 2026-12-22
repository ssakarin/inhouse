'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { rangeFor, previousRange, reportFromSource, dashboardFromSource, followupWeeks, revenueMonths } = require('./report-stats');
const periods = require('../stats-periods');
const today = '2026-12-18';
const day = '2026-12-11';
const fixture = () => ({ manual: new Map(), bookings: new Map(), people: [], latest: { visits: '2026-12-17' } });
function person(key, history) {
  return { key, history, all: Object.keys(history).sort(), auto: false, doctor: 'test' };
}
function daily(source) {
  return reportFromSource(source, { period: 'day', anchor: day }, today).current;
}
test('calendar units include leap days, previous full week and calendar month, matching YTD', () => {
  assert.deepEqual(rangeFor({}, today), { period: 'week', start: '2026-12-07', end: '2026-12-13' });
  assert.equal(rangeFor({ period: 'week' }, '2026-12-14').end, '2026-12-13');
  assert.equal(rangeFor({ period: 'month' }, '2024-03-01').end, '2024-02-29');
  assert.equal(rangeFor({ period: 'quarter' }, today).start, '2026-07-01');
  assert.deepEqual(previousRange(rangeFor({ period: 'year' }, today)), { start: '2025-01-01', end: '2025-12-17' });
  assert.equal(rangeFor({ period: 'year' }, '2026-01-01').start, '2025-01-01');
  assert.equal(previousRange(rangeFor({ period: 'day', anchor: day }, today)).start, '2026-12-04');
  assert.throws(() => rangeFor({ start: '2026-02-30', end: day }));
  assert.throws(() => rangeFor({ start: '2025-01-01', end: day }));
});
test('the shared period picker steps by calendar unit or by exact window length', () => {
  assert.deepEqual(periods.preset('day', '2026-12-14'), { period: 'day', start: '2026-12-12', end: '2026-12-12' });
  assert.deepEqual(periods.preset('30', today), { period: '30', start: '2026-11-18', end: '2026-12-17' });
  assert.deepEqual(periods.step(periods.preset('30', today), -1, today), {
    period: 'custom',
    start: '2026-10-19',
    end: '2026-11-17'
  });
  assert.deepEqual(periods.step(periods.preset('month', '2024-04-05'), -1, today), {
    period: 'month',
    start: '2024-02-01',
    end: '2024-02-29'
  });
  assert.equal(periods.step(periods.preset('year', today), -1, today).end, '2025-12-31');
  assert.equal(periods.dashboardRange({ start: '2013-01-02', end: day }).start, '2013-01-02');
  assert.throws(() => periods.dashboardRange({ start: today, end: day }));
  assert.throws(() => periods.dashboardRange({ start: '2026-02-30', end: day }));
});
test('single-day dashboard includes only observed visits, bookings and responses, even for a custom range', () => {
  const src = fixture();
  const visit = { doctorName: 'A', treatments: ['침'] };
  src.people.push(
    person('["1","test"]', {
      '2026-11-20': { ...visit, visitType: '초진' },
      '2026-12-09': visit,
      [day]: {
        ...visit,
        doctorName: 'B',
        outcome: { score: 4 },
        totalFee: 100,
        timestamp: Date.parse(day + 'T02:00:00Z')
      },
      '2026-12-12': visit
    })
  );
  src.people.push(person('["2","second"]', { [day]: { ...visit, visitType: '초진' } }));
  src.people.push(person('other', { [day]: { chiefComplaint: '처방' } }));
  src.bookings.set(day, [
    { name: 'test', chartNo: '1', time: '10:00' },
    { name: 'unlinked', chartNo: '3' }
  ]);
  for (const range of [periods.preset('day', '2026-12-12'), periods.dashboardRange({ start: day, end: day })]) {
    const result = dashboardFromSource(src, range, today);
    const s = result.current;
    assert.equal(s.flow.visits, 3);
    assert.equal(s.flow.initial, 1);
    assert.equal(s.flow.prescription, 1);
    assert.equal(s.booking.attended, 1);
    assert.equal(s.booking.scheduled, 2);
    assert.equal(s.operations.bookedHours[10], 1);
    assert.equal(s.operations.attendedHours[10], 1);
    assert.equal(s.operations.hours[11], 1);
    assert.equal(s.outcome.better, 1);
    assert.equal(s.doctors.find((d) => d.name === 'A').scores, 1);
    assert.equal(s.doctors.find((d) => d.name === 'B').visits, 1);
    assert.equal(s.money.complete, true);
    assert.equal(s.money.total, 100);
    for (const key of ['previous', 'yearAgo', 'selected', 'next', 'trend']) assert.ok(!(key in result));
    assert.ok(!('retention' in s));
    assert.ok(!('returnByScore' in s.outcome));
    assert.ok(s.doctors.every((d) => !('thirdPct' in d)));
  }
  const period = dashboardFromSource(src, { start: '2026-12-07', end: day }, today);
  assert.equal(period.current.retention.eligible, 1);
  assert.equal(period.current.retention.second, 1);
  assert.equal(period.trend.length, 5);
  assert.equal(period.current.operations.weekdays.length, 2);
});
test('booking roster alone does not establish zero attendance or zero revenue', () => {
  const src = fixture();
  src.bookings.set(day, [{ name: 'test', chartNo: '1', time: '10:00' }]);
  const { current: s } = dashboardFromSource(src, { start: day, end: day }, today);
  assert.equal(s.booking.scheduled, 1);
  assert.equal(s.booking.attendancePct, null);
  assert.equal(s.booking.attended, null);
  assert.equal(s.operations.attendedHours, null);
  assert.equal(s.money.total, null);
  assert.equal(s.patients, null);
});
test('only fully blank clinic days warn, zero and partial charges count as recorded',()=>{
  const src=fixture();
  src.people.push(person('a',{[day]:{}}),person('b',{[day]:{}}));
  assert.deepEqual(daily(src).quality.partial,[day]);
  assert.equal(daily(src).money.total,null);
  src.manual.set(day,{nonCoveredAmount:0});
  assert.deepEqual(daily(src).quality.partial,[]);
  assert.equal(daily(src).money.total,0);
  src.manual.clear();
  src.people[0].history[day]={totalFee:0};
  assert.deepEqual(daily(src).quality.partial,[]);
  src.people[1].history[day]={insuredCopay:500,nonCoveredAmount:100};
  assert.equal(daily(src).money.total,600);
  assert.equal(daily(src).money.perVisit,300);
});
test('no data, partially recorded days and manual zeros stay distinct', () => {
  const src = fixture();
  assert.equal(daily(src).money.total, null);
  assert.equal(daily(src).booking.count, null);
  assert.deepEqual(daily(src).quality.missing, [day]);
  src.people.push(person('a', { [day]: { totalFee: 100, nonCoveredAmount: 15 } }), person('b', { [day]: {} }));
  let s = daily(src);
  assert.equal(s.money.total, 115);
  assert.equal(s.money.perVisit, 58);
  assert.deepEqual(s.quality.partial, []);
  assert.equal(s.quality.coveragePct, 50);
  src.manual.set(day, {
    patientCount: 2,
    insuredCopay: 0,
    autoAmount: 0,
    nonCoveredAmount: 0,
    claimAmount: 0,
    attendedCount: 0,
    appointmentCount: 0
  });
  s = daily(src);
  assert.equal(s.money.total, 0);
  assert.equal(s.money.complete, true);
  assert.equal(s.booking.count, 0);
  assert.equal(s.booking.attendancePct, null);
});
test('21-day cohort uses initial doctor, day 20 included, prescription and day 21 excluded, no fake zero', () => {
  const src = fixture(),
    first = '2026-11-20';
  src.people.push(
    person('a', {
      [first]: { doctorName: 'A', visitType: '재초진', treatments: ['복추'] },
      '2026-11-21': { chiefComplaint: '-처방-' },
      '2026-12-10': { doctorName: 'B' },
      [day]: { doctorName: 'B' }
    })
  );
  let s = daily(src);
  assert.equal(s.retention.eligible, 1);
  assert.equal(s.retention.second, 1);
  assert.equal(s.retention.third, 0);
  assert.equal(s.retention.treatments[0].name, '추나');
  assert.equal(s.doctors.find((r) => r.name === 'A').returnPct, 100);
  assert.equal(s.retention.unknown.eligible, 1);
  src.latest.visits = '2026-12-09';
  s = daily(src);
  assert.equal(s.retention.returnPct, null);
  assert.equal(s.retention.pending, 1);
});
test('roster duplicates and unresolved identity never imply a confirmed no-show', () => {
  const src = fixture();
  const a = JSON.stringify(['1', 'test']);
  src.people.push(person(a, { '2026-12-04': { visitType: '초진' }, [day]: {} }));
  src.bookings.set(day, [
    { name: 'test', chartNo: '1', time: '10:00' },
    { name: 'unlinked', chartNo: '9' }
  ]);
  let s = daily(src);
  assert.equal(s.booking.attended, 1);
  assert.equal(s.booking.unmatched, 1);
  assert.equal(s.booking.noShow, null);
  assert.equal(s.operations.weekdays[0].attended[10], 1);
  src.people.push(person(a, { [day]: {} }));
  s = daily(src);
  assert.equal(s.booking.unmatched, 2);
  assert.equal(s.booking.attended, 0);
});
test('booking conversion is based on a subsequent roster, includes the seventh day', () => {
  const src = fixture();
  src.people.push(person('["1","test"]', { '2026-11-20': { visitType: '초진' }, '2026-11-27': {} }));
  src.bookings.set('2026-11-27', [{ name: 'test', chartNo: '1' }]);
  assert.equal(daily(src).retention.booked.return7Pct, 100);
});
test('outcome history starts on rollout, excludes first treatment, uses previous doctor and full seven days', () => {
  const src = fixture();
  const v = (doctorName, score) => ({ doctorName, treatments: ['침'], outcome: { score } });
  src.people.push(
    person('a', { '2026-12-08': v('A', 4), '2026-12-10': v('B', 2), [day]: v('C', 1), '2026-12-12': v('C', null) })
  );
  src.people.push(person('b', { [day]: v('A', 5) }));
  const result = daily(src);
  assert.equal(result.outcome.eligible, 1);
  assert.equal(result.outcome.worse, 1);
  assert.equal(result.outcome.consecutive, 1);
  assert.equal(result.doctors.find((d) => d.name === 'B').scores, 1);
  assert.equal(result.outcome.returnByScore.worse.eligible, 0);
  assert.equal(reportFromSource(src, { period: 'day', anchor: '2026-12-08' }, today).current.outcome.eligible, 0);
  src.latest.visits = '2026-12-18';
  assert.equal(
    reportFromSource(src, { period: 'day', anchor: day }, '2026-12-19').current.outcome.returnByScore.worse
      .returned,
    1
  );
});

test('manual non-covered entry only preserves the underlying base fee', () => {
  const src = fixture();
  src.people.push(person('x', { [day]: { totalFee: 1000, nonCoveredAmount: 150 } }));
  src.manual.set(day, { nonCoveredAmount: 75 });
  assert.equal(daily(src).money.total, 1075);
  src.manual.set(day, { nonCoveredAmount: 0 });
  assert.equal(daily(src).money.total, 1000);
});
test('dashboard requires admin access and only accepts read-only analytics queries', async () => {
  const { handle } = require('./report-api');
  const url = '/api/reports/dashboard';
  async function call(method, path, authorized = true) {
    const res = { setHeader() {} };
    const handled = await handle({ method, url: path }, res, path.split('?')[0], {
      adminAccess: { authorized: () => authorized },
      jsonResponse: (r, status) => {
        r.status = status;
      }
    });
    return handled ? res.status : null;
  }
  assert.equal(await call('GET', url, false), 403);
  assert.equal(await call('POST', url), 405);
  assert.equal(await call('GET', url + '?period=invalid'), 400);
  assert.equal(await call('GET', url + '?token=x'), 400);
  for (const view of ['/api/reports/followup-weeks', '/api/reports/revenue-months']) {
    assert.equal(await call('GET', view, false), 403);
    assert.equal(await call('POST', view), 405);
    assert.equal(await call('GET', view + '?start=2026-12-01'), 400);
  }
  for (const method of ['GET', 'POST']) {
    assert.equal(await call(method, '/api/reports/archive'), null);
  }
});

test('weekly follow-up gives finished weeks a rate and running weeks a count against the usual pace', () => {
  const src = fixture();
  const first = { visitType: '초진' };
  const add = (key, ...days) =>
    src.people.push(person(key, Object.fromEntries(days.map((d, i) => [d, i ? {} : first]))));
  // Finished cohorts: half return after two days, the other half on day ten.
  add('a', '2026-11-09', '2026-11-11', '2026-11-13');
  add('b', '2026-11-09', '2026-11-19');
  // Last week: one return within seven days. Today's visit is not counted yet.
  add('c', '2026-12-07', '2026-12-09');
  add('d', '2026-12-12', today);
  // This week: observed for three days.
  add('e', '2026-12-14');
  const { weeks, usual, through, recent } = followupWeeks(src, today);
  assert.equal(through, '2026-12-17');
  // Three started within the open window; one has returned, and today's visit is not counted.
  assert.deepEqual(recent, { start: '2026-11-27', end: '2026-12-17', initial: 3, returnPct: 33.33, thirdPct: 0 });
  assert.equal(weeks.length, 8);
  assert.deepEqual([usual.initial, usual.second7, usual.second21, usual.third14], [2, 50, 100, 50]);
  const [now, last] = weeks;
  assert.deepEqual([now.start, now.initial, now.ended], ['2026-12-14', 1, false]);
  assert.deepEqual(now.second7, { done: false, count: 0, pct: null, expected: 0.5 });
  assert.deepEqual([last.initial, last.ended], [2, true]);
  assert.deepEqual(last.second7, { done: false, count: 1, pct: null, expected: 1 });
  const finished = weeks.find((w) => w.start === '2026-11-09');
  assert.deepEqual(finished.second7, { done: true, count: 1, pct: 50, expected: null });
  assert.equal(finished.second21.pct, 100);
  assert.equal(weeks.find((w) => w.start === '2026-11-30').second7.pct, null);
  src.latest.visits = '2026-12-12';
  assert.equal(followupWeeks(src, '2026-12-14').weeks[0].ended, true);
  // A stale database never turns unrecorded days into missing returns.
  src.latest.visits = '2026-12-09';
  assert.equal(followupWeeks(src, today).weeks[0].start, '2026-12-07');
  assert.equal(followupWeeks(src, today).weeks[0].initial, 1);
});

test('monthly revenue starts with the manual ledger and prefers its amounts', () => {
  const visit = (date, insuredCopay) => ({ date, visits: 3, insuredCopay, claimAmount: 20, nonCoveredAmount: 0, autoAmount: 0 });
  const visits = [visit('2026-09-30', 1), visit('2026-10-01', 2), visit('2026-11-02', 3), visit(today, 4)];
  const manual = [{ date: '2026-10-05' }, { date: '2026-11-02', insuredCopay: 50, nonCoveredAmount: 30, patientCount: 7, newPatientCount: 1 }];
  const { months, recent } = revenueMonths(visits, manual, today);
  assert.deepEqual(months.map((m) => [m.month, m.revenue, m.patients]), [['2026-10', 22, 3], ['2026-11', 100, 7], ['2026-12', 24, 3]]);
  assert.deepEqual(recent.map((r) => r.date), ['2026-11-02', today]);
  assert.deepEqual(revenueMonths(visits, [], today).months, []);
});

test('worse answers marked as patient reason are counted apart without changing the better rate', () => {
  const src = fixture();
  const v = (score, patientReason) => ({ doctorName: 'A', treatments: ['침'], outcome: { score, patientReason } });
  src.people.push(person('a', { '2026-12-10': v(4), [day]: v(2, true) }));
  src.people.push(person('b', { '2026-12-10': v(4), [day]: v(1) }));
  src.people.push(person('c', { '2026-12-10': v(4), [day]: v(5, true) }));
  const { outcome } = daily(src);
  assert.deepEqual([outcome.scored, outcome.worse, outcome.worsePatientReason, outcome.better], [3, 2, 1, 1]);
});
