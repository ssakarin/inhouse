'use strict';
// A report is a point-in-time read of the clinic DB. Never start the HTTP
// application, run migrations or call the scheduling/Google integrations here.
const calendar = require('../clinic-calendar');
const revenue = require('../recent-revenue');
const { shift, isWorkday } = calendar;
const { normalizeOutcome, OUTCOME_START_DATE } = require('../outcome-scores');
const { patientsOf } = require('../appointment-import');
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');

const numeric = (v) => v !== '' && v != null && Number.isFinite(+v);
const ratio = (n, d) => (d ? Math.round((10000 * n) / d) / 100 : null);
const { valid, dayOfWeek, diff, rangeFor, previousRange, dashboardRange } = require('../stats-periods');
function dates(start, end) {
  const out = [];
  for (let d = start; d <= end; d = shift(d, 1)) out.push(d);
  return out;
}
const norm = (s) =>
  String(s || '')
    .normalize('NFC')
    .trim()
    .replace(/\s+/g, ' ');
const identity = (p) => JSON.stringify([norm(p.chartNo).replace(/\.0$/, ''), norm(p.name)]);
const maxDate = (a, b) => (!a || a < b ? b : a);
const feeKeys = ['insuredCopay', 'claimAmount', 'nonCoveredAmount', 'autoAmount'];
function getData(db, decrypt, from, to, today, useDaily) {
  const decode = (row) => JSON.parse(decrypt(row.data_json));
  const latest = db
    .prepare(
      'SELECT MAX(visit_date) visits, MAX(visit_date) FILTER(WHERE total_fee IS NOT NULL) fees FROM patient_visits WHERE visit_date<=?'
    )
    .get(today);
  latest.manual = db.prepare('SELECT MAX(date) d FROM daily_clinic_metrics').get().d;
  latest.bookings = db.prepare('SELECT MAX(date) d FROM appointment_snapshots').get().d;
  for (const field of Object.keys(latest)) if (!valid(latest[field])) latest[field] = null;
  const rows = (table) =>
    db.prepare('SELECT date,data_json FROM ' + table + ' WHERE date BETWEEN ? AND ? ORDER BY date').all(from, to);
  const manual = useDaily ? new Map(rows('daily_clinic_metrics').map((r) => [r.date, decode(r)])) : new Map();
  const bookings = new Map(rows('appointment_snapshots').map((r) => [r.date, patientsOf(decode(r))]));
  // Match using the same chart + normalized name rule as listUpcomingAppointments.
  const people = [];
  for (const row of db.prepare('SELECT data_json FROM patients').iterate()) {
    const p = decode(row);
    const history = p.visitHistory || {};
    const all = [...new Set([...(p.visitDates || []), ...Object.keys(history)])]
      .filter((d) => typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d))
      .sort();
    people.push({
      key: identity(p),
      all,
      history: all.at(-1) >= from ? history : {},
      doctor: norm(p.doctorName),
      auto: /자동차|자보/.test(p.insuranceType || p.insurance_type || p['보험종별'] || '')
    });
  }
  return { people, manual, bookings, latest };
}

