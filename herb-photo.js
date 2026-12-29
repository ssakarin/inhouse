"use strict";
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

function openPhotoTransfer(base,p,reserved,receive,pick){
  const box=document.createElement("dialog");
  box.className="photoTransfer";
  box.setAttribute("aria-label","사진 등록");
  box.innerHTML=`<div class="row"><strong>사진 등록</strong><button type="button" aria-label="닫기">닫기</button></div>
    <p></p><div class="code"></div><b>원내 Wi-Fi에서 QR을 스캔하세요</b>
    <small role="status">QR 준비 중…</small><div class="received"></div>
    <button type="button" class="primary">PC에서 사진 선택</button>`;
  box.querySelector("p").textContent=[p.name,visitDate(p)].filter(Boolean).join(" · ");
  document.body.append(box);
  box.showModal();
  const status=box.querySelector("small"), code=box.querySelector(".code");
  let session,seen=0,timer,closing=false;
  const expiry=setTimeout(()=>close(),300000);
  function update(result){
    receive(result.photos);
    for(const src of Object.values(result.photos)){
      if(src)box.querySelector(".received").append(Object.assign(new Image(),{src,alt:"수신 사진"}));
    }
    seen=result.count;
    status.textContent=(seen?seen+"장 저장 완료":"사진 수신 대기 중")+" · QR 유효시간 5분";
  }
  const query=close=>api("photoStatus",{...session,seen,close},AbortSignal.timeout?.(close?4000:10000));
  async function close(usePC=false){
    if(closing)return;
    closing=true;
    clearTimeout(timer);
    clearTimeout(expiry);
    code.replaceChildren();
    status.textContent="등록 내역 확인 중…";
    if(session){
      try{update(await query(true))}
      catch{alert("QR 종료를 확인하지 못했습니다. 연결 복구 후 저장된 사진을 확인하세요.")}
    }
    box.close();
    box.remove();
    window.removeEventListener("pagehide",leave);
    if(usePC)pick();
  }
  function leave(){
    if(session)fetch(detailOnly?"/api/herb/photoStatus":"/api/care/photoStatus",{
      method:"POST",keepalive:true,headers:{"Content-Type":"application/json","X-Care":"1"},
      body:JSON.stringify({...session,close:true,seen:20})
    }).catch(()=>{});
  }
  window.addEventListener("pagehide",leave);
  box.oncancel=e=>{e.preventDefault();close()};
  box.querySelector("button").onclick=()=>close();
  box.querySelector(".primary").onclick=()=>close(true);
  async function poll(){
    try{
      const result=await query(false);
      if(closing)return;
      update(result);
      if(result.done){session=null;close();return}
    }catch{status.textContent="연결 확인 중…"}
    if(!closing)timer=setTimeout(poll,1200);
  }
  api("photoStart",{...base,reserved},AbortSignal.timeout?.(10000)).then(({token,control,lan})=>{
    session={token,control};
    if(closing){query(true).catch(()=>{});return}
    const url=new URL("/herb-photo.html",location.origin);
    if(["localhost","127.0.0.1","[::1]","0.0.0.0"].includes(url.hostname)){
      if(!lan)throw Error();
      url.hostname=lan;
    }
    url.hash=token;
    const qr=qrcode(0,"M");
    qr.addData(url.href);
    qr.make();
    code.innerHTML=qr.createSvgTag(5,20);
    poll();
  }).catch(()=>status.textContent="QR 연결 불가 · 원내 네트워크와 서버를 확인하세요.");
}

