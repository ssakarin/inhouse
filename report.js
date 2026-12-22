const StatsReport = (() => {
  'use strict';
  const host = document.getElementById('analysisHost');
  const root = host.attachShadow({ mode: 'open' });
  root.append(document.getElementById('analysisTemplate').content.cloneNode(true));
  const $ = (id) => root.getElementById(id);
  const esc = (value) =>
    String(value ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );
  const num = (n, u = '') => (n == null ? '—' : n.toLocaleString('ko-KR') + u);
  const pct = (n) => (n == null ? '—' : num(Math.round(n * 10) / 10, '%'));
  const money = (n) => num(n, '원');
  const rate = (a, b) => (b ? pct((a * 100) / b) : '—');
  const short = (d) => d.slice(5).replace('-', '/');
  const rangeText = (r) => (r.start === r.end ? r.start : r.start + ' ~ ' + r.end);
  const row = (label, value) => '<div class="line"><span>' + label + '</span><b>' + value + '</b></div>';
  const table = (head, rows) =>
    '<div class="scroll"><table><thead><tr>' +
    head.map((h) => '<th>' + h + '</th>').join('') +
    '</tr></thead><tbody>' +
    rows.map((r) => '<tr>' + r.map((v) => '<td>' + v + '</td>').join('') + '</tr>').join('') +
    '</tbody></table></div>';
  const bar = (values, total) =>
    '<div class="bar">' +
    values
      .map(
        ([v, c]) =>
          '<i class="' +
          c +
          '" style="width:' +
          (total ? Math.max(0, Math.min(100, (v / total) * 100)) : 0) +
          '%"></i>'
      )
      .join('') +
    '</div>';
  const panel = (title, body, subtitle = '') =>
    '<section class="panel"><h2>' + title + '</h2><small>' + subtitle + '</small>' + body + '</section>';
  const grid = (a, b) => '<div class="grid">' + a + b + '</div>';
  async function fetchReport(opts) {
    const res = await fetch('/api/reports/dashboard?' + new URLSearchParams(opts), { cache: 'no-store' });
    if (res.status === 403 || res.status === 401) {
      location.reload();
      throw Error('로그인이 필요합니다.');
    }
    const body = await res.json();
    if (!res.ok) throw Error(body.error || '조회 실패');
    return body.report;
  }
  function notice(r) {
    const { start, end, quality: q, flow: f, money: m } = r.current;
    const todayOnly = start === end && start === today();
    const issues = [];
    if (!todayOnly && q.ongoing) issues.push('미마감 기간');
    if (q.missing.length) issues.push('휴진·누락 확인 ' + q.missing.length + '일');
    if (!todayOnly && q.partial.length) issues.push('진료비 전체 공란 ' + q.partial.length + '일');
    if (q.noRoster.length) issues.push('예약 자료 없음 ' + q.noRoster.length + '일');
    if (q.manualOnlyDays) issues.push('수기만 반영 ' + q.manualOnlyDays + '일');
    const list = (title, ds) => (ds.length ? '<p>' + title + '　' + ds.join(', ') + '</p>' : '');
    if (todayOnly) {
      if (!issues.length) return '';
      return (
        '<details class="notice warn"><summary>확인 필요　' + issues.join(' · ') + '</summary>' +
        list('캘린더상 진료일 중 기록 없음', q.missing) +
        list('예약 집계 없음', q.noRoster) +
        '</details>'
      );
    }
    return (
      '<details class="notice ' +
      (issues.length ? 'warn' : '') +
      '"><summary>' +
      (issues.length ? '확인 필요　' + issues.join(' · ') : '자료 점검　예정 진료일과 금액 기록 확인') +
      '　/　진료비 기록 ' +
      q.covered +
      ' / ' +
      f.visits +
      '건 (' +
      pct(q.coveragePct) +
      ')</summary>' +
      list('캘린더상 진료일 중 기록 없음', q.missing) +
      list('진료비가 하루 전체 비어 있는 날짜', q.partial) +
      list('예약 집계 없음', q.noRoster) +
      '<p>일부 금액 공란은 0원으로 계산합니다. 금액에 수기를 반영한 날 ' +
      m.manualDays +
      '일. 휴진일은 실제 일정과 대조해 주세요.</p>' +
      '<p>최종 기록　' +
      ['방문', '진료비', '예약', '수기']
        .map((n, i) => n + ' ' + (r.latest[['visits', 'fees', 'bookings', 'manual'][i]] || '미확인'))
        .join('　·　') +
      '</p></details>'
    );
  }
  function chart(items) {
    const max = Math.max(1, ...items.map((i) => i.n || 0)),
      step = Math.max(1, Math.ceil(items.length / 7));
    return (
      '<div class="chart">' +
      items
        .map(({ n, label, tip, incomplete }, i) => {
          const show = i % step === 0;
          return (
            '<div class="bin" title="' +
            tip +
            '" aria-label="' +
            tip +
            '"><span>' +
            (show ? num(n) : '') +
            '</span><i class="' +
            (incomplete ? 'incomplete' : n === max ? 'high' : '') +
            '" style="height:' +
            (n ? Math.max(1, (n / max) * 78) : 0) +
            '%"></i><label>' +
            (show ? label : '') +
            '</label></div>'
          );
        })
        .join('') +
      '</div>'
    );
  }
  function overview(r, single) {
    const s = r.current,
      { flow: f, money: m, booking: b, outcome: o, retention: c } = s;
    const visits = !!f.visits;
    const card = (href, label, value, sub) =>
      `<a class="kpi" href="#${href}"><span>${label}</span><strong>${value}</strong><small>${sub}</small></a>`;
    const man = (n) => num(Math.round(n / 10000), '만원');
    const noRecord = s.quality.manualOnlyDays ? '수기 자료만 반영' : '개별 기록 없음';
    const outcomeSub =
      s.end < o.start
        ? '입력 시작 전'
        : o.eligible
          ? '응답 ' + num(o.scored) + ' / 대상 ' + num(o.eligible, '건')
          : '응답 대상 기록 없음';
    if (single) {
      const currentDate = today();
      const isToday = s.start === currentDate;
      const feePending = isToday || (s.start === ClinicCalendar.shift(currentDate, -1) && m.total == null);
      const booked =
        b.count != null
          ? '이행 ' + num(b.attended) + ' / 예약 ' + num(b.count, '명')
          : b.scheduled != null
            ? '예약 ' + num(b.scheduled, '명') + ' · 이행 미확인'
            : '대조 자료 없음';
      return (
        '<div class="kpis">' +
        card('booking', '내원 인원', num(s.patients, '명'), visits ? '개별 기록 ' + num(f.visits, '건') : noRecord) +
        card(
          'clinic',
          '초진·재초진',
          num(visits ? f.initial : null, '건'),
          visits ? '처방 단독 제외 · 진료 ' + num(f.core, '건') : noRecord
        ) +
        (feePending
          ? card('revenue', '총진료비', '미집계', isToday ? '당일 진료비는 아직 집계되지 않습니다' : '금액 기록 없음')
          : card(
          'revenue',
          m.complete ? '총진료비' : '진료비 기록 소계',
          money(m.total),
          m.total == null ? '금액 기록 없음' : m.perVisit == null ? '건당 금액 산출 불가' : '건당 ' + money(m.perVisit)
        )) +
        card('booking', '예약 이행', pct(b.attendancePct), booked) +
        card('outcome', '신호등 호전율', pct(o.betterPct), outcomeSub) +
        '</div>'
      );
    }
    // Totals shrink with closed or unrecorded days, so ranges lead with the daily average.
    const perDay = (n, days) => (n == null || !days ? null : n / days);
    const average = (n, unit) =>
      n == null ? '—' : n.toLocaleString('ko-KR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + unit;
    const recordedDays = s.days - s.quality.manualOnlyDays;
    return (
      '<div class="kpis">' +
      card(
        'booking',
        '하루 평균 내원',
        average(perDay(s.patients, s.days), '명'),
        '합계 ' + num(s.patients, '명') + ' · 진료 ' + num(s.days, '일')
      ) +
      card(
        'clinic',
        '하루 평균 초진·재초진',
        average(perDay(visits ? f.initial : null, recordedDays), '건'),
        visits ? '합계 ' + num(f.initial, '건') : noRecord
      ) +
      card(
        'revenue',
        '하루 평균 진료비',
        m.perDay == null ? '—' : man(m.perDay),
        m.total == null ? '금액 기록 없음' : (m.complete ? '합계 ' : '기록 소계 ') + man(m.total)
      ) +
      // Follow-up needs 21 days, so a range reports the cohort from 21 days earlier.
      card(
        'outcome',
        '재진율 / 삼진율',
        c.eligible ? pct(c.returnPct) + ' / ' + pct(c.thirdPct) : '—',
        '<b id="recentFollowup">3주 안 됨 …</b>'
      ) +
      card('outcome', '신호등 호전율', pct(o.betterPct), outcomeSub) +
      '</div>'
    );
  }
  function attendance(f) {
    const count = (v) => num(f.visits ? v : null, '건');
    return panel(
      '방문 구성',
      row('초진·재초진', count(f.initial)) +
        row('그 외 진료', count(f.core - f.initial)) +
        row('처방 단독', count(f.prescription)) +
        row('추나 / 약침', count(f.chuna) + ' / ' + count(f.pharma)),
      '개별 방문 기록 기준 · 추나와 약침은 중복 가능'
    );
  }
  function dailyArrival(s) {
    const h = s.operations,
      b = s.booking,
      hasTime = h.peakHour != null;
    const timeline = h.hours
      .map((n, i) => ({ label: i + '시', n, tip: i + '시 ' + n + '건' }))
      .filter((v, i) => v.n || (i >= 9 && i <= 18));
    const title = hasTime ? '최다 접수 ' + h.peakHour + '시대 · ' + num(h.peak, '건') : '접수 시각 기록 없음';
    const chartBody = hasTime ? chart(timeline) : '<p>선택일에 접수 시각을 확인할 수 있는 방문이 없습니다.</p>';
    const visits = panel(
      '시간대별 접수',
      chartBody + '<p>시각 미확인 ' + num(h.missingTime, '건') + '</p>',
      title
    );
    const docs = s.doctors.filter((d) => d.visits > 0);
    const byDoctor = panel(
      '원장별 방문',
      docs.length
        ? table(
            ['원장', '진료', '초진·재초진', '금액 기록', '기록 소계'],
            docs.map((d) => [
              esc(d.name),
              num(d.visits),
              num(d.initial),
              num(d.covered) + ' / ' + num(d.visits),
              money(d.revenue)
            ])
          )
        : '<p>개별 진료 기록이 없습니다.</p>',
      '선택일 담당 원장 기준 · 수기 금액 제외'
    );
    return grid(attendance(s.flow), visits) + byDoctor;
  }
  function dailyBooking(s) {
    const b = s.booking,
      h = s.operations,
      hasTime = h.peakHour != null,
      hasRoster = !!h.bookedHours;
    const rows = [];
    for (let i = 0; i < 24; i++) {
      const booked = h.bookedHours?.[i];
      if (!h.hours[i] && !booked) continue;
      rows.push([i + '시', num(booked), num(h.attendedHours?.[i]), num(hasTime ? h.hours[i] : null)]);
    }
    const summary = panel(
      '선택일 예약',
      row('예약 인원', num(b.scheduled, '명')) +
        row('당일 내원 확인', num(b.attended, '명')) +
        row('이행 미확인', num(b.notConfirmed, '명')) +
        row('예약 이행률', pct(b.attendancePct)) +
        row('수기 노쇼 / 취소', num(b.noShow, '명') + ' / ' + num(b.cancelled, '명')) +
        '<p>' +
        (b.count == null
          ? '당일 예약·내원을 대조할 자료가 부족합니다.'
          : '이행 미확인에는 취소, 미연결, 기록 누락이 포함될 수 있습니다.') +
        '</p>',
      b.manualDays ? '수기 예약 합계' : '당일 예약 명단과 방문 기록 대조'
    );
    const unassigned = hasRoster ? b.scheduled - h.bookedHours.reduce((a, v) => a + v, 0) : null;
    const schedule = panel(
      '시간대별 예약과 접수',
      rows.length
        ? table(['시간대', '예약', '해당 예약 중 당일 내원', '실제 접수'], rows)
        : '<p>시간이 기록된 예약이나 방문이 없습니다.</p>',
      '예약은 예약 시각, 실제 접수는 방문 시각 기준 · 시각 미확인 예약 ' +
        num(unassigned, '명') +
        ' / 접수 ' +
        num(h.missingTime, '건')
    );
    return grid(summary, attendance(s.flow)) + schedule;
  }
  function dailyOutcome(s) {
    const o = s.outcome;
    if (s.end < o.start)
      return panel('선택일 치료 경과', '<p>신호등 입력 시작일(' + o.start + ') 이전입니다.</p>');
    if (!s.flow.visits)
      return panel('선택일 치료 경과', '<p>선택일 방문 기록이 없어 응답 대상을 확인할 수 없습니다.</p>');
    const answers = panel(
      '선택일 신호등 응답',
      bar(
        [
          [o.better, ''],
          [o.same, 'mid'],
          [o.worse, 'bad']
        ],
        o.scored
      ) +
        row('호전 · 4~5점', num(o.better, '건') + '　' + pct(o.betterPct)) +
        row('유지 · 3점', num(o.same, '건') + '　' + rate(o.same, o.scored)) +
        row('악화 · 1~2점', num(o.worse, '건') + '　' + rate(o.worse, o.scored)) +
        row('악화 중 환자사유(N)', num(o.worsePatientReason, '건')),
      '선택일 재내원 시 직전 치료에 대해 응답한 결과'
    );
    const input = panel(
      '입력 현황',
      row('입력 대상', num(o.eligible, '건')) +
        row('입력 완료', num(o.scored, '건')) +
        row('미입력', num(o.eligible - o.scored, '건')) +
        row('입력률', pct(o.inputPct)),
      '이전 치료 이력이 있는 방문 기준 · 처방 단독 제외'
    );
    const scored = s.doctors.filter((d) => d.scores > 0);
    return (
      grid(answers, input) +
      (scored.length
        ? panel(
            '직전 치료 원장별 응답',
            table(
              ['직전 원장', '응답', '호전', '호전율'],
              scored.map((d) => [esc(d.name), num(d.scores), num(d.better), rate(d.better, d.scores)])
            ),
            '선택일에 입력된 응답 기준'
          )
        : '')
    );
  }
  function revenue(s) {
    const m = s.money;
    const single = s.start === s.end;
    const stat = (name, value) => '<div><span>' + name + '</span><strong>' + value + '</strong></div>';
    return (
      '<section class="panel full"><h2>선택 기간 진료비</h2><small>' +
      (single ? s.start : s.start + ' ~ ' + s.end) +
      ' · 금액 기록 ' +
      num(m.days, '일') +
      '</small><div class="stats">' +
      stat(m.complete ? '총진료비' : '기록 소계', money(m.total)) +
      (single ? '' : stat('진료일당 평균', money(m.perDay))) +
      stat('건당 진료비', money(m.perVisit)) +
      stat('본인부담', money(m.insuredCopay)) +
      stat('공단청구', money(m.claimAmount)) +
      stat('자동차보험', money(m.autoAmount)) +
      stat('비급여', money(m.nonCovered)) +
      '</div><p>위쪽에서 고른 조회 기간의 금액입니다. 금액이 빠진 날은 평균에서 제외하며, 빠진 항목이 있으면 합계와 다를 수 있습니다.</p></section>'
    );
  }
  // Each column is one period: the stacked bar on top and its numbers right below it.
  function visitChart(r) {
    const items = r.trend
      .filter((t) => t.patients || t.booked)
      .map((t) => {
        const known = t.attended != null;
        const attended = t.attended ?? 0;
        return {
          ...t,
          known,
          walkIn: known && t.patients != null ? Math.max(0, t.patients - attended) : null,
          missed: known ? Math.max(0, t.booked - attended) : null
        };
      });
    if (!items.length) return '<p>선택 기간에 내원이나 예약 기록이 없습니다.</p>';
    const height = (t) => (t.known ? t.attended + (t.walkIn ?? 0) + t.missed : t.patients);
    const max = Math.max(1, ...items.map(height));
    const label = (t) => {
      if (r.unit === 'month') return t.start.slice(2, 4) + '/' + t.start.slice(5, 7);
      if (r.unit === 'week') return short(t.start) + '~';
      const day = new Date(t.start + 'T12:00:00Z').getUTCDay();
      return short(t.start) + '<small>' + '일월화수목금토'[day] + '</small>';
    };
    const part = (n, kind) => (n ? '<i class="' + kind + '" style="height:' + (n / max) * 100 + '%"></i>' : '');
    const bars = items.map((t) => {
      const tip = t.known
        ? '내원 ' + num(t.patients) + ' · 예약 이행 ' + t.attended + ' · 예약 없이 ' + num(t.walkIn) + ' · 이행 미확인 ' + t.missed
        : '내원 ' + num(t.patients) + ' · 예약 자료 없음';
      return (
        '<td title="' +
        rangeText(t) +
        '  ' +
        tip +
        '"><div class="stack">' +
        (t.known
          ? part(t.missed, 'missed') + part(t.walkIn, 'walkIn') + part(t.attended, 'attended')
          : part(t.patients, 'unknown')) +
        '</div></td>'
      );
    });
    const line = (name, kind, value) =>
      '<tr><th scope="row">' +
      (kind ? '<i class="key ' + kind + '"></i>' : '') +
      name +
      '</th>' +
      items.map((t) => '<td>' + value(t) + '</td>').join('') +
      '</tr>';
    return (
      '<div class="scroll"><table class="visits" style="min-width:' +
      (108 + items.length * 37) +
      'px"><tbody><tr class="bars"><th scope="row"><small>막대 높이<br>= 인원</small></th>' +
      bars.join('') +
      '</tr><tr class="dates"><th scope="row">' +
      { day: '날짜', week: '주 시작', month: '월' }[r.unit] +
      '</th>' +
      items.map((t) => '<th scope="col">' + label(t) + '</th>').join('') +
      '</tr>' +
      line('<b>전체 내원</b>', '', (t) => '<b>' + num(t.patients) + '</b>') +
      line('예약 이행', 'attended', (t) => num(t.attended)) +
      line('예약 없이', 'walkIn', (t) => num(t.walkIn)) +
      line('이행 미확인', 'missed', (t) => num(t.missed)) +
      line('이행률', '', (t) => (t.known && t.booked ? Math.round((t.attended * 100) / t.booked) + '%' : '—')) +
      line('초진', '', (t) => num(t.initial)) +
      '</tbody></table></div>'
    );
  }
  // Average arrivals per clinic day by weekday and hour; a deeper tint is busier.
  function arrivalTable(h) {
    const order = '월화수목금토일';
    const days = [...h.weekdays].sort((a, b) => order.indexOf(a.weekday) - order.indexOf(b.weekday));
    const total = (xs) => xs.reduce((a, v) => a + v, 0);
    // A stray time outside clinic hours is an entry error, not a column of its own.
    const hours = h.hours.map((n, i) => i).filter((i) => i >= 9 && i <= 18);
    const outside = total(h.hours.filter((n, i) => !hours.includes(i)));
    const max = Math.max(...days.flatMap((d) => hours.map((i) => d.arrivals[i] / d.days)), 0);
    const avg = (n) => (Math.round(n * 10) / 10).toFixed(1);
    const body = max
      ? '<div class="scroll"><table class="arrivals"><thead><tr><th>요일</th>' +
        hours.map((i) => '<th>' + i + '시</th>').join('') +
        '<th>하루 평균</th></tr></thead><tbody>' +
        days
          .map(
            (d) =>
              '<tr><td>' +
              d.weekday +
              '<small>' +
              d.days +
              '일</small></td>' +
              hours
                .map((i) => {
                  const n = d.arrivals[i] / d.days;
                  return n
                    ? '<td style="--tint:' +
                        Math.round((n / max) * 70) +
                        '%" title="' +
                        d.weekday +
                        '요일 ' +
                        i +
                        '시 · 실제 ' +
                        d.arrivals[i] +
                        '건 / ' +
                        d.days +
                        '일">' +
                        avg(n) +
                        '</td>'
                    : '<td class="none">–</td>';
                })
                .join('') +
              '<td class="total"><b>' +
              avg(total(d.arrivals) / d.days) +
              '</b></td></tr>'
          )
          .join('') +
        '</tbody></table></div>'
      : '<p>접수 시각이 기록된 방문이 없습니다.</p>';
    return (
      '<section class="panel full"><h2>요일·시간대별 접수</h2><small>진료일 하루당 평균 인원 · 진할수록 많음</small>' +
      body +
      '<p>접수 시각 기준 · 시각이 없는 방문 ' +
      num(h.missingTime, '건') +
      ' 제외' +
      (outside ? ' · 9~18시대 밖으로 기록된 ' + num(outside, '건') + '은 하루 평균에만 포함' : '') +
      '</p></section>'
    );
  }
  function bookingView(r) {
    const s = r.current,
      b = s.booking,
      c = s.retention;
    const stat = (name, value, sub = '') =>
      '<div><span>' + name + '</span><strong>' + value + '</strong><small>' + sub + '</small></div>';
    const stats =
      '<div class="stats">' +
      stat('전체 내원', num(s.patients, '명'), '진료 ' + num(s.days, '일')) +
      stat('예약', num(b.count, '명'), '이행 ' + num(b.attended, '명')) +
      stat('예약 이행률', pct(b.attendancePct), '이행 미확인 ' + num(b.notConfirmed, '명')) +
      stat('내원 중 예약 비율', pct(b.sharePct), '나머지는 예약 없이 내원') +
      (r.next.booked == null ? '' : stat('다음 진료 예정일', num(r.next.booked, '명'), short(r.next.date) + ' 예약')) +
      (b.noShowDays || b.cancelDays
        ? stat('수기 노쇼 / 취소', num(b.noShow) + ' / ' + num(b.cancelled), b.noShowDays + '일 / ' + b.cancelDays + '일 입력')
        : '') +
      '</div>';
    const notes = [
      b.days
        ? '이행 미확인은 예약했지만 그날 내원 기록이 없는 인원으로 취소·기록 누락·차트 미연결(' +
          num(b.unmatched, '명') +
          ')을 포함하며, 노쇼와 다릅니다.'
        : '예약과 내원을 대조할 자료가 없습니다.',
      b.days && b.days < s.days
        ? '진료 ' + s.days + '일 중 ' + b.days + '일만 예약 자료가 있어, 자료가 없는 날의 내원은 예약 없이에 들어갈 수 있습니다.'
        : '',
      b.manualDays ? '수기 보충 ' + b.manualDays + '일.' : ''
    ];
    const retention =
      '<section class="panel full"><h2>예약 유무와 재방문</h2>' +
      table(
        ['초진 후 7일 명단', '완료 초진', '7일 내 재방문', '21일 재진율', '21일 삼진율'],
        [
          ['예약 있음', c.booked],
          ['예약 미확인', c.without],
          ['명단 불충분', c.unknown]
        ].map(([name, g]) => [name, g.eligible + '건', pct(g.return7Pct), pct(g.returnPct), pct(g.thirdPct)])
      ) +
      '<p>' +
      rangeText(c) +
      ' 초진 기준입니다. 다음 날부터 7일간의 예약 명단을 대조했습니다. 예약을 잡은 시점과 취소 이력은 알 수 없습니다.</p></section>';
    return (
      '<section class="panel full"><h2>내원과 예약</h2>' +
      stats +
      visitChart(r) +
      '<p>' +
      notes.filter(Boolean).join(' ') +
      '</p></section>' +
      arrivalTable(s.operations) +
      retention
    );
  }
  let weeksRequest = null;
  function fetchWeeks() {
    if (!weeksRequest || Date.now() - weeksRequest.at > 600000) {
      const promise = fetch('/api/reports/followup-weeks', { cache: 'no-store' }).then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw Error(body.error || '조회 실패');
        return body.report;
      });
      const request = { at: Date.now(), promise };
      weeksRequest = request;
      promise.catch(() => {
        if (weeksRequest === request) weeksRequest = null;
      });
    }
    return weeksRequest.promise;
  }
  function weeksTable({ weeks, usual, today, through }) {
    const ago = (w) => {
      const days = Math.floor((Date.parse(today) - Date.parse(w.start)) / 86400000);
      return days < 7 ? '이번 주' : days < 14 ? '저번 주' : Math.floor(days / 7) + '주 전';
    };
    // Finished cells compare with the final usual rate, running ones with the usual rate at the same age.
    // The tint deepens with the size of the gap and is full from 30 points.
    const chip = (diff) => {
      const value = Math.abs(diff) < 0.05 ? 0 : diff;
      const strength = Math.round(Math.min(1, Math.abs(value) / 30) * 65);
      const sign = value > 0 ? '+' : value < 0 ? '−' : '';
      return (
        '<b class="gap ' +
        (value > 0 ? 'above' : value < 0 ? 'below' : '') +
        '" style="--tint:' +
        strength +
        '%">' +
        sign +
        Math.abs(value).toFixed(1) +
        '%p</b>'
      );
    };
    const gap = (count, n, usualPct) => (usualPct == null ? '' : ' ' + chip((count * 100) / n - usualPct));
    const cell = (w, name, started) => {
      const c = w[name],
        n = w.initial;
      if (!n || !started) return '–';
      const usualPct = c.done ? usual[name] : c.expected == null ? null : (c.expected * 100) / n;
      const value = c.done ? pct(c.pct) : '<span class="running">현재 ' + rate(c.count, n) + '</span>';
      return value + '<small>' + c.count + ' / ' + n + gap(c.count, n, usualPct) + '</small>';
    };
    const after = (w, days) => (Date.parse(through) - Date.parse(w.start)) / 86400000 >= days;
    return (
      '<div class="gapLegend"><b>색 칸 = 평소와의 차이</b>' +
      [-30, -15, 0, 15, 30].map(chip).join('') +
      '<span>차이가 클수록 진하게 · <span class="running">현재</span>는 관찰 중</span></div>' +
      table(
        ['초진 주', '초진', '7일 내 재진', '14일 내 삼진', '21일 재진', '21일 삼진'],
        [
          ...weeks.map((w) => [
            ago(w) + '<small>' + short(w.start) + '~' + short(w.end) + '</small>',
            num(w.initial, '건'),
            cell(w, 'second7', true),
            cell(w, 'third14', w.ended),
            cell(w, 'second21', after(w, 14)),
            cell(w, 'third21', after(w, 14))
          ]),
          [
            '<b>평소</b><small>완료된 최근 8주</small>',
            num(usual.initial, '건'),
            pct(usual.second7),
            pct(usual.third14),
            pct(usual.second21),
            pct(usual.third21)
          ]
        ]
      ) +
      '<p>노란색 현재는 아직 관찰 중인 주로, 앞으로 더 오를 수 있습니다. 관찰이 끝난 칸은 맨 아래 평소와, 관찰 중인 칸은 완료된 최근 8주 초진이 같은 경과일까지 다시 온 비율과 비교합니다. 색은 차이의 크기만 나타냅니다. 한 주 초진이 적으면 한두 명에도 색이 진해지니 2~3주 흐름으로 보세요. 처방 단독 제외 · ' +
      through +
      '까지 반영</p>'
    );
  }
  // Both fill in after the main report so it never waits for the weekly query.
  function loadWeeks() {
    const full = $('followupWeeks'),
      line = $('recentFollowup');
    if (!full && !line) return;
    fetchWeeks()
      .then((data) => {
        if (full) full.innerHTML = weeksTable(data);
        if (line) {
          const { start, end, initial, returnPct, thirdPct } = data.recent;
          line.textContent = '3주 안 됨 ' + (initial ? pct(returnPct) + ' / ' + pct(thirdPct) : '초진 없음');
          line.title = start + ' ~ ' + end + ' 초진 ' + initial + '건의 현재 값 · 아직 더 오를 수 있습니다.';
        }
      })
      .catch((e) => {
        if (full) full.textContent = '주별 재방문 조회 실패 · ' + (e?.message || '');
        if (line) line.textContent = '3주 안 됨 조회 실패';
      });
  }
  function signal(r) {
    const o = r.current.outcome;
    const head =
      '<section class="panel full"><h2>치료 경과 신호등</h2><small>직전 치료에 대한 응답 · 호전 4~5점 / 유지 3점 / 악화 1~2점</small>';
    if (r.current.end < o.start)
      return head + '<p>신호등 입력 시작일(' + o.start + ') 이전 기간입니다.</p></section>';
    const summary =
      bar(
        [
          [o.better, ''],
          [o.same, 'mid'],
          [o.worse, 'bad']
        ],
        o.scored
      ) +
      table(
        ['응답', '건수', '비중', '7일 재방문'],
        [
          ['호전', 'better'],
          ['유지', 'same'],
          ['악화', 'worse']
        ].map(([label, k]) => {
          const a = o.returnByScore[k];
          return [label, o[k], rate(o[k], o.scored), a.eligible ? a.returned + ' / ' + a.eligible : '관찰 자료 없음'];
        })
      ) +
      row('입력률', pct(o.inputPct) + ' (' + num(o.scored) + ' / ' + num(o.eligible, '건') + ')') +
      row('악화 중 환자사유(N)', num(o.worsePatientReason, '건')) +
      row('연속 악화 응답', num(o.consecutive, '건'));
    return (
      head +
      summary +
      '<p>' +
      o.start +
      '부터 이전 치료 이력이 있는 방문 기준 · 처방만 받은 날과 미입력은 제외 · 재방문은 7일 관찰이 끝난 응답 기준</p></section>'
    );
  }
  function outcomeView(r) {
    const weekly =
      '<section class="panel full"><h2>초진 주별 재방문</h2><small>선택 기간과 관계없이 최근 8주 · 이번 주와 저번 주도 포함</small><div id="followupWeeks">불러오는 중…</div></section>';
    const c = r.current.retention;
    const treatments = c.treatments.length
      ? '<section class="panel full"><h2>초진 치료별 전환</h2>' +
        table(
          ['치료 구성', '완료 초진', '7일 내 재방문', '21일 재진율', '21일 삼진율'],
          [{ ...c, name: '전체' }, ...c.treatments].map((g) => [
            esc(g.name),
            g.eligible + '건',
            pct(g.return7Pct),
            pct(g.returnPct),
            pct(g.thirdPct)
          ])
        ) +
        '<p>' +
        rangeText(c) +
        ' 초진 당일 기준 · 처방 단독 제외 · 10건 미만은 해석에 주의하세요. 치료 구성에 따른 차이는 환자 특성의 영향도 받습니다.</p></section>'
      : '';

    return weekly + treatments + signal(r);
  }
  function render(view, r, selectDates) {
    const s = r.current,
      single = s.start === s.end;
    let body;
    if (view === 'overview') body = overview(r, single) + (single ? dailyArrival(s) : '');
    if (view === 'booking') body = single ? dailyBooking(s) : bookingView(r);
    if (view === 'outcome') body = single ? dailyOutcome(s) : outcomeView(r);
    if (view === 'revenue') body = revenue(s);
    const stale =
      r.latest.visits && r.latest.visits < s.start
        ? '<div class="notice row">선택 기간에 개별 방문 기록이 없습니다. <button id="latest" class="push">마지막 방문일 ' +
          r.latest.visits +
          ' 조회</button></div>'
        : '';
    $('content').innerHTML = stale + notice(r) + body;
    loadWeeks();
    if ($('latest'))
      $('latest').onclick = () => selectDates({ period: 'day', start: r.latest.visits, end: r.latest.visits });
    // Show the latest periods first when the chart is wider than the screen.
    const visits = root.querySelector('.visits');
    if (visits) requestAnimationFrame(() => (visits.parentElement.scrollLeft = visits.parentElement.scrollWidth));
  }
  return { render, fetchReport };
})();
