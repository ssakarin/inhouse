'use strict';
(function(root, factory) {
  if(typeof module==='object' && module.exports) module.exports=factory();
  else factory().mount();
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  const visibleHours=[8,9,10,11,12,13,14,15,16,17,18];
  const hours=[...visibleHours,19,'unknown'];
  const closed=(date,hour)=>new Date(date+'T12:00:00Z').getUTCDay()===6 && hour>14;
  function bucket(time) {
    if(!/^\d{2}:\d{2}$/.test(time || '')) return 'unknown';
    const hour=Number(time.slice(0,2));
    if(hour>23 || Number(time.slice(3))>59) return 'unknown';
    return hour<=8 ? 8 : hour>=19 ? 19 : hour;
  }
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
    const label=h=>`${h>12 ? h-12 : h}시`;
    const stamp=value=>value ? new Date(value).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'}) : '없음';
    let columns=[];
    grid.addEventListener('click',event=> {
      const cell=event.target.closest('button[data-column]'); if(!cell)return;
      const column=columns[Number(cell.dataset.column)], hour=cell.dataset.hour;
      if(closed(column.date,Number(hour))) return;
      const entries=column.bins[hour];
      document.getElementById('details').innerHTML=`<h2>${escape(column.date)} · ${label(hour==='unknown'?hour:Number(hour))} · ${entries.length}건</h2>`+ (entries.map(entry=>`<div class="entry"><strong>${escape(entry.time || '시각 미지정')} · ${escape(entry.name)}</strong> · ${escape(entry.doctorName)}${entry.note?'<br>'+escape(entry.note):''}</div>`).join('') || '<p>저장된 예약이 없습니다. 마지막 반영 시각을 확인해주세요.</p>');
    });
    async function load() {
      reload.disabled=true;status.textContent='저장된 예약을 불러오는 중…';
      try {
        const response=await fetch('/api/appointments/week',{cache:'no-store'});
        if(response.status===401) { location.href='/login';return; }
        if(!response.ok)throw Error();
        const data=await response.json();columns=summarize(data.days,data.groups);
        const maximum=Math.max(1,...columns.flatMap(c=>visibleHours.filter(h=>!closed(c.date,h)).map(h=>c.bins[h].length)));
        grid.innerHTML='<table><thead><tr><th>시간</th>'+columns.map(c=>`<th>${escape(c.date.slice(5))}<small>${new Date(c.date+'T12:00:00Z').toLocaleDateString('ko-KR',{weekday:'long',timeZone:'Asia/Seoul'})}</small></th>`).join('')+'</tr></thead><tbody>'+visibleHours.map(h=>`<tr><th>${label(h)}</th>`+columns.map((c,i)=>closed(c.date,h)?'<td class="closed" aria-disabled="true" aria-label="진료 종료">—</td>':c.known?`<td style="background:rgba(47,145,185,${.06+.52*c.bins[h].length/maximum})"><button data-column="${i}" data-hour="${h}" aria-label="${c.date} ${label(h)} 예약 ${c.bins[h].length}건 보기">${c.bins[h].length}</button></td>`:'<td class="unknown">미확인</td>').join('')+'</tr>').join('')+'</tbody><tfoot><tr><th>하루 합계</th>'+columns.map(c=>`<td>${c.known?c.total:'미확인'}</td>`).join('')+'</tr><tr><th>마지막 반영</th>'+columns.map(c=>`<td class="stamp">${escape(stamp(c.importedAt))}</td>`).join('')+'</tr></tfoot></table>';
        document.getElementById('details').textContent='';status.textContent='';
      }catch {status.textContent='예약을 불러오지 못했습니다. 연결을 확인하고 다시 눌러주세요.';}
      finally{reload.disabled=false;}
    }
    reload.addEventListener('click',load);load();
  }
  return {bucket,summarize,mount};
});