async function photoDirectory(){
  const find=id=>document.getElementById(id);
  const search=find("search"),results=find("results"),status=find("status");
  find("directory").hidden=false;
  find("patient").textContent="환자 선택";
  let request=0,timer;
  async function post(route,body){
    const response=await fetch("/api/herb/"+route,{
      method:"POST",headers:{"Content-Type":"application/json","X-Care":"1"},
      body:JSON.stringify(body),signal:AbortSignal.timeout?.(15000)
    });
    if(response.status===401){location.replace("/login?photo");throw Error("로그인이 필요합니다.")}
    const data=await response.json();
    if(!response.ok)throw Error(data.error);
    return data;
  }
  async function select(row,label){
    search.disabled=true;
    results.inert=true;
    status.textContent="처방 확인 중…";
    try{
      const {token}=await post("photoStart",{...row,reserved:[]});
      find("directory").hidden=true;
      results.replaceChildren();
      await startPhone(token,label);
    }catch(e){
      status.textContent=e.message;
      search.disabled=false;
      results.inert=false;
    }
  }
  async function list(id){
    const query=search.value.trim();
    find("heading").textContent=query?"검색 결과":"오늘 한약 환자";
    try{
      const {rows,more}=await post("photoPatients",{query});
      if(id!==request)return;
      status.textContent=more?"최근 60건 표시 · 이름이나 차트번호로 검색하세요.":rows.length?"진찰일을 확인하고 선택하세요.":query?"검색 결과가 없습니다.":"오늘 진찰 건이 없습니다. 이름으로 검색하세요.";
      for(const row of rows){
        const label=row.name+(row.chart?" #"+row.chart:"");
        const detail=(row.date||"진찰일 미등록")+(row.round?" · "+row.round+"회차":"");
        const button=document.createElement("button");
        button.textContent=label;
        button.append(Object.assign(document.createElement("small"),{textContent:detail}));
        button.onclick=()=>select(row,label+" · "+detail);
        results.append(button);
      }
    }catch(e){if(id===request)status.textContent=e.message}
  }
  search.oninput=()=>{
    results.replaceChildren();
    clearTimeout(timer);
    const id=++request;
    timer=setTimeout(()=>list(id),220);
  };
  await list(++request);
}

async function startPhone(token=location.hash.slice(1),label=""){
  history.replaceState(null,"",location.pathname);
  const find=id=>document.getElementById(id);
  const status=find("status"), controls=find("controls"), retry=find("retry");
  controls.hidden=false;
  async function send(action,body={}){
    const response=await fetch("/api/herb/photoUpload",{
      method:"POST",headers:{"Content-Type":"application/json","X-Care":"1"},
      body:JSON.stringify({token,action,...body}),signal:AbortSignal.timeout?.(30000)
    });
    const result=await response.json();
    if(!response.ok)throw Error(result.error);
    return result;
  }
  const queue=[];
  async function upload(){
    controls.disabled=true;
    retry.hidden=true;
    try{
      while(queue.length){
        const item=queue[0];
        status.textContent="저장 중 · "+queue.length+"장 남음";
        if(!item.photo){
          try{item.photo=await shrinkPhoto(item.file)}
          catch{
            queue.shift();
            alert("읽을 수 없는 사진을 제외했습니다. 다른 사진을 선택해 주세요.");
            status.textContent="사진을 다시 선택해 주세요.";
            continue;
          }
        }
        const {count}=await send("add",{id:item.id,photo:item.photo});
        find("preview").append(Object.assign(new Image(),{src:item.photo,alt:"저장된 사진"}));
        queue.shift();
        status.textContent=count+"장 저장 완료";
      }
    }catch(e){
      status.textContent="저장 실패 · "+(e.message||"사진을 확인하세요.");
      retry.hidden=false;
    }finally{controls.disabled=false}
  }
  retry.onclick=upload;
  for(const input of controls.querySelectorAll("input")){
    input.onchange=()=>{
      for(const file of input.files){
        const id=Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,"0")).join("");
        queue.push({file,id});
      }
      input.value="";
      upload();
    };
  }
  find("finish").onclick=async()=>{
    if(queue.length && !confirm("저장하지 못한 사진이 있습니다. 촬영을 종료할까요?"))return;
    controls.disabled=true;
    try{
      const {count}=await send("finish");
      if(label){location.reload();return}
      controls.hidden=true;
      find("preview").replaceChildren();
      status.textContent=count+"장 저장 완료 · 창을 닫으셔도 됩니다.";
    }catch(e){
      if(label && !queue.length){location.reload();return}
      status.textContent=e.message;controls.disabled=false;
    }
  };
  try{
    const info=await send("info");
    find("patient").textContent=label||info.label;
    status.textContent="촬영한 사진은 바로 저장됩니다.";
    controls.disabled=false;
  }catch(e){status.textContent=e.message;controls.hidden=true}
  if(label){
    find("finish").textContent="완료 · 환자 목록으로";
    if(controls.hidden || controls.disabled){
      const back=document.createElement("button");
      back.textContent="환자 목록으로";
      back.onclick=()=>location.reload();
      controls.after(back);
    }
  }
}
