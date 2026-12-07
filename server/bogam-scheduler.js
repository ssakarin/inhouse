'use strict';
const calendar = require('../clinic-calendar');
function bookingWindow(now) {
  const { date, minute } = calendar.seoul(now);
  const saturday = new Date(date+'T12:00:00Z').getUTCDay() === 6;
  // Preserve the existing five-minute pause in booking automation.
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
module.exports = { createBookingScheduler, bookingWindow };
