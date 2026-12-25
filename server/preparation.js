"use strict";

// 조제 화면은 비밀번호 없이 연다. 여기서는 조제 확인만 저장한다. 한약환자 상세정보의 조회와 저장은 care.js의 /api/herb/가 맡는다.
function createPreparationHandler({care, readJson, jsonResponse}) {
  return async function handlePreparation(req, res) {
    const send = (status, body) => { jsonResponse(res, status, body); return true; };
    try {
      if (req.method === "POST") {
        if (req.headers["x-care"] !== "1" || req.headers["sec-fetch-site"] === "cross-site" ||
            (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host))
          return send(403, {error:"허용되지 않은 요청입니다."});
        await care.change({...await readJson(req), action:"prepareFormula"});
      } else if (req.method !== "GET") return send(405,{error:"허용되지 않은 요청입니다."});
      const query = new URL(req.url, "http://localhost").searchParams;
      if (req.method === "GET" && query.get("view") === "herbs")
        return send(200,care.herbOverview(query.get("token")));
      return send(200,{queue:care.preparationQueue()});
    } catch (e) {
      return send(e.care ? 409 : 500,{error:e.care ? e.message : "조제 상태를 확인하지 못했습니다. 다시 불러와 주세요."});
    }
  };
}
module.exports = { createPreparationHandler };
