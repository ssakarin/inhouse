(function navigation() {
  'use strict';
  const links = [...document.querySelectorAll('.stats-nav a')];
  const views = {
    overview: { title: '기간 추이·비교', always: true },
    booking: { title: '신환 유입경로 · 수기 자료' },
    outcome: { title: '', summaryOnly: true },
    revenue: { title: '', summaryOnly: true },
    clinic: { title: '진료 상세', always: true }
  };
  const preset = $('periodPreset'),
    start = $('startDate'),
    end = $('endDate');
  const next = $('periodNext'),
    back = $('periodBack');
  let range,
    view,
    revision = 0,
    detailsRevision = 0,
    selectionRevision = 0;
  let currentReport, doctorData;
  const expanded = new Set();
  const errorText = (err) => err?.message || '자료를 조회하지 못했습니다.';
  function showFields() {
    // A single day has no preset of its own; it is a custom range with equal dates.
    preset.value = range.period === 'day' ? 'custom' : range.period;
    start.value = range.start;
    end.value = range.end;
    back.disabled = next.disabled = range.period === 'all';
  }
  function setRange(value) {
    ++selectionRevision;
    range = value;
    currentReport = null;
    detailQueries.clear();
    const days = rangeDays(range.start, range.end);
    $('chartUnit').value =
      value.period === 'all'
        ? 'year'
        : days <= 10
          ? 'day'
          : days <= 100
            ? 'week'
            : days <= 180
              ? 'month'
              : defaultChartUnit(range.start, range.end);
    navigate();
  }
  function selectionError(e) {
    $('status').classList.add('error');
    $('status').textContent = errorText(e);
  }
  async function selectPreset() {
    const period = preset.value,
      seq = ++selectionRevision;
    if (period === 'custom') {
      start.focus();
      return;
    }
    try {
      if (period === 'all') {
        $('status').textContent = '전체 기간을 확인하고 있습니다…';
        const dates = await allVisitDateRange(ClinicCalendar.shift(today(), -1));
        if (seq === selectionRevision) setRange({ ...dates, period });
      } else setRange(StatsPeriods.preset(period, today()));
    } catch (e) {
      if (seq === selectionRevision) selectionError(e);
    }
  }
  function applyDates() {
    const first = start.value,
      last = end.value;
    try {
      const value = StatsPeriods.dashboardRange({ start: first, end: last });
      if (first === last) value.period = 'day';
      else if (range && range.start === first && range.end === last && preset.value === range.period)
        value.period = range.period;
      setRange(value);
    } catch (e) {
      selectionError(e);
    }
  }
  function move(n) {
    if (!range) return;
    try {
      setRange(StatsPeriods.step(range, n, today()));
    } catch (e) {
      selectionError(e);
    }
  }
  // One report serves every menu until the range changes.
  function loadReport() {
    if (!currentReport) {
      const request = StatsReport.fetchReport({ start: range.start, end: range.end });
      currentReport = request;
      request.catch(() => {
        if (currentReport === request) currentReport = null;
      });
    }
    return currentReport;
  }
  function ensureDoctors() {
    if (!doctorData) {
      doctorData = (
        SERVER_MODE
          ? populateServerDoctorFilter()
          : loadRecords().then((rows) => {
              allRecords = rows;
              populateDoctorFilter();
            })
      ).catch((err) => {
        doctorData = null;
        throw err;
      });
    }
    return doctorData;
  }
  async function showDetail() {
    const seq = ++detailsRevision;
    const current = () => seq === detailsRevision;
    lastResult = null;
    const visible = !$('detailArea').hidden && (views[view].always || expanded.has(view) || !SERVER_MODE);
    $('detailPanel').hidden = !visible;
    $('detailResults').hidden = true;
    $('expandDetail').setAttribute('aria-expanded', String(visible));
    if (!visible) return;
    const status = $('detailStatus');
    status.classList.remove('error');
    status.textContent = '상세 자료를 조회하고 있습니다…';
    try {
      await ensureDoctors();
      if (!current()) return;
      await loadDetails(view, range, current);
      if (!current()) return;
      status.textContent = '';
      $('detailResults').hidden = false;
      if (view === 'clinic' && SERVER_MODE && range.start !== range.end)
        loadReport().then(
          (report) => current() && fillDoctorRates(report.current),
          () => current() && fillDoctorRates(null)
        );
    } catch (e) {
      if (!current()) return;
      status.classList.add('error');
      status.textContent = errorText(e);
    }
  }
  function showRange() {
    const single = range.start === range.end;
    const label = single
      ? range.start + ' (' + '일월화수목금토'[StatsPeriods.dayOfWeek(range.start)] + ')'
      : range.start + ' ~ ' + range.end;
    const heading = links.find((a) => a.hash === '#' + view).textContent;
    $('rangeLabel').innerHTML =
      `<b>${heading}</b>${label} · ${single ? '방문일 기준' : rangeDays(range.start, range.end) + '일간'}${range.end >= today() ? ' · 미마감' : ''}`;
  }
  function navigate() {
    if (!range) return;
    const seq = ++revision;
    const active = links.find((a) => a.hash === location.hash) || links[0];
    view = active.hash.slice(1);
    for (const a of links)
      if (a === active) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    const single = range.start === range.end,
      clinic = view === 'clinic';
    showFields();
    showRange();
    $('forecast').hidden = view !== 'revenue';
    if (view === 'revenue' && SERVER_MODE) refreshRecentRevenue();
    // The selected-range totals are secondary to the monthly card, so they load only when opened.
    const fold = $('periodRevenue');
    fold.hidden = view !== 'revenue' || !SERVER_MODE;
    fold.firstElementChild.textContent =
      '선택 기간 진료비 · ' + (single ? range.start : range.start + ' ~ ' + range.end);
    const folded = view === 'revenue' && !fold.open;
    $('detailArea').dataset.current = view;
    $('detailArea').hidden = !!views[view].summaryOnly || (single && !clinic);
    $('expandDetail').hidden = !!views[view].always || !SERVER_MODE;
    $('detailTitle').textContent = $('expandDetail').textContent = views[view].title;
    $('detailHint').textContent = clinic ? '개별 진료 기록 기준' : '원장 필터는 아래 상세 자료에만 적용됩니다.';
    for (const panel of document.querySelectorAll('[data-view]')) panel.hidden = panel.dataset.view !== view;
    const status = $('status');
    status.classList.remove('error');
    status.textContent = '';
    $('analysisHost').hidden = true;
    if (!SERVER_MODE) status.textContent = '서버에서 접속하면 예약·신호등 및 방문일 집계를 볼 수 있습니다.';
    if (!clinic && !folded && SERVER_MODE) {
      status.textContent = '선택한 기간을 집계하고 있습니다…';
      loadReport()
        .then((report) => {
          if (seq !== revision) return;
          StatsReport.render(view, report, setRange);
          $('analysisHost').hidden = false;
          status.textContent = '';
        })
        .catch((e) => {
          if (seq !== revision) return;
          selectionError(e);
        });
    }
    showDetail();
  }
  $('periodForm').addEventListener('submit', (event) => {
    event.preventDefault();
    applyDates();
  });
  for (const input of [start, end]) {
    input.addEventListener('input', () => {
      ++selectionRevision;
      preset.value = 'custom';
    });
  }
  back.onclick = () => move(-1);
  next.onclick = () => move(1);
  const selectDay = (anchor) => setRange(StatsPeriods.rangeFor({ period: 'day', anchor }));
  $('yesterdayBtn').onclick = () => selectDay(ClinicCalendar.shift(today(), -1));
  $('todayBtn').onclick = () => selectDay(today());
  $('periodRevenue').addEventListener('toggle', () => view === 'revenue' && navigate());
  $('printStats').onclick = () => window.print();
  $('chartUnit').onchange = showDetail;
  $('doctorFilter').onchange = showDetail;
  $('expandDetail').onclick = () => {
    if (expanded.has(view)) expanded.delete(view);
    else expanded.add(view);
    showDetail();
  };
  preset.onchange = selectPreset;
  window.addEventListener('hashchange', navigate);
  selectDay(today());
})();
