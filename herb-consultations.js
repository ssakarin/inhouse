"use strict";
// 2차와 3차의 ‘원장’, ‘약 상담 예약’과 빈 칸은 화면에서만 ‘상담’으로 보인다. 저장된 값은 바꾸지 않는다.
const kindText=(kind,n)=>n&&["","원장","약 상담 예약"].includes(kind||"")?"상담":kind;
const taskName=task=>task==="review"?"원장 확인":"추가 연락";
// 메모는 날짜마다 하나다. 목록의 연필, 상담 달력, 상세정보의 경과 표가 모두 이 함수로 읽고 dayMemoBody로 저장한다.
const dayMemo=(p,date)=>(p.consultations||[]).filter(c=>c.at.slice(0,10)===date&&!c.resolved&&!c.folded).at(-1);
const memoStages=(p,date)=>(p.tasks||[]).flatMap((t,n)=>date&&t.date===date?[n]:[]);
// 예전에 차수별 항목이나 시간별로 나뉘어 저장된 메모는 한 글로 이어서 보여 준다.
function dayMemoText(p,date) {
  const parts=memoStages(p,date).flatMap(n=>stageNotes(p,n).map(([label,value])=>label+": "+value));
  const entries=(p.consultations||[]).filter(c=>c.at.slice(0,10)===date).sort((a,b)=>a.at.localeCompare(b.at));
  // 신호등으로 따로 보여 주는 점수는 글에 넣지 않는다.
  const lit=memoStages(p,date).length?null:dayMemo(p,date);
  for(const c of entries){
    if(c.resolved){if(c.response)parts.push(taskName(c.resolved.task)+" 처리: "+c.response);continue}
    if(c.folded)continue;
    const label=[c.kind==="상담 메모"?"":c.kind,c.channel,c.score&&c!==lit?levelText(c.score):""].filter(Boolean).join(" · ");
    parts.push((label?label+": ":"")+c.content+(c.response?"\n조치: "+c.response:""));
  }
  return [...new Set(parts)].join("\n").trim();
}
// 후속 업무는 새로 지정하지 않는다. 예전에 지정한 업무는 메모를 고쳐도 그대로 둔다.
function dayMemoBody(p,date,text,light=memoLight(p,date)) {
  const flags=dayMemo(p,date), keep=!!text||light.score>0;
  return {action:"dayMemo",date,text,score:light.score,patientReason:light.byPatient,
    review:keep&&!!flags?.review,followUp:keep&&flags?.followUp||"",stages:memoStages(p,date)};
}
// 신호등은 정기 연락일이면 그 차수의 복용 후 반응이고, 다른 날이면 그날 메모에 딸린 값이다.
function memoLight(p,date) {
  const c=memoStages(p,date).length?null:dayMemo(p,date);
  return {score:c?.score||0,byPatient:!!c?.score&&!!c.patientReason};
}
function dayLights(p,date) {
  const stages=memoStages(p,date);
  return new Map(stages.length
    ?stages.map(n=>[String(n),{score:p.reactions?.[n]||0,byPatient:!!p.reactions?.[n]&&!!p.reactionReasons?.[n]}])
    :[["memo",memoLight(p,date)]]);
}
function lightsHtml(p,lights) {
  // 목록과 같이, 아직 연락 전인 차수에는 빈 신호등을 보이지 않는다.
  return [...lights].filter(([key,state])=>key==="memo"||state.score||p.tasks[key].done||p.tasks[key].date<=today).map(([key])=>{
    const label=key==="memo"?"복용 후 반응":"정기 "+(Number(key)+1)+"차 · 복용 후 반응";
    return `<small>${label}</small>
      <div class="visit-scores" role="group" aria-label="${label}" data-light="${key}">
        ${scorePicks()}<span></span></div>`;
  }).join("");
}
function bindLights(box,lights,onchange) {
  box.querySelectorAll("[data-light]").forEach(row=>{
    const state=lights.get(row.dataset.light);
    const show=()=>{row.querySelector("span").textContent=state.score?levelText(state.score,state.byPatient):"미입력"};
    bindScorePicks(row,()=>[state.score,state.byPatient],(score,byPatient)=>{
      Object.assign(state,{score,byPatient});
      show();onchange();
    });
    show();
  });
}
// 바뀐 것만 저장할 일로 만든다. 삭제 확인에서 취소하면 null.
function dayJobs(p,date,text,lights) {
  const before=dayLights(p,date), old=dayMemoText(p,date), jobs=[];
  const differs=key=>lights.get(key).score!==before.get(key).score||lights.get(key).byPatient!==before.get(key).byPatient;
  for(const [key,{score,byPatient}] of lights)
    if(key!=="memo"&&differs(key))jobs.push({action:"reaction",stage:Number(key)+1,score,patientReason:byPatient});
  const light=lights.get("memo");
  if(text!==old||light&&differs("memo")){
    if(!text&&!light?.score&&!confirmMemoRemoval(p,date))return null;
    jobs.push(dayMemoBody(p,date,text,light));
  }
  return jobs;
}
// 하나씩 저장될 때마다 saved로 최신 p를 넘겨, 중간에 실패해도 다시 누르면 남은 것만 저장한다.
async function saveDayJobs(p,jobs,saved) {
  for(const x of jobs){
    await api("save",{...x,key:p.key,patient:p.patient,rev:p.rev,version:p.version});
    const put=(list,value,blank)=>[0,1,2].map(i=>i===x.stage-1?value:list?.[i]??blank);
    p={...p,rev:p.rev+1,...(x.action==="reaction"
      ?{reactions:put(p.reactions,x.score,0),reactionReasons:put(p.reactionReasons,x.patientReason,false)}:{})};
    saved(p);
  }
}
function confirmMemoRemoval(p,date) {
  const tasks=consultTasks(p).some(t=>t.c.at.slice(0,10)===date&&!t.c.resolved);
  return confirm(date+(memoLight(p,date).score?" 메모와 신호등을":" 메모를")+" 삭제할까요? 되돌릴 수 없습니다."+(tasks?"\n지정한 후속 업무도 함께 사라집니다.":""));
}
function consultTasks(p) {
  const entries=p.consultations||[];
  const closed=new Set(entries.filter(c=>c.resolved).map(c=>c.resolved.id+"/"+c.resolved.task));
  return entries.flatMap(c=>["review","followUp"].filter(task=>c[task]&&!closed.has(c.id+"/"+task))
    .map(task=>({p,c,task,date:task==="review"?c.at.slice(0,10):c.followUp})));
}
function consultLabel({task,date}) {
  return task==="review"?"원장 확인 필요":date+" 추가 연락"+(date<today?" · 지연":date===today?" · 오늘":" · 예정");
}
function renderConsultWork(q,doc,visible) {
  const box=$("consultWork");
  const tasks=visible?data.filter(p=>p.tasks&&p.patient&&!p.changed&&(!doc||p.doc===doc)&&
    (p.name.includes(q)||p.chart?.includes(q))).flatMap(consultTasks):[];
  box.hidden=!tasks.length;
  if(!tasks.length){box.replaceChildren();return}
  tasks.sort((a,b)=>Number(a.task!=="review")-Number(b.task!=="review")||a.date.localeCompare(b.date));
  const upcoming=tasks.filter(t=>t.task==="followUp"&&t.date>today);
  const row=(t,i)=>`<div class="workLine">
    <strong class="${t.task==="review"||t.date<today?"late":"workDue"}">${consultLabel(t)}</strong>
    <span><b>${esc(t.p.name)}</b> #${esc(t.p.chart)}<small>탕전 ${esc(t.p.brewed)}</small></span>
    <span><b>메모</b>　${esc(dayMemoText(t.p,t.c.at.slice(0,10)))}<small>${esc(t.c.at.slice(0,10))}</small></span>
    <button type="button" data-job="${i}">확인 및 처리</button></div>`;
  const n=tasks.length-upcoming.length;
  box.innerHTML=`<div class="row"><b>한약 상담 후속 업무 · ${n}건</b><small>미처리 업무는 기간과 관리 상태에 관계없이 표시합니다.</small></div>`+
    tasks.slice(0,n).map(row).join("")+(upcoming.length?'<details><summary>예정된 추가 연락 '+upcoming.length+'건</summary>'+
      upcoming.map((t,i)=>row(t,i+n)).join("")+'</details>':'');
  box.querySelectorAll("[data-job]").forEach(btn=>btn.onclick=()=>{
    const {p,c,task}=tasks[btn.dataset.job];
    openConsultLog(p,{id:c.id,task});
  });
}
// jump: 상세정보용. 줄을 누르면 그 날짜의 입력창을 연다. undo: 날짜 팝오버용. 메모와 신호등은 입력칸에 있으므로 빼고, 처리 취소 버튼을 붙인다.
// check(n): 정기 연락 줄에서 완료를 체크하거나 해제한다.
// events=false: 일정을 입력칸으로 보여 주는 창에서는 같은 내용을 글로 또 적지 않는다.
function renderHerbTimeline(box,p,open,jump,day="",undo=null,events=true,check=null) {
  const boxed=!!undo;
  const tasks=consultTasks(p);
  const entries=p.consultations||[];
  const lines=[];
  // 날짜가 없는 일정도 눌러서 정할 수 있게 맨 아래에 ‘미정’으로 둔다.
  const undated=[];
  const add=(at,label,html,event="")=>{
    if(at)lines.push({at,label,html});
    else if(jump&&event)undated.push({label,html,event});
  };
  if(events){
  add(visitDate(p),"진찰",esc(p.rx),"date");
  add(p.brewed,"탕전",esc(p.formula?.name||p.rx),"brewed");
  add(p.ship,"발송",esc(p.method),"ship");
  p.tasks.forEach((t,i)=>{
    const score=p.reactions?.[i];
    add(t.date,"정기 "+(i+1)+"차"+(t.done?(check?"":" · 완료"):!t.date?"":t.date<today?" · 미완료":" · 예정"),
      (check&&t.date?`<button type="button" class="taskCheck" data-check="${i}" aria-pressed="${t.done}" title="${t.done?"완료 해제":"완료 체크"}" aria-label="정기 ${i+1}차 ${t.done?"완료 해제":"완료 체크"}">${t.done?"✓ 완료":"완료 체크"}</button>`:"")+
      [esc(kindText(t.kind,i)),!boxed&&score?dot(score,p.reactionReasons?.[i])+" "+esc(levelText(score,p.reactionReasons?.[i])):""].filter(Boolean).join("<br>"),"task"+i);
  });
  }
  const memoDates=new Set([...entries.map(c=>c.at.slice(0,10)),...p.tasks.map(t=>t.date)].filter(Boolean));
  let memoCount=0;
  for(const date of memoDates){
    const text=dayMemoText(p,date), light=memoLight(p,date);
    if(text||light.score)memoCount++;
    const controls=tasks.map((t,i)=>t.c.at.slice(0,10)===date&&!(jump&&t.task==="followUp")?`<button type="button" class="taskAction" data-resolve="${i}">${consultLabel(t)} · 처리</button>`:"").join("");
    const completed=entries.filter(x=>x.resolved&&entries.some(c=>c.id===x.resolved.id&&c.at.slice(0,10)===date))
      .map(x=>`<small>✓ ${taskName(x.resolved.task)} 완료 · ${esc(fmt(x.at.slice(0,10)))}${boxed?` <button type="button" class="undoTask" data-undo="${esc(x.id)}">처리 취소</button>`:""}</small>`).join("");
    if(boxed){
      if(controls||completed)add(date,"후속 업무",completed+controls);
    }else if(text||light.score||controls||completed)
      add(date,"메모",(light.score?`<div>${dot(light.score,light.byPatient)} ${esc(levelText(light.score,light.byPatient))}</div>`:"")+(text?`<div class="memoText">${esc(text)}</div>`:"")+completed+controls);
  }
  // 추가 연락은 메모한 날이 아니라 연락할 날짜에 놓는다.
  if(jump)tasks.forEach((t,i)=>{
    if(t.task==="followUp")add(t.date,"추가 연락 · "+(t.date<today?"지연":t.date===today?"오늘":"예정"),`<div class="memoText">${esc(dayMemoText(p,t.c.at.slice(0,10)))}</div><button type="button" class="taskAction" data-resolve="${i}">추가 연락 처리</button>`);
  });
  // 오래된 날짜부터. 같은 날은 넣은 순서(진찰 → 탕전 → 발송 → 정기 → 메모)를 지킨다.
  lines.sort((a,b)=>a.at.slice(0,10).localeCompare(b.at.slice(0,10)));
  const shown=lines.filter(l=>!day||l.at.slice(0,10)===day);
  box.innerHTML=shown.map((l,i)=>{
    const date=l.at.slice(0,10), first=date!==shown[i-1]?.at.slice(0,10);
    const time=!jump?`<time>${esc(date)}</time>`:first?`<button type="button" class="logDay" title="이 날짜의 기록 쓰기·수정">${esc(fmt(date))} <small>${"일월화수목금토"[new Date(date).getUTCDay()]??""}</small></button>`:"<span></span>";
    return `<div class="logLine${jump?" dayLine"+(first?"":" sameDay")+(date===today?" isToday":date>today?" isAhead":""):""}" data-day="${esc(date)}">${time}<b>${esc(l.label)}</b><div>${l.html}</div></div>`;
  }).join("")+undated.map(l=>`<div class="logLine dayLine isAhead" data-event="${l.event}"><button type="button" class="logDay" title="날짜 정하기">미정</button><b>${esc(l.label)}</b><div>${l.html}</div></div>`).join("");
  // 글을 긁어 복사할 때와 처리 버튼을 누를 때는 입력창을 열지 않는다.
  if(jump)box.querySelectorAll(".dayLine").forEach(line=>line.onclick=e=>{
    if(!e.target.closest(".taskAction,.taskCheck")&&getSelection().isCollapsed)jump(line.dataset.day||today,line.dataset.event);
  });
  box.querySelectorAll("[data-check]").forEach(btn=>btn.onclick=()=>check(Number(btn.dataset.check)));
  box.querySelectorAll("[data-undo]").forEach(btn=>btn.onclick=()=>undo(btn.dataset.undo));
  box.querySelectorAll("[data-resolve]").forEach(btn=>btn.onclick=()=>{
    const {c,task}=tasks[btn.dataset.resolve];open({id:c.id,task});
  });
  return "메모 "+memoCount+"건 · 미처리 "+tasks.length+"건";
}
// 날짜 팝오버: 바깥을 누르거나 Esc로 닫는다. 작성 중이면 바깥을 눌러도 닫지 않는다.
const openDayPop=()=>document.querySelector("#dayPop:popover-open");
document.addEventListener("click",e=>{
  const pop=openDayPop();
  if(!pop||pop.contains(e.target)||e.target.closest?.("#consultDays button"))return;
  // 창 바깥을 눌렀을 때는 팝오버만 닫고 상세창은 그대로 둔다.
  if(e.target.matches?.("dialog"))e.stopPropagation();
  if(!pop.dirty())pop.dismiss();
},true);
document.addEventListener("keydown",e=>{
  const pop=openDayPop();
  if(e.key!=="Escape"||e.isComposing||!pop)return;
  e.preventDefault();
  pop.dismiss();
});
addEventListener("resize",()=>openDayPop()?.place());
addEventListener("scroll",e=>{const pop=openDayPop();if(pop&&!pop.contains(e.target))pop.place()},true);
// host: 상세정보. 달력 없이 입력창만 두고, host.anchor(날짜)가 돌려주는 경과 표의 줄 옆에 띄운다.
function openConsultLog(p,resolve=null,after=null,host=null,day=null,show=!!resolve) {
  if((!host&&(loading||saving))||!p?.tasks||!p.patient||p.changed)return;
  const dialog=host||$("consultDialog");
  const get=id=>dialog.querySelector("#"+id);
  const original=p.consultations?.find(x=>x.id===resolve?.id);
  const title=resolve?(resolve.task==="review"?"원장 확인":"추가 연락 처리"):"상담 달력";
  const now=new Date(Date.now()+32400000).toISOString().slice(0,16);
  let selected=day||now.slice(0,10), changed=false, shown="", extra="", keys=[];
  let lights=new Map();
  // 달력이 없는 상세정보에서는 처리일을 오늘로 두고(원래 메모보다 앞설 수는 없다) 입력창에서 바꾼다.
  const taskDate=task=>{
    const from=host&&task&&p.consultations?.find(c=>c.id===task.id)?.at.slice(0,10);
    return !from?selected:from>now.slice(0,10)?from:now.slice(0,10);
  };
  const reopen=(task,date=taskDate(task))=>{if(leave())openConsultLog(p,task,after,host,date,true)};
  const marks=new Map();
  function mark(date,text,cls,html="") {
    if(!date)return;
    if(!marks.has(date))marks.set(date,[]);
    marks.get(date).push({text,cls,html});
  }
  const pending=consultTasks(p);
  function rebuild(){
  marks.clear();
  mark(visitDate(p),"진찰","visit");
  mark(p.brewed,"탕전","plan");
  mark(p.ship,"발송","plan");
  p.tasks.forEach((t,i)=>{
    mark(t.date,"정기 "+(i+1)+"차"+(t.done?" ✓":""),t.done?"done":"regular",
      p.reactions?.[i]?dot(p.reactions[i],!!p.reactionReasons?.[i]):"");
  });
  for(const date of new Set([...(p.consultations||[]).map(c=>c.at.slice(0,10)),...p.tasks.map(t=>t.date)].filter(Boolean)))
    {
    const light=memoLight(p,date);
    if(dayMemoText(p,date)||light.score)mark(date,"메모","memo",light.score?dot(light.score,light.byPatient):"");
  }
  pending.forEach(t=>mark(t.date,t.task==="review"?"확인":"추가", "pending"));
  }
  rebuild();
  dialog.innerHTML=(host?"<div>":`<div class="row"><b id="consultTitle">${title} · ${esc(p.name)} #${esc(p.chart)}</b><button type="button" class="push" id="closeLog">닫기</button></div>
    <div class="consultLayout">
    <section><div class="row calNav"><button id="prevMonth" aria-label="이전 달">‹</button><b id="monthTitle"></b><button id="nextMonth" aria-label="다음 달">›</button><button id="brewMonth" class="push">탕전일</button><button id="todayLog">오늘</button></div>
    <div id="consultDays"></div><small class="dayHint">날짜를 누르면 그날의 기록을 보고 메모를 쓸 수 있습니다.</small></section>`)+`
    <section id="dayPop" popover="manual" role="dialog" aria-labelledby="selectedDate" tabindex="-1">
    <div class="row"><b id="selectedDate"></b>${host?'<input type="date" id="dayPick" aria-label="기록 날짜" title="다른 날짜로 바꾸기">':""}${resolve?`<span class="workDue">${title}</span>`:""}<button type="button" class="push" id="closeDay" aria-label="닫기">×</button></div>
    ${original?`<div class="originalLog"><b>${esc(original.at.slice(0,10))} 메모</b><div>${esc(dayMemoText(p,original.at.slice(0,10)))}</div></div>`:""}
    <div id="consultHistory"></div>
    <form id="consultLogForm">
    ${host&&!resolve?'<div id="dayCourse"></div><small id="courseMoved" role="status"></small>':""}
    <div id="memoBoxes"></div>
    <div role="alert" class="error" id="logError"></div>
    <div class="logButtons"><button class="primary" type="submit">${resolve?"처리 완료":"기록 저장"}</button><button type="button" id="deleteMemo" hidden>기록 삭제</button></div>
    <small>정기 연락 완료는 ${host?"경과 표":"상세정보"}에서 체크합니다.</small>
    </form></section></div>`;
  const form=get("consultLogForm"),f=form.elements;
  const leave=()=>!saving&&(!changed||confirm("작성 중인 메모를 버릴까요?"));
  const pop=get("dayPop");
  // 넓으면 날짜 옆, 좁으면 날짜 아래에 두고 화면 밖으로 나가지 않게 한다.
  const anchor=()=>host?host.anchor(selected,extra):dialog.querySelector('#consultDays [aria-pressed="true"]');
  pop.place=()=>{
    const cell=anchor();
    if(!cell)return;
    const a=cell.getBoundingClientRect(), w=pop.offsetWidth, h=pop.offsetHeight, gap=8;
    let left=a.right+gap, top=a.top;
    if(left+w>innerWidth-gap)left=a.left-w-gap;
    if(left<gap){
      left=a.left;
      top=a.bottom+gap+h<=innerHeight-gap?a.bottom+gap:a.top-h-gap;
    }
    pop.style.left=Math.max(gap,Math.min(left,innerWidth-w-gap))+"px";
    pop.style.top=Math.max(gap,Math.min(top,innerHeight-h-gap))+"px";
  };
  pop.dirty=()=>changed;
  pop.dismiss=()=>{
    if(!leave())return;
    if(host&&resolve)return openConsultLog(p,null,after,host,selected);
    if(changed)fillMemos();
    pop.hidePopover();
    const cell=anchor();
    (cell?.querySelector(".logDay")||cell)?.focus({preventScroll:true});
  };
  function showDay(){
    if(!pop.matches(":popover-open"))pop.showPopover();
    pop.scrollTop=0;
    pop.place();
    pop.focus({preventScroll:true});
  }
  get("closeDay").onclick=pop.dismiss;
  if(host)get("dayPick").onchange=e=>{
    // 연도를 치는 중에는 0002년 같은 값이 들어온다.
    if(e.target.value>="2000"&&e.target.value<"2100"){selectDate(e.target.value);pop.place()}
    e.target.value=selected;
  };
  else{
    get("closeLog").onclick=()=>{if(leave())dialog.close()};
    dialog.oncancel=e=>{if(!leave())e.preventDefault()};
  }
  // 상세정보에서는 그날의 일정도 같은 창에서 고친다. extra는 날짜가 아직 없는 일정 하나를 정할 때 쓴다.
  const draft=()=>keys.length?courseDraft(p,keys,f):{course:null,moved:[]};
  function syncMoved(){
    const {moved}=draft();
    if(get("courseMoved"))get("courseMoved").textContent=moved.length?"정기 연락일도 함께 바뀝니다 · "+moved.join(" · "):"";
  }
  form.oninput=()=>{changed=true;syncMoved();pop.place()};
  const pad=n=>String(n).padStart(2,"0");
  // 그날의 메모 하나와 신호등을 입력칸에 채운다.
  function fillMemos(){
    if(host&&!resolve){
      keys=extra?[extra]:courseEvents(p).filter(([,date])=>date===selected).map(([key])=>key);
      get("dayCourse").innerHTML=courseInputs(p,keys);
      syncMoved();
    }
    if(extra){
      lights=new Map();
      get("memoBoxes").replaceChildren();
      get("deleteMemo").hidden=true;
      changed=false;
      return;
    }
    const text=resolve?"":dayMemoText(p,selected);
    lights=resolve?new Map():dayLights(p,selected);
    get("memoBoxes").innerHTML=lightsHtml(p,lights)+
      `<textarea name="memo" aria-label="${resolve?"처리 내용":"메모"}" placeholder="${resolve?"처리 내용을 입력하세요":"이 날짜의 메모"}" maxlength="${resolve?3000:10000}" rows="${host?3:5}">${esc(text)}</textarea>`;
    bindLights(get("memoBoxes"),lights,()=>{changed=true});
    get("deleteMemo").hidden=!text&&!lights.get("memo")?.score;
    changed=false;
  }
  async function undoTask(id){
    if(saving||loading||!leave()||!confirm("처리를 취소하고 다시 미처리로 돌릴까요? 쓴 글은 메모에 남습니다."))return;
    saving=true;
    try{
      await api("save",{action:"reopenTask",id,key:p.key,patient:p.patient,rev:p.rev,version:p.version});
      if(!host)dialog.close();
      await load();
      const updated=data.find(x=>x.key===p.key&&x.patient===p.patient&&x.version===p.version&&x.rev===p.rev+1);
      if(updated)after?.(updated,selected);
      notify("미처리로 되돌렸습니다.");
    }catch(err){get("logError").textContent=err.message}
    finally{saving=false}
  }
  function drawMonth(date,y,m,offset,count){
    get("monthTitle").textContent=y+"년 "+m+"월";
    const grid=get("consultDays");
    grid.innerHTML=Array.from("일월화수목금토",day=>"<small>"+day+"</small>").join("")+
      Array.from({length:count},(_,i)=>{
        const key=date.slice(0,8)+pad(i+1);
        const flags=(marks.get(key)||[]).map(x=>'<span class="'+x.cls+'">'+esc(x.text)+x.html+'</span>').join("");
        return `<button type="button" data-date="${key}" aria-pressed="${date===key}" class="${key===now.slice(0,10)?"isToday":""}" ${i===0?'style="grid-column:'+(offset+1)+'"':''}>${i+1}${flags}</button>`;
      }).join("");
    grid.querySelectorAll("button").forEach(btn=>btn.onclick=()=>{
      const date=btn.dataset.date;
      selectDate(date);
      if(selected===date)showDay();
    });
  }
  function selectDate(date,event=""){
    // 처리 중에는 날짜가 처리일일 뿐이므로, 쓰던 글을 그대로 두고 날짜만 바꾼다.
    if((date!==selected||event!==extra)&&!resolve&&!leave())return;
    selected=date;
    extra=event;
    if(shown!==date+event){if(!resolve||!shown)fillMemos();shown=date+event}
    get("logError").textContent="";
    const [y,m,d]=date.split("-").map(Number);
    const offset=new Date(Date.UTC(y,m-1,1)).getUTCDay();
    const count=new Date(Date.UTC(y,m,0)).getUTCDate();
    get("selectedDate").textContent=m+"월 "+d+"일 ("+"일월화수목금토"[(offset+d-1)%7]+")";
    if(host){
      get("dayPick").value=date;
      get("dayPick").hidden=!!extra;
      if(extra)get("selectedDate").textContent="날짜 정하기";
    }
    else drawMonth(date,y,m,offset,count);
    const history=get("consultHistory");
    history.replaceChildren();
    if(extra)return;
    renderHerbTimeline(history,p,task=>{reopen(task)},null,date,undoTask,!host||!!resolve);
    for(const t of pending.filter(t=>t.date===date&&t.task==="followUp"&&t.c.at.slice(0,10)!==date)){
      const btn=document.createElement("button");
      btn.textContent="추가 연락 · "+dayMemoText(p,t.c.at.slice(0,10));
      btn.onclick=()=>{reopen({id:t.c.id,task:t.task})};
      history.append(btn);
    }
    history.scrollTop=0;
  }
  function shiftMonth(step){
    const [y,m]=selected.split("-").map(Number);
    selectDate(new Date(Date.UTC(y,m-1+step,1)).toISOString().slice(0,10));
  }
  if(!host){
    get("prevMonth").onclick=()=>shiftMonth(-1);
    get("nextMonth").onclick=()=>shiftMonth(1);
    get("todayLog").onclick=()=>selectDate(now.slice(0,10));
    get("brewMonth").disabled=!p.brewed;
    get("brewMonth").onclick=()=>selectDate(p.brewed);
  }
  selectDate(selected);
  get("deleteMemo").onclick=()=>{
    if(saving||loading)return;
    // 정기 연락의 반응은 남기고, 메모와 메모에 딸린 신호등만 지운다.
    const jobs=dayJobs(p,selected,"",new Map([...lights].map(([key,state])=>[key,key==="memo"?{score:0,byPatient:false}:state])));
    if(jobs)run(jobs,"메모를 삭제했습니다.");
  };
  form.onsubmit=event=>{
    event.preventDefault();
    if(saving||loading)return;
    const memo=f.memo?.value.trim();
    if(resolve){
      if(!memo){get("logError").textContent="처리 내용을 입력하세요.";return}
      const time=new Date(Date.now()+32400000).toISOString().slice(11,16);
      return run([{action:"herbConsultation",resolve,entry:{at:selected+"T"+time,kind:"추가 상담",channel:"",
        content:title,response:memo,score:0,review:false,followUp:""}}]);
    }
    const jobs=extra?[]:dayJobs(p,selected,memo,lights);
    if(!jobs)return;
    // 일정을 저장하면 처방의 version이 바뀌므로 맨 마지막에 보낸다.
    const {course}=draft();
    if(course)jobs.push({action:"course",course});
    if(!jobs.length){get("logError").textContent="입력하거나 바꾼 내용이 없습니다.";return}
    run(jobs);
  };
  async function run(jobs,message="기록을 저장했습니다."){
    saving=true;
    const buttons=form.querySelectorAll(".logButtons button");
    buttons.forEach(b=>b.disabled=true);
    try {
      await saveDayJobs(p,jobs,next=>{p=next;host?.saved(p.rev)});
      if(!host)dialog.close();
      await load();
      const moved=jobs.some(x=>x.action==="course");
      const updated=data.find(x=>x.key===p.key&&x.patient===p.patient&&(moved||x.version===p.version)&&x.rev===p.rev);
      if(updated)after?.(updated,selected);
      notify(updated?message:"저장 완료 · 최신 처방을 다시 열어 주세요.");
    } catch(err){get("logError").textContent=err.message}
    finally{saving=false;buttons.forEach(b=>b.disabled=false)}
  }
  if(host){
    if(show)showDay();
    const api={
      dirty:()=>changed||!!resolve,
      resolve:reopen,
      select:(date,event="")=>{
        if(resolve){
          if(!leave())return;
          openConsultLog(p,null,after,host,date);
          return host.editor.select(date,event);
        }
        selectDate(date,event);
        if(selected===date&&extra===event)showDay();
      },
      refresh(updated){
        p=updated;
        selectDate(selected,extra);
      }
    };
    host.editor=api;
    return {dirty:()=>host.editor.dirty(),resolve:task=>host.editor.resolve(task),select:(date,event)=>host.editor.select(date,event),refresh:x=>host.editor.refresh(x)};
  }
  if(!dialog.open){
    dialog.addEventListener("close",()=>{if(!dialog.open)dialog.replaceChildren()},{once:true});
    dialog.showModal();
  }
  if(show)showDay();
  dialog.scrollTop=0;
}
