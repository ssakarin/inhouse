"use strict";
  async function batchRequest(body){
    const res=await fetch("/api/preparation?view=batches",{
      method:body?"POST":"GET",cache:"no-store",signal:AbortSignal.timeout(15000),
      headers:{"X-Care":"1","Content-Type":"application/json"},
      body:body?JSON.stringify({action:"batch",...body}):undefined
    });
    const data=await res.json();
    if(!res.ok)throw Error(data.error||"저장하지 못했습니다.");
    if(body?.op!=="preview"&&!Array.isArray(data.batches))throw Error("서버 업데이트 후 다시 확인하세요.");
    return data;
  }

const newRequestId=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,"0")).join("");
function createBatchUI(){
  const dialog=$("batchMove"), qty=$("batchQty"), nameInput=$("batchName");
  let state, move, saving=false, seq=0;
  async function load(){
    if(saving||$("batchList").querySelector("input:focus"))return;
    const ticket=++seq;
    try{
      const result=await batchRequest();
      if(ticket!==seq||saving)return;
      if(JSON.stringify(result)!==JSON.stringify(state)){state=result;draw();}
    }catch(e){
      if(ticket!==seq)return;
      state=null;$("batchTotals").textContent="재고 조회 실패 · "+e.message;
      $("batchList").replaceChildren();
    }
  }
  function draw(){
    const list=$("batchList");
    $("batchTotals").textContent="";
    list.replaceChildren();
    const rows=state.batches.filter(x=>x.state==="보유");
    // 같은 약은 이어서 보여 주고 등록일로 구분한다.
    rows.sort((a,b)=>a.name.localeCompare(b.name,"ko")||a.id-b.id);
    for(const x of rows){
      const expired=x.left>0&&x.expiry&&x.expiry<state.today;
      const repeated=rows.some(y=>y!==x&&y.name===x.name);
      const card=node("article",""),actions=node("div","");
      const title=node("strong",x.name+(expired?" · 기한 경과":""));
      title.title="#"+x.id+" · "+x.day+(x.expiry?" · 사용기한 "+x.expiry:"")+(x.memo?" · "+x.memo:"");
      if(expired)title.className="warn";
      if(repeated)title.append(node("small",x.day+" 등록"));
      function button(label,fn,primary=false){
        const btn=node("button",label);btn.type="button";btn.onclick=fn;if(primary)btn.className="primary";actions.append(btn);
      }
      const stock=node("button","재고 "+x.left.toLocaleString("ko-KR")+"팩");
      stock.type="button";stock.className="batchStock";stock.title="눌러서 실제 수량으로 수정";
      stock.onclick=()=>openAdjust(x);
      const wrap=node("label",""),count=document.createElement("input");
      count.type="number";count.min=1;count.max=x.left;count.required=true;count.placeholder="수량";
      count.setAttribute("aria-label",x.name+" 출고·폐기 수량");
      wrap.append(count,"팩");actions.append(wrap);
      const send=op=>{
        if(!count.reportValidity())return;
        const qty=count.valueAsNumber;
        if(op==="discard"&&!confirm(x.name+" "+qty+"팩을 폐기할까요?"))return;
        save({op,key:"batch:"+x.id,rev:x.rev,qty});
      };
      if(!expired)button("출고",()=>send("issue"),true);
      button("폐기",()=>send("discard"));
      if(x.canUndoReceipt)button("입고 취소",()=>{
        if(confirm(x.name+" #"+x.id+" · "+x.left+"팩\n완제품 재고에서 빼고 탕전 중으로 되돌릴까요? 약재 차감은 유지됩니다."))
          save({op:"undoReceipt",key:"batch:"+x.id,rev:x.rev});
      });
      card.append(title,stock,actions);
      list.append(card);
    }
  }
  function showName(on){
    $("batchNameLabel").hidden=nameInput.disabled=!on;nameInput.value="";
  }
  function openRegister(){
    move={op:"register",requestId:newRequestId()};
    showName(true);
    $("batchTitle").textContent="한약 재고 등록";
    qty.disabled=$("batchQtyLabel").hidden=false;qty.min=1;qty.max=100000;qty.value="";
    $("batchWarning").textContent="이미 만들어 둔 한약을 등록합니다. 약재 재고는 차감되지 않습니다.";
    $("batchApprove").textContent="등록";dialog.showModal();nameInput.focus();
  }
  function openAdjust(x){
    showName(false);
    move={op:"adjust",key:"batch:"+x.id,rev:x.rev};
    $("batchTitle").textContent=x.name+" #"+x.id+" · 수량 수정";
    qty.disabled=$("batchQtyLabel").hidden=false;qty.min=0;qty.max=100000;qty.value=x.left;
    $("batchWarning").textContent="실제로 남은 수량을 입력하세요. 0팩이면 소진 처리되어 목록에서 빠집니다.";
    $("batchApprove").textContent="수량 수정";dialog.showModal();
  }
  async function save(body){
    if(saving)return;
    saving=true;seq++;$("batchApprove").disabled=true;
    try{
      const result=await batchRequest(body);
      state=result;
      dialog.close();draw();notice(body.op==="undoReceipt"?"입고를 취소했습니다. 조제 탭에서 탕전 중으로 확인하세요.":body.op==="issue"?body.qty+"팩 출고했습니다.":body.op==="discard"?body.qty+"팩 폐기했습니다.":body.op==="register"?body.name.trim()+" "+body.qty+"팩을 등록했습니다.":"저장했습니다.");
    }catch(e){
      // 직접 등록은 입력값과 요청 번호를 남겨 중복 없이 다시 시도한다.
      if(body.op==="register"){$("batchWarning").textContent=e.message;return;}
      dialog.close();notice(e.message+" · 목록에서 처리 여부를 확인하세요.");}
    finally{saving=false;$("batchApprove").disabled=false;refresh();}
  }
  $("batchDismiss").onclick=()=>dialog.close();
  $("batchMovement").onsubmit=e=>{e.preventDefault();save({...move,qty:Number(qty.value),...(move.op==="register"?{name:nameInput.value}:{})});};
  $("batchRegister").onclick=openRegister;
  return {load};
}

