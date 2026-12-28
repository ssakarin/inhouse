"use strict";
const {randomUUID}=require("node:crypto");
const {storageLayout}=require("../herb-locations");
const norm=s=>s.normalize("NFC").replace(/\s+/g,"").replace(/（/g,"(").replace(/）/g,")");
const round=n=>Math.round(n*1000)/1000;
const total=lots=>round(lots.reduce((s,l)=>s+l.qty,0));
const today=()=>new Date(Date.now()+9*3600000).toISOString().slice(0,10);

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

function createInventory({db,encrypt,decrypt,check,herbStorage}){
  db.exec("CREATE TABLE IF NOT EXISTS herb_inventory (id INTEGER PRIMARY KEY,payload TEXT NOT NULL);"+
    "CREATE TABLE IF NOT EXISTS herb_movements (id INTEGER PRIMARY KEY,payload TEXT NOT NULL)");
  const get=db.prepare("SELECT payload FROM herb_inventory WHERE id=1");
  const put=db.prepare("INSERT OR REPLACE INTO herb_inventory VALUES(1,?)");
  const log=db.prepare("INSERT INTO herb_movements(payload) VALUES(?)");
  const journal=db.prepare("SELECT payload FROM herb_movements ORDER BY id DESC");
  const decode=row=>JSON.parse(decrypt(row.payload));
  const encode=data=>encrypt(JSON.stringify(data));
  function read(){
    const row=get.get();
    const state=row?decode(row):{rev:0,items:{},suppliers:[],orders:[]};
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
    return ctx.state.items[id]??={name:ctx.names.get(id)||id,unit:"g",pack:0,min:0,registered:false,lots:[],supplier:""};
  }
  function available(item){
    return total(item.lots.filter(l=>!l.expiry||l.expiry>=today()));
  }
  function event(id,item,type,qty,extra={}){
    log.run(encode({id,type,qty,balance:item.registered?total(item.lots):null,at:new Date().toISOString(),...extra}));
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
  function change(b){
    transaction(ctx=>{
      const {state}=ctx;
      check(b.rev===state.rev&&b.layoutRev===herbStorage().rev,"다른 기기에서 변경했습니다. 최신 목록을 확인하고 다시 입력하세요.");
      const note=text(b.note||"");
      const actor=text(b.actor||"",40);
      const supplier=state.suppliers.find(s=>s.id===b.supplier);
      if(b.op==="supplier"){
        const name=text(b.name,50),phone=text(b.phone,30);
        check(name&&/^[+0-9 -]*$/.test(phone)&&["카톡","문자","전화"].includes(b.channel),"거래처와 연락처를 확인하세요.");
        const data={name,phone,channel:b.channel};
        if(supplier)Object.assign(supplier,data);
        else state.suppliers.push({...data,id:randomUUID()});
        return;
      }
      if(b.op==="order"){
        check(supplier&&Array.isArray(b.lines)&&b.lines.length&&b.lines.length<=500,"거래처와 주문 품목을 선택하세요.");
        const seen=new Set();
        const lines=b.lines.map(line=>{
          const item=itemFor(ctx,line.id);
          check(!seen.has(line.id)&&item.supplier===supplier.id,"거래처나 중복 품목을 확인하세요.");
          seen.add(line.id);
          const packs=quantity(line.packs,1),pack=item.pack||1;
          check(Number.isInteger(packs),"포장 수량을 확인하세요.");
          return {id:line.id,packs,pack,qty:quantity(round(packs*pack)),received:0};
        });
        state.orders.unshift({id:randomUUID(),date:today(),supplier:supplier.id,lines,actor});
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
      const initial=b.op==="initial";
      if(initial)check(!item.registered,"이미 초기 등록한 약재입니다.");
      if(b.op==="settings"||b.op==="new"||initial){
        check(["g","팩","통","개"].includes(b.unit)&&(!item.registered||item.unit===b.unit),"등록한 품목의 단위는 변경할 수 없습니다.");
        check(!b.supplier||supplier);
        check(!state.orders.some(o=>!o.closed&&o.lines.some(l=>l.id===id))||item.unit===b.unit);
        item.unit=b.unit;item.pack=quantity(b.pack);item.min=quantity(b.min);item.supplier=b.supplier||"";
        if(item.unit!=="g")check(Number.isInteger(item.pack)&&Number.isInteger(item.min));
        if(!initial)return;
      }
      const qty=quantity(b.qty,b.op==="count"||initial?0:0.001);
      if(b.op==="count"&&!item.registered&&item.unit==="g"&&b.packs>0&&!item.pack)
        item.pack=quantity(Number(b.pack),0.001);
      if(item.unit!=="g")check(Number.isInteger(qty),"개수는 정수로 입력하세요.");
      const meta={note,actor};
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
          formula.stockUsage.push({id,...result});
          event(id,item,"조제",round(result.missing-qty),{requested:qty,missing:result.missing,used:result.used});
        }
      }
      save();
    });
  }
  function reopen(formula,mode,save){
    transaction(ctx=>{
      if(mode==="return"&&formula.stockUsage){
        for(const {id,used} of formula.stockUsage){
          const item=itemFor(ctx,id);
          for(const lot of used){
            const prior=item.lots.find(l=>l.key===lot.key);
            if(prior)prior.qty=round(prior.qty+lot.qty);
            else item.lots.push({...lot});
          }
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
    const result={rev:state.rev,layoutRev:herbStorage().rev};
    if(!full)return result;
    result.items=Array.from(names,([id,name])=>{
      const item=state.items[id]||{unit:"g",pack:0,min:0,lots:[],supplier:""};
      return {...item,id,name,location:layout.display(name),pending:pending.get(id)||0,
        qty:item.registered?available(item):null,physical:item.registered?total(item.lots):null};
    });
    result.orders=state.orders;result.suppliers=state.suppliers;
    result.movements=[];
    for(const row of journal.iterate()){
      const {used,...entry}=decode(row);
      result.movements.push(entry);
    }
    return result;
  }
  return {change,snapshot,complete,reopen};
}
module.exports={createInventory,catalog};
