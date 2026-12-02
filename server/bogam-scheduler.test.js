'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const calendar=require('../clinic-calendar');
const {createScheduler}=require('./bogam-scheduler');
const week=require('../reservation-week');
test('clinic dates: Monday previous Saturday; six days cross Sunday and holidays',()=>{
  assert.equal(calendar.previous('2026-11-30'),'2026-11-28');
  assert.equal(calendar.previous('2026-12-01'),'2026-11-30');
  assert.deepEqual(calendar.nextSix('2026-11-28'),['2026-11-30','2026-12-01','2026-12-02','2026-12-03','2026-12-04','2026-12-05']);
  assert.equal(calendar.isWorkday('2026-12-25'),false);
  assert.equal(calendar.isWorkday('2026-08-17'),true);
});
function fixture(options={}) {
  let saved, calls=[];
  const sync={status:()=>({enabled:true,applyEnabled:true,...options.status}),run:async body=>{calls.push(body);if(options.fail)throw Object.assign(Error(),{code:'SYNC_TIMEOUT'});return {ok:true};}};
  const scheduler=createScheduler({read:()=>saved,write:v=>{saved=v},coordinator:()=>sync,now:()=>new Date(options.at || '2026-11-30T01:30:00Z')});
  return {scheduler,calls,saved:()=>saved};
}
test('once daily, only previous workday visits, persistent attempt prevents repeat after restart',async()=>{
  const f=fixture();await Promise.all([f.scheduler.tick(),f.scheduler.tick()]);await f.scheduler.tick();
  assert.deepEqual(f.calls,[{scope:'visits',visits:{start:'2026-11-28',end:'2026-11-28'}}]);
  assert.equal(f.saved().phase,'completed');
  const restarted=createScheduler({read:f.saved,write:()=>assert.fail(),coordinator:()=>assert.fail(),now:()=>new Date('2026-11-30T01:30:40Z')});await restarted.tick();
});
test('no catchup, no Sunday, no dry-run scheduled queries, no automatic retry after failure',async()=>{
  for(const options of [{at:'2026-11-30T01:31:00Z'},{at:'2026-11-29T01:30:00Z'},{status:{applyEnabled:false}},{status:{running:true}}]) {
    const f=fixture(options);await f.scheduler.tick();assert.equal(f.calls.length,0);
  }
  const f=fixture({fail:true});await f.scheduler.tick();await f.scheduler.tick();assert.equal(f.calls.length,1);assert.equal(f.saved().code,'SYNC_TIMEOUT');
});
test('weekly counts preserve unknown dates and distinguish imported empty list; bucket boundaries',()=>{
  const data=week.summarize(['2026-11-30','2026-12-01','2026-12-02'],[{date:'2026-11-30',entries:[{time:'07:59'},{time:'08:30'},{time:'13:30'},{time:'14:00'},{time:'19:30'},{time:''}]},{date:'2026-12-01',entries:[]}]);
  assert.equal(data[0].bins[570].length,2);assert.equal(data[0].bins[810].length,0);assert.equal(data[0].bins[840].length,2);assert.equal(data[0].bins[1080].length,1);assert.equal(data[0].bins.unknown.length,1);assert.equal(data[0].total,6);
  assert.equal(data[1].known,true);assert.equal(data[1].total,0);assert.equal(data[2].known,false);
});
const {bookingWindow,createBookingScheduler}=require('./bogam-scheduler');
test('booking automation respects Seoul workdays and inclusive weekday/Saturday boundaries',()=>{
  for(const at of ['2026-11-30T00:29:00Z','2026-11-30T09:31:00Z','2026-11-28T05:01:00Z','2026-11-29T01:00:00Z','2026-12-25T01:00:00Z']) assert.equal(bookingWindow(new Date(at)),null);
  for(const at of ['2026-11-30T00:30:00Z','2026-11-30T09:30:00Z','2026-11-28T00:30:00Z','2026-11-28T05:00:00Z']) assert.ok(bookingWindow(new Date(at)));
});
test('booking automation shares one five-minute attempt across pages; requires active page and retains failed slot',async()=>{
  let at=new Date('2026-11-30T00:30:00Z'),saved,calls=0;
  const f=createBookingScheduler({read:()=>saved,write:v=>saved=v,now:()=>at,coordinator:()=>({status:()=>({enabled:true,applyEnabled:true}),run:async body=>{calls++;assert.deepEqual(body,{scope:'bookings',bookings:{start:'2026-11-30',end:'2026-12-05'}});throw Error();}})});
  await f.tick();assert.equal(calls,0);
  f.touch();f.touch();await Promise.all([f.tick(),f.tick()]);await f.tick();assert.equal(calls,1);assert.equal(saved.phase,'failed');
  at=new Date('2026-11-30T00:35:00Z');await f.tick();assert.equal(calls,1);
  f.touch();await f.tick();assert.equal(calls,2);
});

