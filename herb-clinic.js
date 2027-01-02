"use strict";
const medicineTypes=["일반","상대","분골","기름분골"];
function courseChoice(name,label,choices,value="",required=false,placeholder=true,text=x=>x){
  const legacy=value && !choices.includes(value);
  return `<label>${label}<select name="${name}" ${required?"required":""}>
    ${placeholder?'<option value="">선택</option>':""}
    ${legacy?`<option hidden selected value="${esc(value)}">${text(value)===value?"기존 · ":""}${esc(text(value))}</option>`:""}
    ${choices.map(x=>`<option value="${x}" ${value===x?"selected":""}>${text(x)}</option>`).join("")}
  </select></label>`;
}
function roundInputs(){
  return ["roundTotal","roundCurrent"].map((name,i)=>
    `<label>${i?"현재 회차":"전체 횟수"}<input type="number" min="1" step="1" name="${name}" placeholder="${i?1:3}"></label>`).join("");
}
function bindRounds(form,values,locked=false){
  const {roundTotal:total,roundCurrent:current}=form.elements;
  total.value=values.roundTotal;
  current.value=values.roundCurrent;
  total.readOnly=current.readOnly=locked;
  function validate(){
    current.required=!!total.value;
    total.required=!!current.value;
    current.max=total.value;
  }
  total.oninput=current.oninput=validate;
  validate();
}
function roundText(values){
  return values.roundTotal?values.roundCurrent+"/"+values.roundTotal:"";
}

