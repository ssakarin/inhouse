(function(){
 const $=id=>document.getElementById(id),esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 let data=null,busy=false;
 const keys=['days','revenue','newPatients','patients',...RecentRevenue.money],labels=['진료일','총매출','신규','환자 연인원','본인','공단','비급여','자보'];
 const isMoney=k=>k==='revenue'||RecentRevenue.money.includes(k);
 const fmt=(v,k)=>v===null?'—':(isMoney(k)?v/10000:Math.round(v)).toLocaleString('ko-KR',{maximumFractionDigits:isMoney(k)?1:0,minimumFractionDigits:isMoney(k)?1:0});
 const pct=(v,b)=>v===null||b===null||!b?'비교 불가':((v/b-1)*100>=0?'+':'')+((v/b-1)*100).toFixed(1)+'%';
 const change=(v,b)=>`<span class="revenue-change ${v===null||b===null||!b||v===b?'neutral':v>b?'positive':'negative'}">${pct(v,b)}</span>`;
 const won = value => value === null ? '—' : Math.round(value).toLocaleString('ko-KR');
 function renderNonCoveredTable(periods, currentMonth) {
   const [, previous, current] = periods;
   const comparable = current.days && previous.days && (!currentMonth || current.days === previous.days);
   const items = [...RecentRevenue.nonCoveredGroups, '비급여 합계'];
   return `<div class="chart-section-title">비급여 항목별 비교 · 원${currentMonth ? ' · 완료 진료일 기준' : ''}</div>
     <div class="table-scroll"><table><thead><tr><th>항목</th>
       ${periods.map(period => `<th class="num">${period.month.slice(0, 4)}년</th>`).join('')}
       <th class="num">전년 대비 증감액</th><th class="num">증감률</th><th class="num">올해 비중</th>
     </tr></thead><tbody>${items.map(item => {
       const values = periods.map(period => period.days
         ? (item === '비급여 합계' ? period.total : period.amounts[item]) : null);
       const [, prior, actual] = values;
       const difference = comparable ? actual - prior : null;
       const share = actual !== null && current.total > 0 ? `${(actual / current.total * 100).toFixed(1)}%` : '—';
       return `<tr><th scope="row">${item}</th>${values.map(value => `<td class="num">${won(value)}</td>`).join('')}
         <td class="num">${difference > 0 ? '+' : ''}${won(difference)}</td>
         <td class="num">${comparable ? change(actual, prior) : '—'}</td><td class="num">${share}</td></tr>`;
     }).join('')}</tbody></table></div>
     <div class="chart-subtitle">상세 등록일 / 집계 진료일 · ${periods.map(period =>
       `${period.month.slice(0, 4)}년 ${period.detailedDays}/${period.days}일`).join(' · ')}</div>`;
 }
 function dates(id,month){const text=$(id).value.trim();if(!text)return [];return [...new Set(text.split(/[,\s]+/).map(x=>{let v=/^\d{1,2}$/.test(x)?month+'-'+x.padStart(2,'0'):x;if(!/^\d{4}-\d{2}-\d{2}$/.test(v)||!v.startsWith(month+'-')||!Number.isFinite(new Date(v+'T12:00:00Z').getTime())||new Date(v+'T12:00:00Z').toISOString().slice(0,10)!==v)throw Error('날짜는 이번 달의 일자(3, 9) 또는 YYYY-MM-DD로 입력하세요.');return v;}))];}
 function defaults(month){const fixed=['01-01','03-01','05-05','06-06','08-15','10-03','10-09','12-25'];return fixed.filter(v=>v.slice(0,2)===month.slice(5)).map(v=>String(Number(v.slice(3)))).join(', ');}
 function render(){if(!data)return;try{const ms=RecentRevenue.months(data.today),month=ms[2],closed=dates('recentClosed',month),opened=dates('recentOpened',month),excluded=dates('recentExcluded',month),rows=RecentRevenue.build(data.rows,data.today,closed,opened,excluded);const current=rows.filter(r=>ms.includes(r.month)); const nonCovered=RecentRevenue.compareNonCovered(data.rows,ms,data.today,excluded); $('recentRevenueTables').innerHTML=ms.map((m,i)=>{const [a,b,c]=rows.slice(i*3,i*3+3);return `<details class="recent-revenue-month${c.forecast?' recent-revenue-month-current':''}"${m===month?' open':''}><summary><h3 class="recent-revenue-month-title">${Number(m.slice(5))}월 <span>${['두 달 전','지난달','이번 달'][i]}${c.forecast?' · 매출 예상 포함':''}</span></h3></summary><div class="table-scroll"><table><thead><tr><th>연도 / 비교</th>${labels.map(l=>`<th class="num">${l}</th>`).join('')}</tr></thead><tbody>${[a,b,c].map(r=>`<tr><td>${r.month.slice(0,4)}${r.forecast?' 예상':''}</td>${keys.map(k=>`<td class="num">${fmt(r[k],k)}</td>`).join('')}</tr>`).join('')}${[[c,b,'올해 / 작년'],[c,a,'올해 / 재작년']].map(([r,p,l])=>`<tr><td>${l} 증감률</td>${keys.map(k=>`<td class="num">${change(r[k],p[k])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${renderNonCoveredTable(nonCovered[i],m===month)}</details>`;}).reverse().join('');
 const forecast=current[2],prior=current[1],sum=current.some(r=>r.revenue===null)?null:current.reduce((s,r)=>s+r.revenue,0),old=rows.filter(r=>current.some(c=>Number(c.month.slice(0,4))-1===Number(r.month.slice(0,4))&&c.month.slice(4)===r.month.slice(4))).reduce((s,r)=>s+r.revenue,0);
 $('recentRevenueHighlights').innerHTML=[...current].reverse().map(r=>{const p=rows.find(x=>x.month===`${Number(r.month.slice(0,4))-1}${r.month.slice(4)}`);return `<div class="metric"><div class="metric-label">${r.month}${r.forecast?' 예상':''}</div><div class="metric-value">${fmt(r.revenue,'revenue')}만원</div><div class="metric-sub">전년 같은 달 ${change(r.revenue,p.revenue)}</div><div class="metric-sub">환자 연인원 ${change(r.patients,p.patients)} · 신규 ${change(r.newPatients,p.newPatients)}</div><div class="metric-sub">진료일 ${r.days}일${r.forecast?' 예정':''} (전년 ${p.days}일)</div>${r.forecast?`<div class="metric-sub">직전 달 매출 대비 ${change(r.revenue,prior.revenue)}</div><div class="metric-sub">완료 ${r.completed}일 / 예정 ${r.days}일 · 오늘 제외</div><div class="metric-sub">예측 제외: ${esc(r.excluded.join(', ')||'없음')}</div>`:''}</div>`;}).join('')+`<div class="metric"><div class="metric-label">3개월 합계 · 이번 달 예상 포함</div><div class="metric-value">${fmt(sum,'revenue')}만원</div><div class="metric-sub">전년 같은 3개월 ${change(sum,old)}</div><div class="metric-sub">최근 2개월 실적 + 이번 달 예상</div><div class="metric-sub">신규 공란·행사·휴진에 따라 예상 변동</div></div>`;
 $('recentRevenueStatus').textContent='';
 }catch(e){$('recentRevenueStatus').textContent=e.message;}}
 async function refresh(force=false){if(busy)return;if(data&&!force){render();return;}busy=true;$('recentRevenueStatus').textContent='최근 3개월 자료를 불러오는 중...';try{let res=await fetch('/api/stats/recent-revenue',{cache:'no-store'});if(!res.ok)throw Error(`최근 매출 조회 실패 (${res.status})`);data=await res.json();const month=RecentRevenue.months(data.today)[2];if($('recentClosed').dataset.month!==month){$('recentClosed').dataset.month=month;let saved;try{saved=JSON.parse(localStorage.getItem('recentRevenueSchedule:'+month)||'null');}catch{}$('recentClosed').value=saved?.closed??defaults(month);$('recentOpened').value=saved?.opened??'';$('recentExcluded').value=saved?.excluded??'';}render();}catch(e){$('recentRevenueStatus').textContent=e.message+' · 서버 재시작 후 다시 조회해 주세요.';}finally{busy=false;}}
 for(let id of ['recentClosed','recentOpened','recentExcluded'])$(id).addEventListener('change',()=>{if(data){try{const month=RecentRevenue.months(data.today)[2];for(let k of ['recentClosed','recentOpened','recentExcluded'])dates(k,month);localStorage.setItem('recentRevenueSchedule:'+month,JSON.stringify({closed:$('recentClosed').value,opened:$('recentOpened').value,excluded:$('recentExcluded').value}));}catch(e){$('recentRevenueStatus').textContent=e.message;return;}render();}});
 $('recentRevenueRefresh').addEventListener('click',()=>refresh(true));window.refreshRecentRevenue=refresh;
 $('forecast').addEventListener('toggle',()=>{
   if(!$('forecast').open)return;
   if(location.protocol==='http:'||location.protocol==='https:')refresh();
   else $('recentRevenueStatus').textContent='개발서버에서 접속하면 최근 매출 비교를 표시합니다.';
 });
})();