test('half-hour slots split at 09:30 and count treatment tags once per booking',()=>{
  assert.equal(week.bucket('09:29'),570);
  assert.equal(week.bucket('00:00'),570);
  assert.equal(week.bucket('18:29'),1080);
  assert.equal(week.bucket('18:30'),1080);
  assert.equal(week.bucket('23:59'),1080);
  assert.equal(week.bucket('09:30'),570);
  assert.equal(week.bucket('09:59'),570);
  assert.equal(week.bucket('10:00'),600);
  const rows=[{note:'복추 약침4'},{note:'단추 추나 약침4 약침4'},{note:'약침3'},{note:''},{note:'4번약침'},{note:'약침4 4번약침'}];
  assert.equal(week.chunaCount(rows),2);
  assert.equal(week.ultrasoundCount(rows),4);
});

test('booking automation skips the complete 10:30 slot on weekdays and Saturdays',()=>{
  for(const date of ['2026-11-30','2026-11-28']) {
    assert.ok(bookingWindow(new Date(date+'T01:29:59Z')));
    assert.equal(bookingWindow(new Date(date+'T01:30:00Z')),null);
    assert.equal(bookingWindow(new Date(date+'T01:34:59Z')),null);
    assert.ok(bookingWindow(new Date(date+'T01:35:00Z')));
  }
});

test('lunch reservations merge into 14:00 without affecting adjacent half-hours',()=>{
  assert.equal(week.bucket('12:59'),750);
  assert.equal(week.bucket('13:00'),840);
  assert.equal(week.bucket('13:30'),840);
  assert.equal(week.bucket('13:59'),840);
  assert.equal(week.bucket('14:00'),840);
  assert.equal(week.bucket('14:30'),870);
  // Weekday dates behave the same; Saturdays have no lunch break and close after 14:00.
  assert.equal(week.bucket('13:10','2026-11-30'),840);
  assert.equal(week.bucket('13:00','2026-12-05'),780);
  assert.equal(week.bucket('13:45','2026-12-05'),810);
  assert.equal(week.bucket('14:00','2026-12-05'),840);
  assert.equal(week.bucket('14:40','2026-12-05'),840);
  assert.equal(week.bucket('09:10','2026-12-05'),570);
});

test('weekday lunch rows are blocked while Saturday keeps 13:00 open until 14:00',()=>{
  assert.equal(week.lunch('2026-11-30',780),true);
  assert.equal(week.lunch('2026-11-30',810),true);
  assert.equal(week.isOpen('2026-11-30',780),false);
  assert.equal(week.isOpen('2026-11-30',1080),true);
  assert.equal(week.lunch('2026-12-05',780),false);
  assert.equal(week.isOpen('2026-12-05',810),true);
  assert.equal(week.isOpen('2026-12-05',840),true);
  assert.equal(week.isOpen('2026-12-05',870),false);
});

test('reservation range includes today when open and skips closed days',()=>{
  assert.deepEqual(calendar.includingTodaySix('2026-11-30'),['2026-11-30','2026-12-01','2026-12-02','2026-12-03','2026-12-04','2026-12-05']);
  assert.equal(calendar.includingTodaySix('2026-11-29')[0],'2026-11-30');
  assert.equal(calendar.includingTodaySix('2026-11-28')[0],'2026-11-28');
  assert.equal(calendar.includingTodaySix('2026-12-25')[0],'2026-12-26');
});

