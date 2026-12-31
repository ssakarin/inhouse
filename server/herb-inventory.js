"use strict";
const {randomUUID}=require("node:crypto");
const {storageLayout}=require("../herb-locations");
const norm=s=>s.normalize("NFC").replace(/\s+/g,"").replace(/（/g,"(").replace(/）/g,")");
const round=n=>Math.round(n*1000)/1000;
const total=lots=>round(lots.reduce((s,l)=>s+l.qty,0));
const today=()=>new Date(Date.now()+9*3600000).toISOString().slice(0,10);

// 약재재고_정렬 범례: 숫자는 팩 수, 1/2은 고정 200g. 중복은 높은 기준 적용.
const minimums=require("./herb-minimums.json");
function applyDefaults(id,item){
  if(item.unit==="g"&&!item.defaultsApplied){
    item.pack ||= 500;
    const rule=Object.hasOwn(minimums,id)?minimums[id]:0;
    if(!item.min){
      item.fixedMinimum=rule===0.5;
      item.min=item.fixedMinimum?200:round(rule*item.pack);
    }
    item.defaultsApplied=true;
  }
  return item;
}
function blankItem(id){
  return applyDefaults(id,{unit:"g",lots:[],supplier:"",registered:false});
}

function catalog(layout,items){
  const names=new Map(), keys=new Map();
  for(const [code,labels] of layout.byCode){
    for(const name of labels){
      const id=norm(name);
      names.set(id,name);
      keys.set(code+"|"+name,id);
    }
  }
  for(const [id,item] of Object.entries(items))names.set(id,item.name);
  function identify(name){
    const key=norm(name);
    if(names.has(key))return key;
    // 가루는 일반품과 혼용하지 않는다.
    const powder=/^\(가루\)(.+)$/.exec(key)||/^(.+?)(?:\(가루\)|가루)$/.exec(key);
    if(powder)return powder[1]+"가루";
    const ids=new Set(layout.resolve(name).map(k=>keys.get(k)));
    return ids.size===1?[...ids][0]:key;
  }
  return {names,identify};
}