function buildIndex({ people, manual, bookings, latest }, from, to, followup = true) {
  const daily = new Map(),
    byKey = new Map(),
    events = [],
    outcomes = [];
  for (const p of people) delete p.booked;
  const fresh = () => ({
    visits: 0,
    core: 0,
    initial: 0,
    covered: 0,
    nonCovered: 0,
    base: 0,
    copay: 0,
    claim: 0,
    auto: 0,
    hasExtra: false,
    hasClaim: false,
    hasCopay: false,
    signed: 0,
    eligible: 0,
    hours: Array(24).fill(0),
    missingTime: 0,
    entries: []
  });
  for (const date of dates(from, to)) daily.set(date, fresh());
  let id = 0;
  for (const person of people) {
    const { all, history, key } = person;
    person.id = ++id;
    byKey.set(key, byKey.has(key) ? null : person);
    if (!all.length || all.at(-1) < from) continue;
    const explicit = all.filter((d) =>
      String(history[d]?.visitType || '')
        .replace(/\s/g, '')
        .includes('초진')
    );
    const initial = new Set(explicit.length ? explicit : [all[0]]);
    const core = all.filter(
      (d) => !['처방', '-처방-'].includes(String(history[d]?.chiefComplaint || '').replace(/\s/g, ''))
    );
    const index = new Map(core.map((d, i) => [d, i]));
    let previousTreatment = null,
      previousScore = null;
    for (const d of all) {
      if (d > to) break;
      const v = history[d] || {},
        day = daily.get(d);
      const treated = index.has(d) && Array.isArray(v.treatments) && v.treatments.length > 0;
      const answer = normalizeOutcome(v.outcome),
        score = answer?.score;
      const doctor = norm(v.doctorName) || person.doctor || '미지정';
      if (day) {
        const i = index.get(d),
          isCore = i != null;
        const isNew = isCore && initial.has(d);
        const hasFee = numeric(v.totalFee),
          fee = hasFee ? +v.totalFee : (Number(v.insuredCopay) || 0) + (person.auto ? 0 : Number(v.claimAmount) || 0);
        const extra = numeric(v.nonCoveredAmount) ? +v.nonCoveredAmount : 0;
        const auto = person.auto;
        day.visits++;
        day.core += +isCore;
        day.initial += +isNew;
        day.covered += +hasFee;
        day.base += fee;
        day.nonCovered += extra;
        day.hasExtra ||= numeric(v.nonCoveredAmount);
        day.hasClaim ||= !auto && numeric(v.claimAmount);
        day.hasCopay ||= numeric(v.insuredCopay);
        if (auto) day.auto += fee;
        else day.claim += Number(v.claimAmount) || 0;
        day.copay += Number(v.insuredCopay) || 0;
        if (
          numeric(v.timestamp) &&
          +v.timestamp > 0 &&
          Number.isFinite(new Date(+v.timestamp).getTime()) &&
          calendar.seoul(new Date(+v.timestamp)).date === d
        )
          day.hours[new Date(+v.timestamp + 32400000).getUTCHours()]++;
        else day.missingTime++;
        const treatments = Array.isArray(v.treatments) ? v.treatments : [];
        day.entries.push({
          id,
          doctor,
          isCore,
          isNew,
          hasFee,
          amount: fee + extra,
          first: isCore && i === 0,
          recovered: isCore && i > 0 && diff(core[i - 1], d) > 90,
          chuna: treatments.some((t) => /^(단추|복추|추나|단순추나|복잡추나)$/.test(t)),
          pharma: treatments.some((t) => String(t).includes('약침'))
        });
        if (isNew && followup) {
          const { chuna, pharma } = day.entries.at(-1);
          const treatment = chuna ? (pharma ? '추나+약침' : '추나') : pharma ? '약침' : '일반진료';
          const limit = shift(d, 20);
          let visits = 0,
            amount = 0,
            covered = 0;
          for (let j = i; j < core.length && core[j] <= limit; j++) {
            const item = history[core[j]] || {};
            visits++;
            if (numeric(item.totalFee)) {
              covered++;
              amount += Number(item.totalFee) + (Number(item.nonCoveredAmount) || 0);
            }
          }
          events.push({
            date: d,
            person,
            doctor,
            treatment,
            visits,
            covered,
            amount,
            next: core[i + 1],
            third: core[i + 2],
            fourth: core[i + 3]
          });
        }
        if (treated && previousTreatment && d >= OUTCOME_START_DATE) {
          day.eligible++;
          if (score) {
            day.signed++;
            outcomes.push({
              date: d,
              score,
              patientReason: !!answer.patientReason,
              doctor: previousTreatment.doctor,
              next: core[i + 1],
              consecutive: score <= 2 && previousScore != null && previousScore <= 2
            });
          }
        }
      }
      if (treated) {
        previousTreatment = { doctor };
        previousScore = score || null;
      }
    }
  }
  for (const [d, list] of bookings) {
    const day = daily.get(d);
    if (!day) continue;
    day.booking = { count: list.length, attended: 0, unmatched: 0 };
    day.bookedHours = Array(24).fill(0);
    day.attendedHours = Array(24).fill(0);
    for (const b of list) {
      const hour = /^([01]\d|2[0-3]):/.test(b.time) ? Number(b.time.slice(0, 2)) : null;
      if (hour != null) day.bookedHours[hour]++;
      const p = byKey.get(identity(b));
      if (!p) {
        day.booking.unmatched++;
        continue;
      }
      (p.booked ||= new Set()).add(d);
      if (p.all.includes(d)) {
        day.booking.attended++;
        if (hour != null) day.attendedHours[hour]++;
      }
    }
  }
  for (const [d, day] of daily) {
    const m = manual.get(d) || {};
    const hasManual = feeKeys.some((k) => numeric(m[k]));
    const hasMoney = hasManual || day.covered > 0 || day.hasExtra || day.hasClaim || day.hasCopay;
    day.manual = hasManual;
    day.count = numeric(m.patientCount) ? +m.patientCount : day.visits;
    day.active = day.visits > 0 || day.count > 0 || feeKeys.some((k) => m[k] > 0);
    day.extra = numeric(m.nonCoveredAmount) ? +m.nonCoveredAmount : day.hasExtra ? day.nonCovered : null;
    // Apply only populated overrides. A manual non-covered value must not
    // erase an existing total when the board has no copay/claim split.
    const split = day.copay + day.claim + day.auto;
    const base = day.base;
    const remainder = base - split;
    day.copay = numeric(m.insuredCopay) ? +m.insuredCopay : day.hasCopay ? day.copay : null;
    day.claim = numeric(m.claimAmount) ? +m.claimAmount : day.hasClaim ? day.claim : null;
    day.auto = numeric(m.autoAmount) ? +m.autoAmount : day.covered ? day.auto : null;
    const allBase = ['insuredCopay', 'claimAmount', 'autoAmount'].every((k) => numeric(m[k]));
    const changedBase = ['insuredCopay', 'claimAmount', 'autoAmount'].some((k) => numeric(m[k]));
    const uncertain = changedBase && !allBase && remainder !== 0;
    day.money = hasMoney
      ? (day.copay ?? 0) +
        (day.claim ?? 0) +
        (day.auto ?? 0) +
        (allBase || uncertain ? 0 : remainder) +
        (day.extra ?? 0)
      : null;
    // Explicit zero is a recorded amount. Only a whole day without any amount is missing.
    day.complete = hasMoney;
    if (hasMoney) {
      day.extra ??= 0;
      day.copay ??= 0;
      day.claim ??= 0;
      day.auto ??= 0;
    }
    day.cancelled = m.cancelledCount ?? null;
    day.noShow = m.noShowCount ?? null;
    // Manual aggregates are useful for days without a roster but cannot establish a patient link.
    if (!day.booking && numeric(m.appointmentCount) && numeric(m.attendedCount))
      day.booking = { count: +m.appointmentCount, attended: +m.attendedCount, unmatched: 0, manual: true };
  }
  return { daily, events, outcomes, latest, bookings };
}

