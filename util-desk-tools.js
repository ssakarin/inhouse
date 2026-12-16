
(() => {
  const frame = document.getElementById('deskImportRuntime');
  const buttons = [...document.querySelectorAll('[data-desk-import]')];
  frame.addEventListener('load', () => {
    const runtime = frame.contentWindow;
    const ready = setInterval(() => {
      if (!runtime.openAppointmentImportPopup || !runtime.importChartFileFromDesk) return;
      clearInterval(ready);
      buttons.forEach(button => button.disabled = false);
    }, 100);
    const updateVisibility = () => {
      const visible = !!runtime.document.querySelector('.notif-overlay.show, .import-progress-overlay:not([hidden])');
      frame.classList.toggle('open', visible);
      frame.setAttribute('aria-hidden', String(!visible));
    };
    new MutationObserver(updateVisibility).observe(runtime.document.body, { subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    updateVisibility();
  });
  buttons.forEach(button => button.addEventListener('click', () => {
    const runtime = frame.contentWindow;
    if (button.dataset.deskImport === 'appointments') runtime.openAppointmentImportPopup();
    else runtime.document.getElementById('deskChartImportInput').click();
  }));
  frame.src = 'index.html?view=desk&tools=1';
  function validSyncDate(value) {
    const date = new Date(value + 'T00:00:00Z');
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }
  let bogamSyncState = {}, bogamSyncRequestPending = false;
  const bogamSyncMessages = {
    SYNC_DISABLED: '연동이 설정되지 않았습니다.', SOURCE_NOT_CONFIGURED: '데스크 연동 설정을 확인해주세요.',
    DESK_UNREACHABLE: '데스크 PC 연결 불가 · PC와 연동 프로그램을 확인해주세요.',
    SYNC_TIMEOUT: '시간 초과 · 조회를 취소했습니다. 기존 데이터는 유지됩니다.',
    SYNC_BUSY: '다른 조회가 진행 중입니다. 완료 후 다시 눌러주세요.',
    BRIDGE_UPDATE_REQUIRED: '데스크 연동 프로그램을 최신 버전으로 업데이트해주세요.',
    READ_ONLY_ACCOUNT_REQUIRED: '데스크 연동 프로그램을 최신 버전으로 업데이트해주세요. 반영하지 않았습니다.',
    UNMAPPED_DOCTOR: '담당 원장이 없는 진료 기록이 있어 반영하지 않았습니다. 동의보감에서 담당 원장을 지정해주세요.',
    INVALID_SOURCE_DATA: '동의보감 데이터에 형식이 맞지 않는 행이 있어 반영하지 않았습니다.',
    AMBIGUOUS_SOURCE_DATA: '동의보감 데이터에 서로 다른 중복 행이 있어 반영하지 않았습니다.',
    SOURCE_REJECTED: '데스크 연동 프로그램이 조회를 거부했습니다. 연동 프로그램을 재시작해주세요.',
    PATIENT_IDENTITY_CONFLICT: '차트번호·이름 충돌이 있어 반영하지 않았습니다.',
    INVALID_RANGE: '조회 시작일·종료일을 확인해주세요. 각 기간은 최대 366일입니다.',
    UNAUTHORIZED: '진료보드에 다시 로그인해주세요.'
  };
  function renderBogamSyncStatus(state = bogamSyncState) {
    bogamSyncState = state;
    const running = !!state.running || bogamSyncRequestPending;
    for (const [scope,prefix,label] of [['visits','Visits','진료·접수'],['bookings','Bookings','예약']]) {
      const button = document.getElementById(`bogam${prefix}SyncBtn`);
      if (!button) return;
      button.disabled = running || state.enabled === false;
      button.textContent = running && (state.scope === scope || state.scope === 'all') ? `${label} 조회 중…` : `${label} 새로고침`;
    }
    ['VisitsStart','VisitsEnd','BookingsStart','BookingsEnd'].forEach(key => {
      document.getElementById(`bogam${key}`).disabled = running;
    });
    const counts = state.counts || {};
    const countText = state.scope === 'visits' ? `진료 ${counts.visits || 0}건` : state.scope === 'bookings' ? `예약 ${counts.bookings || 0}건` : `진료 ${counts.visits || 0}건 / 예약 ${counts.bookings || 0}건`;
    let message = '';
    if (state.enabled === false) message = bogamSyncMessages.SYNC_DISABLED;
    else if (state.running) message = state.phase === 'applying' ? '진료보드에 반영 중…' : '데스크 PC에서 조회 중…';
    else if (state.phase === 'failed') message = `${bogamSyncMessages[state.code] || '조회 또는 반영 실패 · 기존 데이터는 유지됩니다.'}${state.detail ? ` (${state.detail})` : ''}${state.code && !bogamSyncMessages[state.code] ? ` [${state.code}]` : ''}`;
    else if (state.phase === 'validated') message = `검증 완료 · ${countText} · ${((state.elapsedMs || 0) / 1000).toFixed(1)}초 · 실제 반영 안 함${counts.unmappedDoctors ? ` · 의사 미매핑 ${counts.unmappedDoctors}건` : ''}`;
    else if (state.phase === 'completed') message = `반영 완료 · ${countText}${counts.unassignedBookings ? ` · 담당 원장 미지정 예약 ${counts.unassignedBookings}건(동의보감에서 지정 필요)` : ''}${counts.skippedBookings ? ` · 제외된 예약 ${counts.skippedBookings}건: ${(state.lastSkippedBookings || []).join(', ')}` : ''}${counts.invalidVisits ? ` · 제외된 진료 ${counts.invalidVisits}건: ${(state.lastInvalidVisits || []).join(', ')}${counts.invalidVisits > (state.lastInvalidVisits || []).length ? ` 외 ${counts.invalidVisits - (state.lastInvalidVisits || []).length}건` : ''}` : ''}${counts.timelessVisits ? ` · 접수시각 없이 반영한 진료 ${counts.timelessVisits}건: ${(state.lastTimelessVisits || []).join(', ')}` : ''}${counts.skippedPatients ? ` · 이름 충돌 ${counts.skippedPatients}명(진료 ${counts.skippedVisits || 0}건) 저장 보류` : ''}${counts.multipleVisitDays ? ` · 하루 다중 진료 ${counts.multipleVisitDays}건: 진료번호별 저장, 일별 요약은 기존 값 유지` : ''}`;
    document.getElementById('bogamSyncStatus').textContent = message;
    document.getElementById('bogamSyncStatus').hidden = !message;
  }
  async function initializeBogamSyncPanel() {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem('bogamSyncRanges') || '{}'); } catch {}
    for (const [prefix, period] of [['Visits', saved.visits], ['Bookings', saved.bookings]]) {
      for (const key of ['Start','End']) {
        const input = document.getElementById(`bogam${prefix}${key}`);
        if (!input.value) input.value = period?.[key.toLowerCase()] || today;
      }
    }
    try {
      const response = await fetch('/api/bogam-sync/status', { cache: 'no-store' });
      if (!response.ok) throw Error(response.status === 401 ? 'UNAUTHORIZED' : 'SOURCE_NOT_CONFIGURED');
      renderBogamSyncStatus(await response.json());
    } catch (error) { renderBogamSyncStatus({ ...bogamSyncState, phase: 'failed', code: error.message }); }
  }
  window.refreshFromBogam = async (scope) => {
    if (!['visits','bookings'].includes(scope)) return;
    if (bogamSyncRequestPending || bogamSyncState.running) return;
    const prefix = scope[0].toUpperCase() + scope.slice(1);
    const selected = { start: document.getElementById(`bogam${prefix}Start`).value,
      end: document.getElementById(`bogam${prefix}End`).value };
    const requested = { scope, [scope]: selected };
    if (!validSyncDate(selected.start) || !validSyncDate(selected.end)
        || selected.start > selected.end || Date.parse(selected.end) - Date.parse(selected.start) > 365 * 86400000) {
      renderBogamSyncStatus({ ...bogamSyncState, phase: 'failed', code: 'INVALID_RANGE' }); return;
    }
    try {
      const saved = JSON.parse(localStorage.getItem('bogamSyncRanges') || '{}');
      localStorage.setItem('bogamSyncRanges', JSON.stringify({ ...saved, [scope]: selected }));
    } catch {}
    bogamSyncRequestPending = true;
    renderBogamSyncStatus({ ...bogamSyncState, running: true, phase: 'querying', code: null, scope });
    try {
      const response = await fetch('/api/bogam-sync/refresh', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(requested) });
      const result = await response.json();
      if (!response.ok) throw Object.assign(Error(response.status === 401 ? 'UNAUTHORIZED' : result.code || 'SYNC_FAILED'), { detail: result.detail });
      bogamSyncState = { ...bogamSyncState, running: false, phase: result.dryRun ? 'validated' : 'completed', detail: null,
        counts: result.counts || bogamSyncState.counts, elapsedMs: result.elapsedMs,
        ...(Array.isArray(result.skippedBookings) ? { lastSkippedBookings: result.skippedBookings } : {}),
        ...(Array.isArray(result.timelessVisits) ? { lastTimelessVisits: result.timelessVisits } : {}),
        ...(Array.isArray(result.invalidVisits) ? { lastInvalidVisits: result.invalidVisits } : {}),
        ...(result.dryRun ? { readOnlyVerified: result.readOnlyVerified } : {}),
        ...(result.appliedAt ? { lastAppliedAt: result.appliedAt, lastAppliedAtByScope: result.lastAppliedAtByScope || bogamSyncState.lastAppliedAtByScope } : {}) };

    } catch (error) { bogamSyncState = { ...bogamSyncState, running: false, phase: 'failed', code: error.message, detail: error.detail || null }; }
    finally { bogamSyncRequestPending = false; renderBogamSyncStatus(); }
  };

  initializeBogamSyncPanel();
  setInterval(() => { if (bogamSyncState.running && !bogamSyncRequestPending) initializeBogamSyncPanel(); }, 2000);
})();
