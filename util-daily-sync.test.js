const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync(require('node:path').join(__dirname, 'util.html'), 'utf8');
const start = html.indexOf('  async function runDailyMetricsGoogleSheetSync(');
const hw = html.indexOf('  const HW_KIND_LABELS');
const source = html.slice(start, html.indexOf('\nconst EXERCISE', start)) + html.slice(hw, html.indexOf('</script>', hw));
const date = '2026-10-13';
const preview = '/api/handwritten-reconcile/preview';
const apply = '/api/handwritten-reconcile/apply';
const sync = '/api/google/daily-metrics-sync';

function setup({fail,confirmed=true,kind='diff',checked=true}={}) {
  const requests=[], prompts=[], nodes={};
  const $=id=>nodes[id] ??= {
    value:'',querySelectorAll:()=>[],addEventListener(event,fn){this[event]=fn;}
  };
  $('hwFileInput').files=[{text:async()=>'csv'}];
  $('googleDailyStart').value='2026-01-01';
  $('googleDailyEnd').value='2026-10-22';
  const context={
    $, dailyMetricsDateInput:$('date'), dailyMetricsSyncResult:$('result'), escapeHtml:String,
    confirm:msg=>{prompts.push(msg);return confirmed;},
    setDailyMetricsSyncStatus:(msg,kind)=>{$('status').kind=kind;},
    renderDailyMetricsSyncResult:()=>{}, clearGoogleDailyPreview:()=>{$('result').cleared=true;},
    fetch:async(url,options)=>{
      const body=JSON.parse(options.body);
      requests.push({url,body});
      if(url===fail){fail=null;return {ok:false,status:500,json:async()=>({error:'단계 실패'})};}
      const item={key:'1',kinds:[kind],checked,after:{insuredCopay:100,nonCoveredAmount:200},before:{},row:{},notes:[]};
      const data=url===preview?{date:body.date,previewId:'id',items:[item],summary:{},excelOnly:[]}:
        {ok:true,date,applied:1,patients:1,backupFile:'test'};
      return {ok:true,json:async()=>data};
    }
  };
  vm.runInNewContext(source,context);
  $('hwDateInput').value=date;
  return {$,requests,prompts,urls:()=>requests.map(r=>r.url)};
}

test('파일 선택은 대조만 실행하고 선택 반영은 한 번 확인 후 보정과 같은 날짜 시트 반영을 실행',async()=>{
  assert.doesNotMatch(html,/hwPreviewBtn|dailyMetricsSyncBtn/);
  const { $,requests,prompts,urls }=setup();
  await $('hwFileInput').change();
  assert.deepEqual(urls(),[preview]);
  assert.equal(requests[0].body.csv,'csv');
  await Promise.all([$('hwApplyBtn').click(),$('hwApplyBtn').click()]);
  assert.deepEqual(urls(),[preview,apply,sync]);
  assert.equal(prompts.length,1);
  assert.match(prompts[0],/구글시트/);
  assert.deepEqual(requests[1].body,{previewId:'id',decisions:[{key:'1',insuredCopay:100,nonCoveredAmount:200}]});
  assert.deepEqual(requests[2].body,{date});
  assert.equal($('googleDailyStart').value,date);
  assert.equal($('googleDailyEnd').value,date);
  assert.equal($('result').cleared,true);
  assert.equal($('status').kind,'good');
  assert.equal($('hwApplyBtn').disabled,true);
});

test('시트 실패 시 가져오기 날짜는 유지하고 보정 중복 없이 시트만 재시도',async()=>{
  const {$,urls}=setup({fail:sync});
  await $('hwFileInput').change();
  await $('hwApplyBtn').click();
  assert.equal($('googleDailyStart').value,'2026-01-01');
  assert.equal($('googleDailyEnd').value,'2026-10-22');
  assert.ok(!$('result').cleared);
  assert.equal($('status').kind,'error');
  assert.equal($('hwApplyBtn').textContent,'구글시트만 재시도');
  await $('hwApplyBtn').click();
  assert.deepEqual(urls(),[preview,apply,sync,sync]);
  assert.equal($('googleDailyEnd').value,date);
});

test('취소, 선택 누락, 대조 실패, 보정 실패 시 시트 전송 없음',async()=>{
  for(const opts of [{confirmed:false},{checked:false},{fail:preview},{fail:apply}]){
    const {$,urls}=setup(opts);
    await $('hwFileInput').change();
    await $('hwApplyBtn').click();
    assert.deepEqual(urls(),opts.fail===apply?[preview,apply]:[preview]);
    assert.equal($('hwDateInput').disabled,false);
    assert.equal($('hwFileInput').disabled,false);
  }
});

test('모든 행이 동일하면 확인 후 시트만 반영',async()=>{
  const {$,urls}=setup({kind:'same',checked:false});
  await $('hwFileInput').change();
  await $('hwApplyBtn').click();
  assert.deepEqual(urls(),[preview,sync]);
});
