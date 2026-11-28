'use strict';
const calendar = require('../clinic-calendar');
// The timer checks the clock only. Only the single eligible daily attempt queries Bogam.
function createScheduler({ read, write, coordinator, now = () => new Date() }) {
  let pending = false;
  async function tick() {
    const { date, minute } = calendar.seoul(now());
    if (pending || minute !== 630 || !calendar.isWorkday(date) || read()?.date === date) return;
    let sync;
    try { sync = coordinator(); } catch { return; }
    const status = sync.status();
    if (!status.enabled || !status.applyEnabled) return;
    // Do not consume the daily attempt if a manual request is still in progress.
    if (status.running) return;
    pending = true;
    const target = calendar.previous(date);
    write({ date, target, phase:'running', attemptedAt: now().toISOString() });
    try {
      const result = await sync.run({ scope:'visits', visits:{ start:target, end:target } });
      write({ date, target, phase:result.dryRun ? 'validated' : 'completed', finishedAt:now().toISOString() });
    } catch (error) {
      write({ date, target, phase:'failed', code: ['DESK_UNREACHABLE','SYNC_TIMEOUT','SYNC_BUSY','SOURCE_REJECTED','SOURCE_NOT_CONFIGURED'].includes(error.code) ? error.code : 'SYNC_FAILED' });
    } finally { pending=false; }
  }
  return { tick };
}
module.exports = { createScheduler };