test('congestion is the higher of doctor load now and 30 min later, from earlier bookings only',()=>{
  const rows=[{}, {note:'단추'}, {note:'약침4'}, {note:'복추 4번약침'}, {note:'단추 약침4',plan:{values:{chuna:false,ultrasound:false,time:true}}}];
  assert.equal(week.slotLoad(rows),9);
  const entries=(time,n)=>Array.from({length:n},()=>({time}));
  // busy(t) = L(t-60)x0.5 + L(t-30) + L(t)x0.5, closed slots = 0
  const c=week.summarize(['2026-11-30'],[{date:'2026-11-30',entries:[...entries('10:00',5),...entries('10:30',6),...entries('11:00',6)]}])[0];
  assert.equal(week.congestion(c,600),8);    // max(5x0.5, 5 + 6x0.5)
  assert.equal(week.congestion(c,630),11.5); // max(8, 5x0.5 + 6 + 6x0.5)
  assert.equal(week.congestion(c,660),11.5); // max(11.5, 6x0.5 + 6)
  assert.equal(week.congestion(c,720),3);    // max(6x0.5, 0)
  assert.notEqual(week.congestionColor(11.9),week.congestionColor(12));
  assert.equal(week.congestionColor(12),week.congestionColor(20));
  // Opening: a 9:30 crowd turns 9:30 busy through 10:00's load, no rescaling.
  const opening=week.summarize(['2026-11-30'],[{date:'2026-11-30',entries:[...entries('09:30',6),...entries('10:00',4)]}])[0];
  assert.equal(week.congestion(opening,570),8); // max(6x0.5, 6 + 4x0.5)
  // Weekday lunch: 12:30 has no next slot; 14:00 warns through 14:30; lunch counts as 0.
  const lunch=week.summarize(['2026-11-30'],[{date:'2026-11-30',entries:[...entries('12:30',7),...entries('14:00',7)]}])[0];
  assert.equal(week.congestion(lunch,750),3.5); // 7x0.5
  assert.equal(week.congestion(lunch,840),7);   // max(7x0.5, 7)
  // Saturday has no lunch: 12:30, 13:00 and 13:30 chain normally; 14:00 is the last slot.
  const saturday=week.summarize(['2026-12-05'],[{date:'2026-12-05',entries:[...entries('12:30',3),...entries('13:00',4),...entries('13:30',2),...entries('14:00',3),...entries('14:40',1)]}])[0];
  assert.equal(saturday.bins[840].length,4);
  assert.equal(week.congestion(saturday,780),6.5); // max(3 + 4x0.5, 3x0.5 + 4 + 2x0.5)
  assert.equal(week.congestion(saturday,840),6);   // 4x0.5 + 2 + 4x0.5
});

test('four-stage colors use green below 6, yellow from 6, orange from 9, red from 12',()=>{
  assert.equal(week.congestionColor(0),'#a9d9ad');
  assert.equal(week.congestionColor(5),'#a9d9ad');
  assert.equal(week.congestionColor(6),'#f5d96a');
  assert.equal(week.congestionColor(8),'#f5d96a');
  assert.equal(week.congestionColor(9),'#EA580C');
  assert.equal(week.congestionColor(11),'#EA580C');
  assert.equal(week.congestionColor(12),'#E60012');
  assert.equal(week.congestionColor(20),'#E60012');
});

test('reservation congestion bands follow the configured full line', () => {
  assert.equal(week.congestionColor(10,10),'#E60012');
  assert.equal(week.congestionColor(7.5,10),'#EA580C');
  assert.equal(week.congestionColor(5,10),'#f5d96a');
  assert.equal(week.congestionColor(4.9,10),'#a9d9ad');
  assert.equal(week.congestionColor(12),'#E60012');
  assert.equal(week.congestionColor(11.9),'#EA580C');
});
