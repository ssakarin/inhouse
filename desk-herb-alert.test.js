const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {createPreparationHandler} = require('./server/preparation');

test('desk summary omits prescriptions and excludes brewing batches', async () => {
  let result;
  const care = {
    preparationQueue: () => [{chart:'private'}, {brewing:true}, {awaitingShipment:true}],
    inventory: {snapshot: () => ({orderCount:9, orderThreshold:8, rev:1})}
  };
  await createPreparationHandler({care, jsonResponse: (_, status, body) => {result = body;}})(
    {method:'GET', url:'/api/preparation?view=desk'}, {});
  assert.deepEqual(result, {brewing:true, shipping:true, waiting:1, inventory:{orderCount:9, orderThreshold:8}});
});

test('desk shows pending and low stock independently and clears resolved alerts', async () => {
  const html = fs.readFileSync(require.resolve('./index.html'),'utf8');
  let refresh, data, active, orange, green;
  const button = {textContent:"한약",classList:{toggle:(name, flag)=>{if(name==="herb-alert")active=flag;else if(name==="herb-brewing")orange=flag;else green=flag;}}};
  const document = {hidden:true, querySelector:()=>button, addEventListener(){}};
  vm.runInNewContext(html.slice(html.indexOf('function startDeskHerbAlerts()'),html.indexOf("document.addEventListener('DOMContentLoaded', startDeskHerbAlerts)"))+'startDeskHerbAlerts();',{
    getAppView:()=> 'desk', document, window:{setInterval:fn=>{refresh=fn;}}, AbortSignal,
    fetch:async()=>({ok:true,json:async()=>data})
  });
  document.hidden=false;
  for (const [waiting,orderCount,orderThreshold,expected] of [
    [1,9,undefined,true],[2,10,undefined,true],[0,10,undefined,true],
    [0,4,4,true],[0,10,11,false]
  ]) {
    data={waiting,brewing:true,inventory:{orderCount,orderThreshold}};
    await refresh();
    assert.equal(button.textContent,"한약");
    assert.equal(active,expected);
    assert.equal(orange,!expected);
  }
  data={waiting:0,shipping:true,brewing:false,inventory:{orderCount:0}};
  await refresh();
  assert.ok(green&&!orange&&!active);
  data.shipping=false;
  await refresh();
  assert.ok(!green&&!orange&&!active);
});

test('stock tab shows shortages and outstanding orders until resolved', () => {
  const html = fs.readFileSync(require.resolve('./preparation.html'),'utf8');
  const tab = {classList:{toggle:(_,flag)=>{tab.highlight=flag;}}};
  const update = vm.runInNewContext('('+html.slice(html.indexOf('function updateStockTab('),html.indexOf('const screens={'))+')', {$:()=>tab});
  for (const [orderCount,openOrderCount,label,highlight] of [
    [3,0,'약재 · 부족 3종',false],[10,0,'약재 · 부족 10종',true],
    [3,2,'약재 · 부족 3종 · 주문 중 2건',true],[0,1,'약재 · 주문 중 1건',true],[0,0,'약재',false]
  ]) {
    update({orderCount,openOrderCount});
    assert.equal(tab.textContent,label);
    assert.equal(tab.highlight,highlight);
  }
});

test('조제 탭은 환자와 예비 조제의 모든 진행 단계를 한 번씩 합산한다', () => {
  const html=fs.readFileSync(require.resolve('./preparation.html'),'utf8');
  const prepTab={classList:{toggle:(_,flag)=>{prepTab.highlight=flag;}}}, count={};
  const update=vm.runInNewContext('('+html.slice(html.indexOf('function updatePrepTab('),html.indexOf('function render() {',html.indexOf('function updatePrepTab(')))+')',{$:id=>({prepTab,count})[id]});
  update([{}, {batch:true}, {brewing:true}, {batch:true,brewing:true}, {awaitingShipment:true}]);
  assert.equal(prepTab.textContent,'조제 5');
  assert.equal(count.textContent,'조제 대기 2건 · 탕전 중 2건 · 발송 대기 1건');
  for(const item of [{brewing:true},{batch:true,brewing:true},{awaitingShipment:true}]){
    update([item]);
    assert.equal(prepTab.textContent,'조제 1');
    assert.ok(prepTab.highlight);
  }
  update([]);
  assert.equal(prepTab.textContent,'조제');
  assert.equal(prepTab.highlight,false);
});
