"use strict";
// 한약환자 목록을 읽어 보여 주는 함수. 환자관리(care.html)와 약재 준비(preparation.html)가 함께 쓴다.
// 날짜 비교에는 각 화면의 전역 today, 메모 아이콘에는 전역 icon을 쓴다.

const levels = [
  "",
  "많이 악화",
  "조금 악화",
  "그대로",
  "조금 호전",
  "많이 호전",
],
  colors = ["", "#e55258", "#f48c3d", "#eec044", "#36b57d", "#458bea"];

const esc = (x) =>
  String(x ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const fmt = (d) => (d ? d.slice(5).replace("-", "/") : "—"),
  // byPatient: 환자사유(N). 치료가 아닌 다른 이유로 달라진 기록은 속을 비운 고리로 보인다.
  closedMark = (closed) => closed ? '<span class="closed-mark">종결</span>' : "",
  levelText = (n, byPatient) => levels[n] + (byPatient ? " · 환자사유" : ""),
  dot = (n, byPatient) =>
    `<i class="dot${byPatient ? " by-patient" : ""}" title="${levelText(n, byPatient)}" style="--c:${colors[n]}"></i>`;

const active = r => r.state !== "관리 종료";

const reviewOnly = (p) => /^[2345]+$/.test(p.types);
const due = (p) =>
  !active(p)
    ? p.state
    : reviewOnly(p) || !p.next
      ? ""
      : p.next < today
        ? "연락 지연"
        : p.next === today
          ? "오늘 연락"
          : "";
const sections = ["오늘 연락", "연락 지연", "예정", "연락 완료", "관리 종료"];
function sectionOf(p) {
  if (!active(p)) return 4;
  const x = due(p);
  return x === "오늘 연락" ? 0 : x === "연락 지연" ? 1 : p.next ? 2 : 3;
}
// 목록 맨 앞의 현재 상태. 묶음 제목과 같은 기준이다.
function statusCell(p) {
  const k=sectionOf(p);
  return `<td class="status"><span class="step ${["now","miss","","done",""][k]}">${sections[k]}</span></td>`;
}

// 보기 전용이다. 입력은 줄을 눌러 여는 상세정보에서 한다.
// 처방마다 기록 수가 다르므로 칸을 나누지 않고, 상세정보의 경과 표와 같은 내용을 날짜순으로 이어 보여 준다.
function flowCell(p) {
  if(!p.tasks) {
    const x=due(p), cls=x==="연락 지연"?"miss":x==="오늘 연락"?"now":"";
    return `<td class="flow"><span class="step ${cls}">연락 ${fmt(p.next)}${cls?(cls==="now"?" 오늘":" 지연"):""}</span></td>`;
  }
  const days=new Map(), entries=p.consultations||[], jobs=consultTasks(p);
  const day=date=>days.get(date)||days.set(date,{events:[],steps:[],html:""}).get(date);
  for(const [date,label] of [[visitDate(p),"진찰"],[p.brewed,"탕전"],[p.ship,"발송"]])
    if(date)day(date).events.push(label);
  p.tasks.forEach((t,n)=>{if(t.date)day(t.date).steps.push(n)});
  for(const date of new Set(entries.map(c=>c.at.slice(0,10))))
    if(dayMemoText(p,date)||memoLight(p,date).score)day(date);
  jobs.forEach(t=>{
    const mark=t.task==="review"?"원장 확인 필요":"추가 연락"+(t.date<today?" 지연":t.date===today?" 오늘":"");
    const cls=t.task==="review"||t.date<today?"miss":t.date===today?"now":"";
    day(t.date).html+=`<span class="step ${cls}" title="${esc(dayMemoText(p,t.c.at.slice(0,10)))}">${mark}</span>`;
  });
  for(const x of entries.filter(x=>x.resolved)){
    const from=entries.find(c=>c.id===x.resolved.id);
    if(from)day(from.at.slice(0,10)).html+=`<span class="flow-done" title="${esc(x.at.slice(0,10))} 처리">✓ ${taskName(x.resolved.task)}</span>`;
  }
  const items=[...days].sort(([a],[b])=>a.localeCompare(b)).map(([date,d])=>{
    const memo=dayMemoText(p,date), light=memoLight(p,date);
    // 정기 연락 날짜는 차수 표시에 적혀 있다.
    const head=d.steps.length&&!d.events.length?"":`<span class="flow-day${date===today?" is-today":""}"><time datetime="${esc(date)}">${fmt(date)}</time>${d.events.length?" "+d.events.join("·"):""}</span>`;
    return `<span class="flow-item">${head}${d.steps.map(n=>taskMark(p,n)+lightMark((n+1)+"차 한약 반응",p.reactions?.[n],p.reactionReasons?.[n])).join("")}${lightMark(fmt(date)+" 메모 신호등",light.score,light.byPatient)}${memo?`<span class="stage-memo" title="${esc(memo)}">${icon(11)}메모</span>`:""}${d.html}</span>`;
  });
  return `<td class="flow"><div class="flow-line">${items.join("")||"일정 없음"}</div></td>`;
}
function taskMark(p,n) {
  const t=p.tasks[n], x=due(p);
  // 다음 연락일을 따로 미룬 처방은 지난 날짜여도 지연으로 강조하지 않는다.
  const [cls,mark]=t.done?["done",""]
    :t.date<today?(x==="연락 지연"?["miss"," 지연"]:[""," 미완료"])
    :t.date===today&&x==="오늘 연락"?["now"," 오늘"]:["",""];
  return `<span class="step ${cls}" title="${esc([kindText(t.kind,n),t.done?"완료":""].filter(Boolean).join(" · "))}">${t.done?"✓ ":""}${fmt(t.date)} ${n+1}차${mark}</span>`;
}
function lightMark(label,score,byPatient) {
  if(!score)return "";
  const text=label+" "+levelText(score,byPatient);
  return `<span class="react${byPatient?" by-patient":""}" style="--c:${colors[score]}" role="img" title="${text}" aria-label="${text}"></span>`;
}
// 예전 차수별 메모 네 항목. 이제 새로 쓰지 않고, 남은 값은 dayMemoText가 그날 메모에 합쳐 보여 준다.
const noteFields=[["chief","주소증 변화"],["change","그 외 변경사항"],["reaction","특이 반응"],["question","환자 문의사항"]];
const stageNotes=(p,n)=>noteFields.map(([k,label])=>[label,p.stageNotes?.[n]?.[k]]).filter(x=>x[1]);

// 상태 칸에 이미 나오는 값은 숨기고, 부재중처럼 따로 알아야 할 상태만 이름 옆에 붙인다.
function stateTag(p) {
  return (["연락 예정","연락 완료","관리 종료"].includes(p.state)?"":` <span class="tag t3">${esc(p.state)}</span>`)+otherNext(p);
}
// 단계 날짜와 다르게 잡아 둔 연락일만 이름 아래에 덧붙인다.
function otherNext(p) {
  if(!p.tasks||!active(p)||!p.next||p.tasks.some(t=>!t.done&&t.date===p.next))return "";
  const x=due(p);
  return `<small class="${x==="연락 지연"?"late":x==="오늘 연락"?"today":""}">다음 연락 ${fmt(p.next)}</small>`;
}

// 기간 필터. 진찰·탕전·발송·최근 관리일이나 연락일이 기간 안이면 보인다.
const herbWithin = (p,within) => within(p.next) ||
  [p.registeredOn,p.ship,p.brewed,p.logs?.[0]?.slice(0,10)].some(within) ||
  p.tasks.some(t => within(t.date) && (!t.done || t.date <= today));

const visitDate=p=>p.exam?.date||p.registeredOn||p.brewed||"";