// 문진과 주소증, 특이사항은 메모 하나(chief)로 쓴다. 예전에 칸별로 저장한 값은 이름을 붙여 이어 보여 주고,
// 저장하면 메모로 합쳐지며 옛 칸은 비워진다.
const oldExamFields=[["digestion","소화 상태"],["stool","대변 횟수"],["gas","윗배 가스"],["food","밀가루·유제품 반응"]];
function examMemo(p){
  const e=p.exam||{};
  return [...oldExamFields.filter(([k])=>e[k]).map(([k,label])=>label+": "+e[k]),e.chief??p.chief,e.special&&"특이사항: "+e.special].filter(Boolean).join("\n");
}
// 서버도 20장까지 받는다.
const photoLimit=20;
function showHerbExam(p,history) {
  const hideChief=doctorMode && (window.parent===window.top || window.top.getAppView?.()==="desk");
  const base={patient:p.patient,key:p.key,version:p.version,rev:p.rev};
  const courses=data.filter(x=>x.tasks && x.patient===p.patient && !x.changed).sort((a,b)=>(b.registeredOn||b.brewed).localeCompare(a.registeredOn||a.brewed));
  const siblings=courses.filter(x=>p.treatmentId && x.treatmentId===p.treatmentId).reverse();
  const last=siblings.at(-1);
  const canAdd=last && last.key===courses[0].key && last.round.number<last.round.total;
  const e=p.exam||{};
  const select=(name,label,options)=>`<label>${label}<select name="${name}"><option value="">미선택</option>${options.map(x=>'<option '+(e[name]===x?'selected':'')+'>'+x+'</option>').join("")}</select></label>`;
  // 복약 기간. 예전에는 개월 수만 숫자로 저장했다.
  const dose=/^(\d+)(일|주|개월)?$/.exec(e.months||"")||["","",""];
  dose[2]||="개월";
  // 결제는 예전에 1~6으로 저장했다. 그 값은 다시 고를 때까지 그대로 보여 준다.
  const payments=["완료","미수",...(/^[1-6]$/.test(e.payment)?[e.payment]:[])];
  const note=(name,label)=>`<label>${label}<textarea name="${name}" maxlength="3000" rows="2">${esc(e[name])}</textarea></label>`;
  const picker=!last||courses.some(x=>!siblings.includes(x));
  modal(p.name,`
  <div class="examBar">
    ${last?`<b>${p.round.total}회 과정</b>
    <div class="examRounds">${siblings.map((x,i)=>`<button type="button" data-round="${i}" ${p.key===x.key?'class="on" disabled':""}>${x.round.number}회 · ${esc(x.registeredOn||x.brewed)}</button>`).join("")}
    ${canAdd?`<button type="button" id="addRound">＋ ${last.round.number+1}회차 등록</button>`:""}</div>`:p.round?'<small>치료 과정 미연결 · 앞 회차 등록과 진찰일을 확인하세요.</small>':""}
    <label ${picker?"":"hidden"}>${last?"다른 처방":"처방"} <select id="coursePick"></select></label>
  </div>
  <div class="examPage">
  <form id="herbExam">
  <section class="examFace"><div class="rxHead"><h3>사진 <small id="shotStatus" role="status">사진 확인 중…</small></h3>
  <div class="row"><button type="button" id="addPhotos" aria-label="사진 등록" disabled>등록</button><button type="button" id="clearPhotos" aria-label="사진 모두 삭제" hidden>삭제</button></div><input type="file" id="photoFiles" hidden multiple accept="image/*"></div>
  <div class="examPhotos" id="examPhotos"></div></section>
  <section class="examRx"><h3>처방</h3>
  <label${hideChief?" hidden":""}><textarea name="chief" aria-label="진찰 메모" maxlength="5000" rows="6" placeholder="문진, 주소증, 경과">${esc(examMemo(p))}</textarea></label>
  ${note("message","탕전실 전달사항")}
  <div class="patientMemo">${courseLine("내부 메모",p.note)}<div id="courseMemo"></div></div>
  <div class="examFields rxGrid">${select("constitution","체질",["태음인","태양인","소양인","소음인"])}${select("temperature","한열",["한","열","한열착잡"])}
  <label>복약<span class="dose"><input type="number" name="doseCount" min="1" max="999" step="1" value="${dose[1]}"><select name="doseUnit" aria-label="복약 단위">${["일","주","개월"].map(x=>`<option ${x===dose[2]?"selected":""}>${x}</option>`).join("")}</select></span></label>${select("payment","결제",payments)}</div></section>
  </form>
  <div class="examSide"><section><div class="rxHead"><h3>약재</h3><div class="examFormula" id="formulaHead"></div></div>
  <div class="examItems" id="formulaItems"></div></section>
  <section class="examLog"><div class="logHead"><h3>복약 경과 및 상담 기록 <small id="logCount"></small></h3><button type="button" id="addLog">＋ 메모 쓰기</button></div>
  <div id="examTimeline"></div><small class="dayHint">줄을 누르면 그 날짜의 일정, 메모, 반응을 고칩니다. 다른 날짜는 ‘메모 쓰기’에서 고르세요.</small>
  <div class="examPast">${history}</div><div id="dayEditor"></div></section></div></div>`);
  panel.querySelector(".row>b").insertAdjacentHTML("afterend",
    `<span class="examWho">${esc(["#"+(p.chart||"—"),p.phone,p.gender,p.age&&p.age+"세",p.doc,p.appointment&&"예약 "+p.appointment].filter(Boolean).join(" · "))}</span>`);
  const form=$("herbExam"), pick=$("coursePick"), changes={}, status=$("shotStatus");
  panel.addEventListener("close",()=>{
    if(panel.open)return;
    form.parentElement?.querySelector("#dayEditor")?.replaceChildren();
  },{once:true});
  // 기록이 없는 날짜를 고르면 '메모 쓰기' 버튼 옆에 띄운다.
  $("dayEditor").anchor=(date,event)=>$("examTimeline").querySelector(event?`[data-event="${event}"]`:`[data-day="${date}"]`)||$("addLog");
  $("dayEditor").saved=rev=>{base.rev=rev};
  let editor;
  function drawFormula(){
    const f=p.formula;
    $("formulaHead").innerHTML=`<b>${esc(f?.name||"약재 미등록")}</b>
      ${f?`<small>${f.items.length}종 · 총 ${esc(f.grams)} g · ${f.discardedAt?"폐기 종료":f.shippedAt?"발송 완료":f.awaitingShipment?"발송 대기":f.brewFinishedAt?"탕전 완료":f.brewStartedAt?"탕전 중":f.completedAt?"약재 담기 완료":"조제 대기"}</small>`:""}
      ${formulaEnabled?`<button type="button" id="examFormula">약재 ${f?"상세":"입력"}</button>`:""}`;
    $("formulaItems").innerHTML=(f?.items||[]).map(x=>`<div>${esc(x.herb)}<b>${esc(x.grams)} g</b></div>`).join("");
    if($("examFormula"))$("examFormula").onclick=()=>{
      if(editor?.dirty()){alert("작성 중인 상담 메모를 먼저 저장하세요.");return}
      openFormula(p,(updated,message)=>{refresh(updated);feedback.textContent=message});
    };
  }
  function drawLog(){
    $("logCount").textContent=renderHerbTimeline($("examTimeline"),p,task=>editor?.resolve(task),(date,event)=>editor?.select(date,event),"",null,true,toggleDone);
  }
  // 완료 체크와 관리 종료는 누르는 즉시 저장한다. 작성 중인 진찰 내용은 그대로 둔다.
  async function saveNow(body,message){
    if(saving||loading)return;
    if(editor?.dirty()){alert("작성 중인 상담 메모를 먼저 저장하세요.");return}
    saving=true;
    panel.inert=true;
    try{
      await api("save",{...base,...body});
      await load();
      const updated=data.find(x=>x.key===p.key&&x.patient===p.patient&&!x.changed);
      if(!updated||updated.rev!==base.rev+1)throw Error("저장 후 처방을 다시 열어 주세요.");
      refresh(updated);
      feedback.textContent=message;
    }catch(error){feedback.textContent=error.message}
    finally{saving=false;panel.inert=false}
  }
  // 목록의 완료 체크와 같은 기록이다.
  function toggleDone(n){
    const t=p.tasks[n], done=!t.done;
    return saveNow({action:"check",stage:n+1,date:t.date,done},(n+1)+"차 "+(done?"완료로 표시했습니다.":"완료를 해제했습니다."));
  }
  $("addLog").onclick=()=>editor?.select(today);
  let dirty=false, reading=0;
  const close=panel.querySelector("button.push");
  close.insertAdjacentHTML("beforebegin",`<small id="examFeedback" role="status"></small>
    <button type="button" id="courseEnd"></button>
    <button type="submit" form="herbExam" class="primary" id="examSave" title="진찰 기록과 사진을 저장">저장</button>
    <button type="button" id="courseDelete" title="지금 보고 있는 처방 한 건을 삭제">삭제</button>`);
  const feedback=$("examFeedback"), end=$("courseEnd");
  // 다시 시작하면 다음 연락일은 아직 끝나지 않은 정기 연락일로 돌아간다.
  function drawEnd(){
    end.textContent=active(p)?"관리 종료":"관리 재개";
    end.title=active(p)?"연락을 멈추고 목록 맨 아래로 옮기기. 기록은 그대로 남습니다.":"연락 목록에 다시 넣기";
  }
  drawEnd();
  end.onclick=()=>{
    const ending=active(p);
    saveNow({action:"save",state:ending?"관리 종료":"연락 예정",next:"",note:""},ending?"관리를 종료했습니다.":"관리를 다시 시작했습니다.");
  };
  const leave=()=>!saving && ((!dirty&&!editor?.dirty())||confirm("저장하지 않은 변경을 버릴까요?"));
  function refresh(updated,date){
    if(!form.isConnected)return;
    base.rev=updated.rev;
    base.version=updated.version;
    courses.splice(0,courses.length,...courses.map(x=>data.find(y=>y.key===x.key)||x));
    siblings.splice(0,siblings.length,...siblings.map(x=>data.find(y=>y.key===x.key)||x));
    panel.querySelectorAll("[data-round]").forEach(btn=>{const x=siblings[btn.dataset.round];btn.textContent=x.round.number+"회 · "+(x.registeredOn||x.brewed)});
    p=updated;
    drawEnd();
    mountLog(updated,date);
  }
  function mountLog(current,day) {
    pick.replaceChildren(...courses.map((x,i)=>{
      const count=consultTasks(x).length;
      const label=[x.registeredOn||x.brewed,x.pack,x.rx,x.formula?.name,count?"후속 "+count+"건":""].filter(Boolean).join(" · ");
      return new Option(label,i,false,x.key===current.key);
    }));
    drawFormula();
    drawLog();
    editor=openConsultLog(p,null,refresh,$("dayEditor"),day);
  }
  mountLog(p);
  form.noValidate=true;
  form.oninput=()=>{dirty=true};
  panel.oncancel=event=>{if(form.isConnected && !leave())event.preventDefault()};
  close.onclick=()=>{if(leave())panel.close()};
  panel.querySelectorAll("[data-round]").forEach(btn=>btn.onclick=()=>{
    if(leave())showVisits(siblings[btn.dataset.round],true);
  });
  if(canAdd)$("addRound").onclick=()=>{if(leave())openCourseForm(siblings.at(-1))};
  pick.onchange=()=>{if(leave())showVisits(courses[pick.value],true);else pick.value=courses.indexOf(p)};


  $("courseDelete").onclick=()=>{
    if(saving||loading)return;
    const title=[p.name+" #"+(p.chart||"—"),visitDate(p),p.pack,p.rx,p.formula?.name].filter(Boolean).join(" · ");
    const formula=p.formula?.awaitingShipment?"\n발송 대기 목록에서도 빠집니다.":p.formula?.brewStartedAt&&!p.formula.discardedAt&&!p.formula.brewFinishedAt?"\n탕전 중인 처방이 목록에서 빠집니다.":p.formula&&!p.formula.completedAt?"\n조제 대기 목록에서도 빠집니다.":"";
    if(confirm(title+"\n이 처방을 삭제할까요?\n진찰 메모, 사진, 약재, 연락 일정, 상담 메모가 함께 삭제되며 화면에서 되돌릴 수 없습니다."+formula))
      post({...base,action:"deleteCourse",confirmed:true});
  };
  if(detailOnly && prepAction!=="doctor")$("courseDelete").remove();
  const shots=Array(photoLimit).fill(null), addPhotos=$("addPhotos"), clearPhotos=$("clearPhotos"), photoFiles=$("photoFiles"), gallery=$("examPhotos");
  function drawPhotos(){
    const list=[...shots.keys()].filter(i=>shots[i]);
    gallery.replaceChildren(...list.map((i,n)=>{
      const btn=Object.assign(document.createElement("button"),{type:"button",className:"shot",onclick:()=>enlarge(shots[i],n+1)});
      btn.setAttribute("aria-label","사진 "+(n+1)+" 확대");
      btn.setAttribute("aria-haspopup","dialog");
      btn.append(Object.assign(new Image(),{src:shots[i],alt:""}));
      return btn;
    }));
    clearPhotos.hidden=!list.length;
    status.textContent=list.length?list.length+"장 · 누르면 확대":"등록된 사진 없음";
  }
  function change(i,src){
    dirty=true;
    changes[i]=shots[i]=src;
    drawPhotos();
  }
  clearPhotos.onclick=()=>{
    if(!confirm("이 처방의 사진 "+shots.filter(Boolean).length+"장을 모두 삭제할까요?\n저장을 눌러야 실제로 삭제됩니다."))return;
    shots.forEach((src,i)=>{if(src)change(i,null)});
  };
  function enlarge(src,number){
    const dialog=$("photoDialog");
    dialog.innerHTML=`<div class="row"><b>${esc(p.name)}</b><button type="button">닫기</button></div>`;
    dialog.append(Object.assign(new Image(),{src,alt:"사진 "+number}));
    dialog.onclick=()=>dialog.close();
    dialog.onclose=()=>{if(!dialog.open)dialog.replaceChildren()};
    dialog.showModal();
  }
  addPhotos.onclick=()=>{
    if(shots.every(Boolean))alert("사진은 "+shots.length+"장까지 등록할 수 있습니다. 삭제한 뒤 다시 등록하세요.");
    else openPhotoTransfer(base,p,Object.keys(changes),photos=>{
      for(const [i,src] of Object.entries(photos)){shots[i]=src;originalSlots.add(i)}
      drawPhotos();
    },()=>photoFiles.click());
  };
  // 고른 순서대로 빈칸에 넣는다. 이미 있는 사진은 덮어쓰지 않는다.
  photoFiles.onchange=async()=>{
    const files=[...photoFiles.files], failed=[];
    let left=0;
    photoFiles.value="";
    if(!files.length)return;
    reading++;addPhotos.disabled=clearPhotos.disabled=true;
    for(const file of files){
      if(shots.every(Boolean)){left++;continue}
      try{
        const photo=await shrinkPhoto(file), i=shots.indexOf(null);
        if(i<0)left++;
        else change(i,photo);
      }catch{failed.push(file.name)}
    }
    reading--;addPhotos.disabled=clearPhotos.disabled=false;
    const problems=[failed.length&&"읽을 수 없는 사진: "+failed.join(", ")+"\n더 작은 JPG나 PNG를 선택하세요.",
      left&&shots.length+"장까지 등록할 수 있어 "+left+"장은 넣지 않았습니다."].filter(Boolean);
    if(problems.length)alert(problems.join("\n"));
  };
  // 저장된 사진을 확인해야 빈칸을 알 수 있으므로, 조회가 끝난 뒤에 등록을 연다.
  const originalSlots=new Set();
  api("herbPhotos",base).then(({photos})=>{
    for(const [i,src] of Object.entries(photos))if(i in shots){shots[i]=src;originalSlots.add(i)}
    drawPhotos();
    addPhotos.disabled=false;
  }).catch(error=>status.textContent="사진 조회 실패 · "+error.message);
  form.onsubmit=event=>{
    event.preventDefault();
    if(reading){$("err").textContent="사진 처리 중입니다.";return}
    if(!form.reportValidity())return;
    if(editor?.dirty()){alert("작성 중인 상담 메모를 먼저 저장하세요.");return}
    // 화면에서 뺀 첩수·포수·포당 mL는 예전에 적은 값을 그대로 둔다.
    const {packs,bags,volume}=p.exam||{};
    const {doseCount,doseUnit,...fields}=Object.fromEntries(new FormData(form));
    // 약 종류와 회차는 등록할 때 정하므로 여기서는 바꾸지 않는다.
    const {date,rx}=courseOf(p);
    const exam={packs,bags,volume,...fields,months:doseCount?Number(doseCount)+doseUnit:"",date,kind:rx};
    post({...base,action:"herbExam",exam,photos:changes,newSlots:Object.keys(changes).filter(i=>!originalSlots.has(i))});
  };
}


