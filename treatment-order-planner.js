'use strict';
// 치료 순서 자동 조절: 베드 배정 순간 한 번만, [핫팩·물리치료] 묶음과 [침·뜸] 묶음의 자리를
// 맞바꿔 원장 시술이 몰리지 않게 한다.
// - 묶음 안 순서와 부항·약침 등 나머지 순서는 그대로 두므로 부항은 항상 물리치료 뒤다.
// - 물리치료 기계를 같이 쓰는 짝 베드와 물리치료 시간이 겹치는 순서는 고르지 않는다.
// - 같은 원장 환자들의 남은 치료를 시간순으로 흘려 보고(원장은 한 번에 한 명), 원장 대기 합이
//   가장 적은 순서를 고른다. 기본 순서가 아니면 벌점을 더해 차이가 작으면 기본 순서를 쓴다.
(function(root, factory) {
  if(typeof module==='object' && module.exports) module.exports=factory();
  else root.TreatmentOrderPlanner=factory();
})(typeof globalThis!=='undefined' ? globalThis : this, function() {
  const PHYSIO='물리치료', HOTPACK='핫팩';
  // 물리치료 기계 1대를 같이 쓰는 베드 (8번은 단독)
  const PHYSIO_PAIRS={1:2,2:1,3:4,4:3,5:6,6:5,9:10,10:9,11:12,12:11,13:14,14:13};
  // 원장 손시간(분, 이동 포함). 표에 없는 원장 시술은 OTHER, 타이머 없는 원장 시술(진찰·추나)은 설정 시간.
  const HANDS_ON_MINUTES={'침':3.5,'전침':3.5,'약침1':1,'약침2':1,'약침3':1,'습부항':1.5,'건부항':1.5};
  const OTHER_HANDS_ON_MINUTES=1;
  const PREP_MINUTES=3;        // 배정 후 이동·준비
  const TRANSITION_MINUTES=1;  // 단계 사이 간호사 넘김
  const CHANGE_PENALTY_MINUTES=2;

  function groupsOf(treatments, from, env) {
    const out=[];
    for(let i=Math.max(0,from||0); i<treatments.length;) {
      let end=i;
      const key=env.groupKey(treatments[i]);
      if(key) while(end+1<treatments.length && env.groupKey(treatments[end+1])===key) end++;
      out.push({start:i,end,names:treatments.slice(i,end+1)});
      i=end+1;
    }
    return out;
  }
  function handsOnMinutes(name, env) {
    if(Object.prototype.hasOwnProperty.call(HANDS_ON_MINUTES,name)) return HANDS_ON_MINUTES[name];
    if(name==='약침4') return env.seconds(name)/60; // 시행 내내 원장이 묶임: 설정 시간 전체
    if(/약침/.test(name)) return 1;
    if(env.isNoTimer(name)) return env.seconds(name)/60; // 진찰·베드진찰·추나: 시행 자체가 원장 시간
    return OTHER_HANDS_ON_MINUTES;
  }
  // 타이머 있는 원장 시술(침·부항·뜸)의 손시간(분, 이동 포함). 원장 대기 예상에서도 같이 쓴다.
  function timedHandsOnMinutes(name) {
    return Object.prototype.hasOwnProperty.call(HANDS_ON_MINUTES,name) ? HANDS_ON_MINUTES[name] : OTHER_HANDS_ON_MINUTES;
  }
  function stepOf(names, env) {
    const doctor=names.filter(env.isDoctorProc);
    const timed=names.filter(name=>!env.isNoTimer(name));
    const timer=timed.length ? Math.max(...timed.map(name=>env.seconds(name)/60)) : 0;
    if(!doctor.length) {
      const dur=timer || Math.max(0,...names.map(name=>env.seconds(name)/60));
      return {doctor:0,timer:dur,physio:names.includes(PHYSIO)};
    }
    const noTimerHands=doctor.filter(env.isNoTimer).reduce((sum,name)=>sum+handsOnMinutes(name,env),0);
    const timedDoctor=doctor.filter(name=>!env.isNoTimer(name));
    const timedHands=timedDoctor.length ? Math.max(...timedDoctor.map(name=>handsOnMinutes(name,env))) : 0;
    return {doctor:noTimerHands+timedHands,timer:timedDoctor.length?timer:0,physio:names.includes(PHYSIO)};
  }

  // state: {treatments, index, preCompleted, running, remainingMin, procInProgress, procElapsedMin, readyAt(min)}
  function patientOf(state, env) {
    const done=new Set(state.preCompleted||[]);
    const groups=groupsOf(state.treatments||[], state.index||0, env)
      .filter(group=>!group.names.every((_,k)=>done.has(group.start+k)));
    const steps=groups.map(group=>stepOf(group.names,env));
    return {bedNo:state.bedNo, doctorId:state.doctorId||'', steps, readyAt:state.readyAt, first:{
      running:Boolean(state.running), remainingMin:Number(state.remainingMin)||0,
      procInProgress:Boolean(state.procInProgress), procElapsedMin:Number(state.procElapsedMin)||0}};
  }

  // 원장 한 명 기준으로 시간을 흘린다. 반환: 총 원장 대기(분), 베드별 물리치료 구간.
  function simulate(patients, now) {
    let docFree=now, totalWait=0;
    const physio={}, queue=[];
    patients.forEach((p,i)=>{
      if(!p.steps.length) return;
      let at=p.readyAt, step=0;
      if(p.first.procInProgress) {
        const s=p.steps[0], left=Math.max(0,s.doctor-p.first.procElapsedMin);
        docFree=Math.max(docFree,now+left);
        at=now+left+s.timer+TRANSITION_MINUTES; step=1;
      } else if(p.first.running) {
        const s=p.steps[0];
        // 타이머가 도는 원장 시술은 손 작업이 끝난 뒤라 남은 타이머만 기다린다.
        if(s.physio) physio[p.bedNo]=[now,now+p.first.remainingMin];
        at=now+p.first.remainingMin+TRANSITION_MINUTES; step=1;
      }
      queue.push({at,i,step});
    });
    while(queue.length) {
      queue.sort((a,b)=>a.at-b.at||a.i-b.i);
      const item=queue.shift(), p=patients[item.i], s=p.steps[item.step];
      if(!s) continue;
      let end;
      if(s.doctor>0) {
        const start=Math.max(item.at,docFree);
        totalWait+=start-item.at; docFree=start+s.doctor; end=docFree+s.timer;
      } else {
        end=item.at+s.timer;
        if(s.physio) physio[p.bedNo]=[item.at,end];
      }
      if(item.step+1<p.steps.length) queue.push({at:end+TRANSITION_MINUTES,i:item.i,step:item.step+1});
    }
    return {totalWait,physio};
  }

  // 서로 붙어 있는 묶음 두 개를 찾는다: H = 핫팩·물리치료(붙어 있는 것), N = 침·뜸 묶음(동시치료 그룹).
  // [H][N]이면 N을 앞으로, [N][H]이면 H를 앞으로 — 두 묶음의 자리만 맞바꾸고,
  // 묶음 안 순서와 나머지(부항·약침 등)는 그대로 둔다.
  // 반환: a = 원래 앞 묶음, b = 원래 뒤 묶음(맞바꾸면 [b][a]).
  function blocksOf(treatments, env) {
    const isH=name=>name===HOTPACK || name===PHYSIO;
    const needleKey=env.groupKey('침');
    const isN=name=>Boolean(needleKey) && env.groupKey(name)===needleKey;
    const isDoctorNeedle=name=>isN(name) && env.isDoctorProc(name);
    const hStart=treatments.findIndex(isH);
    if(hStart<0) return null;
    let hEnd=hStart;
    while(hEnd+1<treatments.length && isH(treatments[hEnd+1])) hEnd++;
    const before=treatments.slice(0,hStart), after=treatments.slice(hEnd+1);
    // 침을 두 번 맞는 처방(예: 침 → 핫팩·물리치료 → 전침)은 앞뒤 침 사이에 핫팩·물리치료를 둔
    // 의도된 순서다. 핫팩·물리치료 앞뒤 모두에 원장 침·뜸 시술이 있으면 어느 쪽으로도 바꾸지 않는다.
    if(before.some(isDoctorNeedle) && after.some(isDoctorNeedle)) return null;
    const h=treatments.slice(hStart,hEnd+1);
    // H는 핫팩만·물리치료만·둘 다 모두 된다(핫팩만이어도 늦게 온 환자의 침이 먼저 온 환자의 침과 겹치는 걸 피함).
    // N에는 원장 시술이 하나는 있어야 한다(적외선만이면 바꿀 이유가 없음).
    // [H][N]: H 바로 뒤의 침·뜸 묶음. H 앞에 원장 침·뜸이 있으면(위에서 걸러진 경우 외) 앞쪽 규칙을 쓴다.
    if(!before.some(isDoctorNeedle)) {
      let nEnd=hEnd;
      while(nEnd+1<treatments.length && isN(treatments[nEnd+1])) nEnd++;
      const n=treatments.slice(hEnd+1,nEnd+1);
      if(n.some(env.isDoctorProc)) return {start:hStart,end:nEnd,a:h,b:n};
      return null;
    }
    // [N][H]: H 바로 앞의 침·뜸 묶음(예: 전침·전자뜸 → 핫팩·물리치료).
    let nStart=hStart;
    while(nStart-1>=0 && isN(treatments[nStart-1])) nStart--;
    const n=treatments.slice(nStart,hStart);
    if(!n.some(env.isDoctorProc)) return null;
    // 침·뜸 묶음보다 더 앞에 원장 침·뜸이 따로 있으면(침을 두 번) 바꾸지 않는다.
    if(treatments.slice(0,nStart).some(isDoctorNeedle)) return null;
    return {start:nStart,end:hEnd,a:n,b:h};
  }

  function candidatesOf(treatments, env) {
    const blocks=blocksOf(treatments, env);
    if(!blocks) return [];
    const swapped=[...treatments.slice(0,blocks.start),...blocks.b,...blocks.a,...treatments.slice(blocks.end+1)];
    return [[...treatments], swapped];
  }

  const overlaps=(a,b)=>Boolean(a && b) && a[0]<b[1]-0.5 && b[0]<a[1]-0.5;

  // input: {treatments, bedNo, doctorId, now(min), beds:[state...]} / env: 치료시간·묶음·원장시술 판별 함수
  function choose(input, env) {
    const original=[...(input.treatments||[])];
    const keep={treatments:original, changed:false};
    const candidates=candidatesOf(original, env);
    if(candidates.length<2) return keep;
    const now=input.now, ready=now+PREP_MINUTES;
    const others=(input.beds||[]).filter(state=>Number(state.bedNo)!==Number(input.bedNo)).map(state=>patientOf(state,env));
    const sameDoctor=others.filter(p=>p.doctorId===(input.doctorId||''));
    const partnerNo=PHYSIO_PAIRS[Number(input.bedNo)];
    const partner=partnerNo ? others.find(p=>Number(p.bedNo)===partnerNo) : null;
    let partnerPhysio=null;
    if(partner) {
      const partnerGroup=others.filter(p=>p.doctorId===partner.doctorId);
      partnerPhysio=simulate(partnerGroup, now).physio[partnerNo] || null;
    }
    const baseline=simulate(sameDoctor, now).totalWait;
    const scored=candidates.map(list=>{
      const me=patientOf({bedNo:input.bedNo,doctorId:input.doctorId,treatments:list,index:0,readyAt:ready},env);
      const result=simulate([...sameDoctor,me], now);
      const isDefault=list.join('\u0000')===original.join('\u0000');
      return {list,isDefault,wait:result.totalWait-baseline,
        cost:result.totalWait+(isDefault?0:CHANGE_PENALTY_MINUTES),
        valid:!overlaps(result.physio[input.bedNo], partnerPhysio)};
    });
    const valid=scored.filter(item=>item.valid);
    if(!valid.length) return keep;
    const def=scored.find(item=>item.isDefault);
    const best=valid.reduce((a,b)=>b.cost<a.cost-1e-9 ? b : a, valid.find(item=>item.isDefault) || valid[0]);
    if(best.isDefault) return keep;
    const reason=def && def.valid
      ? `원장 대기 예상 ${Math.round(def.wait)}분 → ${Math.round(best.wait)}분`
      : '짝 베드 물리치료와 겹침';
    return {treatments:best.list, changed:true, reason, label:swapLabel(original,env)};
  }

  // 예: "전침·전자뜸 앞으로 핫팩·물리치료 뒤로"
  function swapLabel(original, env) {
    const blocks=blocksOf(original, env);
    return blocks ? `${blocks.b.join('·')} 앞으로 ${blocks.a.join('·')} 뒤로` : '순서 변경';
  }

  // 맞바꾼 뒤 치료가 추가·삭제돼도, 지금 목록에서 [B][A] 자리만 다시 [A][B]로 돌린다. 못 찾으면 null.
  function undoSwap(current, base, env) {
    const blocks=blocksOf(base||[], env);
    if(!blocks || !Array.isArray(current)) return null;
    const seq=[...blocks.b,...blocks.a];
    for(let i=0; i+seq.length<=current.length; i++) {
      if(seq.every((name,k)=>current[i+k]===name)) {
        return [...current.slice(0,i),...blocks.a,...blocks.b,...current.slice(i+seq.length)];
      }
    }
    return null;
  }

  return {choose,undoSwap,timedHandsOnMinutes,blocksOf,candidatesOf,simulate,patientOf,groupsOf,stepOf,PHYSIO_PAIRS,HANDS_ON_MINUTES,PREP_MINUTES,TRANSITION_MINUTES,CHANGE_PENALTY_MINUTES};
});
