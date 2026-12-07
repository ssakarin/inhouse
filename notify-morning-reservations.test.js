const test = require('node:test');
const assert = require('node:assert/strict');
const { isMorning } = require('./notify-morning-reservations');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('./notify-morning-reservations'), 'utf8');

function screen(mode = 'notify', search = '') {
  let clock = '2026-12-07T08:59:59+09:00', tick;
  const classes = new Set();
  const panel = {hidden:true, children:[],get firstChild(){return this.children[0];},append(...items){this.children.push(...items);},replaceChildren(){this.children=[];}};
  const bottom = {classList:{toggle(name,on){if(on)classes.add(name);else classes.delete(name);}}};
  const window = {currentMode:mode};
  class Clock extends Date {constructor(...args){super(...(args.length?args:[clock]));}}
  vm.runInNewContext(source, {window,Date:Clock,Intl,URLSearchParams,location:{search},
    document:{head:{append(){}},createElement:tag=>({tag}),addEventListener(){},getElementById:id=>id==='notifyMorningReservations'?panel:bottom},
    setInterval(fn){tick=fn;}});
  return {panel,classes,window,at(time){clock=`2026-12-07T${time}+09:00`;tick();}};
}

test('morning reservations use Seoul time and return to alerts at 09:20', () => {
  for (const [time, expected] of [
    ['2026-12-07T08:59:59+09:00', false],
    ['2026-12-07T09:00:00+09:00', true],
    ['2026-12-07T09:19:59+09:00', true],
    ['2026-12-07T09:20:00+09:00', false],
    ['2026-12-07T21:05:00+09:00', false],
    ['2026-12-07T00:10:00Z', true]
  ]) assert.equal(isMorning(new Date(time)), expected, time);
});

test('notify enters at 09:00, retains one frame and restores alerts at 09:20', () => {
  const s=screen();
  assert.equal(s.panel.hidden,true);
  s.at('09:00:00');
  assert.equal(s.panel.hidden,false);
  assert.equal(s.classes.has('morning-reservations'),true);
  assert.equal(s.panel.children[0].src,'/reservation-week.html?today=1&embed=1');
  s.at('09:19:59');assert.equal(s.panel.children.length,1);
  s.at('09:20:00');
  assert.equal(s.panel.hidden,true);
  assert.equal(s.classes.has('morning-reservations'),false);
  assert.equal(s.panel.children.length,0);
});

test('other modes never display or load reservations, even in morning or preview', () => {
  for(const mode of ['input','doctor','receive','bed','settings']) {
    for(const search of ['', '?notifyMorningExample=1']) {
      const s=screen(mode,search);s.at('09:10:00');
      assert.equal(s.panel.hidden,true,mode);
      assert.equal(s.panel.children.length,0,mode);
      assert.equal(s.classes.has('morning-reservations'),false,mode);
    }
  }
});

test('leaving notify removes its frame; explicit example remains available outside morning', () => {
  const s=screen();s.at('09:10:00');s.window.currentMode='input';s.at('09:10:01');
  assert.equal(s.panel.children.length,0);
  const preview=screen('notify','?notifyMorningExample=1');preview.at('15:00:00');
  assert.equal(preview.panel.hidden,false);
  assert.match(preview.panel.children[0].src,/example=1/);
});