const contactWeeks=[1,2,4];
function contactDate(ship,weeks){
  if(!ship)return "";
  const date=new Date(Date.parse(ship)+weeks*7*86400000);
  return date.getUTCFullYear()<=9999?date.toISOString().slice(0,10):"";
}
// 저장된 처방을 서버의 course 형식으로 옮긴다.
function courseOf(p){
  return {date:visitDate(p)||today,rx:p.rx||p.exam?.kind||"",pack:p.pack||"",brewed:p.brewed||"",ship:p.ship||"",method:p.method||"",
    tasks:p.tasks.map((t,i)=>({date:t.date||"",kind:t.kind||(i===0?"데스크":"원장")}))};
}
// 경과 표에서 고칠 수 있는 일정. 날짜마다 그날의 항목만 입력칸으로 보여 준다.
function courseEvents(p){
  return [["date",visitDate(p)],["brewed",p.brewed],["ship",p.ship],...p.tasks.map((t,i)=>["task"+i,t.date])];
}
function courseInputs(p,keys){
  const v=courseOf(p), date=(key,label,value,attr="")=>`<label>${label}<input type="date" name="c_${key}" value="${esc(value)}" ${attr}></label>`;
  return keys.map(key=>{
    if(key==="date")return date(key,"진찰일",visitDate(p),"required");
    if(key==="brewed")return date(key,"탕전일",v.brewed);
    if(key==="ship")return date(key,"발송일",v.ship)+courseChoice("c_method","배송",["택배","방문","원장"],v.method);
    const i=Number(key.slice(4)), done=p.tasks[i].done;
    return date(key,"정기 "+(i+1)+"차"+(done?" · 완료":""),v.tasks[i].date,done?'readonly title="완료를 해제한 뒤 바꿀 수 있습니다."':"")+
      courseChoice("c_kind"+i,"연락 방법",["데스크","원장"],v.tasks[i].kind,true,false,x=>kindText(x,i));
  }).join("");
}
// 발송일을 바꾸면 1·2·4주 뒤로 맞춰져 있던 연락일도 따라 옮긴다. 완료했거나 따로 정한 날짜는 두고, moved로 알려 준다.
function courseDraft(p,keys,fields){
  const before=courseOf(p), next=courseOf(p), moved=[];
  for(const key of keys){
    const value=fields["c_"+key].value;
    if(key.startsWith("task")){
      const i=Number(key.slice(4));
      next.tasks[i]={date:value,kind:fields["c_kind"+i].value};
    }else next[key]=value;
    if(key==="ship")next.method=fields.c_method.value;
  }
  if(next.ship!==before.ship)contactWeeks.forEach((weeks,i)=>{
    const old=before.tasks[i].date;
    if(p.tasks[i].done||next.tasks[i].date!==old||old&&old!==contactDate(before.ship,weeks))return;
    next.tasks[i].date=contactDate(next.ship,weeks);
    if(next.tasks[i].date!==old)moved.push((i+1)+"차 "+fmt(next.tasks[i].date));
  });
  return {course:JSON.stringify(next)===JSON.stringify(before)?null:next,moved};
}
function bindContactDates(fields){
  const ship=fields.ship, scheduled=weeks=>contactDate(ship.value,weeks);
  contactWeeks.forEach((weeks,i)=>{
    const field=fields["date"+i];
    let automatic=!field.value || field.value===scheduled(weeks);
    field.oninput=()=>{automatic=!field.value || field.value===scheduled(weeks)};
    function update(){
      if(automatic)field.value=scheduled(weeks);
    }
    ship.addEventListener("input",update);
    ship.addEventListener("change",update);
    update();
  });
}
function openCourseForm(previous=null) {
  const selected=previous;
  if(saving||loading)return;
  const requestId=Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,"0")).join("");
  const search=selected?"":`<form id="courseSearch"><label>${detailOnly?"이름 전체 또는 정확한 차트번호":"이름 또는 차트번호"}<input name="q" required autocomplete="off"></label>
    <button type="submit">환자 찾기</button></form>`;
  modal(previous?"다음 회차 등록":"한약 등록",search+`
    <form id="courseForm" ${selected?"":"hidden"}>
    ${selected?'<p>'+esc(selected.name)+' · #'+esc(selected.chart)+'</p>':'<label>환자 선택<select required name="person"></select></label>'}
    ${scheduleFields(previous)}
    <p class="sub">탕전·발송·연락 날짜는 나중에 입력해도 됩니다. 약재 구성은 상세정보에서 별도로 등록합니다.</p>
    <button type="submit" class="primary">등록하고 상세정보 열기</button></form>`);
  if(!selected && doctorMode)bindBatchRegistration();
  const form=$("courseForm"),f=form.elements;
  bindContactDates(f);
  bindRounds(form,previous?{roundTotal:previous.round.total,roundCurrent:previous.round.number+1}:{roundTotal:1,roundCurrent:1},!!previous);
  let choices=[];
  if(!selected){
    const searchForm=$("courseSearch");
    searchForm.oninput=()=>{form.hidden=true};
    searchForm.onsubmit=async event=>{
      event.preventDefault();
      const q=searchForm.elements.q.value.trim();
      form.hidden=true;
      try{
        const result=await api(detailOnly?"courseSearch":"search",{q});
        if(!form.isConnected||q!==searchForm.elements.q.value.trim())return;
        choices=result;
        f.person.innerHTML='<option value="">환자를 선택하세요</option>';
        if(detailOnly)choices.forEach((x,i)=>f.person.add(new Option(x.name+" #"+x.chart,String(i))));
        else f.person.insertAdjacentHTML("beforeend",options(choices));
        form.hidden=!choices.length;
        $("err").textContent=choices.length?"":"환자 DB에서 일치하는 환자를 찾지 못했습니다.";
      }catch(error){if(form.isConnected)$("err").textContent=error.message}
    };
  }
  form.onsubmit=event=>{
    event.preventDefault();
    if(form.hidden)return;
    const patient=selected?selected.patient:choices[f.person.value]?.id;
    if(!patient)return;
    post({action:"createCourse",patient,requestId,...(detailOnly&&!selected?{selection:choices[f.person.value].selection}:{}),parentKey:previous?.treatmentId,...scheduleValues(form)});
  };
}
function scheduleFields(previous){
  const field=(name,label,value="",attr="")=>
    `<label>${label}<input name="${name}" type="date" value="${esc(value)}" ${attr}></label>`;
  return `    <div class="courseFields">
      ${field("date","진찰일",today,"required")}
      ${courseChoice("rx","약 종류",medicineTypes,medicineTypes.includes(previous?.rx)?previous.rx:"",true)}${roundInputs()}
      ${field("brewed","탕전일")}
      ${field("ship","발송일")}
      ${courseChoice("method","배송",["택배","방문","원장"])}
    </div>
    <b>정기 연락</b>
    <div class="courseFields contactFields">${contactWeeks.map((weeks,i)=>
      field("date"+i,(i+1)+"차 · 발송 "+weeks+"주 후")+
        courseChoice("kind"+i,"연락 방법",["데스크","원장"],i===0?"데스크":"원장",true,false,x=>kindText(x,i))).join("")}</div>
`;
}
function scheduleValues(form){
  const f=form.elements;
  return {date:f.date.value,rx:f.rx.value.trim(),pack:roundText(Object.fromEntries(new FormData(form))),brewed:f.brewed.value,ship:f.ship.value,
      method:f.method.value.trim(),tasks:[0,1,2].map(i=>({date:f["date"+i].value,kind:f["kind"+i].value.trim()}))};
}
