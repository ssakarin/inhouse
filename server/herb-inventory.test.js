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
test("초기 등록은 기존 팩 용량을 갱신하고 설정과 실측량을 함께 저장한다",t=>{
  const {change,read,get}=setup(t);
  const id="감초";
  change({op:"supplier",name:"테스트",phone:"",channel:"문자"});
  const supplier=read().suppliers[0].id;
  change({op:"settings",id,unit:"g",min:0,pack:300});
  const initial={op:"initial",id,unit:"g",min:200,pack:600,supplier,qty:850};
  const before=read();
  assert.throws(()=>change({...initial,qty:-1}));
  assert.deepEqual(read(),before);
  change(initial);
  assert.equal(get(id).qty,850);
  assert.equal(get(id).min,200);
  assert.equal(get(id).pack,600);
  assert.equal(get(id).supplier,supplier);
  assert.equal(read().movements[0].type,"초기 등록");
  assert.throws(()=>change(initial));
  change({op:"in",id,qty:500,packs:1,pack:500});
  assert.equal(get(id).pack,600);
  change({...initial,id:"당귀",unit:"통",qty:0,pack:1,min:2});
  assert.equal(get("당귀").unit,"통");
  assert.equal(get("당귀").qty,0);
});
test("수동 입력은 역순으로 한 번씩만 취소하고 조제 기록을 건너뛰지 않는다",t=>{
  const {read,change,get,inv}=setup(t),id="감초";
  change({op:"count",id,qty:200,lot:"L1"});
  const first=read().movements[0].key;
  change({op:"손실",id,qty:15});
  const key=read().movements[0].key;
  assert.throws(()=>change({op:"undo",key:first}));
  change({op:"undo",key});
  assert.equal(get(id).qty,200);
  assert.equal(get(id).lots[0].lot,"L1");
  assert.throws(()=>change({op:"undo",key}));
  assert.ok(read().movements[1].cancelled);
  inv.complete({items:[{herb:id,grams:50}]},()=>{});
  assert.throws(()=>change({op:"undo",key:first}));
  assert.equal(get(id).qty,150);
});
test("거래처 삭제 후 입고 취소 시 주문 잔량과 이름 보존",t=>{
  const {read,change,get}=setup(t),id="감초";
  change({op:"supplier",name:"예시",phone:"",channel:"문자"});
  const supplier=read().suppliers[0].id;
  change({op:"settings",id,unit:"g",min:0,pack:500,supplier});
  change({op:"order",supplier,lines:[{id,packs:2}]});
  const order=read().orders[0].id;
  change({op:"in",order,id,qty:400});
  assert.throws(()=>change({op:"resetItem",clearHistory:true,id}));
  change({op:"in",order,id,qty:600});
  const key=read().movements[0].key;
  change({op:"deleteSupplier",supplier});
  change({op:"undo",key});
  assert.equal(read().orders[0].lines[0].received,400);
  assert.ok(!read().orders[0].closed);
  assert.equal(read().orders[0].supplierName,"예시");
  assert.equal(get(id).supplier,"");
  assert.equal(get(id).qty,400);
});
test("약장 품목은 초기화만 허용하고 별도 품목 삭제 시 이력 제거",t=>{
  const {inv,read,change,get}=setup(t),id="감초";
  change({op:"initial",id,unit:"g",qty:100,pack:30,min:20});
  const f={items:[{herb:id,grams:5}]};
  inv.complete(f,()=>{});
  assert.throws(()=>change({op:"deleteItem",clearHistory:true,id}));
  change({op:"resetItem",clearHistory:true,id});
  assert.equal(get(id).qty,null);
  assert.equal(get(id).pack,500);
  assert.equal(read().movements.length,0);
  change({op:"count",id,qty:50});
  inv.reopen(f,"return",()=>{});
  assert.equal(get(id).qty,50);
  change({op:"new",name:"별도테스트",unit:"개",pack:1,min:0});
  change({op:"count",id:"별도테스트",qty:8});
  change({op:"deleteItem",clearHistory:true,id:"별도테스트"});
  assert.equal(get("별도테스트"),undefined);
  assert.deepEqual(read().movements.map(m=>m.id),[id]);
});
test("전체 초기화는 확인 후에만 허용하고 직전 재고와 이력을 복원한다",t=>{
  const {inv,read,change,get}=setup(t),id="감초";
  change({op:"count",id,qty:300});
  const f={items:[{herb:id,grams:10}]};
  inv.complete(f,()=>{});
  const before=read();
  assert.throws(()=>change({op:"resetAll"}));
  const reset=()=>change({op:"resetAll",confirmation:"전체 초기화"});
  reset();
  assert.equal(get(id).qty,null);
  assert.equal(read().movements.length,0);
  assert.ok(read().canRestore);
  change({op:"restoreAll"});
  assert.deepEqual(read().items,before.items);
  assert.deepEqual(read().movements,before.movements);
  reset();
  change({op:"count",id,qty:5});
  assert.throws(()=>change({op:"restoreAll"}));
  inv.reopen(f,"return",()=>{});
  assert.equal(get(id).qty,5);
});
test("개별 초기화는 해당 품목의 주문·이력만 제거하며 재등록해도 복구되지 않는다",t=>{
  const {change,read,get}=setup(t);
  change({op:"supplier",name:"거래처",phone:"",channel:"전화"});
  const supplier=read().suppliers[0].id;
  const id="감초",other="당귀";
  for(const key of [id,other])change({op:"initial",id:key,unit:"g",min:100,pack:500,supplier,qty:80});
  for(const keys of [[id],[id,other]]){
    change({op:"order",supplier,lines:keys.map(id=>({id,packs:1}))});
    change({op:"in",id,order:read().orders[0].id,qty:500,price:3000});
  }
  change({op:"손실",id,qty:5});
  change({op:"undo",key:read().movements[0].key});
  const before=read();
  assert.throws(()=>change({op:"resetItem",id}));
  assert.deepEqual(read(),before);
  change({op:"resetItem",id,clearHistory:true});
  const after=read();
  assert.deepEqual(after.movements,before.movements.filter(m=>m.id===other));
  assert.deepEqual(after.orders,[{...before.orders[0],lines:[before.orders[0].lines[1]]}]);
  assert.deepEqual(after.suppliers,before.suppliers);
  assert.equal(get(id).location,before.items.find(i=>i.id===id).location);
  assert.equal(get(id).qty,null);
  change({op:"count",id,qty:10});
  assert.deepEqual(read().movements.filter(m=>m.id===id).map(m=>m.qty),[10]);
});
test("엑셀 주문 기준과 500g 기본값, 품목별 직접 설정 유지",t=>{
  const {get,change}=setup(t);
  for(const [id,min] of Object.entries({숙지황:1500,인삼:1500,황기:1000,감초:500,작약:200,백자인:500,담두시:500,지실:0})){
    const item=get(id);
    assert.equal(item.min,min,id);
    assert.equal(item.pack,500);
    assert.equal(item.qty,null);
  }
  const id="감초";
  change({op:"settings",id,unit:"g",pack:600,min:0});
  change({op:"in",id,qty:600});
  assert.equal(get(id).pack,600);
  assert.equal(get(id).min,0);
});

