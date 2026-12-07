const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('index.html', 'utf8');
function setup(fixed, mode = fixed ? 'bed' : 'receive', view = fixed ? 'bed' : '') {
  const context = {Intl,isFixedBedScreen:()=>fixed,getAppView:()=>view,window:{currentMode:mode},escapeHtml:String,
    getInsuranceChipLabel:()=>'',getShortVisitTypeLabel:()=>'',renderVisitCountChip:()=>'',getHerbalFollowupLabel:()=>''};
  vm.createContext(context);
  for(const name of ['maskPatientNameForBedPopup','isBedPatientPrivacyScreen','maskPatientDisplayName','getBedNameMetaChips','getBedDetailPatientSummaryChips']) {
    const start=source.indexOf(`  function ${name}(`);
    vm.runInContext(source.slice(start,source.indexOf('\n  function ',start+1)),context);
  }
  return context;
}
test('fixed bed and its arrival popup show first and last grapheme with a middle star',()=>{
  const s=setup(true);
  for(const [name,expected] of [['홍길동','홍*동'],['남궁민수','남*수'],['John Smith','J*h'],[' Nguyễn Văn An ','N*n'],['김수','김*수'],['김','김*'],['',''],['A\u0301lex','Á*x']]) {
    assert.equal(s.maskPatientDisplayName(name),expected);
    assert.equal(s.maskPatientNameForBedPopup(name),expected);
  }
});
test('ordinary bed page and bed tab apply the same privacy display without changing other modes',()=>{
  const bed={name:'홍길동',chartNo:'987654'};
  for(const s of [setup(true),setup(false,'bed'),setup(false,'bed','bed')]) {
    assert.equal(s.maskPatientDisplayName(bed.name),'홍*동');
    assert.equal(s.getBedNameMetaChips(bed).includes('987654'),false);
    assert.equal(s.getBedDetailPatientSummaryChips(bed).includes('987654'),false);
  }
  for(const mode of ['input','receive','notify','doctor','settings']) {
    const s=setup(false,mode);
    assert.equal(s.maskPatientDisplayName(bed.name),'홍길*');
    assert.equal(s.getBedDetailPatientSummaryChips(bed).includes('987654'),true);
  }
});

test('switching from desk to bed redraws the existing detail with bed privacy',()=>{
  const s=setup(false,'input');
  let displayed='987654';
  s.window.location={hash:''};
  s.window.renderBedDetail=()=>{
    displayed=s.getBedNameMetaChips({chartNo:'987654'})+s.maskPatientDisplayName('홍길동');
  };
  s.getModeFromView=()=>'';
  s.document={getElementById:()=>({classList:{toggle(){}}}),body:{classList:{toggle(){}}},querySelectorAll:()=>[]};
  const start=source.indexOf('  function setMode(mode, updateHash = true)');
  vm.runInContext(source.slice(start,source.indexOf('\n  function ',start+1)),s);
  s.setMode('bed');
  assert.equal(s.window.currentMode,'bed');
  assert.equal(displayed,'홍*동');
});
test('fixed bed hides chart chips while other views preserve their chart and name display',()=>{
  for(const fixed of [true,false]) {
    const s=setup(fixed),bed={name:'홍길동',chartNo:'987654'};
    assert.equal(s.getBedNameMetaChips(bed).includes('987654'),!fixed);
    assert.equal(s.getBedDetailPatientSummaryChips(bed).includes('987654'),!fixed);
    if(!fixed) assert.equal(s.maskPatientDisplayName(bed.name),'홍길*');
  }
});