function funnel() {
  return { eligible: 0, second: 0, third: 0, fourth: 0, within7: 0 };
}
function addEvent(group, event) {
  const within = (d, n) => Boolean(d && d <= shift(event.date, n));
  group.eligible++;
  group.second += +within(event.next, 20);
  group.third += +within(event.third, 20);
  group.fourth += +within(event.fourth, 20);
  group.within7 += +within(event.next, 7);
}
function rates(g) {
  return {
    ...g,
    returnPct: ratio(g.second, g.eligible),
    thirdPct: ratio(g.third, g.eligible),
    return7Pct: ratio(g.within7, g.eligible)
  };
}
function cohort(idx, start, end, through) {
  const total = funnel(),
    booked = funnel(),
    without = funnel(),
    unknown = funnel(),
    doctors = new Map();
  const treatments = new Map();
  let pending = 0,
    visits = 0,
    covered = 0,
    amount = 0;
  for (const e of idx.events) {
    if (e.date < start || e.date > end) continue;
    if (!through || shift(e.date, 20) > through) {
      pending++;
      continue;
    }
    addEvent(total, e);
    visits += e.visits;
    covered += e.covered;
    amount += e.amount;
    if (!treatments.has(e.treatment)) treatments.set(e.treatment, funnel());
    addEvent(treatments.get(e.treatment), e);
    if (!doctors.has(e.doctor)) doctors.set(e.doctor, funnel());
    addEvent(doctors.get(e.doctor), e);
    const follow = dates(shift(e.date, 1), shift(e.date, 7));
    const found = follow.some((d) => e.person.booked?.has(d));
    const known = follow.every((d) => idx.bookings.has(d) || (!idx.daily.get(d)?.active && !isWorkday(d)));
    addEvent(found ? booked : known ? without : unknown, e);
  }
  return {
    start,
    end,
    through,
    pending,
    visits,
    covered,
    amount: covered ? amount : null,
    treatments: [...treatments].map(([name, g]) => ({ name, ...rates(g) })),
    ...rates(total),
    booked: rates(booked),
    without: rates(without),
    unknown: rates(unknown),
    doctors: [...doctors].map(([name, v]) => ({ name, ...rates(v) }))
  };
}