test("200g 팩에서도 고정 200g과 1팩 선택을 구분한다",t=>{
  const {get,change}=setup(t);
  const id="작약";
  assert.equal(get(id).fixedMinimum,true);
  for(const fixedMinimum of ["0","1"]){
    change({op:"settings",id,unit:"g",pack:200,min:200,fixedMinimum});
    assert.equal(get(id).fixedMinimum,fixedMinimum==="1");
  }
});

test("상세 화면에서 설정과 실물 잔량을 함께 저장하고 사유별 차이만 기록한다",t=>{
  const {get,change,read}=setup(t);
  const id="감초";
  change({op:"count",id,qty:1200});
  const edit={op:"adjust",id,unit:"g",pack:600,min:1200,reason:"손실",qty:900};
  change(edit);
  assert.equal(get(id).qty,900);
  assert.equal(get(id).pack,600);
  assert.equal(read().movements[0].qty,-300);
  assert.equal(read().movements[0].type,"손실");
  assert.throws(()=>change({...edit,qty:1000,pack:1000}));
  assert.equal(get(id).pack,600);
  assert.equal(get(id).qty,900);
  change({...edit,reason:"count",pack:500});
  assert.equal(read().movements.length,2);
  assert.equal(get(id).pack,500);
  change({...edit,reason:"count",qty:1100});
  assert.equal(get(id).qty,1100);
  assert.equal(read().movements[0].qty,200);
});

