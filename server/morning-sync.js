'use strict';
const { seoul, shift, isWorkday, previous } = require('../clinic-calendar');

function createMorningSync({ read, write, coordinator, syncSheet, now = () => new Date() }) {
  let busy = false;
  async function tick() {
    const time = now();
    const { date, minute } = seoul(time);
    if (busy || minute < 560 || !isWorkday(date)) return;
    const end = shift(date, -1);
    const prev = read() || {};
    if (prev.completedThrough >= end || (prev.end === end && prev.retryAt > time.getTime())) return;
    const start = prev.completedThrough ? shift(prev.completedThrough, 1) : prev.start || previous(date);
    const state = { start, end, completedThrough: prev.completedThrough,
      attempts: prev.end === end ? prev.attempts + 1 : 1 };
    const save = phase => write({ ...state, phase, at: now().toISOString() });
    busy = true;
    try {
      if (prev.end === end && prev.visitsApplied) {
        Object.assign(state, { visitsApplied: true, visits: prev.visits, skipped: prev.skipped });
      } else {
        save('visits');
        const source = coordinator();
        const status = source.status();
        if (!status.enabled || !status.applyEnabled) throw Error('disabled');
        const result = await source.run({scope:'visits', visits:{start,end}});
        if (!result.ok || result.dryRun || !result.appliedAt) throw Error('unapplied');
        state.visits = result.counts.visits;
        state.skipped = (result.counts.skippedVisits || 0) + (result.counts.invalidVisits || 0);
        state.visitsApplied = true;
      }
      save('sheet');
      const result = await syncSheet(end, start);
      state.rows = result.changedRows.length;
      state.unmatched = result.missingRevisitNames.length;
      state.completedThrough = end;
      save('done');
    } catch (error) {
      state.retryAt = now().getTime() + (error.code === 'SYNC_BUSY' ? 30000 : 300000);
      save(state.visitsApplied ? 'sheetFailed' : 'visitsFailed');
    } finally { busy = false; }
  }
  return { tick };
}
module.exports = { createMorningSync };
