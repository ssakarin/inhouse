"use strict";
const crypto = require("node:crypto");

function createPreparationHandler({care, adminAccess, hasDeviceSession, readJson, jsonResponse}) {
  // A preparation-only tablet never needs a Care admin session.
  const preparationSessions = new Map();
  return async function handlePreparation(req, res) {
    const send = (status, body) => { jsonResponse(res, status, body); return true; };
    const now = Date.now();
    for (const [key, expires] of preparationSessions) if (expires <= now) preparationSessions.delete(key);
    const token = String(req.headers.cookie || "").match(/(?:^|;\s*)clinic_prep=([a-f0-9]{64})(?:;|$)/)?.[1];
    const allowed = hasDeviceSession(req) ||
      preparationSessions.has(token) || adminAccess.authorized(req);
    try {
      if (req.method === "POST") {
        if (req.headers["x-care"] !== "1" || req.headers["sec-fetch-site"] === "cross-site" ||
            (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host))
          return send(403, {error:"허용되지 않은 요청입니다."});
        const b = await readJson(req);
        if (b.action === "unlock") {
          if (!adminAccess.requirePassword(req,res,b.password)) return true;
          const id = crypto.randomBytes(32).toString("hex");
          preparationSessions.set(id, now + 12 * 3600000);
          res.setHeader("Set-Cookie", "clinic_prep="+id+"; Path=/api/preparation; HttpOnly; SameSite=Strict; Max-Age=43200" +
            (req.socket.encrypted ? "; Secure" : ""));
        } else {
          if (!allowed) return send(403,{locked:true});
          await care.change({...b, action:"prepareFormula"});
        }
      } else if (req.method !== "GET") return send(405,{error:"허용되지 않은 요청입니다."});
      else if (!allowed) return send(403,{locked:true});
      return send(200,{queue:care.preparationQueue()});
    } catch (e) {
      return send(e.care ? 409 : 500,{error:e.care ? e.message : "조제 상태를 확인하지 못했습니다. 다시 불러와 주세요."});
    }
  };
}
module.exports = { createPreparationHandler };
