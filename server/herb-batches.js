"use strict";
const {parseCareFormula}=require("../care-formula");

// 환자·차트와 독립된 예비 조제 제조 단위. 원료 차감과 상태 변경은 같은 SQLite 연결에서 처리한다.
function createBatches({db,encrypt,decrypt,inventory,check,today,valid,queue,templates}) {
  db.exec("CREATE TABLE IF NOT EXISTS herb_batches (id INTEGER PRIMARY KEY, request_id TEXT UNIQUE NOT NULL, payload TEXT NOT NULL)");
  const select=db.prepare("SELECT id,payload FROM herb_batches ORDER BY id DESC");
  const insert=db.prepare("INSERT INTO herb_batches(request_id,payload) VALUES(?,?)");
  const update=db.prepare("UPDATE herb_batches SET payload=? WHERE id=?");
  const encode=x=>encrypt(JSON.stringify(x));
  const all=()=>select.all().map(r=>({...JSON.parse(decrypt(r.payload)),id:r.id}));
  const key=id=>"batch:"+id;
  const amount=n=>Number.isSafeInteger(n)&&n>0&&n<=100000;
  const canUndoReceipt=x=>x.state==="보유" && !!x.source && x.history.at(-1)?.op==="입고" && x.history.at(-1).qty===x.left;
  function pending(){
    return all().filter(x=>x.state==="대기"||x.state==="탕전 중").map(x=>({
      key:key(x.id),batch:true,name:"예비 조제",chart:x.id,rx:x.name,brewed:x.day,rev:x.rev,
      updatedAt:x.created,preparationRev:x.preparationRev??x.created,items:x.items,checked:[],grams:x.grams,
      // 탕전 중인 약재는 이미 차감했으므로 대기 사용량에서 제외한다.
      ...(x.stockUsage?{stockTaken:true}:{}),
      ...(x.state==="탕전 중"?{brewing:true,brewStartedAt:x.brewStartedAt||x.history.at(-1)?.at,stockTaken:true,previousQty:x.previousQty}:{})
    }));
  }
  function snapshot(){
    const records=all();
    return {today:today(),templates:[...new Set([...records.filter(r=>r.source&&r.state!=="취소").map(r=>r.source),...templates()])],
      batches:records.map(({stockUsage,items,plan,memo,...r})=>({...r,canUndoReceipt:canUndoReceipt(r)}))};
  }
  function preview(source,skip){
    const f=parseCareFormula(source);
    check(!f.errors.length,f.errors[0]);
    const list=queue().filter(p=>p.key!==skip);
    const draft={items:f.items.map(x=>({...x})),stockTaken:true};
    const stock=inventory.snapshot([...list,draft],true);
    const lines=draft.items.map(line=>{
      const item=stock.items.find(x=>x.id===line.stockId);
      const free=line.stock==null?null:Math.round((line.stock-(item?.pending||0))*1000)/1000;
      return {herb:line.herb,grams:line.grams,free,required:line.stockRequired,ok:free!=null&&free>=line.stockRequired};
    });
    return {lines,ok:lines.every(l=>l.ok),name:f.name,grams:f.grams};
  }
  function change(b){
    const now=new Date().toISOString(),day=today();
    if(b.op==="preview")return preview(b.source);
    if(b.op==="create"){
      check(typeof b.requestId==="string"&&/^[a-f0-9]{32}$/.test(b.requestId));
      check(!db.prepare("SELECT 1 FROM herb_batches WHERE request_id=?").get(b.requestId),"이미 접수된 요청입니다. 목록을 확인하세요.");
      check(preview(b.source).ok,"대기분을 제외한 약재가 부족하거나 미등록 상태입니다.");
      const {name,items,grams}=parseCareFormula(b.source);
      check(!all().some(x=>x.state==="대기"&&x.name===name),"같은 이름의 예비 조제가 이미 대기 중입니다.");
      insert.run(b.requestId,encode({state:"대기",rev:1,day,created:now,name,source:b.source,items,grams,
        left:0,history:[{at:now,op:"등록"}]}));
      return;
    }
    // 이미 만들어 둔 한약: 처방과 약재 차감 없이 보유분으로 바로 등록한다.
    if(b.op==="register"){
      check(typeof b.requestId==="string"&&/^[a-f0-9]{32}$/.test(b.requestId));
      const name=typeof b.name==="string"?b.name.trim():"";
      check(name&&name.length<=55&&!/[\x00-\x1f]/.test(name),"한약 이름을 확인하세요.");
      check(amount(b.qty),"보유 수량을 확인하세요.");
      check(!db.prepare("SELECT 1 FROM herb_batches WHERE request_id=?").get(b.requestId),"이미 접수된 요청입니다. 목록을 확인하세요.");
      insert.run(b.requestId,encode({state:"보유",rev:1,day,created:now,name,source:"",items:[],grams:0,
        left:b.qty,expiry:"",history:[{at:now,op:"직접 등록",qty:b.qty}]}));
      return;
    }
    const x=all().find(r=>key(r.id)===b.key);
    check(x&&x.rev===b.rev,"다른 기기에서 변경되었습니다. 새로고침 후 확인하세요.");
    const save=(state,op,qty)=>{
      x.state=state;x.rev++;x.history.push({at:now,op,qty});
      check(update.run(encode(x),x.id).changes===1);
    };
    if(b.op==="undoReceipt"){
      check(canUndoReceipt(x),"입고 후 출고·폐기·수량 수정이 없는 예비 조제만 되돌릴 수 있습니다.");
      x.brewStartedAt??=x.history.slice().reverse().find(h=>h.op==="약재 차감")?.at;
      x.previousQty=x.left;
      x.left=0;
      return save("탕전 중","입고 취소",x.previousQty);
    }
    if(b.op==="undoPick"){
      check(x.state==="탕전 중" && x.stockUsage && b.confirmed===true,"탕전 중인 예비 조제를 다시 확인하세요.");
      return save("대기","약재 담기 완료 취소",0);
    }
    if(b.op==="cancel"){
      check(x.state==="대기");return save("취소","대기 취소",0);
    }
    if(b.op==="complete"){
      check(x.state==="대기"&&b.complete===true&&Array.isArray(b.checked)&&b.checked.length===x.items.length&&
        x.items.every((_,i)=>b.checked.includes(i)),"모든 약재를 확인하세요.");
      x.brewStartedAt=now;
      if(x.stockUsage)return save("탕전 중","기존 차감 유지",0);
      check(preview(x.source,b.key).ok,"환자 조제 대기분을 제외한 약재가 부족합니다. 약장을 확인하세요.");
      inventory.complete(x,()=>{
        check(x.stockUsage.every(u=>!u.missing),"약재가 부족해 차감하지 않았습니다.");
        save("탕전 중","약재 차감",0);
      });
      return;
    }
    if(b.op==="receive"){
      const qty=b.qty;
      check(x.state==="탕전 중"&&amount(qty),"실제 완성 수량을 확인하세요.");
      check(b.expiry===undefined||(valid(b.expiry)&&b.expiry>=day),"사용기한을 확인하세요.");
      delete x.previousQty;
      x.left=qty;x.expiry=b.expiry??x.expiry??"";return save("보유","입고",qty);
    }
    if(b.op==="adjust"){
      check(x.state==="보유"&&(amount(b.qty)||b.qty===0),"보유 수량을 확인하세요.");
      const diff=b.qty-x.left;
      if(!diff)return;
      x.left=b.qty;
      return save(x.left?"보유":"소진","수량 수정",diff);
    }
    if(b.op==="discardBrew"){
      check(x.state==="탕전 중" && typeof b.remake==="boolean","탕전 중인 예비 조제의 폐기 방식을 확인하세요.");
      if(!b.remake)return save("폐기","탕전분 폐기 후 종료",0);
      delete x.stockUsage;
      delete x.previousQty;
      delete x.brewStartedAt;
      delete x.expiry;
      x.preparationRev=x.rev+1;
      return save("대기","탕전분 폐기 후 재조제",0);
    }
    check(["issue","discard"].includes(b.op)&&x.state==="보유"&&amount(b.qty)&&b.qty<=x.left,"보유 수량을 확인하세요.");
    check(b.op==="discard"||!x.expiry||day<=x.expiry,"사용기한이 지난 약은 출고할 수 없습니다.");
    x.left-=b.qty;
    save(x.left?"보유":"소진",b.op==="issue"?"출고":"폐기",b.qty);
  }
  return {pending,snapshot,change};
}
module.exports={createBatches};
