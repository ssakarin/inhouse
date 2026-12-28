const test=require("node:test"),assert=require("node:assert/strict");
const {DatabaseSync}=require("node:sqlite");
const {createInventory}=require("./herb-inventory");
function setup(t){
  const db=new DatabaseSync(":memory:");
  t.after(()=>db.close());
  const inv=createInventory({db,encrypt:s=>s,decrypt:s=>s,check:assert.ok,herbStorage:()=>({rev:0,changes:{}})});
  const read=()=>inv.snapshot([],true);
  const change=b=>inv.change({rev:read().rev,layoutRev:0,...b});
  const get=id=>read().items.find(i=>i.id===id);
  return {inv,read,change,get};
}
test("입고, 손실, 유효기한, 폐기, 실사와 조제 저장 실패 시 롤백",t=>{
  const {inv,read,change,get}=setup(t);
  const id="감초";
  change({id,op:"in",qty:50,expiry:"2020-01-01"});
  change({id,op:"in",qty:100,expiry:"2099-01-01"});
  change({id,op:"폐기",qty:50});
  change({id,op:"손실",qty:1.25});
  assert.equal(get(id).qty,98.75);
  assert.throws(()=>change({id,op:"count",qty:2,rev:0}));
  assert.throws(()=>change({id,op:"직접 사용",qty:101}));
  assert.throws(()=>inv.complete({items:[{herb:id,grams:10}]},()=>{throw Error("rollback")}));
  assert.equal(get(id).qty,98.75);
  assert.equal(read().movements.length,4);
  change({id,op:"count",qty:75});
  assert.equal(get(id).qty,75);
});
test("주문은 입고 전 가용량을 올리지 않고 부분 입고와 잔여 취소를 구분",t=>{
  const {change,get,read}=setup(t);
  change({op:"supplier",name:"예시",phone:"",channel:"문자"});
  const supplier=read().suppliers[0].id,id="감초";
  change({op:"settings",id,unit:"g",supplier,pack:600,min:300});
  change({op:"order",supplier,lines:[{id,packs:2}]});
  const order=read().orders[0].id;
  assert.equal(get(id).qty,null);
  change({op:"in",order,id,qty:600,price:5000});
  assert.throws(()=>change({op:"in",order,id,qty:601}));
  change({op:"cancelOrder",order});
  assert.throws(()=>change({op:"in",order,id,qty:600}));
  assert.equal(get(id).qty,600);
});
test("가루 분리와 별칭 통합, 부족분 기록",t=>{
  const {change,get,read,inv}=setup(t);
  change({op:"count",id:"용골",qty:100});
  change({op:"count",id:"해표초",qty:25});
  inv.complete({items:[{herb:"오적골",grams:30},{herb:"용골가루",grams:20}]},()=>{});
  assert.equal(get("용골").qty,100);
  assert.equal(get("해표초").qty,0);
  assert.equal(read().movements.find(m=>m.id==="해표초").missing,5);
});
