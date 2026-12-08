'use strict';
(function(root, factory) {
  if(typeof module==='object' && module.exports) module.exports=factory();
  else factory().mount();
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  // 09:30~18:00 half-hour rows. Weekdays close 13:00~14:00 for lunch; Saturdays have no
  // lunch break and take bookings until 14:00 (closing 14:30).
  const visibleHours=Array.from({length:18},(_,i)=>570+i*30);
  const hours=[...Array.from({length:48},(_,i)=>i*30),'unknown'];
  const isSaturday=date=>Boolean(date) && new Date(date+'T12:00:00Z').getUTCDay()===6;
  const lunch=(date,minute)=>!isSaturday(date) && minute>=780 && minute<840;
  const closed=(date,minute)=>isSaturday(date) && minute>840;
  const isOpen=(date,minute)=>visibleHours.includes(minute) && !lunch(date,minute) && !closed(date,minute);
  function bucket(time,date) {
    if(!/^\d{2}:\d{2}$/.test(time || '')) return 'unknown';
    const hour=Number(time.slice(0,2)), minute=Number(time.slice(3));
    if(hour>23 || minute>59) return 'unknown';
    const total=hour*60+minute;
    if(isSaturday(date)) return Math.max(570, Math.min(840, Math.floor(total/30)*30));
    if(total>=780 && total<840) return 840;
    return Math.max(570, Math.min(1080, Math.floor(total/30)*30));
  }
  const chunaCount = entries => entries.filter(entry => entry.plan?.values ? entry.plan.values.chuna : /복추|단추|추나/.test(entry.note || '')).length;
  const ultrasoundCount = entries => entries.filter(entry => entry.plan?.values ? entry.plan.values.ultrasound : /약침4|4번약침/.test(entry.note || '')).length;
  const slotLoad = entries => entries.length + chunaCount(entries) + ultrasoundCount(entries);
  // Doctor hands-on work lands ~30-50 min after arrival (hot pack/physio come first), so the
  // doctor's load at a slot comes from earlier bookings: 1h before x1/4 + 30m before x1/2 +
  // own slot x1/4 (scaled x2 to keep the 6/9/12 bands). Closed slots count as 0, no rescaling.
  // Validated in outputs/analyze-congestion-formula.cjs.
  const openLoad=(column,minute)=>isOpen(column.date,minute) ? slotLoad(column.bins[minute] || []) : 0;
  const doctorBusy=(column,minute)=>
    openLoad(column,minute-60)*0.5 + openLoad(column,minute-30) + openLoad(column,minute)*0.5;
  // A booking shows the higher of: how busy the doctor is when this patient arrives, and how busy
  // it gets 30 min later when this patient's own treatment lands (so 9:30 and 14:00 warn early).
  function congestion(column,minute) {
    const now=doctorBusy(column,minute);
    return isOpen(column.date,minute+30) ? Math.max(now,doctorBusy(column,minute+30)) : now;
  }
  // 매우혼잡(빨강) 기준은 설정값(기본 12). 주황은 ¾, 노랑은 ½ 지점.
  const DEFAULT_FULL=12;
  let fullLine=DEFAULT_FULL;
  const normalizeFull=value=>{const num=Number(value);return Number.isFinite(num) && num>=2 && num<=40 ? num : DEFAULT_FULL;};
  function congestionColor(value,full=fullLine) {
    return value>=full ? '#E60012' : value>=full*0.75 ? '#EA580C' : value>=full*0.5 ? '#f5d96a' : '#a9d9ad';
  }
  function summarize(days,groups) {
    return days.map(date=> {
      const group=groups.find(g=>g.date===date);
      const bins=Object.fromEntries(hours.map(h=>[h,[]]));
      for(const entry of group?.entries || []) bins[bucket(entry.time,date)].push(entry);
      return {date,known:Boolean(group),importedAt:group?.importedAt,bins,total:group?.entries.length || 0};
    });
  }
  function syncNoticeText(health, days) {
    if(!health) return {kind:'',message:''};
    const since=health.lastAppliedAt ? new Date(health.lastAppliedAt).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'Asia/Seoul'}) : '알 수 없음';
    if(health.failing) return {kind:'failing',message:`⚠ 예약 정보가 ${since} 이후 갱신되지 않고 있습니다${health.detail?` · ${health.detail}`:''} · 유틸 페이지에서 확인해주세요`};
    const skipped=(Array.isArray(health.skipped) ? health.skipped : []).filter(label => !days || days.includes(String(label).slice(0,10)));
    if(skipped.length) return {kind:'skipped',message:`동의보감 예약 ${skipped.length}건 제외됨(${skipped.join(', ')}) · 동의보감에서 확인해주세요`};
    return {kind:'',message:''};
  }
  function mount() {
    const todayOnly = new URLSearchParams(location.search).get('today') === '1';
    const example = todayOnly && new URLSearchParams(location.search).get('example') === '1';
    const seoulToday = () => new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    if (todayOnly) {
      document.documentElement.classList.add('today-only');
      document.querySelector('h1').textContent = '오늘 예약 혼잡도';
    }
    const grid=document.getElementById('grid'), status=document.getElementById('status'), reload=document.getElementById('reload');
    const detailToggle=document.getElementById('detailToggle');
    detailToggle.addEventListener('click',()=>{
      const enabled=detailToggle.getAttribute('aria-checked')!=='true';
      detailToggle.setAttribute('aria-checked',String(enabled));
      detailToggle.textContent=`상세보기 ${enabled?'ON':'OFF'}`;
      grid.classList.toggle('details-hidden',!enabled);
    });
    const escape=value=>String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const label=minute=>{const h=Math.floor(minute/60);return `${h>12?h-12:h}시${minute%60?' 30분':''}`;};
    function renderToday(column) {
      const entries = Object.values(column.bins).flat();
      const slots = visibleHours.filter(h => isOpen(column.date,h));
      const time = h => `${Math.floor(h/60)}:${String(h%60).padStart(2,'0')}`;
      const total = column.known ? `${column.total}명` : '미확인';
      document.querySelector('h1').textContent = `오늘 예약 ${total}${example?' · 예시 데이터':''}`;
      return `<div class="day-overview"><div class="day-totals"><strong>${escape(column.date.slice(5))} · 예약 ${total}</strong><span>추나 ${column.known?chunaCount(entries):'—'} · 초음파 ${column.known?ultrasoundCount(entries):'—'}${column.bins.unknown.length?` · 시간 미정 ${column.bins.unknown.length}`:''}</span></div><div class="day-slots" style="--slot-rows:${Math.ceil(slots.length/4)}">${slots.map(h => {
        const items=column.bins[h], score=congestion(column,h);
        const band=score>=fullLine?'매우혼잡':score>=fullLine*.75?'혼잡':score>=fullLine*.5?'보통':'여유';
        return `<button class="day-slot ${!column.known?'unknown':score>=fullLine?'capacity-full':''}" ${column.known?`style="background:${congestionColor(score)}" data-column="0" data-hour="${h}" aria-haspopup="dialog" aria-controls="details" aria-expanded="false"`:'disabled'} aria-label="${time(h)} ${column.known?`예약 ${items.length}명 · ${band}`:'미확인'}"><span class="slot-time">${time(h)}</span><strong>${column.known?`${items.length}<small>명</small>`:'—'}</strong><span class="slot-treatments">${column.known?[chunaCount(items)?`추${chunaCount(items)}`:'',ultrasoundCount(items)?`초${ultrasoundCount(items)}`:''].filter(Boolean).join(' · '):'미확인'}</span></button>`;
      }).join('')}</div></div>`;
    }
    function exampleData() {
      const date=seoulToday(), entries=[];
      const counts=[3,4,6,7,5,3,2,5,7,6,4,3,2,2,1,0];
      visibleHours.filter(h=>isOpen(date,h)).forEach((h,i)=>{
        for(let j=0;j<(counts[i]||0);j++) entries.push({time:`${String(Math.floor(h/60)).padStart(2,'0')}:${String(h%60).padStart(2,'0')}`,name:`예시 환자 ${entries.length+1}`,doctorName:'예시 원장',note:j%3===0?'추나':j%5===0?'약침4':''});
      });
      return {days:[date],groups:[{date,entries}],congestionFull:12};
    }
    let columns=[], lastSnapshot='', activeCell=null, savingPlan=false, refreshQueued=false;
    const details=document.getElementById('details');
    function closeDetails() {
      details.hidePopover();
      if(activeCell) activeCell.setAttribute('aria-expanded','false');
      activeCell=null;
    }
    details.addEventListener('toggle',event=>{
      if(event.newState==='closed' && activeCell) {
        activeCell.setAttribute('aria-expanded','false');activeCell=null;
      }
    });
    details.addEventListener('click',event=>{if(event.target.closest('.popover-close')) closeDetails();});
    window.addEventListener('resize',closeDetails);
    document.addEventListener('scroll',event=>{if(!details.contains(event.target)) closeDetails();},true);
    const fieldLabels={chuna:'추나',ultrasound:'초음파'};
    function planEditor(entry,date) {
      if(!entry.plan) return '';
      const plan=entry.plan;
      return '<div class="plan-fields">'+Object.entries(fieldLabels).map(([field,title])=>
        `<div class="plan-field"><label><input type="checkbox" data-plan-id="${escape(plan.id)}" data-date="${date}" data-field="${field}" ${plan.values[field]?'checked':''}> ${title}</label></div>`
      ).join('')+'</div>';
    }
    async function savePlan(control,value) {
      if(savingPlan) return;
      savingPlan=true;
      const selected=activeCell ? {...activeCell.dataset}:null;
      details.querySelectorAll('input').forEach(el=>el.disabled=true);
      let errorNode=details.querySelector('.plan-error');
      if(!errorNode) {errorNode=document.createElement('p');errorNode.className='plan-error';errorNode.setAttribute('role','status');details.append(errorNode);}
      errorNode.textContent='저장 중…';
      try {
        const response=await fetch('/api/appointments/plan',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({date:control.dataset.date,id:control.dataset.planId,field:control.dataset.field,value})});
        if(!response.ok) throw Error();
        // A saved manual choice remains authoritative across source refreshes.
        savingPlan=false;lastSnapshot='';
        await load();
        if(selected) grid.querySelector(`button[data-column="${selected.column}"][data-hour="${selected.hour}"]`)?.click();
      } catch {
        if(control.type==='checkbox') control.checked=!value;
        errorNode.textContent='저장하지 못했습니다. 다시 시도해주세요.';
      } finally {savingPlan=false;details.querySelectorAll('input').forEach(el=>el.disabled=false);}
    }
    details.addEventListener('change',event=>{if(event.target.matches('input[data-plan-id]')) savePlan(event.target,event.target.checked);});
    grid.addEventListener('click',event=> {
      const cell=event.target.closest('button[data-column]'); if(!cell)return;
      const column=columns[Number(cell.dataset.column)], hour=cell.dataset.hour;
      if(hour!=='unknown' && !isOpen(column.date,Number(hour))) return;
      const entries=column.bins[hour];
      if(activeCell===cell && details.matches(':popover-open')) {closeDetails();return;}
      closeDetails();
      const veryBusy=hour!=='unknown' && congestion(column,Number(hour))>=fullLine;
      details.innerHTML=`<h2>${escape(column.date)} · ${label(hour==='unknown'?hour:Number(hour))} · ${entries.length}건</h2>`+(veryBusy?'<p class="wait-notice" role="note">매우혼잡 시간대입니다. 이 시간 예약 시 환자에게 <strong>20분 이상 대기</strong>를 미리 알려주세요.</p>':'')+ (entries.map(entry=>`<div class="entry"><strong>${escape(entry.time || '시각 미지정')} · ${escape(entry.name)}</strong> · ${escape(entry.doctorName)}${entry.note?'<br>'+escape(entry.note):''}${planEditor(entry,column.date)}</div>`).join('') || '<p>저장된 예약이 없습니다.</p>');
      details.insertAdjacentHTML('afterbegin','<button type="button" class="popover-close" aria-label="예약 상세 닫기">×</button>');
      activeCell=cell;cell.setAttribute('aria-expanded','true');
      details.showPopover();
      const rect=cell.getBoundingClientRect(), box=details.getBoundingClientRect();
      const left=Math.max(12,Math.min(rect.left,window.innerWidth-box.width-12));
      const top=rect.bottom+8+box.height<=window.innerHeight-12 ? rect.bottom+8 : Math.max(12,rect.top-box.height-8);
      details.style.left=`${left}px`;details.style.top=`${top}px`;

    });
    // Booking sync health from the server: red when auto refresh keeps failing,
    // amber when some Bogam bookings were skipped as malformed.
    let currentDays = [];
    // Result of the last manual 예약 새로고침; kept so SSE-triggered reloads don't wipe it.
    let refreshNote=null;
    function showSyncNotice(health) {
      if(refreshNote?.kind==='error' && health?.lastAppliedAt && Date.parse(health.lastAppliedAt)>refreshNote.at) refreshNote=null;
      const text=syncNoticeText(health, currentDays);
      status.textContent=[refreshNote?.message,text.message].filter(Boolean).join(' · ');
      if(status.classList) {status.classList.toggle('sync-failing',text.kind==='failing' || refreshNote?.kind==='error');status.classList.toggle('sync-skipped',text.kind==='skipped');}
    }
    async function load(refresh = false) {
      if(reload.disabled || savingPlan) {if(!refresh) refreshQueued=true;return;}
      reload.disabled=true;reload.textContent=refresh ? '새로고침하는 중…' : '불러오는 중…';
      status.textContent=refresh ? '새로고침하는 중…' : '저장된 예약을 불러오는 중…';
      try {
        const response=example ? {ok:true,json:async()=>exampleData()} : await fetch('/api/appointments/week',{cache:'no-store'});
        if(response.status===401) { location.href='/login';return; }
        if(!response.ok)throw Error();
        let data=await response.json();
        if(refresh) {
          const updated=await fetch('/api/bogam-sync/refresh', {method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({scope:'bookings',bookings:{start:data.days[0],end:data.days[data.days.length-1]}})});
          if(updated.status===401) { location.href='/login';return; }
          const result=await updated.json();
          if(!updated.ok) throw Object.assign(Error(result.code || 'SYNC_FAILED'),{detail:result.detail});
          if(result.dryRun) throw Error('DRY_RUN');
          const at=result.appliedAt ? new Date(result.appliedAt) : new Date();
          refreshNote={kind:'ok',at:at.getTime(),message:`예약 새로고침 완료 ${at.toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'Asia/Seoul'})}${result.counts ? ` · ${result.counts.bookings}건` : ''}`};
          const latest=await fetch('/api/appointments/week',{cache:'no-store'});
          if(!latest.ok) throw Error('DISPLAY_FAILED');
          data=await latest.json();
        }
        if(savingPlan) return;
        const snapshot=JSON.stringify(data);
        currentDays = todayOnly ? [seoulToday()] : data.days;
        if(!refresh && snapshot===lastSnapshot) {showSyncNotice(data.bookingSync);return;}
        fullLine=normalizeFull(data.congestionFull);
        columns=summarize(currentDays,data.groups);
        lastSnapshot=snapshot;
        grid.innerHTML='<table><thead><tr><th>시간</th>'+columns.map(c=>`<th>${escape(c.date.slice(5))}<small>${new Date(c.date+'T12:00:00Z').toLocaleDateString('ko-KR',{weekday:'long',timeZone:'Asia/Seoul'})}</small></th>`).join('')+'</tr></thead><tbody>'+visibleHours.map(h=>`<tr><th>${label(h)}</th>`+columns.map((c,i)=>lunch(c.date,h)?'<td class="closed lunch" aria-disabled="true" aria-label="점심시간">점심</td>':closed(c.date,h)?'<td class="closed" aria-disabled="true" aria-label="진료 종료">—</td>':c.known?`<td class="${congestion(c,h)>=fullLine?'capacity-full':''}" style="background:${congestionColor(congestion(c,h))}"><button aria-haspopup="dialog" aria-controls="details" aria-expanded="false" data-column="${i}" data-hour="${h}" aria-label="${c.date} ${label(h)} 예약 ${c.bins[h].length}건 보기"><span class="patient-count">${c.bins[h].length}명</span>${chunaCount(c.bins[h]) ? `<span class="chuna-count">추나${chunaCount(c.bins[h])}</span>` : ''}${ultrasoundCount(c.bins[h]) ? `<span class="chuna-count ultrasound-count">초음파${ultrasoundCount(c.bins[h])}</span>` : ''}</button></td>`:'<td class="unknown">미확인</td>').join('')+'</tr>').join('')+'</tbody><tfoot><tr><th>하루 합계</th>'+columns.map(c=>`<td>${c.known?c.total:'미확인'}</td>`).join('')+'</tr></tfoot></table>';
        if (todayOnly) grid.innerHTML=renderToday(columns[0]);
        closeDetails();details.textContent='';showSyncNotice(data.bookingSync);
      }catch(error) {
        if(status.classList) status.classList.remove('sync-failing','sync-skipped');
        const messages={DESK_UNREACHABLE:'데스크 PC에 연결할 수 없습니다.',SYNC_TIMEOUT:'조회 시간이 초과되었습니다.',SYNC_BUSY:'다른 조회가 진행 중입니다. 잠시 후 다시 눌러주세요.',DRY_RUN:'검증 모드입니다. 실제 예약은 반영되지 않았습니다.',DISPLAY_FAILED:'예약 조회 후 화면을 불러오지 못했습니다. 다시 눌러주세요.',
          SOURCE_REJECTED:'동의보감 조회가 거부되었습니다. 데스크 브리지 상태를 확인해주세요.',BRIDGE_UPDATE_REQUIRED:'데스크 브리지 업데이트가 필요합니다.',READ_ONLY_ACCOUNT_REQUIRED:'읽기 전용 DB 계정 설정이 필요합니다.',
          INVALID_SOURCE_DATA:'동의보감 자료에 문제가 있는 행이 있습니다.',AMBIGUOUS_SOURCE_DATA:'동의보감 자료가 모호합니다.',PATIENT_IDENTITY_CONFLICT:'환자 정보가 충돌합니다.',
          UNMAPPED_DOCTOR:'의사코드와 원장 연결 설정이 필요합니다.',SOURCE_NOT_CONFIGURED:'동의보감 연동이 설정되지 않았습니다.'};
        const text=(messages[error.message] || '예약을 불러오지 못했습니다. 연결과 연동 설정을 확인해주세요.')+(error.detail ? ` (${error.detail})` : '');
        if(refresh) {refreshNote={kind:'error',at:Date.now(),message:`예약 새로고침 실패 · ${text}`};status.textContent=refreshNote.message;if(status.classList) status.classList.add('sync-failing');}
        else status.textContent=text;
      }
      finally{reload.disabled=false;reload.textContent='예약 새로고침';if(refreshQueued && !savingPlan){refreshQueued=false;setTimeout(()=>load(),0);}}
    }
    reload.addEventListener('click',()=>load(true));
    if (example) { load(); return; }
    const events=new EventSource('/api/events?role=reservations');
    events.addEventListener('open',()=>load());
    events.addEventListener('state',event=>{
      try {const {key}=JSON.parse(event.data);if(['appointmentsRevision','appointmentPlansRevision','settings/reservationCongestionFull','appointmentsSyncHealth'].includes(key)) load();} catch {}
    });
    load();
    async function heartbeat() {
      if(document.hidden) return;
      try {
        const response=await fetch('/api/appointments/week/active',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
        if(response.status===401) return;

      } catch {}
    }
    heartbeat();
    setInterval(heartbeat,30000);
    document.addEventListener('visibilitychange',()=>{if(!document.hidden) {heartbeat();load();}});
  }
  return {bucket,summarize,chunaCount,ultrasoundCount,slotLoad,congestion,congestionColor,lunch,closed,isOpen,mount,syncNoticeText};
});