// 환자 등록 화면과 같은 대화창에서 전환하며 각 입력값은 창을 닫을 때까지 보존한다.
function bindBatchRegistration(){
  const search=$("courseSearch"),patient=document.createElement("div");
  search.before(patient);
  patient.append(search,$("courseForm"));
  patient.insertAdjacentHTML("beforebegin",`<div id="courseKind" role="group" aria-label="한약 등록 유형">
    <button type="button" id="patientType" aria-pressed="true">환자 처방</button>
    <button type="button" id="batchType" aria-pressed="false">예비 조제</button></div>`);
  patient.after($("batchRegistration").content.cloneNode(true));
  const form=$("batchForm"),formulaName=$("batchFormulaName"),herbs=$("batchSource"),output=$("batchCheck"),submit=$("batchSubmit"),
    picker=$("batchTemplates"),person=$("patientType"),batch=$("batchType"),plan=$("batchPlan"),memo=$("batchMemo");
  let preview=null,requestId=null,templatesLoaded=false;
  // 서버에는 지금처럼 첫 줄이 약 이름인 처방으로 보낸다.
  const source=()=>formulaName.value.trim()+"\n"+herbs.value.trim();
  function checkName(){
    formulaName.setCustomValidity(/[,，;、:：]/.test(formulaName.value)?"약 이름에는 쉼표나 콜론을 쓸 수 없습니다.":"");
  }
  function reset(){
    preview=null;submit.textContent="약재 재고 확인";output.textContent="";output.className="";
  }
  function toggle(on){
    if(saving)return;
    person.setAttribute("aria-pressed",String(!on));batch.setAttribute("aria-pressed",String(on));
    patient.hidden=on;form.hidden=!on;$("err").hidden=on;
    if(on&&!templatesLoaded)loadTemplates();
    (on?formulaName:search.elements.q).focus();
  }
  async function loadTemplates(){
    try{
      const state=await batchRequest();
      if(!form.isConnected)return;
    const chosen=picker.value;
    picker.replaceChildren(new Option("직접 입력",""));
    for(const [i,text] of state.templates.entries()){
      const label=text.split(/[\n,:：]/)[0].slice(0,55);
      picker.add(new Option(label+" · "+(i+1),text));
    }
    picker.value=state.templates.includes(chosen)?chosen:"";

      templatesLoaded=true;
    }catch{if(form.isConnected&&!preview)output.textContent="기본 처방을 불러오지 못했습니다. 직접 입력할 수 있습니다.";}
  }
  person.onclick=()=>toggle(false);batch.onclick=()=>toggle(true);
  async function save(body){
    if(saving)return;
    saving=true;
    const controls=Array.from(panel.querySelectorAll("button,input,select,textarea")).filter(x=>!x.disabled);
    controls.forEach(x=>x.disabled=true);
    try{
      await batchRequest(body);
      panel.close();
      window.parent.refresh();
      window.parent.notice("예비 조제 대기에 등록했습니다. 조제 탭에서 이어서 진행하세요.");
    }catch(e){
      reset();output.className="warn";output.textContent=e.message+" · 조제 탭에서 등록 여부를 확인하세요.";
    }finally{saving=false;controls.forEach(x=>x.disabled=false);}
  }
  picker.onchange=()=>{
    const text=picker.value.normalize("NFC").trim(),name=text&&parseCareFormula(text).name;
    formulaName.value=name;
    herbs.value=text.slice(name.length).replace(/^[\s,，;、:：]+/,"");
    checkName();reset();
  };
  form.oninput=()=>{checkName();reset();};
  form.onsubmit=async e=>{
    e.preventDefault();
    const draft={source:source(),plan:Number(plan.value),memo:memo.value};
    if(preview===JSON.stringify(draft)){
      requestId??=newRequestId();
      await save({...draft,op:"create",requestId});return;
    }
    submit.disabled=true;
    try{
      const r=await batchRequest({op:"preview",source:draft.source});
      if(!form.isConnected||source()!==draft.source||Number(plan.value)!==draft.plan||memo.value!==draft.memo)return;
      output.className=r.ok?"":"warn";
      output.textContent=[r.name+" · 총 "+r.grams+"g · 예정 "+draft.plan+"팩","약재별 필요량 / 대기분 제외 잔량",
        ...r.lines.map(l=>l.herb+" "+l.grams+"g / "+(l.free==null?"미등록":l.free+"g")+(l.ok?"":" · 확인 필요")),
        r.ok?"등록하면 조제 대기에 추가됩니다.":"부족하거나 미등록인 약재를 약재 탭에서 확인하세요."].join("\n");
      if(r.ok){preview=JSON.stringify(draft);submit.textContent="예비 조제 대기 등록";}
    }catch(e){output.textContent=e.message;}
    finally{submit.disabled=false;}
  };
}