function summarize(idx, { start, end }, today, followup = true) {
  const { daily, latest } = idx;
  const ds = dates(start, end),
    rows = ds.map((d) => daily.get(d)),
    active = rows.filter((r) => r.active);
  const sum = (key, rs = rows) => rs.reduce((n, r) => n + (r[key] ?? 0), 0);
  const through = latest.visits && latest.visits < today ? latest.visits : shift(today, -1);
  const missing = ds.filter((d) => isWorkday(d) && !daily.get(d).active);
  const partial = ds.filter((d) => daily.get(d).active && !daily.get(d).complete);
  const noRoster = ds.filter(
    (d) =>
      daily.get(d).active && (!daily.get(d).booking || (!daily.get(d).visits && !daily.get(d).booking?.manual))
  );
  const people = new Set(),
    all = new Set(),
    docs = new Map();
  let first = 0,
    recovered = 0;
  const doctor = (name) => {
    if (!docs.has(name))
      docs.set(name, {
        name,
        visits: 0,
        initial: 0,
        days: new Set(),
        covered: 0,
        revenue: 0,
        scores: 0,
        better: 0
      });
    return docs.get(name);
  };
  for (const d of ds)
    for (const e of daily.get(d).entries) {
      all.add(e.id);
      if (e.isCore && !people.has(e.id)) {
        people.add(e.id);
        first += +e.first;
        recovered += +e.recovered;
      }
      const doc = doctor(e.doctor);
      doc.visits++;
      doc.initial += +e.isNew;
      doc.days.add(d);
      doc.covered += +e.hasFee;
      doc.revenue += e.amount;
    }
  const late = followup
    ? cohort(idx, shift(start, -21), shift(end, -21), through && through < end ? through : end)
    : null;
  const flow = {
    visits: sum('visits'),
    core: sum('core'),
    initial: sum('initial'),
    unique: all.size,
    coreUnique: people.size,
    first,
    recovered,
    continuing: people.size - first - recovered,
    chuna: 0,
    pharma: 0,
    prescription: sum('visits') - sum('core')
  };
  for (const r of rows)
    for (const e of r.entries) {
      flow.chuna += +e.chuna;
      flow.pharma += +e.pharma;
    }
  const outcome = {
    start: OUTCOME_START_DATE,
    eligible: sum('eligible'),
    scored: sum('signed'),
    better: 0,
    same: 0,
    worse: 0,
    // 환자사유(N)로 표시한 악화. worse에 포함된 수이며 호전율 계산은 바꾸지 않는다.
    worsePatientReason: 0,
    consecutive: 0,
    scores: [0, 0, 0, 0, 0],
    returnByScore: {}
  };
  for (const group of ['better', 'same', 'worse']) outcome.returnByScore[group] = { eligible: 0, returned: 0 };
  for (const o of idx.outcomes) {
    if (o.date < start || o.date > end) continue;
    const group = o.score >= 4 ? 'better' : o.score === 3 ? 'same' : 'worse';
    outcome[group]++;
    outcome.worsePatientReason += +(group === 'worse' && o.patientReason);
    outcome.scores[o.score - 1]++;
    outcome.consecutive += +o.consecutive;
    const doc = doctor(o.doctor);
    doc.scores++;
    doc.better += +(group === 'better');
    if (followup && through && shift(o.date, 7) <= through) {
      const v = outcome.returnByScore[group];
      v.eligible++;
      if (o.next && o.next <= shift(o.date, 7)) v.returned++;
    }
  }
  outcome.inputPct = ratio(outcome.scored, outcome.eligible);
  outcome.betterPct = ratio(outcome.better, outcome.scored);
  if (late) for (const g of late.doctors) doctor(g.name);
  if (!followup) delete outcome.returnByScore;
  const doctors = [...docs.values()]
    .map((r) => {
      const matched = late?.doctors.find((g) => g.name === r.name);
      return {
        ...r,
        days: r.days.size,
        revenue: r.covered ? r.revenue : null,
        ...(late && {
          eligible: matched?.eligible || 0,
          returnPct: matched?.returnPct ?? null,
          thirdPct: matched?.thirdPct ?? null
        })
      };
    })
    .sort((a, b) => b.visits - a.visits);
  if (late) delete late.doctors;
  const matched = active.filter((r) => r.booking && (r.visits || r.booking.manual)),
    roster = matched.map((r) => r.booking);
  const recorded = (key) => (active.some((r) => r[key] != null) ? sum(key, active) : null);
  const count = matched.length ? sum('count', roster) : null,
    attended = matched.length ? sum('attended', roster) : null;
  const booking = {
    days: matched.length,
    count,
    attended,
    unmatched: sum('unmatched', roster),
    notConfirmed: count == null || attended > count ? null : count - attended,
    attendancePct: ratio(attended, count),
    sharePct: matched.length ? ratio(attended, sum('count', matched)) : null,
    manualDays: roster.filter((r) => r.manual).length,
    noShow: recorded('noShow'),
    cancelled: recorded('cancelled'),
    noShowDays: active.filter((r) => r.noShow != null).length,
    cancelDays: active.filter((r) => r.cancelled != null).length
  };
  const validMoney = active.filter((r) => r.money != null),
    full = active.filter((r) => r.complete);
  const money = {
    total: validMoney.length ? sum('money', validMoney) : null,
    nonCovered: recorded('extra'),
    insuredCopay: recorded('copay'),
    claimAmount: recorded('claim'),
    autoAmount: recorded('auto'),
    days: validMoney.length,
    completeDays: full.length,
    manualDays: sum('manual', active),
    perVisit: full.length && sum('count', full) ? Math.round(sum('money', full) / sum('count', full)) : null,
    perDay: full.length ? Math.round(sum('money', full) / full.length) : null,
    complete: !!active.length && !partial.length && !missing.length && end < today
  };
  const hours = Array.from({ length: 24 }, (_, i) => sumHours(rows, i));
  const peak = Math.max(...hours);
  return {
    start,
    end,
    days: active.length,
    patients: active.length ? sum('count', active) : null,
    flow,
    money,
    booking,
    outcome,
    ...(late && { retention: late }),
    doctors,
    operations: { hours, missingTime: sum('missingTime'), peakHour: peak ? hours.indexOf(peak) : null, peak },
    quality: {
      missing,
      partial,
      noRoster,
      covered: sum('covered'),
      coveragePct: ratio(sum('covered'), flow.visits),
      ongoing: end >= today,
      manualOnlyDays: active.filter((r) => !r.visits).length
    }
  };
}
function sumHours(rows, i) {
  return rows.reduce((n, r) => n + r.hours[i], 0);
}
function byWeekday(idx, range) {
  const result = new Map();
  for (const d of dates(range.start, range.end)) {
    const day = idx.daily.get(d);
    if (!day.active) continue;
    const weekday = '일월화수목금토'[dayOfWeek(d)];
    if (!result.has(weekday))
      result.set(weekday, {
        weekday,
        days: 0,
        rosterDays: 0,
        arrivals: Array(24).fill(0),
        booked: Array(24).fill(0),
        attended: Array(24).fill(0)
      });
    const item = result.get(weekday);
    item.days++;
    if (day.bookedHours) item.rosterDays++;
    for (let i = 0; i < 24; i++) {
      item.arrivals[i] += day.hours[i];
      item.booked[i] += day.bookedHours?.[i] || 0;
      item.attended[i] += day.attendedHours?.[i] || 0;
    }
  }
  return [...result.values()];
}
function trendRows(idx, range, unit, today, includeCohort = true) {
  const buckets = new Map();
  for (const d of dates(range.start, range.end)) {
    const k = unit === 'day' ? d : unit === 'month' ? d.slice(0, 7) : shift(d, -((dayOfWeek(d) + 6) % 7));
    if (!buckets.has(k)) buckets.set(k, { start: d, end: d });
    buckets.get(k).end = d;
  }
  return [...buckets.values()].map((r) => {
    const s = summarize(idx, r, today, false);
    return {
      ...r,
      patients: s.patients,
      initial: s.flow.visits ? s.flow.initial : null,
      days: s.days,
      revenue: s.money.total,
      complete: s.money.complete,
      booked: s.booking.count,
      attended: s.booking.attended,
      scores: s.outcome.scored || null,
      betterPct: s.outcome.betterPct,
      cohort: includeCohort
        ? cohort(
            idx,
            r.start,
            r.end,
            idx.latest.visits && idx.latest.visits < today ? idx.latest.visits : shift(today, -1)
          )
        : undefined
    };
  });
}
function yearBack(d) {
  const value = String(+d.slice(0, 4) - 1) + d.slice(4);
  return valid(value) ? value : value.slice(0, 8) + '28';
}
function reportFromSource(source, options = {}, today = calendar.seoul().date) {
  const range = rangeFor(options, today),
    previous = previousRange(range);
  const ago = { start: yearBack(range.start), end: yearBack(range.end) };
  const from = shift([previous.start, ago.start].sort()[0], -21);
  const to = shift(range.end, 21);
  const idx = buildIndex(source, from, to);
  const current = summarize(idx, range, today);
  current.operations.weekdays = byWeekday(idx, range);
  const unit =
    options.groupBy ||
    (diff(range.start, range.end) < 32 ? 'day' : diff(range.start, range.end) < 100 ? 'week' : 'month');
  if (!['day', 'week', 'month'].includes(unit)) throw Error('집계 단위를 확인하세요.');
  const observed = idx.latest.visits && idx.latest.visits < today ? idx.latest.visits : shift(today, -1);
  const selected = cohort(idx, range.start, range.end, observed);
  delete selected.doctors;
  const trend = trendRows(idx, range, unit, today);
  for (const item of trend) {
    delete item.cohort.doctors;
    delete item.cohort.treatments;
  }
  const next = calendar.nextSix(range.end)[0];
  const sameWeekday =
    range.period === 'day'
      ? [7, 14, 21, 28].map((n) => idx.daily.get(shift(range.start, -n))).filter((r) => r.active)
      : [];
  return {
    range,
    generatedAt: new Date().toISOString(),
    today,
    latest: idx.latest,
    current,
    previous: summarize(idx, previous, today),
    yearAgo: summarize(idx, ago, today),
    selected,
    unit,
    trend,
    next: { date: next, booked: idx.bookings.get(next)?.length ?? null },
    weekdayAverage: sameWeekday.length
      ? {
          days: sameWeekday.length,
          patients: Math.round((sameWeekday.reduce((n, r) => n + r.count, 0) * 10) / sameWeekday.length) / 10
        }
      : null
  };
}
function dbPath() {
  return path.resolve(process.env.DB_PATH || path.join(__dirname, 'data', 'clinic.db'));
}
// Day views stop at the selected date. No shifted cohorts, subsequent bookings
// or future visits are needed to describe arrivals and responses on that day.
function dashboardFromSource(source, range, today = calendar.seoul().date) {
  const { start, end } = range;
  const single = start === end;
  const next = single ? null : calendar.nextSix(end)[0];
  const idx = buildIndex(source, single ? start : shift(start, -21), next || end, !single);
  const current = summarize(idx, range, today, !single);
  const result = { range, current, latest: idx.latest, generatedAt: new Date().toISOString() };
  if (single) {
    const day = idx.daily.get(start);
    // A roster without visit records is a schedule, not evidence of non-attendance.
    current.booking.scheduled = day.booking?.count ?? null;
    current.operations.bookedHours = day.bookedHours ?? null;
    current.operations.attendedHours = current.booking.days ? (day.attendedHours ?? null) : null;
    return result;
  }
  current.operations.weekdays = byWeekday(idx, range);
  result.unit = diff(start, end) < 32 ? 'day' : diff(start, end) < 100 ? 'week' : 'month';
  result.trend = trendRows(idx, range, result.unit, today, false);
  result.next = { date: next, booked: idx.bookings.get(next)?.length ?? null };
  return result;
}
// Weekly view of recent initial visits. A cohort still being observed shows its count so far next to
// the count recent finished cohorts had reached after the same number of days, never a bare rate.
const WEEKS_SHOWN = 8;
const MILESTONES = { second7: ['next', 7], third14: ['third', 14], second21: ['next', 20], third21: ['third', 20] };
const mondayOf = (d) => shift(d, -((dayOfWeek(d) + 6) % 7));
const weeksStart = (today) => shift(mondayOf(shift(today, -1)), -7 * (WEEKS_SHOWN + 3));
function followupWeeks(source, today = calendar.seoul().date) {
  const yesterday = shift(today, -1);
  let through = source.latest.visits && source.latest.visits < today ? source.latest.visits : yesterday;
  // Sundays and holidays have no visits to record, so they still count as observed.
  while (through < yesterday && !isWorkday(shift(through, 1))) through = shift(through, 1);
  const from = weeksStart(today);
  const { events } = buildIndex(source, from, yesterday);
  const weeks = [];
  for (let start = mondayOf(through); start >= from; start = shift(start, -7)) {
    const end = shift(start, 6);
    weeks.push({ start, end, events: events.filter((e) => e.date >= start && e.date <= end && e.date <= through) });
  }
  const closed = (week, days) => shift(week.end, days) <= through;
  const usual = weeks
    .filter((w) => closed(w, 20))
    .slice(0, WEEKS_SHOWN)
    .flatMap((w) => w.events);
  const hits = (list, key, days) => list.filter((e) => e[key] && e[key] <= shift(e.date, days)).length;
  const cell = (week, [key, days]) => {
    const done = closed(week, days);
    const count = week.events.filter((e) => e[key] && e[key] <= through && e[key] <= shift(e.date, days)).length;
    const expected = usual.length
      ? week.events.reduce((n, e) => n + hits(usual, key, Math.min(days, diff(e.date, through))) / usual.length, 0)
      : null;
    return { done, count, pct: done ? ratio(count, week.events.length) : null, expected: done ? null : expected };
  };
  const summary = (week) =>
    Object.fromEntries(Object.entries(MILESTONES).map(([name, rule]) => [name, cell(week, rule)]));
  // Returns so far of the initial visits right after the overview's cohort, which ends 21 days before
  // the range does. Starting one day later would leave a day in neither figure.
  const since = shift(through, -20);
  const open = events.filter((e) => e.date >= since && e.date <= through);
  const seen = (key) => ratio(open.filter((e) => e[key] && e[key] <= through).length, open.length);
  return {
    today,
    through,
    recent: { start: since, end: through, initial: open.length, returnPct: seen('next'), thirdPct: seen('third') },
    weeks: weeks.slice(0, WEEKS_SHOWN).map((w) => ({
      start: w.start,
      end: w.end,
      initial: w.events.length,
      ended: w.end <= through,
      ...summary(w)
    })),
    usual: {
      initial: usual.length,
      ...Object.fromEntries(
        Object.entries(MILESTONES).map(([name, [key, days]]) => [name, ratio(hits(usual, key, days), usual.length)])
      )
    }
  };
}
function readFollowupWeeks(today = calendar.seoul().date) {
  return followupWeeks(readSource(weeksStart(today), shift(today, -1), today, false), today);
}

