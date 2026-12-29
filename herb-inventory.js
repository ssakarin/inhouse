"use strict";
function createStockUI({root,refresh,notice,getLayout,editLocation,getPrescription}){
  let data,tab="재고",filter="전체",pending=false;
  const esc=s=>String(s??"").replace(/[&<>"']/g,c=>"&#"+c.charCodeAt(0)+";");
  const fmt=n=>n==null?"미등록":n.toLocaleString("ko-KR",{maximumFractionDigits:3});
  const day=n=>new Date(Date.now()+32400000+n*86400000).toISOString().slice(0,10);
  const round=n=>Math.round(n*1000)/1000;
  const btn=(action,label,id="",cls="")=>`<button type="button" data-act="${action}" data-id="${esc(id)}" class="${cls}">${esc(label)}</button>`;
  root.innerHTML=`<div class="stock-line" id="stockNav"></div>
    <div class="stock-line" id="stockControls"><input type="search" placeholder="약재 · 별칭 · 위치 검색" aria-label="재고 검색">
    <select aria-label="보관 구역"><option value="">모든 위치</option>${["A-","B-","C-","D-","제작대","냉장","냉동","미정"].map(k=>`<option value="${k}">${k.endsWith("-")?k[0]+" 약장":k}</option>`).join("")}</select>
    ${btn("new","＋ 품목 등록")}</div>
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
  }
  const supplier=id=>data.suppliers.find(x=>x.id===id);
  const item=id=>data.items.find(x=>x.id===id);
  const movements=id=>data.movements.filter(m=>m.id===id);
  const amount=(n,i)=>n==null?"미등록":fmt(n)+i.unit;
  const label=i=>i.qty==null?"미등록":i.qty===0?"소진":i.qty<i.pending?"조제 부족":round(i.qty-i.pending)<=i.min?"재주문":"정상";
  const reorder=i=>["소진","조제 부족","재주문"].includes(label(i));
  let mapView=true,editing=false;
  function stockMap(rows,area){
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
      if(area&&!code.includes(area))return "";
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
    const guide=editing?"위치를 변경할 칸을 선택하세요. L은 왼쪽, R은 오른쪽입니다.":rx?"선택한 처방 · 노란 테두리 담을 약재 / 초록 테두리 확인 완료"+(missing.length?" · 위치 미정 "+esc(missing.join(", ")):""):"";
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
    $("#stockNav").innerHTML=(tab==="재고"?btn("editMode",editing?"편집 종료":"위치 편집","",editing?"primary":""):"")+btn("reload","새로고침");
    $("#stockControls").hidden=editing||tab==="발주";
    $('[data-act=new]').hidden=tab!=="재고";
    if(editing){list.innerHTML=stockMap(data.items,"");return;}
    const query=$("#stockControls input").value.trim().replace(/\s+/g,""),area=$("#stockControls select").value;
    const found=new Set(getLayout().search(query).map(k=>k.split("|")[1]));
    const rows=data.items.filter(i=>(!area||i.location.includes(area))&&(!query||found.has(i.name)||i.id.includes(query)||i.location.replace(/\s+/g,"").includes(query)));
    if(tab==="재고"){
      const tests={"전체":()=>true,"주문 필요":reorder,"정상":i=>label(i)==="정상","미등록":i=>i.qty==null};
      const controls=`<div class="stock-line">${btn("view","약장 배치","map",mapView?"primary":"")}${btn("view","목록","list",mapView?"":"primary")}${Object.entries(tests).map(([key,test])=>btn("filter",key+" "+rows.filter(test).length,key,filter===key?"primary":"")).join("")}</div>
        <small>가용량은 기한 경과분 제외 · 조제 예정량을 뺀 뒤 최소 재고 이하면 주문 필요 · 여러 칸에 있는 약재는 합산 잔량 표시</small>`;
      if(mapView){
        const matches=rows.filter(tests[filter]);
        const locations=query?matches.map(i=>btn("details",i.name+" · "+i.location,i.id,"stock-link")).join(" "):"";
        list.innerHTML=controls+locations+stockMap(matches,area);return;
      }
      list.innerHTML=controls+
        table(["약재 / 위치","가용 재고","조제 대기","조제 후","상태","관리"],rows.filter(tests[filter]).map(i=>{
          const pack=i.pack&&i.qty!=null&&i.unit==="g"?`<small>${Math.floor(i.qty/i.pack)}팩 + ${fmt(round(i.qty-Math.floor(i.qty/i.pack)*i.pack))}g</small>`:"";
          const after=i.qty==null||i.unit!=="g"?null:round(i.qty-i.pending);
          return [btn("details",i.name,i.id,"stock-link")+`<small>${esc(i.location)}</small>`,amount(i.qty,i)+pack,i.pending?fmt(i.pending)+"g":"—",
            after==null?"—":amount(after,i),`<strong data-state="${label(i)}">${label(i)}</strong>${i.ordered?`<small>주문 중 ${amount(i.ordered,i)}</small>`:""}${i.due?'<small class="warn">기한 확인</small>':""}`,
            btn("details","관리",i.id)];
        }));
    }else if(tab==="발주"){
      const needed=data.items.filter(i=>recommended(i)>0);
      const open=data.orders.filter(o=>!o.closed);
      const unassigned=needed.filter(i=>!i.supplier);
      list.innerHTML=`<div class="stock-line"><h3>추가 주문 추천 ${needed.length}종 · 입고 대기 ${open.length}건</h3>${btn("direct","주문 없이 입고")}</div>
        <small>입고 대기량을 제외한 추천 수량입니다. 직접 주문한 뒤 완료를 기록하세요.</small>
        <details><summary>거래처 관리 (${data.suppliers.length})</summary>${btn("supplier","＋ 거래처 등록")}
        ${table(["거래처","연락처","주문 방식","관리"],data.suppliers.map(s=>[esc(s.name),esc(s.phone),s.channel,btn("supplier","수정",s.id)+btn("deleteSupplier","삭제",s.id)]))}</details>`+
        (unassigned.length?`<p>거래처 지정 필요 ${unassigned.map(i=>btn("settings",i.name,i.id)).join(" ")}</p>`:"")+
        data.suppliers.map(s=>{
          const items=needed.filter(i=>i.supplier===s.id);
          return `<div class="stockBlock"><div class="stock-line"><b>${esc(s.name)}</b> · ${s.channel} ${btn("order","주문서 작성",s.id,items.length?"primary":"")}</div>${items.map(i=>btn("details",i.name+" · 가용 "+amount(i.qty,i)+" · 최소 "+amount(i.min,i)+" → "+recommended(i)+(i.pack?"팩":i.unit),i.id)).join(" ")}</div>`;
        }).join("")+"<h3>입고 대기 및 주문 내역</h3>"+
      table(["주문일","거래처","주문 및 입고 수량","상태"],[...open,...data.orders.filter(o=>o.closed)].map(o=>[o.date,esc(supplier(o.supplier)?.name||o.supplierName),o.lines.map(l=>{
        const i=item(l.id)||l;
        const left=round(l.qty-l.received);
        const pack=l.pack>1?amount(l.pack,i)+" × "+l.packs+"팩 · ":"";
        const pending=!o.closed&&left>0;
        return `<div class="orderReceipt"><b>${esc(l.name||i.name||l.id)}</b> · ${pack}총 ${amount(l.qty,i)}
          <small>입고 ${amount(l.received,i)}${left>0?" · "+(pending?"미입고 ":"취소 ")+amount(left,i):""}
          ${pending?btn("receive","입고",o.id+"|"+l.id):""}</small></div>`;
      }).join(""),o.closed||((o.lines.some(l=>l.received)?"부분 입고":"주문 중")+btn("cancel","잔여 취소",o.id))]));
    }else if(tab==="재고 기록"){
      const ids=new Set(rows.map(i=>i.id));
      list.innerHTML="<h3>변동 이력</h3>"+historyTable(data.movements.filter(m=>ids.has(m.id)||(!area&&!item(m.id)&&(!query||m.id.includes(query)))));
      list.insertAdjacentHTML("beforeend",'<details><summary>재고 데이터 관리</summary>'+btn("resetAll","전체 재고 초기화")+'</details>');
      if(data.canRestore)list.insertAdjacentHTML("afterbegin",btn("restoreAll","초기화 직전 재고 복원","","primary"));
    }
  }
  function table(headers,rows){
    return `<div class="stock-scroll"><table><thead><tr>${headers.map(h=>"<th>"+h+"</th>").join("")}</tr></thead><tbody>${rows.map(row=>"<tr>"+row.map(x=>"<td>"+x+"</td>").join("")+"</tr>").join("")}</tbody></table>${rows.length?"":"<p>해당 항목이 없습니다.</p>"}</div>`;
  }
  const signedAmount=(qty,i)=>(qty>0?"+":"")+amount(qty,i);
  function historyTable(rows,compact=false){
    const headers=compact?["일시"]:["일시","약재"];
    return table([...headers,"사유","증감","변동 후 잔량"],rows.map(m=>{
      const i={name:m.name||item(m.id)?.name||m.id,unit:m.unit||item(m.id)?.unit||"g"};
      const type=esc(m.type.replace(/^실사(?= 취소|$)/,"실사 보정"))+(m.cancelled?" · 취소됨":"")+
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
      if(body){closeEditor();notice("저장했습니다.");refresh();}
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
    const name=form.elements.namedItem("name");
    let ratio=null,manual=false;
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
      manual=true;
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
    if(name)name.oninput=()=>{
      if(manual)return;
      const key=name.value.normalize("NFC").replace(/\s+/g,"").replace(/（/g,"(").replace(/）/g,")");
      const rules=data.minimums||{};
      selectRatio(Object.hasOwn(rules,key)?rules[key]:0);
    };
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
  function locationFields(){
    const areas=[["","미정 · 기타 품목"],...Object.keys(cabinetRows).map(k=>[k,k+" 약장"]),
      ["냉장","냉장고"],["냉동","냉동"],["제작대","제작대"]];
    return select("storageArea","보관 위치",areas,"")+'<div id="storageChoices"></div>';
  }
  function bindLocation(){
    const area=form.elements.storageArea,box=$("#storageChoices");
    const layout=getLayout().byCode;
    const codes=[...layout.keys()];
    const options=(values,suffix)=>[...new Set(values)].map(n=>[n,n+suffix]);
    function update(){
      const key=area.value;
      if(!key){box.replaceChildren();return;}
      const cabinet=Object.hasOwn(cabinetRows,key);
      const slots=codes.filter(code=>code.startsWith(cabinet?key+"-":key));
      const row= form.elements.storageRow?.value;
      const col= form.elements.storageCol?.value;
      let choices=slots;
      if(cabinet){
        const rows=options(slots.map(code=>code.split("-")[1]),"행");
        const r=row||rows[0][0];
        const onRow=slots.filter(code=>code.startsWith(key+"-"+r+"-"));
        const cols=options(onRow.map(code=>code.split("-")[2].replace(/[LR]$/,"")),"열");
        const c=cols.some(([n])=>n===col)?col:cols[0][0];
        if(!row)box.innerHTML=select("storageRow","행",rows,r)+'<div id="storageColumns"></div>';
        if(!col)$("#storageColumns").innerHTML=select("storageCol","열",cols,c)+'<div id="storageSides"></div>';
        choices=onRow.filter(code=>code.replace(/[LR]$/,"")===key+"-"+r+"-"+c);
      }
      const target=cabinet?$("#storageSides"):box;
      const labels=choices.map(code=>[code,cabinet?(code.endsWith("L")?"왼쪽":"오른쪽"):code]);
      target.innerHTML=(choices.length===1?`<input type="hidden" name="locationCode" value="${esc(choices[0])}">`:
        select("locationCode",cabinet?"좌우":"세부 위치",labels,choices[0]))+'<small id="storagePreview"></small>';
      preview();
    }
    function preview(){
      const code=form.elements.locationCode.value;
      $("#storagePreview").textContent=code+" · "+(layout.get(code).join(", ")||"빈 칸");
    }
    area.onchange=()=>{box.replaceChildren();update();};
    box.onchange=e=>{
      if(e.target.name==="locationCode")return preview();
      if(e.target.name==="storageRow")$("#storageColumns").replaceChildren();
      update();
    };
  }
  function settings(i){
    if(i)return details(i);
    popup("품목 등록",input("name","약재명","","text","required maxlength=40")+locationFields()+foldedSettings(),
      v=>({op:"new",name:v.name,locationCode:v.locationCode||"",unit:v.unit,supplier:v.supplier,
        fixedMinimum:v.fixedMinimum,min:+v.min,pack:+v.pack}));
    bindLocation();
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
    const header=adjusting?`<div class="stock-line"><strong data-state="${label(i)}">${label(i)}</strong> ${esc(i.location)} · 실물 ${amount(i.physical,i)} ${btn("buy","주문",i.id,"primary")}</div>
      ${split?`<small>조제 대기 ${fmt(i.pending)}g · 조제 후 ${fmt(round(i.qty-i.pending))}g</small>`:""}`:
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
  const recommended=i=>!reorder(i)?0:Math.max(0,Math.ceil(round(i.min+i.pending-i.qty-i.ordered+0.001)/(i.pack||1)));
  function order(s,only){
    const items=only?[only]:data.items.filter(i=>i.supplier===s.id);
    const phone=s.phone.replace(/[^+0-9]/g,"");
    items.sort((a,b)=>recommended(b)-recommended(a));
    if(!items.length){notice("약장 → 약재 선택 → 설정에서 품목과 거래처를 먼저 연결하세요.");return;}
    popup(s.name+" · "+s.channel,`<small>추천량은 예정 사용량과 주문 중 수량을 반영해 최소 재고를 넘기는 수량입니다. 전송은 직접 해주세요.</small>`+
      items.map((i,k)=>{
        const n=only?Math.max(1,recommended(i)):recommended(i);
        return `<div class="orderLine"><input aria-label="${esc(i.name)} 선택" type="checkbox" name="pick${k}" ${n?"checked":""}>
          <div>${esc(i.name)}<small>가용 ${amount(i.qty,i)} · 최소 ${amount(i.min,i)}${i.pending?" · 조제 대기 "+fmt(i.pending)+"g":""}${i.ordered?" · 주문 중 "+amount(i.ordered,i):""}</small><small id="orderTotal${k}"></small></div>
          ${btn("minus","−",k)}<input type="number" aria-label="${esc(i.name)} 주문 수량 (${i.pack?"팩":i.unit})" name="n${k}" min="0" step="1" value="${n}">${btn("plus","＋",k)}</div>`;
      }).join("")+
      `<textarea readonly aria-label="주문서" rows="6"></textarea><div class="stock-line">${btn("copy","카톡용 주문서 복사")}${phone?`<a id="sms">문자 작성</a><a href="tel:${phone}">전화 ${esc(s.phone)}</a>`:""}</div>`,
      ()=>{
        const lines=selected();
        if(!lines.length){form.querySelector("[role=alert]").textContent="수량을 입력하세요.";return;}
        if(confirm("거래처에 직접 주문을 마치셨나요? 이 버튼은 발주 기록만 저장합니다."))return {op:"order",supplier:s.id,lines};
      },"주문 완료 기록");
    function selected(){return items.map((i,k)=>({id:i.id,packs:form.elements["pick"+k].checked?+form.elements["n"+k].value:0})).filter(l=>l.packs>0);}
    fields.oninput=e=>{
      const el=e?.target;
      if(el?.type==="number")form.elements["pick"+el.name.slice(1)].checked=+el.value>0;
      if(el?.type==="checkbox"&&el.checked){
        const qty=form.elements["n"+el.name.slice(4)];
        if(!+qty.value)qty.value=1;
      }
      items.forEach((i,k)=>{
        const n=form.elements["pick"+k].checked?Number(form.elements["n"+k].value):0;
        $("#orderTotal"+k).textContent=i.pack?n+"팩 · 총 "+amount(round(n*i.pack),i):"총 "+amount(n,i);
      });
      const message=["안녕하세요. 경희홍익한의원입니다.","아래 품목 주문 부탁드립니다.",...selected().map(l=>{
        const i=item(l.id);return i.name+" "+(i.pack?amount(i.pack,i)+" × "+l.packs+"팩":l.packs+i.unit);
      }),"배송 일정 확인 부탁드립니다."].join("\n");
      $("textarea").value=message;
      if(phone)$("#sms").href="sms:"+phone+"?body="+encodeURIComponent(message);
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
    if(act==="resetAll"){
      popup("전체 재고 초기화",`<p>약장 배치와 처방은 유지됩니다. 모든 재고·설정·별도 품목·거래처·주문·변동 이력을 자동 백업한 후 비웁니다.</p>
        <p>재고 기록에서 다음 재고 변경 전까지 직전 상태로 복원할 수 있습니다.</p>`+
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
      if(confirm(supplier(id).name+" 거래처를 삭제할까요? 연결 품목은 미지정으로 바뀌고 기존 주문은 유지됩니다."))submitChange({op:act,supplier:id});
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
      if(!i.supplier){$("#stockSettings").open=true;form.querySelector("[role=alert]").textContent="아래 설정에서 거래처를 지정하고 저장한 뒤 주문하세요.";return;}
      if(fields.dataset.dirty==="true"){form.querySelector("[role=alert]").textContent="변경한 내용을 먼저 저장한 뒤 주문하세요.";return;}
      order(supplier(i.supplier),i);
    }
    else if(act==="view"){mapView=id==="map";render();}
    else if(act==="filter"){filter=id;render();}
    else if(act==="reload")load();
    else if(act==="details")details(i);
    else if(act==="supplier"){
      const s=supplier(id);
      popup("거래처 "+(s?"수정":"등록"),input("name","거래처명",s?.name,"text","required")+input("phone","전화번호",s?.phone,"tel")+
        select("channel","주문 방식",["카톡","문자","전화"].map(x=>[x,x]),s?.channel),v=>({...v,op:"supplier",supplier:id}));
    }else if(act==="order")order(supplier(id));
    else if(act==="copy"){
      try{await navigator.clipboard.writeText($("textarea").value);target.textContent="복사 완료";}
      catch{$("textarea").select();form.querySelector("[role=alert]").textContent="선택된 주문서를 직접 복사하세요.";}
    }else if(act==="cancel"){
      if(confirm("이미 입고한 재고는 유지하고 남은 주문을 취소할까요?"))load({action:"inventory",op:"cancelOrder",order:id,rev:data.rev,layoutRev:data.layoutRev});
    }else if(act==="direct")directReceipt();
    else if(act==="pickReceipt")pickReceipt(i);
    else if(act==="separate")stockChange(i,"in");
    else if(act==="receive"){
      const [oid,key]=id.split("|");
      stockChange(item(key),"in",data.orders.find(o=>o.id===oid));
    }else if(act==="settings"||act==="new")settings(i);
    else if(act==="adjust"||act==="count")stockChange(i,act);
  });
  $("#stockControls input").oninput=render;
  $("#stockControls select").onchange=render;
  form.addEventListener("invalid",e=>{
    const section=e.target.closest("#stockSettings");
    if(section)section.open=true;
  },true);
  dialog.oncancel=e=>{if(pending)e.preventDefault();};
  return {load,show(view){
    if(!panel.hidden)closeEditor();
    editing=false;
    tab=({stock:"재고",orders:"발주",records:"재고 기록"})[view];
    filter="전체";
    $("#stockControls input").value="";
    $("#stockControls select").value="";
    render();load();
  },sync(version,changed){
    if(!root.hidden&&!pending&&!dialog.open&&panel.hidden&&(!data||data.rev!==version?.rev||data.layoutRev!==version?.layoutRev||changed))load();
  }};
}