function createInventory({db,encrypt,decrypt,check,herbStorage,updateHerbStorage}){
  db.exec("CREATE TABLE IF NOT EXISTS herb_inventory (id INTEGER PRIMARY KEY,payload TEXT NOT NULL);"+
    "CREATE TABLE IF NOT EXISTS herb_movements (id INTEGER PRIMARY KEY,payload TEXT NOT NULL)");
  const get=db.prepare("SELECT payload FROM herb_inventory WHERE id=1");
  const put=db.prepare("INSERT OR REPLACE INTO herb_inventory VALUES(1,?)");
  const log=db.prepare("INSERT INTO herb_movements(payload) VALUES(?)");
  const journal=db.prepare("SELECT id,payload FROM herb_movements ORDER BY id DESC");
  const decode=row=>JSON.parse(decrypt(row.payload));
  const encode=data=>encrypt(JSON.stringify(data));
  function read(){
    const row=get.get();
    const state=row?decode(row):{rev:0,items:{},suppliers:[],orders:[]};
    for(const [id,item] of Object.entries(state.items))applyDefaults(id,item);
    const layout=storageLayout(herbStorage().changes);
    return {state,layout,...catalog(layout,state.items)};
  }
  function transaction(fn){
    db.exec("SAVEPOINT inventory_write");
    try{
      const ctx=read();
      const result=fn(ctx);
      ctx.state.rev++;
      put.run(encode(ctx.state));
      db.exec("RELEASE inventory_write");
      return result;
    }catch(e){
      db.exec("ROLLBACK TO inventory_write; RELEASE inventory_write");
      throw e;
    }
  }
  function itemFor(ctx,id){
    check(typeof id==="string" && id && !Object.hasOwn(Object.prototype,id) && id.length<=100 && !/[|<>\x00-\x1f]/.test(id),"약재명을 확인하세요.");
    return ctx.state.items[id]??={name:ctx.names.get(id)||id,...blankItem(id)};
  }
  function available(item){
    return total(item.lots.filter(l=>!l.expiry||l.expiry>=today()));
  }
  function event(id,item,type,qty,extra={}){
    log.run(encode({id,name:item.name,unit:item.unit,type,qty,balance:item.registered?total(item.lots):null,at:new Date().toISOString(),...extra}));
  }
  function quantity(n,min=0){
    check(Number.isFinite(n)&&n>=min&&n<=1e8&&round(n)===n,"수량은 소수점 셋째 자리까지 입력하세요.");
    return n;
  }
  function text(s,max=120){
    check(typeof s==="string"&&s.length<=max,"입력 길이를 확인하세요.");
    return s.trim();
  }
  function receive(item,qty,b){
    const expiry=text(b.expiry||"",10);
    check(!expiry||(/^\d{4}-\d\d-\d\d$/.test(expiry)&&Number.isFinite(Date.parse(expiry))&&new Date(expiry).toISOString().slice(0,10)===expiry),"기한을 확인하세요.");
    const lot={key:randomUUID(),qty,expiry,lot:text(b.lot||"",60),price:quantity(b.price??0),date:today()};
    if(qty)item.lots.push(lot);
    item.registered=true;
    return lot;
  }
  function consume(item,qty,discard=false){
    let left=qty;
    const used=[];
    const day=today();
    for(const lot of [...item.lots].sort((a,b)=>(a.expiry||"9999").localeCompare(b.expiry||"9999"))){
      if(!left)break;
      if(!discard&&lot.expiry&&lot.expiry<day)continue;
      const amount=Math.min(lot.qty,left);
      used.push({...lot,qty:amount});
      lot.qty=round(lot.qty-amount);
      left=round(left-amount);
    }
    item.lots=item.lots.filter(l=>l.qty>0);
    return {used,missing:left};
  }
  const onShelf=(ctx,id)=>Array.from(ctx.layout.byCode.values()).some(labels=>labels.some(n=>norm(n)===id));
  function journalRows(state){
    const seen=new Set(),cancelled=new Set(),rows=[];
    for(const row of journal.iterate()){
      const m=decode(row);
      if(m.undoOf)cancelled.add(m.undoOf);
      m.key=row.id;
      m.cancelled=cancelled.has(row.id);
      // 이전 버전의 입고는 마지막 묶음과 일치할 때만 수량을 복원할 수 있다.
      if(!m.before&&m.type==="입고"&&!seen.has(m.id)&&!m.cancelled){
        const lots=state.items[m.id]?.lots, last=lots?.at(-1);
        if(last&&last.qty===m.qty&&last.lot===m.lot&&last.expiry===m.expiry&&last.price===m.price)
          m.before={lots:lots.slice(0,-1),registered:true};
      }
      m.canUndo=!m.undoOf&&!m.cancelled&&!seen.has(m.id)&&
        !!(m.before||(["직접 사용","손실","폐기","반품"].includes(m.type)&&m.used));
      if(!m.undoOf&&!m.cancelled)seen.add(m.id);
      rows.push(m);
    }
    return rows;
  }
  function restoreLots(item,lots){
    for(const lot of lots){
      const prior=item.lots.find(l=>l.key===lot.key);
      if(prior)prior.qty=round(prior.qty+lot.qty);
      else item.lots.push({...lot});
    }
  }
  function undo(ctx,b){
    const m=journalRows(ctx.state).find(x=>x.key===b.key);
    check(m?.canUndo,"이 약재의 최근 수동 기록부터 취소하세요.");
    const item=itemFor(ctx,m.id);
    if(m.order){
      const order=ctx.state.orders.find(o=>o.id===m.order);
      const line=order?.lines.find(l=>l.id===m.id);
      check(line&&line.received>=m.qty,"주문 내역을 확인하세요.");
      line.received=round(line.received-m.qty);
      if(order.closed==="입고 완료")delete order.closed;
    }
    if(m.before){
      item.lots=m.before.lots;
      item.registered=m.before.registered;
      if(!item.registered)delete item.inCart;
    }else restoreLots(item,m.used);
    event(m.id,item,m.type+" 취소",-m.qty,{undoOf:m.key,note:text(b.note||"")});
  }
  function resetAll(state,b){
    check(b.confirmation==="전체 초기화","확인 문구를 입력하세요.");
    // 1번은 현재 재고, 나머지는 예약 백업에도 포함되는 암호화된 초기화 전 사본이다.
    const backup=encode({state,at:new Date().toISOString(),rows:journal.all().map(r=>[r.id,decode(r)])});
    const id=db.prepare("SELECT COALESCE(MAX(id),1)+1 AS id FROM herb_inventory").get().id;
    db.prepare("INSERT INTO herb_inventory VALUES(?,?)").run(id,backup);
    db.exec("DELETE FROM herb_movements");
    Object.assign(state,{items:{},orders:[],suppliers:[],epoch:randomUUID(),versions:{},restore:{id,rev:state.rev+1}});
  }
  function restoreAll(state){
    check(state.restore?.rev===state.rev,"초기화 이후 변경이 있어 복원할 수 없습니다.");
    const backup=decode(db.prepare("SELECT payload FROM herb_inventory WHERE id=?").get(state.restore.id));
    const insert=db.prepare("INSERT INTO herb_movements(id,payload) VALUES(?,?)");
    for(const [id,m] of backup.rows)insert.run(id,encode(m));
    const rev=state.rev;
    for(const k of Object.keys(state))delete state[k];
    Object.assign(state,backup.state,{rev});
    delete state.restore;
  }
  function change(b){
    transaction(ctx=>{
      const {state}=ctx;
      check(b.rev===state.rev&&b.layoutRev===herbStorage().rev,"다른 기기에서 변경했습니다. 최신 목록을 확인하고 다시 입력하세요.");
      const note=text(b.note||"");
      const actor=text(b.actor||"",40);
      const supplier=state.suppliers.find(s=>s.id===b.supplier);
      if(b.op==="resetAll")return resetAll(state,b);
      if(b.op==="restoreAll")return restoreAll(state);
      if(b.op==="undo")return undo(ctx,b);
      if(b.op==="deleteSupplier"){
        check(supplier,"거래처를 확인하세요.");
        for(const order of state.orders)if(order.supplier===supplier.id)order.supplierName=supplier.name;
        for(const item of Object.values(state.items))if(item.supplier===supplier.id)item.supplier="";
        state.suppliers=state.suppliers.filter(s=>s!==supplier);
        return;
      }
      if(b.op==="supplier"){
        const name=text(b.name,50),phone=text(b.phone,30);
        check(name&&/^[+0-9 -]*$/.test(phone)&&["카톡","문자","전화"].includes(b.channel),"거래처와 연락처를 확인하세요.");
        const data={name,phone,channel:b.channel};
        if(supplier)Object.assign(supplier,data);
        else state.suppliers.push({...data,id:randomUUID()});
        return;
      }
      if(b.op==="orderThreshold"){
        check(Number.isInteger(b.threshold)&&b.threshold>=1&&b.threshold<=999,"알림 기준은 1~999종으로 입력하세요.");
        state.orderThreshold=b.threshold;
        return;
      }
      if(b.op==="order"||b.op==="bulkOrder"){
        const bulk=b.op==="bulkOrder";
        check(Array.isArray(b.lines)&&b.lines.length&&b.lines.length<=1000,"주문 품목을 선택하세요.");
        const seen=new Set(),groups=new Map();
        for(const line of b.lines){
          check(line&&typeof line.id==="string"&&ctx.names.has(line.id)&&!seen.has(line.id),"등록 품목과 중복 여부를 확인하세요.");
          seen.add(line.id);
          const item=itemFor(ctx,line.id);
          const vendor=bulk?state.suppliers.find(s=>s.id===line.supplier):supplier;
          check(vendor&&(bulk||item.supplier===vendor.id),"주문 거래처를 확인하세요.");
          const packs=quantity(line.packs,1),pack=item.pack||1;
          check(Number.isInteger(packs),"포장 수량을 확인하세요.");
          if(!groups.has(vendor.id))groups.set(vendor.id,[]);
          groups.get(vendor.id).push({id:line.id,packs,pack,qty:quantity(round(packs*pack)),received:0});
        }
        for(const id of seen)delete state.items[id].inCart;
        for(const [id,lines] of groups)state.orders.unshift({id:randomUUID(),date:today(),supplier:id,lines,actor});
        return;
      }
      const order=state.orders.find(o=>o.id===b.order);
      if(b.op==="cancelOrder"){
        check(order&&!order.closed);
        order.closed="잔여 취소";return;
      }
      const id=b.op==="new"?ctx.identify(text(b.name,40)):b.id;
      check(ctx.names.has(id)||b.op==="new","약재 목록을 새로고침하세요.");
      if(b.op==="new")check(!ctx.names.has(id),"이미 등록된 약재입니다.");
      const item=itemFor(ctx,id);
      if(b.op==="cart"){
        check(item.registered&&typeof b.add==="boolean","재고를 먼저 등록하세요.");
        if(b.add)item.inCart=true;
        else delete item.inCart;
        return;
      }
      if(b.op==="resetItem"||b.op==="deleteItem"){
        check(b.clearHistory===true,"기록 삭제 범위가 변경되었습니다. 새로고침 후 다시 확인하세요.");
        const remove=b.op==="deleteItem";
        check(!remove||!onShelf(ctx,id),"약장에 있는 품목은 삭제할 수 없습니다.");
        check(!state.orders.some(o=>!o.closed&&o.lines.some(l=>l.id===id&&l.received<l.qty)),"먼저 입고 대기 중인 주문을 처리하세요.");
        for(const order of state.orders)order.lines=order.lines.filter(line=>line.id!==id);
        state.orders=state.orders.filter(order=>order.lines.length);
        // 암호화된 이력은 품목을 확인한 뒤 일치하는 행만 같은 트랜잭션에서 삭제한다.
        const keys=[];
        for(const row of journal.iterate())if(decode(row).id===id)keys.push(row.id);
        const erase=db.prepare("DELETE FROM herb_movements WHERE id=?");
        for(const key of keys)erase.run(key);
        (state.versions??={})[id]=randomUUID();
        delete state.items[id];
        if(!remove)itemFor(ctx,id);
        return;
      }
      if(b.op==="new"&&b.locationCode){
        const code=b.locationCode;
        const names=ctx.layout.byCode.get(code);
        check(names,"보관 위치를 확인하세요.");
        const name=text(b.name,40);
        item.name=norm(name)===id?name:id;
        updateHerbStorage({code,names:[...names,item.name],rev:b.layoutRev});
      }
      const initial=b.op==="initial";
      if(initial)check(!item.registered,"이미 초기 등록한 약재입니다.");
      const adjusting=b.op==="adjust";
      if(b.op==="settings"||b.op==="new"||initial||adjusting){
        check(["g","팩","통","개"].includes(b.unit)&&(!item.registered||item.unit===b.unit),"등록한 품목의 단위는 변경할 수 없습니다.");
        check(!b.supplier||supplier);
        check(!state.orders.some(o=>!o.closed&&o.lines.some(l=>l.id===id))||item.unit===b.unit);
        item.defaultsApplied=true;item.unit=b.unit;item.pack=quantity(b.pack);item.min=quantity(b.min);item.supplier=b.supplier||"";
        if(item.unit==="g"&&item.min===200)item.fixedMinimum=b.fixedMinimum!=="0";
        else delete item.fixedMinimum;
        if(item.unit!=="g")check(Number.isInteger(item.pack)&&Number.isInteger(item.min));
        if(adjusting){
          check(item.registered&&["count","직접 사용","손실","폐기","반품"].includes(b.reason),"조정 사유를 확인하세요.");
          const decrease=round(total(item.lots)-quantity(b.qty));
          if(b.reason!=="count")check(decrease>0,"잔량이 줄어든 경우에만 선택할 수 있습니다.");
          if(!decrease)return;
          b={...b,op:b.reason,qty:b.reason==="count"?b.qty:decrease};
        }else if(!initial)return;
      }
      const qty=quantity(b.qty,b.op==="count"||initial?0:0.001);
      if(b.op==="count"&&!item.registered&&item.unit==="g"&&b.packs>0&&!item.pack)
        item.pack=quantity(Number(b.pack),0.001);
      if(item.unit!=="g")check(Number.isInteger(qty),"개수는 정수로 입력하세요.");
      const meta={note,actor,before:{lots:structuredClone(item.lots),registered:item.registered}};
      if(b.op==="in"){
        if(b.order){
          const line=order?.lines.find(l=>l.id===id);
          check(line&&!order.closed&&round(line.received+qty)<=line.qty,"미입고 수량을 확인하세요.");
          line.received=round(line.received+qty);
          if(order.lines.every(l=>l.received===l.qty))order.closed="입고 완료";
          meta.order=order.id;
        }
        const lot=receive(item,qty,b);
        event(id,item,"입고",qty,{...meta,lot:lot.lot,expiry:lot.expiry,price:lot.price,supplier:order?.supplier||item.supplier});
      }else if(b.op==="count"||initial){
        const diff=round(qty-total(item.lots));
        const type=item.registered?"실사":"초기 등록";
        if(diff<0)meta.used=consume(item,-diff,true).used;
        else receive(item,diff,b);
        event(id,item,type,diff,meta);
      }else{
        check(["직접 사용","손실","폐기","반품"].includes(b.op));
        const result=consume(item,qty,b.op!=="직접 사용");
        check(!result.missing,"사용 가능한 재고를 초과했습니다.");
        event(id,item,b.op,-qty,{...meta,used:result.used});
      }
    });
  }
  // 조제 기록과 출고를 같은 SQLite 저장점에서 확정한다.
  function complete(formula,save){
    transaction(ctx=>{
      if(!formula.stockUsage){
        formula.stockUsage=[];
        for(const line of formula.items){
          const id=ctx.identify(line.herb),item=itemFor(ctx,id);
          const qty=line.grams;
          const result=item.registered&&item.unit==="g"?consume(item,qty):{used:[],missing:qty};
          formula.stockUsage.push({id,...result,epoch:ctx.state.epoch,version:ctx.state.versions?.[id]});
          event(id,item,"조제",round(result.missing-qty),{requested:qty,missing:result.missing,used:result.used});
        }
      }
      save();
    });
  }
  function reopen(formula,mode,save){
    transaction(ctx=>{
      if(mode==="return"&&formula.stockUsage){
        for(const {id,used,epoch,version} of formula.stockUsage){
          if(epoch!==ctx.state.epoch||version!==ctx.state.versions?.[id])continue;
          const item=itemFor(ctx,id);
          restoreLots(item,used);
          event(id,item,"조제 반환",total(used));
        }
        delete formula.stockUsage;
      }
      save();
    });
  }
  function snapshot(queue,full=false){
    const ctx=read(),{state,layout,names,identify}=ctx;
    const pending=new Map();
    for(const p of queue){
      const required=new Map();
      for(const line of p.items){
        const id=identify(line.herb);
        if(!p.stockTaken)pending.set(id,round((pending.get(id)||0)+line.grams));
        const item=state.items[id];
        line.stock=item?.registered&&item.unit==="g"?available(item):null;
        line.stockId=id;
        required.set(id,round((required.get(id)||0)+line.grams));
      }
      for(const line of p.items)line.stockRequired=required.get(line.stockId);
    }
    const incoming=new Map();
    for(const o of state.orders)if(!o.closed)for(const l of o.lines)
      incoming.set(l.id,round((incoming.get(l.id)||0)+l.qty-l.received));
    const recommendations=new Map();
    for(const [id,item] of Object.entries(state.items)){
      if(!item.registered)continue;
      const need=round((item.min||0)+(pending.get(id)||0)-available(item)-(incoming.get(id)||0));
      if(item.inCart)recommendations.set(id,1);
      if(need>=0)recommendations.set(id,Math.ceil(round(need+0.001)/(item.pack||1)));
    }
    const result={rev:state.rev,layoutRev:herbStorage().rev,orderThreshold:state.orderThreshold??10,
      orderCount:recommendations.size,openOrderCount:state.orders.filter(order=>!order.closed).length};
    if(!full)return result;
    result.minimums=minimums;
    result.items=Array.from(names,([id,name])=>{
      const item=state.items[id]||blankItem(id);
      return {...item,id,name,recommended:recommendations.get(id)||0,canDelete:!onShelf(ctx,id),location:layout.display(name),pending:pending.get(id)||0,
        qty:item.registered?available(item):null,physical:item.registered?total(item.lots):null};
    });
    result.orders=state.orders;result.suppliers=state.suppliers;
    result.canRestore=state.restore?.rev===state.rev;
    result.movements=journalRows(state).map(({used,before,...entry})=>entry);
    return result;
  }
  return {change,snapshot,complete,reopen};
}
module.exports={createInventory,catalog};