test("알림 기본 10종, 거래처별 일괄 주문과 중복·미지정 롤백, 입고 대기 반영",t=>{
  const {inv,read,change}=setup(t);
  for(const name of ["가상 A","가상 B"])change({op:"supplier",name,phone:"",channel:"문자"});
  const [a,b]=read().suppliers;
  for(const id of ["감초","당귀"])change({op:"count",id,qty:0});
  assert.equal(read().orderThreshold,10);
  assert.equal(inv.snapshot([]).orderCount,2);
  assert.throws(()=>change({op:"orderThreshold",threshold:0}));
  change({op:"orderThreshold",threshold:2});
  assert.equal(inv.snapshot([]).orderThreshold,2);
  const lines=read().items.filter(x=>x.recommended).map((x,k)=>({id:x.id,packs:x.recommended,supplier:k?b.id:a.id}));
  assert.throws(()=>change({op:"bulkOrder",lines:[lines[0],lines[0]]}));
  assert.throws(()=>change({op:"bulkOrder",lines:[lines[0],{...lines[1],supplier:""}]}));
  assert.equal(read().orders.length,0);
  const rev=read().rev;
  change({op:"bulkOrder",lines});
  assert.throws(()=>change({op:"bulkOrder",lines,rev}));
  assert.equal(read().orders.length,2);
  assert.equal(inv.snapshot([]).orderCount,0);
  assert.equal(inv.snapshot([]).openOrderCount,2);
  const order=read().orders[0];
  change({op:"cancelOrder",order:order.id});
  assert.equal(inv.snapshot([]).openOrderCount,1);
  assert.equal(read().orderCount,1);
});

test("직접 담은 약재와 추천은 중복 없이 합산하고 주문한 품목만 제거",t=>{
  const {inv,read,change}=setup(t);
  change({op:"supplier",name:"거래처",phone:"",channel:"문자"});
  const supplier=read().suppliers[0].id;
  const cart=(id,add=true)=>change({op:"cart",id,add});
  assert.throws(()=>cart("감초"));
  change({op:"count",id:"감초",qty:30000});
  change({op:"count",id:"당귀",qty:0});
  const need=read().items.find(i=>i.id==="당귀").recommended;
  assert.equal(read().orderCount,1);
  cart("감초");cart("당귀");cart("감초");
  assert.equal(inv.snapshot([]).orderCount,2);
  assert.equal(read().items.find(i=>i.id==="당귀").recommended,need);
  cart("당귀",false);
  assert.equal(read().orderCount,2);
  cart("당귀");
  change({op:"bulkOrder",lines:[{id:"당귀",packs:need,supplier}]});
  assert.equal(read().orderCount,1);
  assert.deepEqual(read().items.filter(i=>i.inCart).map(i=>i.id),["감초"]);
  cart("감초",false);
  assert.equal(read().orderCount,0);
});

test("재고 미등록 약재 일괄 주문 후 첫 입고 때 재고 등록",t=>{
  const {read,change}=setup(t);
  change({op:"supplier",name:"거래처",phone:"",channel:"문자"});
  const supplier=read().suppliers[0].id,id="당귀";
  const herb=()=>read().items.find(i=>i.id===id);
  change({op:"bulkOrder",lines:[{id,supplier,packs:2}]});
  assert.equal(herb().qty,null);
  assert.equal(read().orderCount,0);
  const order=read().orders[0],qty=order.lines[0].qty;
  change({op:"in",id,order:order.id,qty,expiry:"2099-12-31"});
  assert.equal(herb().qty,qty);
  assert.equal(read().orders[0].closed,"입고 완료");
});
