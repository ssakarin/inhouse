'use strict';
(function(root, factory) {
  if(typeof module==='object' && module.exports) module.exports=factory();
  else factory().mount();
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  const visibleHours=Array.from({length:18},(_,i)=>570+i*30).filter(minute=>minute<780 || minute>=840);
  const hours=[...Array.from({length:48},(_,i)=>i*30),'unknown'];
  const closed=(date,minute)=>new Date(date+'T12:00:00Z').getUTCDay()===6 && minute>840;
  function bucket(time) {
    if(!/^\d{2}:\d{2}$/.test(time || '')) return 'unknown';
    const hour=Number(time.slice(0,2)), minute=Number(time.slice(3));
    if(hour>23 || minute>59) return 'unknown';
    const total=hour*60+minute;
    if(total>=780 && total<840) return 840;
    return Math.max(570, Math.min(1080, Math.floor(total/30)*30));
  }
  const chunaCount = entries => entries.filter(entry => /복추|단추|추나/.test(entry.note || '')).length;
  const ultrasoundCount = entries => entries.filter(entry => /약침4|4번약침/.test(entry.note || '')).length;
  function summarize(days,groups) {
    return days.map(date=> {
      const group=groups.find(g=>g.date===date);
      const bins=Object.fromEntries(hours.map(h=>[h,[]]));
      for(const entry of group?.entries || []) bins[bucket(entry.time)].push(entry);
      return {date,known:Boolean(group),importedAt:group?.importedAt,bins,total:group?.entries.length || 0};
    });
  }
  function mount() {
    const grid=document.getElementById('grid'), status=document.getElementById('status'), reload=document.getElementById('reload');
    const escape=value=>String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const label=minute=>{const h=Math.floor(minute/60);return `${h>12?h-12:h}시${minute%60?' 30분':''}`;};
    let columns=[], lastSnapshot='', activeCell=null;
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
    grid.addEventListener('click',event=> {
      const cell=event.target.closest('button[data-column]'); if(!cell)return;
      const column=columns[Number(cell.dataset.column)], hour=cell.dataset.hour;
      if(closed(column.date,Number(hour))) return;
      const entries=column.bins[hour];
      if(activeCell===cell && details.matches(':popover-open')) {closeDetails();return;}
      closeDetails();
      details.innerHTML=`<h2>${escape(column.date)} · ${label(hour==='unknown'?hour:Number(hour))} · ${entries.length}건</h2>`+ (entries.map(entry=>`<div class="entry"><strong>${escape(entry.time || '시각 미지정')} · ${escape(entry.name)}</strong> · ${escape(entry.doctorName)}${entry.note?'<br>'+escape(entry.note):''}</div>`).join('') || '<p>저장된 예약이 없습니다.</p>');
      details.insertAdjacentHTML('afterbegin','<button type="button" class="popover-close" aria-label="예약 상세 닫기">×</button>');
      activeCell=cell;cell.setAttribute('aria-expanded','true');
      details.showPopover();
      const rect=cell.getBoundingClientRect(), box=details.getBoundingClientRect();
      const left=Math.max(12,Math.min(rect.left,window.innerWidth-box.width-12));
      const top=rect.bottom+8+box.height<=window.innerHeight-12 ? rect.bottom+8 : Math.max(12,rect.top-box.height-8);
      details.style.left=`${left}px`;details.style.top=`${top}px`;

    });
    async function load(refresh = false) {
      if(reload.disabled) return;
      reload.disabled=true;reload.textContent=refresh ? '새로고침하는 중…' : '불러오는 중…';
      status.textContent=refresh ? '새로고침하는 중…' : '저장된 예약을 불러오는 중…';
      try {
        const response=await fetch('/api/appointments/week',{cache:'no-store'});
        if(response.status===401) { location.href='/login';return; }
        if(!response.ok)throw Error();
        let data=await response.json();
        if(refresh) {
          const updated=await fetch('/api/bogam-sync/refresh', {method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({scope:'bookings',bookings:{start:data.days[0],end:data.days[data.days.length-1]}})});
          if(updated.status===401) { location.href='/login';return; }
          const result=await updated.json();
          if(!updated.ok) throw Error(result.code || 'SYNC_FAILED');
          if(result.dryRun) throw Error('DRY_RUN');
          const latest=await fetch('/api/appointments/week',{cache:'no-store'});
          if(!latest.ok) throw Error('DISPLAY_FAILED');
          data=await latest.json();
        }
        const snapshot=JSON.stringify(data);
        if(!refresh && snapshot===lastSnapshot) {status.textContent='';return;}
        columns=summarize(data.days,data.groups);
        lastSnapshot=snapshot;
        const maximum=Math.max(1,...columns.flatMap(c=>visibleHours.filter(h=>!closed(c.date,h)).map(h=>c.bins[h].length)));
        grid.innerHTML='<table><thead><tr><th>시간</th>'+columns.map(c=>`<th>${escape(c.date.slice(5))}<small>${new Date(c.date+'T12:00:00Z').toLocaleDateString('ko-KR',{weekday:'long',timeZone:'Asia/Seoul'})}</small></th>`).join('')+'</tr></thead><tbody>'+visibleHours.map(h=>`<tr><th>${label(h)}</th>`+columns.map((c,i)=>closed(c.date,h)?'<td class="closed" aria-disabled="true" aria-label="진료 종료">—</td>':c.known?`<td style="background:rgba(155,65,43,${.06+.52*c.bins[h].length/maximum})"><button aria-haspopup="dialog" aria-controls="details" aria-expanded="false" data-column="${i}" data-hour="${h}" aria-label="${c.date} ${label(h)} 예약 ${c.bins[h].length}건 보기">${c.bins[h].length}${chunaCount(c.bins[h]) ? `<span class="chuna-count">추나${chunaCount(c.bins[h])}</span>` : ''}${ultrasoundCount(c.bins[h]) ? `<span class="chuna-count ultrasound-count">초음파${ultrasoundCount(c.bins[h])}</span>` : ''}</button></td>`:'<td class="unknown">미확인</td>').join('')+'</tr>').join('')+'</tbody><tfoot><tr><th>하루 합계</th>'+columns.map(c=>`<td>${c.known?c.total:'미확인'}</td>`).join('')+'</tr></tfoot></table>';
        closeDetails();details.textContent='';status.textContent='';
      }catch(error) {
        const messages={DESK_UNREACHABLE:'데스크 PC에 연결할 수 없습니다.',SYNC_TIMEOUT:'조회 시간이 초과되었습니다.',SYNC_BUSY:'다른 조회가 진행 중입니다. 잠시 후 다시 눌러주세요.',DRY_RUN:'검증 모드입니다. 실제 예약은 반영되지 않았습니다.',DISPLAY_FAILED:'예약 조회 후 화면을 불러오지 못했습니다. 다시 눌러주세요.'};
        status.textContent=messages[error.message] || '예약을 불러오지 못했습니다. 연결과 연동 설정을 확인해주세요.';
      }
      finally{reload.disabled=false;reload.textContent='예약 새로고침';}
    }
    reload.addEventListener('click',()=>load(true));load();
    async function heartbeat() {
      if(document.hidden) return;
      try {
        const response=await fetch('/api/appointments/week/active',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
        if(response.status===401) return;
        if(response.ok) await load();
      } catch {}
    }
    heartbeat();
    setInterval(heartbeat,30000);
    document.addEventListener('visibilitychange',()=>{if(!document.hidden) heartbeat();});
  }
  return {bucket,summarize,chunaCount,ultrasoundCount,mount};
});
