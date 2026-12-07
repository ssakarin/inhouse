(function(root) {
  'use strict';
  function isMorning(now = new Date()) {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(now);
    const minutes = Number(parts.find(p => p.type === 'hour').value) * 60
      + Number(parts.find(p => p.type === 'minute').value);
    return minutes >= 540 && minutes < 560;
  }
  if (typeof module === 'object' && module.exports) { module.exports = { isMorning }; return; }
  const example = new URLSearchParams(location.search).get('notifyMorningExample') === '1';
  const preview = example || new URLSearchParams(location.search).get('notifyMorningPreview') === '1';
  const style = document.createElement('style');
  style.textContent = `
    body.app-mode-notify #notifyMonitorBottom.morning-reservations {
      grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr);
    }
    body.app-mode-notify #notifyMonitorBottom.morning-reservations > :not(#notifyMorningReservations) {display:none!important}
    #notifyMorningReservations[hidden] {display:none}
    #notifyMorningReservations {min-height:0;display:flex;flex-direction:column;overflow:hidden;border-radius:10px;background:#f3f6fa;color:#20364e}
    #notifyMorningReservations .morning-heading {padding:6px 8px 2px;font-size:14px;font-weight:700;display:flex;align-items:center;justify-content:space-between;gap:4px;flex-wrap:wrap;line-height:1.2}
    #notifyMorningReservations .morning-heading span {font-size:10px;font-weight:400}
    #notifyMorningReservations iframe {width:100%;flex:1;min-height:0;border:0}
  `;
  document.head.append(style);
  function update() {
    const panel = document.getElementById('notifyMorningReservations');
    const bottom = document.getElementById('notifyMonitorBottom');
    if (!panel || !bottom) return;
    const active = root.currentMode === 'notify' && (preview || isMorning());
    bottom.classList.toggle('morning-reservations', active);
    panel.hidden = !active;
    if (active && !panel.firstChild) {
      const frame = document.createElement('iframe');
      frame.title = '오늘 시간대별 예약 및 혼잡도';
      frame.src = '/reservation-week.html?today=1&embed=1' + (example ? '&example=1' : '');
      panel.append(frame);
    } else if (!active && panel.firstChild) panel.replaceChildren();
  }
  setInterval(update, 1000);
  document.addEventListener('visibilitychange', update);
  update();
})(typeof window !== 'undefined' ? window : globalThis);
