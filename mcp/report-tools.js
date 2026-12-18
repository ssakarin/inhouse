'use strict';
const descriptions = {
  get_period_report: '정기 경영 리포트 전체. 이전 기간, 전년 동기, 추이, 누락 포함',
  get_clinic_summary: '진료일, 환자, 매출, 예약 요약 및 비교',
  get_revenue: '총진료비와 비급여, 금액 기록일 기준 건당·일당, 입력일 및 추이',
  get_patient_flow: '내원 연인원·실환자·처방·초진(재초진 포함)·90일 초과 복귀·추나·약침',
  get_retention: '선택한 초진 기간과 21일 앞당긴 초진 기간 각각의 7일 재방문, 21일 재진·삼진·4회 전환',
  get_appointments: '예약 환자와 당일 내원 대조, 미확인·차트 불일치 및 수기 취소와 노쇼',
  get_booking_conversion:
    '선택 기간 초진·재초진의 이후 7일 예약 명단 유무별 재진·삼진. 월별 분석에는 groupBy=month',
  get_outcomes: '직전 치료 후 신호등 입력률, 호전·유지·악화, 연속 악화',
  get_outcome_retention: '신호등 응답별 이후 7일 재방문 건수. 관찰이 끝난 응답 기준',
  get_doctor_stats: '원장별 진료량, 기록 진료비, 직전 치료 기준 경과, 완료 초진 전환',
  get_congestion:
    '요일별 실제 접수, 첫 예약 시각별 예약 및 당일 이행(0~23시 순). 5일 이상 요일만. 실제 대기시간은 측정하지 않음',
  get_data_quality: '자료별 마지막 기록일, 누락 및 휴진 확인 대상, 금액 보유율'
};
const min = 5;
const small = { suppressed: true };
function safeCohort(c) {
  const { booked, without, unknown, treatments, ...base } = c;
  const group = (v) => (v.eligible < min ? small : v);
  return c.eligible < min
    ? { ...small, start: c.start, end: c.end, through: c.through, pending: c.pending }
    : {
        ...base,
        amount: c.covered >= min ? c.amount : null,
        treatments: treatments?.filter((g) => g.eligible >= min),
        booked: group(booked),
        without: group(without),
        unknown: group(unknown)
      };
}
function safeOutcome(o) {
  if (o.scored < min) return { ...small, start: o.start, eligible: o.eligible, scored: o.scored };
  const returnByScore = Object.fromEntries(
    Object.entries(o.returnByScore).map(([k, g]) => [k, g.eligible >= min ? g : small])
  );
  return { ...o, returnByScore };
}
function safeDoctors(docs) {
  return docs
    .filter((d) => d.visits >= min)
    .map((d) => ({
      doctor: { 허진혁: '원장 A', 김상준: '원장 B' }[d.name] || '기타 원장',
      visits: d.visits,
      days: d.days,
      initial: d.initial,
      covered: d.covered,
      revenue: d.covered >= min ? d.revenue : null,
      scores: d.scores,
      better: d.scores >= min ? d.better : null,
      eligible: d.eligible,
      returnPct: d.eligible >= min ? d.returnPct : null,
      thirdPct: d.eligible >= min ? d.thirdPct : null
    }));
}
function project(s, tool) {
  const base = { start: s.start, end: s.end, days: s.days, quality: s.quality };
  if (tool === 'get_data_quality') return { ...base, visits: s.flow.visits };
  if (s.flow.unique < min) return { ...base, ...small };
  const all = tool === 'get_period_report',
    summary = all || tool === 'get_clinic_summary';
  const out = { ...base, patients: s.patients };
  if (summary || tool === 'get_patient_flow') out.flow = s.flow;
  if (summary || tool === 'get_revenue') out.money = s.money;
  if (summary || tool === 'get_appointments')
    out.booking = s.booking.count != null && s.booking.count < min ? small : s.booking;
  if (all || tool === 'get_outcomes' || tool === 'get_outcome_retention') out.outcome = safeOutcome(s.outcome);
  if (all || tool === 'get_retention' || tool === 'get_booking_conversion')
    out.shiftedCohort = safeCohort(s.retention);
  if (all || tool === 'get_doctor_stats') out.doctors = safeDoctors(s.doctors);
  if (all || tool === 'get_congestion') {
    const { weekdays, ...ops } = s.operations;
    out.operations = ops;
    if (tool === 'get_congestion' && weekdays) ops.weekdays = weekdays.filter((w) => w.days >= min);
  }
  return out;
}
function projectReport(report, tool) {
  const { range, latest, generatedAt, current, previous, yearAgo, selected, unit, trend } = report;
  const out = { range, latest, generatedAt, current: project(current, tool) };
  if (tool === 'get_data_quality') return out;
  out.previous = project(previous, tool);
  out.yearAgo = project(yearAgo, tool);
  const conversion = ['get_period_report', 'get_retention', 'get_booking_conversion'].includes(tool);
  if (conversion) out.selectedCohort = safeCohort(selected);
  if (
    [
      'get_period_report',
      'get_appointments',
      'get_revenue',
      'get_patient_flow',
      'get_outcomes',
      'get_retention',
      'get_booking_conversion'
    ].includes(tool)
  ) {
    out.unit = unit;
    out.trend = trend.map(
      ({
        cohort,
        start,
        end,
        patients,
        days,
        revenue,
        complete,
        initial,
        booked,
        attended,
        scores,
        betterPct
      }) => {
        const row = { start, end, days };
        if (conversion && tool !== 'get_period_report') return { ...row, selectedCohort: safeCohort(cohort) };
        if (patients < min) return { ...row, ...small };
        if (['get_period_report', 'get_revenue'].includes(tool)) Object.assign(row, { revenue, complete });
        if (['get_period_report', 'get_patient_flow'].includes(tool)) Object.assign(row, { patients, initial });
        if (['get_period_report', 'get_appointments'].includes(tool) && booked >= min)
          Object.assign(row, { booked, attended });
        if (['get_period_report', 'get_outcomes'].includes(tool) && scores >= min)
          Object.assign(row, { scores, betterPct });
        return row;
      }
    );
  }
  return out;
}
module.exports = { descriptions, projectReport };
