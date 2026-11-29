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
function bookingWindow(now) {
  const { date, minute } = calendar.seoul(now);
  const saturday = new Date(date+'T12:00:00Z').getUTCDay() === 6;
  // Reserve the 10:30 five-minute slot for the daily visits import.
  return calendar.isWorkday(date) && !(minute >= 630 && minute < 635)
    && minute >= 570 && minute <= (saturday ? 840 : 1110)
    ? { date, slot: `${date}:${Math.floor((minute-570)/5)}` } : null;
}
function createBookingScheduler({ read, write, coordinator, now = () => new Date() }) {
  let activeUntil=0, pending=false;
  function touch() { activeUntil=now().getTime()+75000; }
  async function tick() {
    const current=now(), window=bookingWindow(current);
    if(pending || current.getTime() >= activeUntil || !window || read()?.slot===window.slot) return;
    let sync;
    try { sync=coordinator(); } catch { return; }
    const state=sync.status();
    if(!state.enabled || !state.applyEnabled || state.running) return;
    pending=true;
    const days=calendar.includingTodaySix(window.date);
    write({slot:window.slot,phase:'running'});
    try {
      const result=await sync.run({scope:'bookings',bookings:{start:days[0],end:days[5]}});
      write({slot:window.slot,phase:result.dryRun?'validated':'completed'});
    } catch { write({slot:window.slot,phase:'failed'}); }
    finally { pending=false; }
  }
  return {touch,tick};
}
module.exports = { createScheduler, createBookingScheduler, bookingWindow };
