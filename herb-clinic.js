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
// 사진 칸 번호는 저장된 값이므로 이름의 자리를 바꾸지 않는다. 서버도 20장까지 받는다.
const photoLabels=["얼굴 정면","얼굴 45°","얼굴 좌측","얼굴 우측","전신 정면","전신 측면","전신 후면",
  ...Array.from({length:13},(_,i)=>"추가 "+(i+1))];
// 찍는 순서. 등록할 때 이 순서로 빈칸을 채우고, 화면에도 이 순서로 보인다.
const photoOrder=[0,1,3,2,...photoLabels.keys()].filter((n,i,all)=>all.indexOf(n)===i);
// WebP는 같은 크기의 JPEG보다 용량이 훨씬 작다. 지원하지 않는 브라우저에서는 JPEG로 저장한다.
async function shrinkPhoto(source){
  const image=await createImageBitmap(source);
  const scale=Math.min(1,1280/Math.max(image.width,image.height));
  const canvas=document.createElement("canvas");
  canvas.width=Math.round(image.width*scale);canvas.height=Math.round(image.height*scale);
  const ctx=canvas.getContext("2d");
  ctx.imageSmoothingQuality="high";
  ctx.drawImage(image,0,0,canvas.width,canvas.height);image.close();
  let data=canvas.toDataURL("image/webp",0.75);
  if(!data.startsWith("data:image/webp"))data=canvas.toDataURL("image/jpeg",0.75);
  if(data.length>=1500000)throw Error();
  return data;
}
function showHerbExam(p,history) {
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
  const six=["1","2","3","4","5","6"];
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
  <button type="button" id="addPhotos" disabled>사진 등록</button><input type="file" id="photoFiles" hidden multiple accept="image/*"></div>
  <div class="examPhotos" id="examPhotos"></div><button type="button" id="morePhotos" aria-controls="examPhotos" hidden></button></section>
  <section class="examRx"><div class="rxHead"><h3>처방</h3>
  <div class="examFormula" id="formulaHead"></div></div>
  <label>진찰 메모<textarea name="chief" maxlength="5000" rows="6" placeholder="문진, 주소증, 경과">${esc(examMemo(p))}</textarea></label>
  ${note("message","탕전실 전달사항")}
  <div class="patientMemo">${courseLine("내부 메모",p.note)}<div id="courseMemo"></div></div>
  <div class="examFields rxGrid">${select("constitution","체질",["태음인","태양인","소양인","소음인"])}${select("temperature","한열",["한","열","한열착잡"])}
  <label>복약<span class="dose"><input type="number" name="doseCount" min="1" max="999" step="1" value="${dose[1]}"><select name="doseUnit" aria-label="복약 단위">${["일","주","개월"].map(x=>`<option ${x===dose[2]?"selected":""}>${x}</option>`).join("")}</select></span></label>${select("payment","결제 (1~6)",six)}</div>
  <div class="examItems" id="formulaItems"></div></section>
  </form>
  <section class="examLog"><div class="logHead"><h3>복약 경과 및 상담 기록 <small id="logCount"></small></h3><button type="button" id="addLog">＋ 메모 쓰기</button></div>
  <div id="examTimeline"></div><small class="dayHint">줄을 누르면 그 날짜의 일정, 메모, 반응을 고칩니다. 다른 날짜는 ‘메모 쓰기’에서 고르세요.</small>
  <div class="examPast">${history}</div><div id="dayEditor"></div></section></div>`);
  panel.querySelector(".row>b").insertAdjacentHTML("afterend",
    `<span class="examWho">${esc(["#"+(p.chart||"—"),p.gender,p.age&&p.age+"세",p.doc,"예약 "+(p.appointment||"없음")].filter(Boolean).join(" · "))}</span>`);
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
      ${f?`<small>${f.items.length}종 · 총 ${esc(f.grams)} g · ${f.completedAt?"조제 완료":"조제 대기"}</small>`:""}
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
  // 목록의 완료 체크와 같은 기록이다. 작성 중인 진찰 내용은 그대로 둔다.
  async function toggleDone(n){
    if(saving||loading)return;
    if(editor?.dirty()){alert("작성 중인 상담 메모를 먼저 저장하세요.");return}
    const t=p.tasks[n], done=!t.done;
    saving=true;
    $("examTimeline").inert=true;
    try{
      await api("save",{...base,action:"check",stage:n+1,date:t.date,done});
      await load();
      const updated=data.find(x=>x.key===p.key&&x.patient===p.patient&&!x.changed);
      if(!updated||updated.rev!==base.rev+1)throw Error("저장 후 처방을 다시 열어 주세요.");
      refresh(updated);
      feedback.textContent=(n+1)+"차 "+(done?"완료로 표시했습니다.":"완료를 해제했습니다.");
    }catch(error){feedback.textContent=error.message}
    finally{saving=false;$("examTimeline")&&($("examTimeline").inert=false)}
  }
  $("addLog").onclick=()=>editor?.select(today);
  let dirty=false, reading=0;
  const close=panel.querySelector("button.push");
  close.insertAdjacentHTML("beforebegin",`<form id="examFollow">
    <select aria-label="관리 상태" name="state">${["연락 예정","연락 완료","부재중","원장 확인","관리 종료"].map(x=>`<option>${x}</option>`).join("")}</select>
    <label>다음 연락일<input name="next" type="date"></label>
    <button class="primary" hidden>상태만 저장</button><small role="status"></small></form>
    <button type="submit" form="herbExam" class="primary" id="examSave" title="진찰 기록, 사진, 관리 상태를 함께 저장">저장</button>
    <button type="button" id="courseDelete" title="지금 보고 있는 처방 한 건을 삭제">삭제</button>`);
  const follow=$("examFollow"), {state,next}=follow.elements;
  const feedback=follow.querySelector("small"),apply=follow.querySelector("button");
  const modified=()=>state.value!==p.state||next.value!==(p.next||"")||next.validity.badInput;
  const contact=()=>({state:state.value,next:next.value});
  function resetContact(){
    state.value=p.state;
    next.value=p.next||"";
    next.disabled=p.state==="관리 종료";
    apply.hidden=true;
  }
  resetContact();
  follow.oninput=()=>{feedback.textContent="";apply.hidden=!modified()};
  state.onchange=()=>{
    next.disabled=state.value==="관리 종료";
    if(next.disabled||state.value==="연락 완료")next.value="";
    else if(state.value===p.state)next.value=p.next||"";
    follow.oninput();
  };
  const leave=()=>!saving && ((!dirty&&!modified()&&!editor?.dirty())||confirm("저장하지 않은 변경을 버릴까요?"));
  follow.onsubmit=async event=>{
    event.preventDefault();
    if(saving||loading||!modified())return;
    saving=true;
    panel.inert=true;
    feedback.textContent="저장 중";
    try{
      await api("save",{...base,action:"save",...contact(),note:""});
      await load();
      const updated=data.find(x=>x.key===p.key && x.patient===p.patient && !x.changed);
      if(!updated || updated.rev!==base.rev+1)throw Error("저장 후 목록을 다시 확인해 주세요.");
      base.rev=updated.rev;
      p=updated;
      courses.splice(0,courses.length,...courses.map(x=>data.find(y=>y.key===x.key)||x));
      resetContact();
      drawLog();
      editor?.refresh(p);
      feedback.textContent="저장됨";
    }catch(error){feedback.textContent=error.message}
    finally{panel.inert=false;saving=false}
  };
  function refresh(updated,date){
    if(!form.isConnected)return;
    const wasModified=modified();
    base.rev=updated.rev;
    base.version=updated.version;
    courses.splice(0,courses.length,...courses.map(x=>data.find(y=>y.key===x.key)||x));
    siblings.splice(0,siblings.length,...siblings.map(x=>data.find(y=>y.key===x.key)||x));
    panel.querySelectorAll("[data-round]").forEach(btn=>{const x=siblings[btn.dataset.round];btn.textContent=x.round.number+"회 · "+(x.registeredOn||x.brewed)});
    p=updated;
    // 연락 날짜를 옮기면 다음 연락일도 달라진다. 고치던 중이면 그대로 둔다.
    if(!wasModified)resetContact();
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
    const formula=p.formula&&!p.formula.completedAt?"\n조제 대기 목록에서도 빠집니다.":"";
    if(confirm(title+"\n이 처방을 삭제할까요?\n진찰 메모, 사진, 약재, 연락 일정, 상담 메모가 함께 삭제되며 화면에서 되돌릴 수 없습니다."+formula))
      post({...base,action:"deleteCourse",confirmed:true});
  };
  const shots=photoLabels.map(()=>null), addPhotos=$("addPhotos"), photoFiles=$("photoFiles"), gallery=$("examPhotos"), more=$("morePhotos");
  let allPhotos=false;
  function drawPhotos(){
    const list=photoOrder.filter(i=>shots[i]);
    gallery.innerHTML=(allPhotos?list:list.slice(0,4)).map(i=>`<div><button type="button" class="shot" data-shot="${i}" aria-label="${photoLabels[i]} 사진 확대" aria-haspopup="dialog"></button>
      <div>${photoLabels[i].replace("얼굴 ","")} <button type="button" class="erase" data-erase="${i}" aria-label="${photoLabels[i]} 삭제">×</button></div></div>`).join("");
    gallery.querySelectorAll(".shot").forEach(btn=>{
      const i=Number(btn.dataset.shot);
      btn.append(Object.assign(new Image(),{src:shots[i],alt:photoLabels[i]}));
    });
    more.hidden=list.length<=4;
    more.textContent=allPhotos?"접기":"나머지 "+(list.length-4)+"장 더 보기";
    more.setAttribute("aria-expanded",allPhotos);
    return list.length;
  }
  function change(i,src){
    dirty=true;
    changes[i]=shots[i]=src;
    drawPhotos();
    status.textContent="저장을 눌러야 반영됩니다.";
  }
  more.onclick=()=>{allPhotos=!allPhotos;drawPhotos();};
  gallery.onclick=event=>{
    const btn=event.target.closest("[data-shot],[data-erase]");
    if(btn?.dataset.shot)enlarge(Number(btn.dataset.shot));
    else if(btn)change(Number(btn.dataset.erase),null);
  };
  // 크게 보기. 잘못 들어간 사진은 여기서 위치를 바꾸며, 그 자리에 있던 사진과 서로 바뀐다.
  function enlarge(i){
    const dialog=$("photoDialog"), extra=shots.indexOf(null,7);
    dialog.innerHTML=`<div class="row"><b>${esc(p.name)}</b><label>위치 <select>${photoOrder.filter(n=>n<7||shots[n]||n===extra).map(n=>`<option value="${n}" ${n===i?"selected":""}>${photoLabels[n]}</option>`).join("")}</select></label><button type="button">닫기</button></div>`;
    const img=Object.assign(new Image(),{src:shots[i],alt:photoLabels[i]});
    dialog.append(img);
    dialog.querySelector("select").onchange=event=>{
      const to=Number(event.target.value), other=shots[to];
      change(to,shots[i]);
      change(i,other);
      i=to;
      img.alt=photoLabels[i];
    };
    dialog.onclick=event=>{if(!event.target.closest("label"))dialog.close()};
    dialog.onclose=()=>{if(!dialog.open)dialog.replaceChildren()};
    dialog.showModal();
  }
  addPhotos.onclick=()=>{
    if(shots.every(Boolean))alert("사진은 "+shots.length+"장까지 등록할 수 있습니다. 필요 없는 사진을 ×로 지운 뒤 등록하세요.");
    else photoFiles.click();
  };
  // 고른 순서대로 빈칸(photoOrder)에 넣는다. 이미 있는 사진은 덮어쓰지 않는다.
  photoFiles.onchange=async()=>{
    const files=[...photoFiles.files], failed=[];
    let left=0;
    photoFiles.value="";
    if(!files.length)return;
    reading++;addPhotos.disabled=true;
    for(const file of files){
      if(shots.every(Boolean)){left++;continue}
      try{
        const photo=await shrinkPhoto(file), i=photoOrder.find(n=>!shots[n]);
        if(i===undefined)left++;
        else change(i,photo);
      }catch{failed.push(file.name)}
    }
    reading--;addPhotos.disabled=false;
    const problems=[failed.length&&"읽을 수 없는 사진: "+failed.join(", ")+"\n더 작은 JPG나 PNG를 선택하세요.",
      left&&shots.length+"장까지 등록할 수 있어 "+left+"장은 넣지 않았습니다."].filter(Boolean);
    if(problems.length)alert(problems.join("\n"));
  };
  // 저장된 사진을 확인해야 빈칸을 알 수 있으므로, 조회가 끝난 뒤에 등록을 연다.
  api("herbPhotos",base).then(({photos})=>{
    for(const [i,src] of Object.entries(photos))if(i in shots)shots[i]=src;
    const count=drawPhotos();
    status.textContent=count?count+"장 · 누르면 확대":"등록된 사진 없음";
    addPhotos.disabled=false;
  }).catch(error=>status.textContent="사진 조회 실패 · "+error.message);
  form.onsubmit=event=>{
    event.preventDefault();
    if(reading){$("err").textContent="사진 처리 중입니다.";return}
    if(!follow.reportValidity())return;
    if(!form.reportValidity())return;
    if(editor?.dirty()){alert("작성 중인 상담 메모를 먼저 저장하세요.");return}
    // 화면에서 뺀 첩수·포수·포당 mL는 예전에 적은 값을 그대로 둔다.
    const {packs,bags,volume}=p.exam||{};
    const {doseCount,doseUnit,...fields}=Object.fromEntries(new FormData(form));
    // 약 종류와 회차는 등록할 때 정하므로 여기서는 바꾸지 않는다.
    const {date,rx}=courseOf(p);
    const exam={packs,bags,volume,...fields,months:doseCount?Number(doseCount)+doseUnit:"",date,kind:rx};
    post({...base,action:"herbExam",contact:modified()?contact():undefined,exam,photos:changes});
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
  const search=selected?"":`<form id="courseSearch"><label>이름 또는 차트번호<input name="q" required autocomplete="off"></label>
    <button type="submit">환자 찾기</button></form>`;
  modal(previous?"다음 회차 등록":"한약 등록",search+`
    <form id="courseForm" ${selected?"":"hidden"}>
    ${selected?'<p>'+esc(selected.name)+' · #'+esc(selected.chart)+'</p>':'<label>환자 선택<select required name="person"></select></label>'}
    ${scheduleFields(previous)}
    <p class="sub">탕전·발송·연락 날짜는 나중에 입력해도 됩니다. 약재 구성은 상세정보에서 별도로 등록합니다.</p>
    <button type="submit" class="primary">등록하고 상세정보 열기</button></form>`);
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
        const result=await api("search",{q});
        if(!form.isConnected||q!==searchForm.elements.q.value.trim())return;
        choices=result;
        f.person.innerHTML='<option value="">환자를 선택하세요</option>'+options(choices);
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
    post({action:"createCourse",patient,requestId,parentKey:previous?.treatmentId,...scheduleValues(form)});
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
