"use strict";

// 조제 화면에서는 조제 확인, 약재 위치와 재고만 저장한다.
function createPreparationHandler({care, readJson, jsonResponse}) {
  return async function handlePreparation(req, res) {
    const send = (status, body) => { jsonResponse(res, status, body); return true; };
    try {
      if (req.method === "POST") {
        if (req.headers["x-care"] !== "1" || req.headers["sec-fetch-site"] === "cross-site" ||
            (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host))
          return send(403, {error:"허용되지 않은 요청입니다."});
        const body=await readJson(req);
        if(body?.action==="inventory"){
          care.inventory.change(body);
          return send(200,care.inventory.snapshot(care.preparationQueue(),true));
        }
        if(body?.action==="updateHerbStorage")return send(200,{storage:care.updateHerbStorage(body)});
        if(body?.action==="batch"){
          const preview=care.batches.change(body);
          if(preview||new URL(req.url,"http://localhost").searchParams.get("view")==="batches")return send(200,preview||care.batches.snapshot());
        }else if(body?.op==="undoBrew" || body?.op==="undoPick"){
          await care.change({...body,action:body.op==="undoBrew"?"undoBrew":"reopenFormula",stockMode:"keep"});
        }else await care.change({...body, action:"prepareFormula"});
      } else if (req.method !== "GET") return send(405,{error:"허용되지 않은 요청입니다."});
      const query = new URL(req.url, "http://localhost").searchParams;
      if (req.method === "GET" && query.get("view") === "herbs")
        return send(200,care.herbOverview(query.get("token")));
      if(req.method==="GET"&&query.get("view")==="batches")return send(200,care.batches.snapshot());
      const queue=care.preparationQueue();
      if(req.method==="GET"&&query.get("view")==="inventory")return send(200,care.inventory.snapshot(queue,true));
      const inventory=care.inventory.snapshot(queue);
      if(req.method==="GET" && query.get("view")==="desk")
        return send(200,{brewing:queue.some(item=>item.brewing),shipping:queue.some(item=>item.awaitingShipment),waiting:queue.filter(item=>!item.brewing&&!item.awaitingShipment).length,
          inventory:{orderCount:inventory.orderCount,orderThreshold:inventory.orderThreshold}});
      return send(200,{queue,storage:care.herbStorage(),inventory});
    } catch (e) {
      return send(e.care ? 409 : 500,{error:e.care ? e.message : "조제 상태를 확인하지 못했습니다."});
    }
  };
}
module.exports = { createPreparationHandler };