// Monthly revenue since the manual ledger began. Non-covered fees were not recorded before it,
// so earlier months would look far smaller than they were.
function revenueMonths(visits, manual, today) {
  const start = manual.length ? manual.map((r) => r.date).sort()[0].slice(0, 7) : null;
  if (!start) return { today, months: [], recent: [] };
  const ledger = new Map(manual.map((r) => [r.date, r]));
  const rows = visits
    .filter((v) => v.date >= start && v.date <= today)
    .map((v) => {
      const raw = ledger.get(v.date) || {};
      const row = {
        date: v.date,
        patients: raw.patientCount ?? v.visits,
        newPatients: raw.newPatientCount ?? null,
        nonCoveredBreakdown: raw.nonCoveredBreakdown ?? null
      };
      for (const key of revenue.money) row[key] = raw[key] ?? v[key] ?? 0;
      row.revenue = revenue.money.reduce((sum, key) => sum + row[key], 0);
      return row;
    });
  const previous = revenue.addMonths(today.slice(0, 7), -1);
  return { today, months: revenue.monthly(rows), recent: rows.filter((r) => r.date >= previous) };
}
function readRevenueMonths(today = calendar.seoul().date) {
  return withDatabase((db, decrypt) => {
    const manual = db
      .prepare('SELECT date,data_json FROM daily_clinic_metrics WHERE date<=?')
      .all(today)
      .map((r) => ({ ...JSON.parse(decrypt(r.data_json)), date: r.date }));
    const auto = "(COALESCE(p.insurance_type,'') LIKE '%자동차%' OR COALESCE(p.insurance_type,'') LIKE '%자보%')";
    const visits = db
      .prepare(
        `SELECT pv.visit_date date, COUNT(*) visits,
        SUM(COALESCE(pv.insured_copay,0)) insuredCopay,
        SUM(COALESCE(pv.noncovered_amount,0)) nonCoveredAmount,
        SUM(CASE WHEN ${auto} THEN 0 ELSE COALESCE(pv.claim_amount,0) END) claimAmount,
        SUM(CASE WHEN ${auto} THEN COALESCE(pv.total_fee,0) ELSE 0 END) autoAmount
        FROM patient_visits pv LEFT JOIN patients p ON p.patient_id=pv.patient_id
        WHERE pv.visit_date BETWEEN ? AND ? GROUP BY pv.visit_date`
      )
      .all(manual.map((r) => r.date).sort()[0]?.slice(0, 7) ?? today, today);
    return revenueMonths(visits, manual, today);
  });
}

