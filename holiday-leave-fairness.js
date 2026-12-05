(function(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HolidayLeaveFairness = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';
  function date(key) { return new Date(`${key}T12:00:00Z`); }
  function key(d) { return d.toISOString().slice(0, 10); }
  function week(value) {
    const d = date(value);
    d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
    return key(d);
  }
  function holidayWeek(value, holidays) {
    const monday = week(value);
    return Object.keys(holidays).some(day => week(day) === monday && date(day).getUTCDay() !== 0);
  }
  function group(nurse) {
    return nurse.role === 'morning' ? '오전 근무' : nurse.role === 'afternoon' ? '오후 근무' : '종일 근무';
  }
  function records(nurse, holidays, plannedLeave) {
    const dates = new Set([...Object.keys(nurse.scheduleByDate || {}), ...Object.keys(nurse.leaveByDate || {}), ...(nurse.monthlyLeaveDates || []), ...Object.keys(nurse.holidayExtraLeaveByDate || {})]);
    return [...dates].sort().flatMap(day => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(date(day).getTime()) || key(date(day)) !== day || !holidayWeek(day, holidays)) return [];
      const holiday = holidays[day];
      if (date(day).getUTCDay() === 0 || (holiday && !holiday.startsWith('대체공휴일'))) return [];
      const leave = plannedLeave(nurse, day);
      const override = nurse.holidayExtraLeaveByDate?.[day];
      const included = override ? override.included === true : leave === 'monthly';
      if (!included || !['monthly', 'full', 'am', 'pm'].includes(leave)) return [];
      if (date(day).getUTCDay() === 6 && leave === 'am') return [];
      return [{ date: day, units: 1, reason: override?.reason || '', leave }];
    });
  }
  function ranking(entries, targetWeek, today, holidays, plannedLeave) {
    const rows = entries.map(([id, nurse]) => {
      const history = records(nurse, holidays, plannedLeave).filter(item => item.date < week(targetWeek));
      const used = history.filter(item => item.date < today).reduce((sum, item) => sum + item.units, 0);
      const reserved = history.filter(item => item.date >= today).reduce((sum, item) => sum + item.units, 0);
      return { id, name: nurse.name || '', group: group(nurse), used, reserved, total: used + reserved, last: history.at(-1)?.date || '', history };
    });
    rows.sort((a, b) => a.group.localeCompare(b.group) || a.total - b.total || a.last.localeCompare(b.last) || a.name.localeCompare(b.name));
    let previous;
    let index = 0;
    for (const row of rows) {
      index = previous?.group === row.group ? index + 1 : 1;
      row.rank = previous?.group === row.group && previous.total === row.total && previous.last === row.last ? previous.rank : index;
      previous = row;
    }
    return rows;
  }
  return { week, holidayWeek, records, ranking, group };
});
