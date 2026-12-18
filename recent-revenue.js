(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RecentRevenue = api;
})(globalThis, function () {
  const money = ['insuredCopay', 'claimAmount', 'nonCoveredAmount', 'autoAmount'];
  const fields = [...money, 'patients', 'newPatients'];
  const nonCoveredGroups = ['한약', '경옥고·공진단', '약침', '기타'];
  const iso = (d) => d.toISOString().slice(0, 10);
  const date = (s) => new Date(s + 'T12:00:00Z');
  const saturday = (d) => date(d).getUTCDay() === 6;
  function addMonths(month, n) {
    const d = date(month + '-01');
    d.setUTCMonth(d.getUTCMonth() + n);
    return iso(d).slice(0, 7);
  }
  const months = (today) => [-2, -1, 0].map((n) => addMonths(today.slice(0, 7), n));
  function schedule(month, closed = [], opened = []) {
    const days = [];
    for (const d = date(month + '-01'); iso(d).startsWith(month); d.setUTCDate(d.getUTCDate() + 1)) {
      const s = iso(d);
      if (opened.includes(s) || (d.getUTCDay() !== 0 && !closed.includes(s))) days.push(s);
    }
    return days;
  }
  // Null amounts mean most of the total was never itemised, which is not the same as zero sales.
  function nonCoveredDetail(rows) {
    let all = 0,
      unknown = 0;
    const amounts = Object.fromEntries(nonCoveredGroups.map((group) => [group, 0]));
    for (const row of rows) {
      const dailyTotal = row.nonCoveredAmount ?? 0;
      const entries = Object.entries(row.nonCoveredBreakdown || {});
      all += dailyTotal;
      const detailed = entries.reduce((sum, [, amount]) => sum + amount, 0);
      // Details that exceed the day's total cannot be trusted.
      if (detailed > dailyTotal + 0.01) {
        amounts['기타'] += dailyTotal;
        unknown += dailyTotal;
        continue;
      }
      for (const [label, amount] of entries) {
        const group = /경옥고|공진단/.test(label)
          ? '경옥고·공진단'
          : /약침/.test(label)
            ? '약침'
            : /한약/.test(label)
              ? '한약'
              : '기타';
        amounts[group] += amount;
      }
      amounts['기타'] += dailyTotal - detailed;
      unknown += dailyTotal - detailed;
    }
    if (unknown > all / 2) for (const group of nonCoveredGroups) amounts[group] = null;
    return amounts;
  }
  function total(rows) {
    const r = {
      days: rows.length,
      newMissing: rows.filter((row) => row.newPatients === null).length,
      unpaid: rows.filter((row) => !row.revenue).length
    };
    for (const k of fields) r[k] = rows.reduce((sum, row) => sum + (row[k] ?? 0), 0);
    if (r.days && r.newMissing === r.days) r.newPatients = null;
    r.revenue = money.reduce((sum, k) => sum + r[k], 0);
    r.amounts = nonCoveredDetail(rows);
    return r;
  }
  function monthly(daily) {
    const byMonth = new Map();
    for (const row of daily) {
      const month = row.date.slice(0, 7);
      if (!byMonth.has(month)) byMonth.set(month, []);
      byMonth.get(month).push(row);
    }
    return [...byMonth].sort().map(([month, rows]) => ({ month, ...total(rows) }));
  }
  // Full-month estimate: weekday and Saturday averages of completed days over the planned schedule.
  // `daily` needs the current month and the one before it.
  function forecast(daily, today, closed = [], opened = [], excluded = []) {
    const month = today.slice(0, 7);
    const past = daily.filter((r) => r.date.startsWith(month) && r.date < today);
    const complete = past.filter((r) => r.revenue > 0 && !excluded.includes(r.date));
    const prior = daily.filter((r) => r.date.startsWith(addMonths(month, -1)) && r.revenue > 0);
    const planned = schedule(month, closed, opened);
    const result = {
      month,
      days: planned.length,
      completed: complete.length,
      excluded: past.filter((r) => !complete.includes(r)).map((r) => r.date),
      actual: total(complete)
    };
    for (const k of fields) {
      const average = (rows, sat) => {
        const usable = rows.filter((r) => r[k] !== null && (sat === undefined || saturday(r.date) === sat));
        return usable.length ? usable.reduce((sum, r) => sum + r[k], 0) / usable.length : null;
      };
      const base = average(complete);
      if (base === null) {
        result[k] = null;
        continue;
      }
      const weekday = average(complete, false),
        sat = average(complete, true),
        priorWeekday = average(prior, false),
        priorSat = average(prior, true);
      const ratio = priorWeekday > 0 && priorSat !== null ? priorSat / priorWeekday : 1;
      const onSaturday = sat ?? (weekday !== null ? weekday * ratio : base);
      const onWeekday = weekday ?? (sat !== null && ratio > 0 ? sat / ratio : base);
      result[k] = planned.reduce((sum, d) => sum + (saturday(d) ? onSaturday : onWeekday), 0);
    }
    result.revenue = money.some((k) => result[k] === null) ? null : money.reduce((sum, k) => sum + result[k], 0);
    // Single products are too irregular to project alone; share the estimate by the mix so far.
    const share = result.actual.nonCoveredAmount ? result.nonCoveredAmount / result.actual.nonCoveredAmount : null;
    result.amounts = Object.fromEntries(
      nonCoveredGroups.map((g) => [g, share === null || result.actual.amounts[g] === null ? null : result.actual.amounts[g] * share])
    );
    return result;
  }
  return { money, fields, nonCoveredGroups, months, addMonths, schedule, total, monthly, forecast };
});