function withDatabase(read) {
  if (!process.env.CLINIC_KEY_HEX && !fs.existsSync(process.env.CLINIC_KEY_PATH || 'C:\\clinic-secret\\key.bin'))
    throw Error('암호화 키 확인 필요');
  const { decrypt } = require('./crypto-util');
  const db = new DatabaseSync(dbPath(), { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=3000; BEGIN');
    return read(db, decrypt);
  } finally {
    db.close();
  }
}
function readSource(from, to, today, useDaily = true) {
  return withDatabase((db, decrypt) => getData(db, decrypt, from, to, today, useDaily));
}
function readDashboard(options = {}, today = calendar.seoul().date) {
  const range = dashboardRange(options, today);
  const { start, end } = range;
  const source =
    start === end ? readSource(start, end, today) : readSource(shift(start, -21), calendar.nextSix(end)[0], today);
  return dashboardFromSource(source, range, today);
}
function readReport(options = {}, today = calendar.seoul().date) {
  const range = rangeFor(options, today),
    previous = previousRange(range);
  const from = shift([previous.start, yearBack(range.start)].sort()[0], -21);
  const source = readSource(from, shift(range.end, 21), today, options.useDaily !== false);
  return reportFromSource(source, options, today);
}
module.exports = {
  followupWeeks,
  readFollowupWeeks,
  revenueMonths,
  readRevenueMonths,
  readDashboard,
  dashboardFromSource,
  readReport,
  reportFromSource,
  rangeFor,
  previousRange,
  dbPath,
  valid
};
