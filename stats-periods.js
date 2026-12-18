// The statistics page and the MCP reports share the Korean calendar and period boundaries.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./clinic-calendar'));
  else root.StatsPeriods = factory(root.ClinicCalendar);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (calendar) {
  'use strict';
  const { shift } = calendar;
  const valid = (d) =>
    typeof d === 'string' &&
    /^(19|20)\d\d-\d\d-\d\d$/.test(d) &&
    Number.isFinite(Date.parse(d)) &&
    shift(d, 0) === d;
  const dayOfWeek = (date) => new Date(date + 'T12:00:00Z').getUTCDay();
  const diff = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

  function monthStart(date, delta = 0) {
    const dt = new Date(date.slice(0, 7) + '-01T12:00:00Z');
    dt.setUTCMonth(dt.getUTCMonth() + delta);
    return dt.toISOString().slice(0, 10);
  }
  function rangeFor({ period = 'week', anchor, start, end }, today = calendar.seoul().date) {
    if (start || end || period === 'custom') {
      if (!valid(start) || !valid(end) || start > end || diff(start, end) > 365)
        throw Error('조회 기간은 1~366일입니다.');
      return { period: 'custom', start, end };
    }
    if (!['day', 'week', 'month', 'quarter', 'year'].includes(period) || (anchor != null && !valid(anchor)))
      throw Error('기간 또는 날짜를 확인하세요.');
    let d = anchor || (period === 'day' ? calendar.previous(today) : shift(today, -1));
    if (period === 'week') {
      start = shift(d, -((dayOfWeek(d) + 6) % 7));
      if (!anchor && shift(start, 6) >= today) start = shift(start, -7);
      end = shift(start, 6);
    } else if (period === 'day') start = end = d;
    else {
      const months = { month: 1, quarter: 3, year: 12 }[period];
      start = monthStart(d, -((+d.slice(5, 7) - 1) % months));
      if (!anchor && period !== 'year' && monthStart(start, months) > today) start = monthStart(start, -months);
      end = shift(monthStart(start, months), -1);
      if (end >= today && start < today) end = shift(today, -1);
      if (start === today) end = today;
    }
    return { period, start, end };
  }
  function previousRange({ period, start, end }) {
    if (period === 'day') return { start: shift(start, -7), end: shift(end, -7) };
    const months = { month: 1, quarter: 3, year: 12 }[period];
    if (!months) return { start: shift(start, -diff(start, end) - 1), end: shift(start, -1) };
    const prevStart = monthStart(start, -months),
      last = shift(start, -1);
    const sameDay = monthStart(end, -months).slice(0, 8) + end.slice(8);
    const prevEnd = valid(sameDay) ? sameDay : shift(monthStart(end, 1 - months), -1);
    return {
      start: prevStart,
      end: end === shift(monthStart(start, months), -1) ? last : prevEnd > last ? last : prevEnd
    };
  }

  function dashboardRange(input, today = calendar.seoul().date) {
    const { period, start, end } = input;
    // Only the authenticated dashboard supports historical ranges beyond one year.
    if (start || end || period === 'custom') {
      if (!valid(start) || !valid(end) || start > end) throw Error('시작일과 종료일을 확인하세요.');
      return { period: 'custom', start, end };
    }
    return rangeFor(input, today);
  }
  function preset(period, today = calendar.seoul().date) {
    const end = shift(today, -1);
    if (['7', '30', '60', '90', '120', '180'].includes(period))
      return { period, start: shift(end, 1 - Number(period)), end };
    if (period === 'oneYear') {
      const prior = String(Number(end.slice(0, 4)) - 1) + end.slice(4);
      return { period, start: shift(valid(prior) ? prior : prior.slice(0, 8) + '28', 1), end };
    }
    return rangeFor({ period }, today);
  }
  function step({ period, start, end }, direction, today = calendar.seoul().date) {
    if (period === 'day' || period === 'week') {
      const anchor = shift(start, direction * (period === 'day' ? 1 : 7));
      return rangeFor({ period, anchor }, today);
    }
    const months = { month: 1, quarter: 3, year: 12 }[period];
    if (months) return rangeFor({ period, anchor: monthStart(start, months * direction) }, today);
    const delta = (diff(start, end) + 1) * direction;
    return dashboardRange({ start: shift(start, delta), end: shift(end, delta) }, today);
  }
  return { valid, dayOfWeek, diff, rangeFor, previousRange, dashboardRange, preset, step };
});
