// Monthly revenue card: this month's estimate first, any recorded month on demand.
(function () {
  const $ = (id) => document.getElementById(id);
  const R = RecentRevenue;
  const inputs = { closed: 'recentClosed', opened: 'recentOpened', excluded: 'recentExcluded' };
  let data = null,
    loadedAt = 0,
    request = null,
    selected = null;
  const thisMonth = () => data.today.slice(0, 7);
  const name = (month) => month.slice(0, 4) + '년 ' + Number(month.slice(5)) + '월';
  const man = (n) => (n == null ? '—' : Math.round(n / 10000).toLocaleString('ko-KR'));
  const count = (n) => (n == null ? '—' : Math.round(n).toLocaleString('ko-KR'));
  function change(value, base) {
    if (value == null || !base) return '—';
    const p = (value / base - 1) * 100;
    const kind = Math.abs(p) < 0.05 ? 'neutral' : p > 0 ? 'positive' : 'negative';
    // Tiny bases give unreadable percentages.
    const text = p >= 900 ? Math.round(value / base).toLocaleString('ko-KR') + '배' : (p > 0 ? '+' : '') + p.toFixed(1) + '%';
    return `<span class="revenue-change ${kind}">${text}</span>`;
  }
  // New-patient counts exist only on days entered by hand; mostly blank months are not a total.
  const newPatients = (r) => (r && r.newMissing * 3 <= r.days ? r.newPatients : null);

  function dates(key) {
    const month = thisMonth();
    const parts = $(inputs[key]).value.split(/[,\s]+/).filter(Boolean);
    return parts.map((part) => {
      const full = /^\d{1,2}$/.test(part) ? month + '-' + part.padStart(2, '0') : part;
      const parsed = new Date(full + 'T12:00:00Z');
      if (!full.startsWith(month + '-') || isNaN(parsed) || parsed.toISOString().slice(0, 10) !== full)
        throw Error('날짜는 이번 달의 일자(3, 9) 또는 YYYY-MM-DD로 입력하세요.');
      return full;
    });
  }
  const storageKey = () => 'recentRevenueSchedule:' + thisMonth();
  function restoreSchedule() {
    if ($('recentClosed').dataset.month === thisMonth()) return;
    $('recentClosed').dataset.month = thisMonth();
    const fixed = ['01-01', '03-01', '05-05', '06-06', '08-15', '10-03', '10-09', '12-25'];
    const holidays = fixed.filter((d) => d.slice(0, 2) === thisMonth().slice(5)).map((d) => Number(d.slice(3)));
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(storageKey()));
    } catch {}
    $('recentClosed').value = saved?.closed ?? holidays.join(', ');
    $('recentOpened').value = saved?.opened ?? '';
    $('recentExcluded').value = saved?.excluded ?? '';
  }

  function tiles(view, prior, lastYear) {
    const { running, main, actual } = view;
    const tile = (label, value, sub, lead) =>
      `<div class="metric${lead ? ' revenue-lead' : ''}"><div class="metric-label">${label}</div><div class="metric-value">${value}</div><div class="metric-sub">${sub}</div></div>`;
    const versus = (label, base) =>
      tile(label, change(main.revenue, base?.revenue), base ? `${name(base.month)} ${man(base.revenue)}만원 · 진료 ${base.days}일` : '비교할 기록이 없습니다.');
    const days = running ? main.days : actual.days;
    return (
      tile(
        running ? '이번 달 예상 매출' : '매출',
        man(main.revenue) + '만원',
        `진료 ${days}일${running ? ' 예정' : ''} · 하루 평균 ${man(days && main.revenue != null ? main.revenue / days : null)}만원`,
        true
      ) +
      (running
        ? tile(
            '지금까지',
            man(actual.revenue) + '만원',
            `${main.completed}일 완료 · 예상의 ${main.revenue ? Math.round((actual.revenue / main.revenue) * 100) : 0}% · 오늘 제외`
          )
        : '') +
      versus('전달 대비', prior) +
      versus('전년 같은 달 대비', lastYear)
    );
  }
  function itemTable(view, prior, lastYear) {
    const { running, main, actual } = view;
    const line = (label, pick, { format = man, share = false, kind = '' } = {}) => {
      const value = pick(main);
      const base = (r) => (r ? pick(r) : null);
      return `<tr class="${kind}"><th scope="row">${label}</th>
        ${running ? `<td class="num">${format(pick(actual))}</td>` : ''}
        <td class="num revenue-main">${format(value)}</td>
        <td class="num">${share && main.revenue && value != null ? ((value / main.revenue) * 100).toFixed(1) + '%' : ''}</td>
        <td class="num">${format(base(prior))}</td><td class="num">${change(value, base(prior))}</td>
        <td class="num">${format(base(lastYear))}</td><td class="num">${change(value, base(lastYear))}</td></tr>`;
    };
    const amount = (label, key) => line(label, (r) => r[key], { share: true });
    return `<div class="table-scroll"><table class="revenue-items"><thead><tr><th>만원</th>
      ${running ? '<th class="num">지금까지</th>' : ''}<th class="num">${running ? '이번 달 예상' : name(main.month)}</th><th class="num">비중</th>
      <th class="num">${prior ? name(prior.month) : '전달'}</th><th class="num">증감</th>
      <th class="num">${lastYear ? name(lastYear.month) : '전년 같은 달'}</th><th class="num">증감</th></tr></thead><tbody>
      ${line('총매출', (r) => r.revenue, { share: true, kind: 'revenue-total' })}
      ${amount('본인부담', 'insuredCopay')}${amount('공단청구', 'claimAmount')}${amount('자동차보험', 'autoAmount')}${amount('비급여', 'nonCoveredAmount')}
      ${R.nonCoveredGroups.map((g) => line(g, (r) => r.amounts[g], { share: true, kind: 'revenue-sub' })).join('')}
      ${line('환자 연인원 · 명', (r) => r.patients, { format: count, kind: 'revenue-people' })}
      ${line('신환 · 명', newPatientsOf(view), { format: count })}
      </tbody></table></div>`;
  }
  // The estimate carries no day counts of its own, so judge it by the days it was built from.
  const newPatientsOf = (view) => (r) => (r === view.main && view.running ? (newPatients(view.actual) == null ? null : r.newPatients) : newPatients(r));

  function yearTable(estimate) {
    const years = [...new Set(data.months.map((m) => m.month.slice(0, 4)))].reverse();
    const byMonth = new Map(data.months.map((m) => [m.month, m]));
    const past = data.months.filter((m) => m.month !== thisMonth()).map((m) => m.revenue);
    const low = Math.min(...past),
      high = Math.max(...past);
    const cell = (year, i) => {
      const month = year + '-' + String(i + 1).padStart(2, '0');
      const running = month === thisMonth();
      if (!byMonth.has(month) && !running) return '<td></td>';
      const value = running ? estimate.revenue : byMonth.get(month).revenue;
      const tint = value == null || high === low ? 0 : Math.max(0, Math.min(1, (value - low) / (high - low))) * 45;
      return `<td><button type="button" class="revenue-cell${running ? ' running' : ''}" style="--tint:${Math.round(tint)}%" data-month="${month}" aria-pressed="${month === selected}" aria-label="${name(month)} ${man(value)}만원${running ? ' 예상' : ''}">${man(value)}${running ? '<small>예상</small>' : ''}</button></td>`;
    };
    return `<div class="table-scroll"><table class="revenue-years"><thead><tr><th>만원</th>${Array.from({ length: 12 }, (_, i) => `<th>${i + 1}월</th>`).join('')}<th>월평균</th></tr></thead><tbody>
      ${years
        .map((year) => {
          const done = data.months.filter((m) => m.month.startsWith(year) && m.month !== thisMonth());
          const average = done.length ? done.reduce((sum, m) => sum + m.revenue, 0) / done.length : null;
          return `<tr><th scope="row">${year}</th>${Array.from({ length: 12 }, (_, i) => cell(year, i)).join('')}<td><b>${man(average)}</b><small>${done.length}개월</small></td></tr>`;
        })
        .join('')}</tbody></table></div>
      <div class="chart-subtitle">달을 누르면 위에 그 달의 항목이 나옵니다. 진할수록 매출이 큰 달입니다. 월평균은 끝난 달만 계산합니다. 비급여 기록이 시작된 ${name(data.months[0].month)}부터 있습니다.</div>`;
  }
  function render() {
    if (!data) return;
    try {
      if (!data.months.length) throw Error('월별 매출 자료가 없습니다.');
      const estimate = R.forecast(data.recent, data.today, dates('closed'), dates('opened'), dates('excluded'));
      const running = selected === thisMonth();
      const find = (month) => data.months.find((m) => m.month === month);
      const view = running
        ? { running, main: estimate, actual: estimate.actual }
        : { running, main: find(selected), actual: find(selected) };
      const prior = find(R.addMonths(selected, -1)),
        lastYear = find(R.addMonths(selected, -12));
      const all = data.months.map((m) => m.month).filter((m) => m !== thisMonth());
      $('revenueTitle').textContent = name(selected) + (running ? ' 예상 매출' : ' 매출');
      $('revenuePrev').disabled = !all.some((m) => m < selected);
      $('revenueNext').disabled = running;
      $('revenueNow').hidden = running;
      $('revenueTiles').innerHTML = tiles(view, prior, lastYear);
      $('revenueItems').innerHTML = itemTable(view, prior, lastYear);
      $('revenueYears').innerHTML = yearTable(estimate);
      $('revenueSettings').hidden = !running;
      const notes = running
        ? [
            '끝난 진료일의 평일·토요일 평균에 남은 진료 예정일을 곱한 값입니다. 비급여 세부 예상은 지금까지의 비율로 나눴습니다.',
            estimate.completed < 5 ? '끝난 진료일이 적어 아직 많이 바뀔 수 있습니다.' : '',
            estimate.excluded.length
              ? '계산에서 뺀 날: ' + estimate.excluded.map((d) => Number(d.slice(8)) + '일').join(', ') + ' (금액 없음 또는 직접 제외)'
              : ''
          ]
        : [view.main.unpaid ? '금액이 없는 진료일이 ' + view.main.unpaid + '일 있어 실제보다 적을 수 있습니다.' : ''];
      if ([view.main, prior, lastYear].some((r) => r && r.amounts['한약'] == null))
        notes.push('비급여 세부의 —는 항목이 절반 이상 입력되지 않은 달입니다.');
      $('revenueNote').textContent = notes.filter(Boolean).join(' ');
      $('revenueStatus').textContent = '';
    } catch (e) {
      $('revenueStatus').textContent = e.message;
    }
  }
  function choose(month) {
    selected = month;
    render();
  }
  async function refresh() {
    if (data && Date.now() - loadedAt < 600000) return render();
    if (request) return request;
    $('revenueStatus').textContent = '월별 매출을 불러오는 중…';
    request = (async () => {
      try {
        const res = await fetch('/api/reports/revenue-months', { cache: 'no-store' });
        const body = await res.json();
        if (!res.ok) throw Error(body.error || '조회 실패');
        data = body.report;
        loadedAt = Date.now();
        selected ??= thisMonth();
        restoreSchedule();
        render();
      } catch (e) {
        $('revenueStatus').textContent = '월별 매출을 불러오지 못했습니다. ' + e.message;
      } finally {
        request = null;
      }
    })();
    return request;
  }
  function step(direction) {
    const months = [...new Set([...data.months.map((m) => m.month), thisMonth()])].sort();
    const next = months[months.indexOf(selected) + direction];
    if (next) choose(next);
  }
  $('revenuePrev').onclick = () => data && step(-1);
  $('revenueNext').onclick = () => data && step(1);
  $('revenueNow').onclick = () => choose(thisMonth());
  $('revenueYears').addEventListener('click', (event) => {
    const month = event.target.closest('[data-month]')?.dataset.month;
    if (!month) return;
    choose(month);
    $('forecast').scrollIntoView({ block: 'start' });
    $('revenueYears').querySelector(`[data-month="${month}"]`).focus({ preventScroll: true });
  });
  for (const id of Object.values(inputs))
    $(id).addEventListener('change', () => {
      if (!data) return;
      render();
      if ($('revenueStatus').textContent) return;
      const values = Object.entries(inputs).map(([key, field]) => [key, $(field).value]);
      localStorage.setItem(storageKey(), JSON.stringify(Object.fromEntries(values)));
    });
  window.refreshRecentRevenue = refresh;
})();
