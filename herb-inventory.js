"use strict";
function createStockUI({root,refresh,notice,getLayout,editLocation,getPrescription}){
  let data,tab="재고",pending=false,orderDraft=null;
  const esc=s=>String(s??"").replace(/[&<>"']/g,c=>"&#"+c.charCodeAt(0)+";");
  const fmt=n=>n==null?"미등록":n.toLocaleString("ko-KR",{maximumFractionDigits:3});
  const day=n=>new Date(Date.now()+32400000+n*86400000).toISOString().slice(0,10);
  const round=n=>Math.round(n*1000)/1000;
  const btn=(action,label,id="",cls="")=>`<button type="button" data-act="${action}" data-id="${esc(id)}" class="${cls}">${esc(label)}</button>`;
  root.innerHTML=`<div class="stock-line" id="stockNav" hidden><div id="orderActions"></div>
    <div id="stockControls"><input type="search" placeholder="약재 · 별칭 · 위치 검색" aria-label="재고 검색">
    </div><div id="stockActions"></div><div id="viewActions"></div></div>
    <div id="stockStatus" role="status"></div><section id="stockInitialPanel" aria-labelledby="stockTitle" hidden></section><div id="stockList"></div>
    <dialog aria-labelledby="stockTitle"><form><div class="stock-line"><h2 id="stockTitle"></h2><button type="button" data-act="close">닫기</button></div>
    <div id="stockFields"></div><p role="alert"></p><button class="primary" type="submit">저장</button></form></dialog>`;
  const $=selector=>root.querySelector(selector);
  const dialog=$("dialog"),form=$("form"),fields=$("#stockFields"),list=$("#stockList"),status=$("#stockStatus");
  const panel=$("#stockInitialPanel");
  function closeEditor(){
    dialog.close();
    panel.hidden=true;
    dialog.append(form);
    if(orderDraft){
      const draft=orderDraft;
      orderDraft=null;
      bulkOrder(draft);
    }
  }
  const supplier=id=>data.suppliers.find(x=>x.id===id);
  const item=id=>data.items.find(x=>x.id===id);
  const movements=id=>data.movements.filter(m=>m.id===id);
  const amount=(n,i)=>n==null?"미등록":fmt(n)+i.unit;
  const label=i=>i.qty==null?"미등록":i.qty===0?"소진":i.qty<i.pending?"조제 부족":round(i.qty-i.pending)<=i.min?"재주문":"정상";
  const reorder=i=>["소진","조제 부족","재주문"].includes(label(i));
  let mapView=true,editing=false;
  function stockMap(rows){
    const selected=new Map(rows.map(i=>[i.id,i])), placed=new Set();
    const layout=getLayout(), marks=new Map(),missing=[];
    const rx=getPrescription();
    rx?.items.forEach((line,n)=>{
      const keys=layout.resolve(line.herb);
      if(!keys.length)missing.push(line.herb);
      for(const key of keys){
        const id=storageName(key.split("|")[1]);
        marks.set(id,(marks.get(id)??true)&&rx.checked.includes(n));
      }
    });
    function tile(i,side=""){
      placed.add(i.id);
      const state=label(i);
      const flags=[i.ordered?"주문 중":"",i.due?"기한 확인":""].filter(Boolean).join(" · ");
      const title=[i.name,i.location,state,"가용 "+amount(i.qty,i),"최소 "+amount(i.min,i),i.pending?"조제 대기 "+i.pending+"g":"",flags].filter(Boolean).join(" · ");
      return `<button class="stockTile ${marks.has(i.id)?marks.get(i.id)?"packed":"needed":""}" data-state="${state}" data-act="details" data-id="${esc(i.id)}" title="${esc(title)}" aria-label="${esc(title)}">
        <span>${side?side+" ":""}${esc(i.name)}</span>${i.qty==null?"":"<b>"+amount(i.qty,i)+"</b>"}${flags?"<em>"+flags+"</em>":""}</button>`;
    }
    function slot(code,side=""){
      if(editing){
        const names=layout.byCode.get(code)||[];
        return btn("edit",(side?side+" ":"")+(names.join(" · ")||"＋"),code,"editSlot");
      }
      return (layout.byCode.get(code)||[]).map(name=>{
        const i=selected.get(storageName(name));
        return i?tile(i,side):"";
      }).join("");
    }
    const cabinets=Object.entries(cabinetRows).map(([key,lines],idx)=>{
      let any=false,previous=0,body="";
      lines.forEach((line,r)=>{
        const cells=line.split(" ").map((_,c)=>{
          const code=key+"-"+(r+1)+"-"+(c+1);
          const content=splitDrawers.has(code)?slot(code+"L","L")+slot(code+"R","R"):slot(code);
          if(content)any=true;
          return "<div>"+content+"</div>";
        });
        const row=html=>`<div class="stockRow" style="--cols:${cells.length}">${html}</div>`;
        if(previous!==cells.length)body+=row("<i></i>"+cells.map((_,c)=>"<i>"+(c+1)+"</i>").join(""));
        previous=cells.length;
        body+=row("<i>"+(r+1)+"</i>"+cells.join(""));
      });
      return any?`<div class="stockBlock"><h3>${key} · ${["왼쪽 위","오른쪽 위","왼쪽 아래","오른쪽 아래"][idx]}</h3>${body}</div>`:"";
    }).join("");
    const shelves=(name,codes)=>{
      const body=codes.map(code=>{
        const content=slot(code);
        return content?`<div class="stockShelf"><strong>${code.replace("제작대 ","")}</strong>${content}</div>`:"";
      }).join("");
      return body?`<div class="stockBlock"><h3>${name}</h3>${body}</div>`:"";
    };
    const cold=shelves("냉장고",Object.keys(coldStorage));
    const bench=shelves("제작대",[...Object.keys(benchStorage),"제작대 오른쪽 하단"]);
    const other=editing?"":rows.filter(i=>!placed.has(i.id)).map(i=>tile(i)).join("");
    const guide=editing?"약재를 추가하거나 바꿀 칸을 선택하세요. L은 왼쪽, R은 오른쪽입니다.":rx?"선택한 처방 · 노란 테두리 담을 약재 / 초록 테두리 확인 완료"+(missing.length?" · 위치 미정 "+esc(missing.join(", ")):""):"";
    return rows.length||editing?`<small class="warn">${guide}</small><div class="stockGrid">${cabinets}</div>${cold}${bench}${other?'<div class="stockBlock"><h3>기타 품목</h3><div class="stockShelf">'+other+'</div></div>':""}`:"<p>해당하는 약재가 없습니다.</p>";
  }
  function summarize(){
    const byId=new Map(data.items.map(i=>[i.id,i]));
    for(const i of data.items){
      i.ordered=0;
      i.due=i.lots.some(l=>l.expiry&&l.expiry<=day(30));
    }
    for(const o of data.orders)if(!o.closed)for(const l of o.lines){
      const i=byId.get(l.id);
      i.ordered=round(i.ordered+l.qty-l.received);
    }
    data.items.sort((a,b)=>a.name.localeCompare(b.name,"ko"));
  }
  function render(){
    if(!data)return;
    $("#stockNav").hidden=false;
    $("#stockActions").innerHTML=tab==="재고"?btn("editMode",editing?"편집 종료":"편집","",editing?"primary":""):"";
    $("#stockActions").hidden=tab!=="재고";
    $("#stockControls").hidden=editing;
    $("#orderActions").hidden=$("#viewActions").hidden=editing;
    if(editing){list.innerHTML=stockMap(data.items);return;}
    const query=$("#stockControls input").value.trim().replace(/\s+/g,"");
    const found=new Set(getLayout().search(query).map(k=>k.split("|")[1]));
    const rows=data.items.filter(i=>!query||found.has(i.name)||i.id.includes(query)||i.location.replace(/\s+/g,"").includes(query));
    const views=`<div class="stockViews"><div role="group" aria-label="약재 보기">
      <button type="button" data-act="view" data-id="map" aria-pressed="${tab==="재고"&&mapView}">약장</button>
      <button type="button" data-act="view" data-id="list" aria-pressed="${tab==="재고"&&!mapView}">목록</button>
      </div>${btn("view","주문·재고 기록","records",tab==="기록"?"primary":"")}</div>`;
    const waiting=data.orders.filter(o=>!o.closed).length;
    const count=data.orderCount??data.items.filter(i=>recommended(i)>0).length;
    $("#orderActions").innerHTML=btn("bulk","약재 주문 · 부족 "+count+"종"+(waiting?" · 주문 중 "+waiting+"건":""),"",count>=(data.orderThreshold??10)?"needsOrder":waiting?"ordering":"");
    $("#viewActions").innerHTML=views;
    if(tab==="재고"){
      const matches=rows;
      if(mapView){
        const locations=query?matches.map(i=>btn("details",i.name+" · "+i.location,i.id,"stock-link")).join(" "):"";
        list.innerHTML=locations+stockMap(matches);return;
      }
      list.innerHTML=
        table(["약재 / 위치","가용 재고","조제 대기","담은 후","상태","관리"],matches.map(i=>{
          const pack=i.pack&&i.qty!=null&&i.unit==="g"?`<small>${Math.floor(i.qty/i.pack)}팩 + ${fmt(round(i.qty-Math.floor(i.qty/i.pack)*i.pack))}g</small>`:"";
          const after=i.qty==null||i.unit!=="g"?null:round(i.qty-i.pending);
          return [btn("details",i.name,i.id,"stock-link")+`<small>${esc(i.location)}</small>`,amount(i.qty,i)+pack,i.pending?fmt(i.pending)+"g":"—",
            after==null?"—":amount(after,i),`<strong data-state="${label(i)}">${label(i)}</strong>${i.ordered?`<small>주문 중 ${amount(i.ordered,i)}</small>`:""}${i.due?'<small class="warn">기한 확인</small>':""}`,
            btn("details","관리",i.id)];
        }));
    }else{
      // 목록에서 삭제된 품목의 기록은 약재명으로만 찾는다.
      const ids=new Set(rows.map(i=>i.id));
      const shown=id=>ids.has(id)||(!item(id)&&(!query||id.includes(query)));
      const orders=data.orders.filter(o=>o.closed&&o.lines.some(l=>shown(l.id)));
      list.innerHTML="<h3>끝난 주문</h3>"+table(["주문일","거래처","주문 및 입고 수량","상태"],
        orders.map(o=>[o.date,vendorName(o),orderLines(o),o.closed]))+
      "<h3>재고 변동 이력</h3>"+historyTable(data.movements.filter(m=>shown(m.id)))+
      '<details><summary>재고 데이터 관리</summary>'+btn("resetAll","전체 재고 초기화")+'</details>';
      if(data.canRestore)list.insertAdjacentHTML("afterbegin",btn("restoreAll","초기화 직전 재고 복원","","primary"));
    }
  }
  const vendorName=o=>esc(supplier(o.supplier)?.name||o.supplierName);
  function orderLines(o){
    return o.lines.map(l=>{
      const i=item(l.id)||l;
      const left=round(l.qty-l.received);
      const pack=l.pack>1?amount(l.pack,i)+" × "+l.packs+"팩 · ":"";
      const pending=!o.closed&&left>0;
      return `<div class="orderReceipt"><div><b>${esc(l.name||i.name||l.id)}</b> · ${pack}총 ${amount(l.qty,i)}
        <small>입고 ${amount(l.received,i)}${left>0?" · "+(pending?"미입고 ":"취소 ")+amount(left,i):""}</small></div>
        ${pending?btn("receive","입고",o.id+"|"+l.id,"primary"):""}</div>`;
    }).join("");
  }
  function incomingOrders(){
    const open=data.orders.filter(o=>!o.closed);
    return `<section id="incoming"><div class="stock-line"><h3>입고 대기 ${open.length}건</h3>${btn("direct","주문 없이 입고")}</div>
      ${open.length?`<div class="incomingList">${open.map(o=>`<div class="incomingOrder"><div class="stock-line"><b>${esc(o.date)} · ${vendorName(o)}</b>
        <small>${o.lines.some(l=>l.received)?"부분 입고":"주문 중"}</small>${btn("cancel","잔여 취소",o.id)}</div>${orderLines(o)}</div>`).join("")}</div>`:""}</section>`;
  }
  function table(headers,rows){
    return `<div class="stock-scroll"><table><thead><tr>${headers.map(h=>"<th>"+h+"</th>").join("")}</tr></thead><tbody>${rows.map(row=>"<tr>"+row.map(x=>"<td>"+x+"</td>").join("")+"</tr>").join("")}</tbody></table>${rows.length?"":"<p>해당 항목이 없습니다.</p>"}</div>`;
  }
  const signedAmount=(qty,i)=>(qty>0?"+":"")+amount(qty,i);
  function historyTable(rows,compact=false){
    const headers=compact?["일시"]:["일시","약재"];
    return table([...headers,"사유","증감","변동 후 잔량"],rows.map(m=>{
      const i={name:m.name||item(m.id)?.name||m.id,unit:m.unit||item(m.id)?.unit||"g"};
      const type=esc(m.type.replace(/^조제$/,"약재 담기").replace(/^조제 반환$/,"약재 반환").replace(/^실사(?= 취소|$)/,"실사 보정"))+(m.cancelled?" · 취소됨":"")+
        (m.canUndo?btn("undo","입력 취소",m.key):"")+
        (m.missing?`<small class="warn">미차감 ${fmt(m.missing)}g</small>`:"");
      const row=[new Date(m.at).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"})];
      if(!compact)row.push(esc(i.name));
      return [...row,type,signedAmount(m.qty,i),amount(m.balance,i)];
    }));
  }
  async function load(body){
    if(pending)return;
    pending=true;
    status.textContent=body?"저장 중…":"조회 중…";
    const submit=form.querySelector("[type=submit]");
    submit.disabled=true;
    try{
      const response=await fetch("/api/preparation?view=inventory",{cache:"no-store",method:body?"POST":"GET",headers:{"X-Care":"1","Content-Type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
      const result=await response.json();
      if(!response.ok||!result.items)throw Error(result.error||"재고 서버 연결을 확인하세요.");
      data=result;summarize();render();
      status.textContent="";
      if(body){closeEditor();notice(body.op==="cart"?(body.add?"주문 목록에 담았습니다.":"담기를 취소했습니다."):"저장했습니다.");refresh();}
    }catch(error){
      status.textContent="최신 상태를 확인하세요. "+error.message;
      if(dialog.open||!panel.hidden)form.querySelector("[role=alert]").textContent=error.message+" 닫은 뒤 새로고침해 주세요.";
    }finally{pending=false;submit.disabled=false;}
  }
  const input=(key,title,value="",type="text",attrs="")=>`<label>${title}<input name="${key}" type="${type}" value="${esc(value)}" ${type==="number"?'min="0" step="0.001"':""} ${attrs}></label>`;
  const select=(key,title,options,value)=>`<label>${title}<select name="${key}">${options.map(([k,n])=>`<option value="${esc(k)}" ${k===value?"selected":""}>${esc(n)}</option>`).join("")}</select></label>`;
  function popup(title,html,onSave,caption="저장",inline=false){
    $("#stockTitle").textContent=title;
    form.querySelector(".itemHistory")?.remove();
    fields.dataset.dirty="false";
    fields.onclick=null;
    fields.oninput=null;
    fields.innerHTML=html;
    if(form.elements.min && form.elements.pack)bindMinimum();
    const submit=form.querySelector("[type=submit]");
    submit.hidden=!onSave;submit.textContent=caption;
    form.querySelector("[role=alert]").textContent="";
    const {rev,layoutRev}=data;
    form.onsubmit=e=>{
      e.preventDefault();
      if(!onSave||pending)return;
      const values=Object.fromEntries(new FormData(form));
      const body=onSave(values);
      if(body)load({...body,action:"inventory",rev,layoutRev});
    };
    if(inline){
      dialog.close();
      panel.append(form);
      panel.hidden=false;
      panel.scrollIntoView({block:"nearest"});
      form.elements.packs?.focus({preventScroll:true});
      return;
    }
    if(!panel.hidden)closeEditor();
    if(!dialog.open)dialog.showModal();
    dialog.scrollTop=0;
  }
  function details(i){
    stockChange(i,i.qty==null?"count":"adjust");
  }
  const minimumPacks=[3,2,1,0.5];
  function bindMinimum(){
    const {pack,min}=form.elements;
    const buttons=fields.querySelectorAll("[data-min-packs]");
    if(!buttons.length)return;
    let ratio=null;
    function highlight(){
      for(const button of buttons)button.setAttribute("aria-pressed",String(Number(button.dataset.minPacks)===ratio));
    }
    function recalculate(){
      if(ratio!==null)min.value=ratio===0.5?200:round(ratio*Number(pack.value));
      form.elements.fixedMinimum.value=ratio===0.5?"1":"0";
      $("#minimumGrams").textContent=fmt(Number(min.value))+"g";
    }
    function selectRatio(value){
      ratio=value;
      highlight();
      recalculate();
    }
    for(const button of buttons)button.onclick=()=>{
      fields.dataset.dirty="true";
      selectRatio(Number(button.dataset.minPacks));
    };
    function matchMinimum(){
      const value=Number(min.value)/Number(pack.value);
      const fixed=Number(min.value)===200&&form.elements.fixedMinimum.value!=="0";
      ratio=fixed?0.5:([1,2,3].includes(value)?value:null);
      highlight();
    }
    const sizes=fields.querySelectorAll("[data-pack-size]");
    function updatePack(){
      for(const button of sizes)button.setAttribute("aria-pressed",String(button.dataset.packSize===pack.value));
      recalculate();
    }
    for(const button of sizes)button.onclick=()=>{
      pack.value=button.dataset.packSize;
      pack.dispatchEvent(new Event("input",{bubbles:true}));
    };
    pack.oninput=updatePack;
    matchMinimum();
    updatePack();
  }
  function settingFields(i){
    const unit=i?.unit||"g";
    const supplierId=supplier(i?.supplier)?.id??data.suppliers[0]?.id??"";
    const choices=unit==="g"?`<div class="stockMinimum" role="group" aria-label="최소 재고 팩 수"><span>최소 재고 (팩) <small id="minimumGrams" aria-live="polite"></small></span><span>${minimumPacks.map(n=>`<button type="button" data-min-packs="${n}">${n===0.5?"1/2":n}</button>`).join("")}</span></div>`:"";
    return `<input type="hidden" name="unit" value="${esc(unit)}">`+
      (unit==="g"?`<div class="stockPack"><label for="stockPackSize">1팩당 수량 (g)</label><div>
        ${[500,600,1000].map(n=>`<button type="button" data-pack-size="${n}">${n}</button>`).join("")}
        <input id="stockPackSize" name="pack" type="number" min="0" step="0.001" value="${i?.pack??500}" required>
      </div></div>`:input("pack","1팩당 수량 ("+unit+")",i.pack,"number","required"))+
      (choices?choices+`<input type="hidden" name="fixedMinimum" value="${i?.fixedMinimum===false?0:1}"><input type="hidden" name="min" value="${i?.min??0}">`:input("min","최소 재고 ("+unit+")",i?.min??0,"number","required"))+
      select("supplier","거래처",[["","미지정"],...data.suppliers.map(s=>[s.id,s.name])],supplierId);
  }
  function foldedSettings(i){
    return '<details id="stockSettings"><summary>설정</summary>'+settingFields(i)+'</details>';
  }
  function resetOptions(i){
    return '<details><summary>초기화 및 삭제</summary>'+btn("resetItem","미등록으로 초기화",i.id)+(i.canDelete?btn("deleteItem","품목 삭제",i.id):"")+'</details>';
  }
  function directReceipt(){
    popup("주문 없이 입고",input("find","약재 검색","","search",'placeholder="약재명 또는 별칭"')+
      '<div class="stock-line" id="receiptItems"></div>');
    const field=form.elements.find;
    fields.oninput=()=>{
      const query=storageName(field.value);
      const matches=new Set(getLayout().search(query).map(key=>storageName(key.split("|")[1])));
      const items=data.items.filter(i=>i.id.includes(query)||matches.has(i.id));
      $("#receiptItems").innerHTML=items.map(i=>btn("pickReceipt",i.name+(i.ordered?" · 입고 대기 "+amount(i.ordered,i):""),i.id)).join("")||"해당 약재가 없습니다.";
    };
    fields.oninput();
    field.focus();
  }
  function pickReceipt(i){
    if(!i.ordered)return stockChange(i,"in");
    const orders=data.orders.filter(o=>!o.closed&&o.lines.some(l=>l.id===i.id&&l.received<l.qty));
    popup(i.name+" · 입고 대기 중",'<p>기존 주문으로 받은 물량이면 해당 주문을 선택하세요.</p>'+
      orders.map(o=>{
        const line=o.lines.find(l=>l.id===i.id);
        const name=supplier(o.supplier)?.name||o.supplierName;
        return `<p>${btn("receive",o.date+" · "+name+" · "+amount(round(line.qty-line.received),i)+" 입고",o.id+"|"+i.id,"primary")}</p>`;
      }).join("")+'<small>별도 입고는 기존 주문의 대기 수량을 줄이지 않습니다.</small>'+btn("separate","기존 주문과 별도로 입고",i.id));
  }
  function stockChange(i,action,order){
    const adjusting=action==="adjust", incoming=action==="in", initial=action==="count";
    const line=order?.lines.find(l=>l.id===i.id);
    const title=adjusting?amount(i.qty,i):incoming?(order?"주문 입고":"주문 없이 입고"):"초기 등록";
    const reasons=[["count","실사 보정"],...["직접 사용","손실","폐기","반품"].map(x=>[x,x])];
    const split=i.unit==="g";
    const size=line?.pack||i.pack||0;
    const remaining=adjusting?i.physical:line?round(line.qty-line.received):0;
    const whole=split&&size?Math.floor(remaining/size):0;
    const quantityFields=split?
      `<div class="stockInitial" role="group" aria-labelledby="changeLabel"><b id="changeLabel"></b><span><input type="number" name="packs" min="0" step="1" value="${adjusting?whole:whole||""}" placeholder="0" aria-label="팩 수">팩<input type="number" name="qty" min="0" step="0.001" value="${adjusting||line?round(remaining-whole*size):""}" placeholder="0" aria-label="추가 g">g</span></div>`:
      input("qty",'<span id="changeLabel"></span>',adjusting||line?remaining:"","number");
    const header=adjusting?`<div class="stock-line"><strong data-state="${label(i)}">${label(i)}</strong> ${esc(i.location)} · 실물 ${amount(i.physical,i)} ${btn("buy",i.inCart?"담기 취소":"주문 담기",i.id,i.inCart?"":"primary")}</div>
      ${split?`<small>조제 대기 ${fmt(i.pending)}g · 담은 후 ${fmt(round(i.qty-i.pending))}g</small>`:""}`:
      initial?"":`<p>실물 ${amount(i.physical,i)} · 가용 ${amount(i.qty,i)}${line?" · 미입고 "+amount(remaining,i)+(split?" · 주문 당시 1팩 "+amount(size,i):""):""}</p>`;
    popup(i.name+" · "+title+(initial&&i.location?" · "+i.location:""),header+
      quantityFields+'<small id="changeGuide"></small>'+
      (adjusting?select("reason","조정 사유",reasons,"count"):"")+
      '<p id="stockPreview" aria-live="polite"></p>'+
      (adjusting?foldedSettings(i):initial?settingFields(i):"")+
      (incoming?"":resetOptions(i)),
      v=>{
        if(adjusting)return {op:"adjust",id:i.id,unit:v.unit,pack:+v.pack,min:+v.min,fixedMinimum:v.fixedMinimum,
          supplier:v.supplier,qty:calc(v),reason:v.reason};
        if(initial&&!v.qty&&!v.packs)return {op:"settings",id:i.id,unit:v.unit,pack:+v.pack,min:+v.min,fixedMinimum:v.fixedMinimum,supplier:v.supplier};
        const qty=calc(v);
        if(v.packs>0&&!(packSize(v)>0)||!v.qty&&!(v.packs>0)&&!(split&&v.packs==="0")){
          form.querySelector("[role=alert]").textContent="수량을 입력해 주세요.";return;
        }
        if(initial)return {...v,id:i.id,op:"initial",min:+v.min,pack:+v.pack,qty};
        return {...v,id:i.id,op:action,order:order?.id,qty};
      },"저장",initial);
    if(adjusting){
      const rows=movements(i.id);
      form.insertAdjacentHTML("beforeend",'<section class="itemHistory"><h3>재고 변동 이력</h3>'+historyTable(rows,true)+'</section>');
    }
    function packSize(v){return incoming?size:Number(v.pack||0);}
    function calc(v){return round(Number(v.qty)+packSize(v)*Number(v.packs||0));}
    const qtyInput=form.elements.qty;
    let previousSize=size;
    function preview(event){
      if(adjusting&&split&&event?.target===form.elements.pack){
        const packs=form.elements.packs;
        const total=round(Number(qtyInput.value)+Number(packs.value)*previousSize);
        previousSize=Number(form.elements.pack.value);
        packs.value=previousSize?Math.floor(total/previousSize):0;
        qtyInput.value=round(total-Number(packs.value)*previousSize);
      }
      const v=Object.fromEntries(new FormData(form)),qty=calc(v);
      const delta=incoming?qty:round(qty-(i.physical??0));
      $("#changeLabel").textContent=(initial?"초기값":incoming?"입고량":"실제 잔량")+(split?"":" ("+i.unit+")");
      $("#changeGuide").textContent=initial?"초기값을 비우면 설정만 저장됩니다. 재고가 없으면 0을 입력하세요.":adjusting?
        "조정 후 남은 수량을 입력하세요.":i.qty==null?"미등록 상태로 입고하면 기존 잔량은 0으로 시작합니다.":"";
      const error=v.packs>0&&!(packSize(v)>0)?"1팩당 수량을 지정하세요.":
        adjusting&&!v.qty&&!v.packs?"실제 잔량을 입력하세요.":
        adjusting&&v.reason!=="count"&&delta>=0?"잔량이 줄어든 경우에만 선택할 수 있습니다.":
        adjusting&&v.reason==="직접 사용"&&-delta>i.qty?"가용 재고를 초과했습니다.":
        incoming&&(v.qty||v.packs)&&qty===0?"0보다 큰 수량을 입력하세요.":"";
      qtyInput.setCustomValidity(error);
      form.querySelector("[role=alert]").textContent=error;
      $("#stockPreview").textContent=error||(!v.qty&&!v.packs)?"":initial?"초기 재고 합계 "+amount(qty,i):
        "저장 후 실물 "+amount(incoming?round((i.physical??0)+qty):qty,i)+" ("+(delta>0?"+":"")+amount(delta,i)+")";
    }
    fields.oninput=e=>{fields.dataset.dirty="true";preview(e);};
    preview();
  }
  const recommended=i=>i.recommended??(!reorder(i)?0:Math.max(0,Math.ceil(round(i.min+i.pending-i.qty-i.ordered+0.001)/(i.pack||1))));
  function bulkOrder(draft){
    const items=data.items.filter(i=>recommended(i)>0);
    items.sort((a,b)=>(supplier(a.supplier)?.name||"").localeCompare(supplier(b.supplier)?.name||"","ko"));
    // 입고로 더는 부족하지 않은 자동 추천 약재는 되살리지 않는다.
    if(draft)for(const [id,prev] of draft){
      const i=prev.auto?null:item(id);
      if(i&&!items.includes(i))items.push(i);
    }
    const vendors=[["","거래처 선택"],...data.suppliers.map(s=>[s.id,s.name])];
    function selected(){
      return items.flatMap((i,k)=>form.elements["pick"+k].checked?[{
        id:i.id,supplier:form.elements["vendor"+k].value,packs:Number(form.elements["n"+k].value)
      }]:[]);
    }
    const row=(i,k)=>`<div class="bulkItem"><div class="orderLine">
        <input aria-label="${esc(i.name)} 선택" type="checkbox" name="pick${k}" checked>
        <div><b>${esc(i.name)}</b><small>${i.qty==null?"재고 미등록":"가용 "+amount(i.qty,i)} · 최소 ${amount(i.min,i)} · 대기 ${amount(i.pending,i)} · 입고 예정 ${amount(i.ordered,i)}</small><small id="bulkQty${k}"></small></div>
        ${btn("minus","−",k)}<input type="number" name="n${k}" aria-label="${esc(i.name)} 수량" min="0" step="1" value="${recommended(i)||1}">${btn("plus","＋",k)}
        </div>${select("vendor"+k,esc(i.name)+" 거래처",vendors,i.supplier||"")}</div>`;
    popup("약재 주문",`
      ${incomingOrders()}
      <h3>주문하기</h3>
      <details id="orderSettings"><summary>거래처 관리 · 알림 설정</summary><div class="stock-line"><b>거래처 ${data.suppliers.length}곳</b>${btn("supplier","＋ 거래처 등록")}${btn("threshold","알림 기준 "+(data.orderThreshold??10)+"종")}</div>
        ${table(["거래처","연락처","주문 방식","관리"],data.suppliers.map(s=>[esc(s.name),esc(s.phone),s.channel,btn("supplier","수정",s.id)+btn("deleteSupplier","삭제",s.id)]))}</details>
      ${items.some(i=>i.inCart)?`<div class="stock-line"><b>직접 담은 약재</b>${items.filter(i=>i.inCart).map(i=>btn("buy",i.name+" 담기 취소",i.id)).join("")}<small>취소해도 부족한 약재는 자동 추천됩니다.</small></div>`:""}
      ${!data.suppliers.length?'<p class="warn">주문을 기록하려면 거래처 관리에서 거래처를 먼저 등록하세요.</p>':""}
      <label>약재 추가 <input type="search" id="bulkSearch" placeholder="약재명 검색 · 미등록 포함" autocomplete="off"></label>
      <div id="bulkResults" class="stock-line" style="max-height:150px;overflow:auto"></div>
      <small>재고 미등록 약재도 추가할 수 있습니다. 수량과 거래처를 확인하세요.</small>
      <div class="stock-line"><label class="bulkAll"><input type="checkbox" id="bulkAll">전체 선택</label>
        <select id="commonVendor" aria-label="선택한 약재의 거래처 일괄 지정"><option value="">거래처 일괄 지정</option>${data.suppliers.map(s=>`<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("")}</select></div>
      <div id="bulkRows">${items.map(row).join("")}</div>
      <h3>거래처별 주문서</h3><small>아래 주문서를 복사해 직접 보내세요. 발주 기록을 저장해도 자동 발송되지 않습니다.</small>
      <div id="bulkMessages"></div>`,()=>{
        const lines=selected();
        const error=form.querySelector("[role=alert]");
        if(!lines.length){error.textContent="주문할 약재를 선택하세요.";return;}
        if(lines.some(l=>!l.supplier||!Number.isInteger(l.packs)||l.packs<1)){
          error.textContent="선택한 품목의 거래처와 주문 수량을 확인하세요.";return;
        }
        if(confirm(lines.length+"종을 "+new Set(lines.map(l=>l.supplier)).size+"곳에 직접 주문하셨나요? 입고 대기로 기록합니다."))return {op:"bulkOrder",lines};
      },"일괄 주문 완료 기록");
    fields.onclick=e=>{
      const target=e.target.closest("button");
      if(!target||(!target.closest("#orderSettings,#incoming")&&target.dataset.act!=="buy"))return;
      orderDraft=new Map(items.map((i,k)=>[i.id,{
        auto:recommended(i)>0,suggested:recommended(i)||1,checked:form.elements["pick"+k].checked,qty:form.elements["n"+k].value,vendor:form.elements["vendor"+k].value
      }]));
      orderDraft.incoming=!!target.closest("#incoming");
      if(target.dataset.act==="buy")orderDraft.delete(target.dataset.id);
    };
    const search=$("#bulkSearch"),results=$("#bulkResults");
    function findItems(){
      const q=search.value.trim().replace(/\s+/g,"").toLowerCase();
      if(!q){results.textContent="";return;}
      const matches=data.items.filter(i=>(i.name+" "+i.id).replace(/\s+/g,"").toLowerCase().includes(q));
      results.innerHTML=matches.map(i=>items.includes(i)?`<span>${esc(i.name)} · 목록에 있음</span>`:
        btn("bulkAdd",i.name+(i.qty==null?" · 미등록":"")+(i.ordered?" · 입고 대기 "+amount(i.ordered,i):"")+" ＋",i.id)).join("")||"검색 결과가 없습니다.";
    }
    search.onkeydown=e=>{if(e.key==="Enter")e.preventDefault();};
    results.onclick=e=>{
      const target=e.target.closest('[data-act="bulkAdd"]');
      if(!target)return;
      const i=item(target.dataset.id);
      if(!i||items.includes(i))return;
      const k=items.length;
      items.push(i);
      $("#bulkRows").insertAdjacentHTML("beforeend",row(i,k));
      search.value="";findItems();
      form.querySelector("[role=alert]").textContent="";
      fields.oninput();
      search.focus();
    };
    if(draft){
      items.forEach((i,k)=>{
        const prev=draft.get(i.id);
        if(!prev)return;
        form.elements["pick"+k].checked=prev.checked;
        if(Number(prev.qty)!==prev.suggested)form.elements["n"+k].value=prev.qty;
        form.elements["vendor"+k].value=supplier(prev.vendor)?prev.vendor:"";
      });
      $("#orderSettings").open=!draft.incoming;
    }else search.focus();
    fields.oninput=e=>{
      const el=e?.target;
      if(el===search){findItems();return;}
      const all=$("#bulkAll"),picks=[...fields.querySelectorAll('[name^="pick"]')];
      if(el===all)for(const pick of picks){
        const n=form.elements["n"+pick.name.slice(4)];
        pick.checked=all.checked;
        if(pick.checked&&!+n.value)n.value=n.defaultValue;
      }
      if(el?.name?.startsWith("n"))form.elements["pick"+el.name.slice(1)].checked=+el.value>0;
      if(el?.name?.startsWith("pick")&&el.checked){
        const k=el.name.slice(4),n=form.elements["n"+k];if(!+n.value)n.value=recommended(items[k])||1;
      }
      // 거래처를 고르면 선택한 약재에 바로 적용하고, 나중에 선택한 약재는 비어 있을 때만 채운다.
      const common=$("#commonVendor");
      if(common.value)for(const pick of picks){
        const vendor=form.elements["vendor"+pick.name.slice(4)];
        if(pick.checked&&(el===common||!vendor.value))vendor.value=common.value;
      }
      const count=picks.filter(pick=>pick.checked).length;
      all.checked=count>0&&count===picks.length;
      all.indeterminate=count>0&&count<picks.length;
      all.disabled=!picks.length;
      const groups=new Map(),lines=selected();
      items.forEach((i,k)=>{
        const n=+form.elements["n"+k].value;
        $("#bulkQty"+k).textContent=form.elements["pick"+k].checked?(i.pack?n+"팩 · 총 "+amount(round(n*i.pack),i):amount(n,i)):"선택 제외";
      });
      for(const l of lines){
        if(!l.supplier)continue;
        if(!groups.has(l.supplier))groups.set(l.supplier,[]);
        const i=item(l.id);
        groups.get(l.supplier).push(i.name+" "+(i.pack?amount(i.pack,i)+" × "+l.packs+"팩":amount(l.packs,i)));
      }
      $("#bulkMessages").innerHTML=Array.from(groups,([id,rows])=>{
        const s=supplier(id),phone=s.phone.replace(/[^+0-9]/g,"");
        const msg=["안녕하세요. 경희홍익한의원입니다.","아래 품목 주문 부탁드립니다.",...rows,"배송 일정 확인 부탁드립니다."].join("\n");
        return `<section class="bulkMessage"><b>${esc(s.name)} · ${rows.length}종</b>
          <textarea readonly rows="5" aria-label="${esc(s.name)} 주문서">${esc(msg)}</textarea>
          ${btn("bulkCopy","주문서 복사")}${phone?`<a href="sms:${phone}?body=${encodeURIComponent(msg)}">문자 작성</a>`:""}</section>`;
      }).join("");
    };
    fields.oninput();
  }
  root.addEventListener("click",async e=>{
    const target=e.target.closest("[data-act]");
    if(!target)return;
    e.preventDefault();
    const {act,id}=target.dataset;
    if(act==="close")return closeEditor();
    if(!data||pending)return;
    const i=item(id);
    const submitChange=body=>load({action:"inventory",rev:data.rev,layoutRev:data.layoutRev,...body});
    if(act==="threshold"){
      popup("주문 알림 기준",`<p>추가 주문이 필요한 약재가 설정한 종류 수 이상이면 약재 주문 버튼이 주황색으로 바뀝니다. 모든 기기에 적용됩니다.</p>
        <label>약재 종류 수<input type="number" name="threshold" min="1" max="999" required value="${data.orderThreshold??10}"></label>`,
        v=>({op:"orderThreshold",threshold:Number(v.threshold)}));
    }else if(act==="bulk")bulkOrder();
    else if(act==="bulkCopy"){
      const box=target.closest(".bulkMessage").querySelector("textarea");
      try{await navigator.clipboard.writeText(box.value);target.textContent="복사 완료";}
      catch{box.select();form.querySelector("[role=alert]").textContent="선택된 주문서를 복사하세요.";}
    }else if(act==="resetAll"){
      popup("전체 재고 초기화",`<p>약장 배치와 처방은 유지됩니다. 모든 재고·설정·별도 품목·거래처·주문·변동 이력을 자동 백업한 후 비웁니다.</p>
        <p>주문·재고 기록에서 다음 재고 변경 전까지 직전 상태로 복원할 수 있습니다.</p>`+
        input("confirmation","전체 초기화 입력","","text","required"),v=>{
          if(v.confirmation!=="전체 초기화"){form.querySelector("[role=alert]").textContent="전체 초기화라고 입력하세요.";return;}
          if(confirm("모든 약재 재고 데이터를 백업하고 초기화할까요?"))return {op:act,...v};
        },"전체 초기화");
    }else if(act==="restoreAll"){
      if(confirm("초기화 직전의 재고와 이력을 복원할까요?"))submitChange({op:act});
    }else if(act==="resetItem"||act==="deleteItem"){
      const msg=act==="resetItem"?"미등록으로 초기화할까요?":"별도 품목을 삭제할까요?";
      if(confirm(i.name+" · "+msg+"\n이 약재의 잔량, 설정, 변동 이력과 주문 기록이 삭제되며 되돌릴 수 없습니다.\n약장 배치와 환자 처방은 유지됩니다."))submitChange({op:act,id,clearHistory:true});
    }else if(act==="deleteSupplier"){
      if(confirm(supplier(id).name+" 거래처를 삭제할까요? 연결 품목은 미지정으로 바뀌고 기존 주문은 유지됩니다."))submitChange({op:act,supplier:id});else orderDraft=null;
    }else if(act==="undo"){
      const m=data.movements.find(m=>m.key===Number(id));
      if(confirm(m.id+" · "+m.type+" "+fmt(Math.abs(m.qty))+(m.unit||item(m.id).unit)+" 입력을 취소하고 직전 수량으로 복원할까요? 설정은 유지됩니다."))submitChange({op:act,key:m.key});
    }else if(act==="plus"||act==="minus"){
      const qty=form.elements["n"+id];
      qty.value=Math.max(0,Math.floor(+qty.value)+(act==="plus"?1:-1));
      qty.dispatchEvent(new Event("input",{bubbles:true}));
    }
    else if(act==="editMode"){editing=!editing;render();}
    else if(act==="edit")editLocation(id);
    else if(act==="buy"){
      if(dialog.open&&fields.dataset.dirty==="true"){form.querySelector("[role=alert]").textContent="변경한 내용을 먼저 저장하세요.";return;}
      if(!i.inCart&&i.ordered&&!recommended(i)&&!confirm("입고 대기 중인 수량이 있습니다. 추가로 담을까요?"))return;
      submitChange({op:"cart",id,add:!i.inCart});
    }
    else if(act==="view"){tab=id==="records"?"기록":"재고";if(tab==="재고")mapView=id==="map";render();}
    else if(act==="details")details(i);
    else if(act==="supplier"){
      const s=supplier(id);
      popup("거래처 "+(s?"수정":"등록"),input("name","거래처명",s?.name,"text","required")+input("phone","전화번호",s?.phone,"tel")+
        select("channel","주문 방식",["카톡","문자","전화"].map(x=>[x,x]),s?.channel),v=>({...v,op:"supplier",supplier:id}));
    }else if(act==="cancel"){
      if(confirm("이미 입고한 재고는 유지하고 남은 주문을 취소할까요?"))load({action:"inventory",op:"cancelOrder",order:id,rev:data.rev,layoutRev:data.layoutRev});else orderDraft=null;
    }else if(act==="direct")directReceipt();
    else if(act==="pickReceipt")pickReceipt(i);
    else if(act==="separate")stockChange(i,"in");
    else if(act==="receive"){
      const [oid,key]=id.split("|");
      stockChange(item(key),"in",data.orders.find(o=>o.id===oid));
    }else if(act==="adjust"||act==="count")stockChange(i,act);
  });
  $("#stockControls input").oninput=render;
  form.addEventListener("invalid",e=>{
    const section=e.target.closest("#stockSettings");
    if(section)section.open=true;
  },true);
  dialog.oncancel=e=>{if(pending||orderDraft)e.preventDefault();if(!pending&&orderDraft)closeEditor();};
  return {load,show(view){
    if(!panel.hidden)closeEditor();
    editing=false;
    tab="재고";
    $("#stockControls input").value="";
    render();load();
  },sync(version,changed){
    if(!root.hidden&&!pending&&!dialog.open&&panel.hidden&&(!data||data.rev!==version?.rev||data.layoutRev!==version?.layoutRev||changed))load();
  }};
}
