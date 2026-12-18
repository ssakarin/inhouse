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
  let metric = 'booked';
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
    const { quality: q, flow: f, money: m } = r.current;
    const issues = [];
    if (q.ongoing) issues.push('미마감 기간');
    if (q.missing.length) issues.push('휴진·누락 확인 ' + q.missing.length + '일');
    if (q.partial.length) issues.push('진료비 전체 공란 ' + q.partial.length + '일');
    if (q.noRoster.length) issues.push('예약 자료 없음 ' + q.noRoster.length + '일');
    if (q.manualOnlyDays) issues.push('수기만 반영 ' + q.manualOnlyDays + '일');
    const list = (title, ds) => (ds.length ? '<p>' + title + '　' + ds.join(', ') + '</p>' : '');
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
  function drawTrend(r) {
    const fields = {
      patients: '내원 연인원',
      revenue: '진료비 (만원)',
      initial: '초진',
      booked: '예약',
      attended: '예약 이행'
    };
    const items = r.trend.map((t) => {
      const n = t[metric];
      return {
        label: r.unit === 'month' ? +t.start.slice(5, 7) + '월' : short(t.start),
        n: metric === 'revenue' && n != null ? Math.round(n / 1000) / 10 : n,
        tip: rangeText(t) + ' ' + fields[metric] + ' ' + num(n, metric === 'revenue' ? '원' : '명'),
        incomplete: metric === 'revenue' && !t.complete
      };
    });
    $('trend').innerHTML = chart(items);
    $('trendTitle').textContent = fields[metric] + ' 추이';
    $('trendNote').textContent =
      '단위 ' +
      { day: '일', week: '주', month: '월' }[r.unit] +
      ' · — 자료 없음' +
      (metric === 'revenue' ? ' · 빗금은 미완전 소계' : '');
  }
  function overview(r, single) {
    const s = r.current,
      { flow: f, money: m, booking: b, outcome: o } = s;
    const visits = !!f.visits;
    const card = (href, label, value, sub) =>
      `<a class="kpi" href="#${href}"><span>${label}</span><strong>${value}</strong><small>${sub}</small></a>`;
    const revenue = m.total == null ? '—' : single ? money(m.total) : num(Math.round(m.total / 10000), '만원');
    const covered = visits
      ? '개별 기록 ' + num(f.visits, '건')
      : s.quality.manualOnlyDays
        ? '수기 자료만 반영'
        : '개별 기록 없음';
    const isScored = s.end >= o.start;
    return (
      '<div class="kpis">' +
      card(
        'booking',
        single ? '내원 인원' : '내원 연인원',
        num(s.patients, '명'),
        single ? covered : '진료 ' + num(s.days, '일') + ' · 실환자 ' + num(visits ? f.unique : null, '명')
      ) +
      card(
        'clinic',
        '초진·재초진',
        num(visits ? f.initial : null, '건'),
        visits ? '처방 단독 제외 · 진료 ' + num(f.core, '건') : covered
      ) +
      card(
        'booking',
        '예약 이행',
        pct(b.attendancePct),
        b.count != null
          ? '이행 ' + num(b.attended) + ' / 예약 ' + num(b.count, '명')
          : b.scheduled != null
            ? '예약 ' + num(b.scheduled, '명') + ' · 이행 미확인'
            : '대조 자료 없음'
      ) +
      card(
        'outcome',
        '신호등 호전율',
        pct(o.betterPct),
        !isScored
          ? '입력 시작 전'
          : o.eligible
            ? '응답 ' + num(o.scored) + ' / 대상 ' + num(o.eligible, '건')
            : '응답 대상 기록 없음'
      ) +
      card(
        'revenue',
        m.complete ? '총진료비' : '진료비 기록 소계',
        revenue,
        m.total == null
          ? '금액 기록 없음'
          : m.perVisit != null
            ? '건당 ' + money(m.perVisit)
            : '건당 금액 산출 불가'
      ) +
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
        row('악화 · 1~2점', num(o.worse, '건') + '　' + rate(o.worse, o.scored)),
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
    return grid(
      panel(
        '진료비',
        row(m.complete ? '총진료비' : '기록 소계', money(m.total)) +
          row('건당 진료비', money(m.perVisit)) +
          (s.start === s.end ? '' : row('진료일당 평균', money(m.perDay))) +
          '<p>수기 금액이 있으면 먼저 사용하고 빈 항목은 개별 기록으로 채웁니다. 평균은 하루 전체 금액이 비어 있는 날을 제외합니다.</p>',
        '금액 기록 ' + num(m.days, '일') + ' · 수기 반영 ' + num(m.manualDays, '일')
      ),
      panel(
        '항목별 금액',
        row('본인부담금', money(m.insuredCopay)) +
          row('공단청구금', money(m.claimAmount)) +
          row('자동차보험', money(m.autoAmount)) +
          row('비급여', money(m.nonCovered)),
        '개별 항목이 누락되면 합계와 다를 수 있습니다.'
      )
    );
  }
  function bookingView(r) {
    const s = r.current,
      b = s.booking,
      c = s.retention,
      h = s.operations;
    const trend =
      '<section class="panel"><div class="row"><h2 id="trendTitle"></h2><select id="field" class="push" aria-label="추이 지표"><option value="patients">내원</option><option value="revenue">진료비</option><option value="initial">초진</option><option value="booked">예약</option><option value="attended">이행</option></select></div><div id="trend"></div><p id="trendNote" class="chartNote"></p></section>';
    const appt = panel(
      '예약과 내원',
      row('예약 / 이행률', num(b.count, '명') + ' / ' + pct(b.attendancePct)) +
        bar(
          [
            [b.attended, ''],
            [b.notConfirmed, 'dim']
          ],
          b.count
        ) +
        row('예약 이행 / 이행 미확인', num(b.attended) + ' / ' + num(b.notConfirmed) + '명') +
        row('전체 내원 중 예약 이행', pct(b.sharePct)) +
        row(
          '수기 노쇼 / 취소',
          num(b.noShow, '명') +
            (b.noShowDays ? ' (' + b.noShowDays + '일)' : '') +
            ' / ' +
            num(b.cancelled, '명') +
            (b.cancelDays ? ' (' + b.cancelDays + '일)' : '')
        ) +
        row('다음 진료 예정일 ' + short(r.next.date), num(r.next.booked, '명')) +
        '<p>' +
        (b.days
          ? '이행 미확인에는 차트 미연결 ' + b.unmatched + '명이 포함됩니다. 취소·기록 누락 여부를 확인하세요.'
          : '예약과 내원을 대조할 자료가 없습니다.') +
        '</p>',
      '진료 ' + s.days + '일 중 ' + b.days + '일 집계 · 수기 보충 ' + b.manualDays + '일'
    );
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
    const hours = h.hours
      .map((n, i) => ({ label: i + '시', n, tip: i + '시 ' + n + '건' }))
      .filter((v, i) => v.n || (i >= 9 && i <= 18));
    const ops = panel(
      '시간대별 접수',
      chart(hours) +
        '<p class="chartNote">시간 미확인 ' +
        h.missingTime +
        '건 · 실제 대기시간이나 베드 점유율은 별도 측정이 필요합니다.</p>',
      h.peakHour == null ? '접수 시간 기록 없음' : '가장 많은 접수　' + h.peakHour + '시대 ' + h.peak + '건'
    );
    const sum = (xs) => xs.reduce((a, b) => a + b, 0);
    const weekday = panel(
      '요일별 예약 이행',
      table(
        ['요일', '명단 / 진료일', '예약', '이행', '이행률'],
        h.weekdays.map((w) => [
          w.weekday,
          w.rosterDays + ' / ' + w.days,
          w.rosterDays ? sum(w.booked) : '—',
          w.rosterDays ? sum(w.attended) : '—',
          rate(sum(w.attended), sum(w.booked))
        ])
      ),
      '시간이 기록된 예약 명단 기준 · 수기 합계 제외'
    );
    return grid(appt, trend) + grid(weekday, ops) + retention;
  }
  function outcomeView(r) {
    const s = r.current,
      o = s.outcome,
      c = s.retention;
    const results = panel(
      '치료 경과 신호등',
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
            return [
              label,
              o[k],
              rate(o[k], o.scored),
              a.eligible ? a.returned + ' / ' + a.eligible : '관찰 자료 없음'
            ];
          })
        ) +
        row('연속 악화 응답', num(o.consecutive, '건')) +
        '<p>' +
        o.start +
        '부터 이전 치료 이력이 있는 치료 방문 기준입니다. 처방만 받은 날은 제외합니다. 재방문은 관찰 완료 응답 기준입니다.</p>',
      '직전 치료에 대한 응답 · 호전 4~5점 / 유지 3점 / 악화 1~2점'
    );
    const cohort = panel(
      '초진 이후 21일',
      row('추적 완료', num(c.eligible, '건')) +
        [
          ['재진', c.second],
          ['삼진', c.third],
          ['4회 이상', c.fourth]
        ]
          .map(([label, n]) => row(label, num(n) + '건　' + rate(n, c.eligible)) + bar([[n, '']], c.eligible))
          .join('') +
        '<p>초진 당일 포함 21일 · 처방 단독 제외 · 미완료 ' +
        c.pending +
        '건. 10건 미만은 해석에 주의하세요.</p>',
      rangeText(c) + ' 초진·재초진 기준'
    );
    const doctors =
      '<section class="panel full"><h2>원장별 진료</h2>' +
      table(
        ['원장', '진료일', '진료', '초진', '진료비 기록', '기록 소계', '추적 완료', '재진율', '삼진율', '호전율'],
        s.doctors.map((d) => [
          esc(d.name),
          d.days,
          d.visits,
          d.initial,
          d.covered + ' / ' + d.visits,
          money(d.revenue),
          d.eligible,
          pct(d.returnPct),
          pct(d.thirdPct),
          rate(d.better, d.scores)
        ])
      ) +
      '<p>금액은 개별 방문 기록 기준입니다. 재진·삼진은 21일 앞당긴 초진 당시 원장, 호전율은 직전 치료를 담당한 원장 기준입니다.</p></section>';
    const treatments = c.treatments.length
      ? '<section class="panel full"><h2>초진 치료별 전환</h2>' +
        table(
          ['치료 구성', '완료 초진', '7일 내 재방문', '21일 재진율', '21일 삼진율'],
          c.treatments.map((g) => [
            esc(g.name),
            g.eligible + '건',
            pct(g.return7Pct),
            pct(g.returnPct),
            pct(g.thirdPct)
          ])
        ) +
        '<p>' +
        rangeText(c) +
        ' 초진 당일 기준 · 치료 구성에 따른 차이는 환자 특성의 영향도 받습니다.</p></section>'
      : '';

    const lastVisit = r.latest.visits;
    const since = lastVisit >= o.start ? '<button id="since">입력 시작일부터 마지막 방문일까지 조회</button>' : '';
    const score = panel(
      '신호등 입력 현황',
      row('응답 / 대상', num(o.scored) + ' / ' + num(o.eligible) + '건') +
        row('입력률', pct(o.inputPct)) +
        row('호전율', pct(o.betterPct)) +
        table(['1점', '2점', '3점', '4점', '5점'], [o.scores.map((v) => num(v, '건'))]) +
        since,
      '입력 시작일 ' + o.start + ' · 미입력은 호전율에서 제외'
    );
    const signalTrend = panel(
      '기간별 치료 경과',
      table(
        ['기간', '응답', '호전율'],
        r.trend.filter((t) => t.end >= o.start).map((t) => [rangeText(t), num(t.scores), pct(t.betterPct)])
      ),
      '재내원 시 응답 기준 · 응답이 없는 기간은 호전율을 계산하지 않습니다.'
    );
    return grid(results, score) + grid(cohort, signalTrend) + treatments + doctors;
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
    if ($('latest'))
      $('latest').onclick = () => selectDates({ period: 'day', start: r.latest.visits, end: r.latest.visits });
    if ($('since'))
      $('since').onclick = () => selectDates({ period: 'custom', start: s.outcome.start, end: r.latest.visits });
    if ($('field')) {
      $('field').value = metric;
      $('field').onchange = () => {
        metric = $('field').value;
        drawTrend(r);
      };
      drawTrend(r);
    }
  }
  return { render, fetchReport };
})();
