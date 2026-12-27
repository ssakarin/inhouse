"use strict";

// Browser preview and server validation use the same grammar. Sum integer mg.
function parseCareFormula(input) {
  const errors = [], items = [], seen = new Set();
  let total = 0;
  const bad = message => ({errors:[message], items:[], name:"", grams:0});
  if (typeof input !== "string" || input.length > 6000) return bad("처방은 6,000자 이내로 입력해 주세요.");
  const raw = input.normalize("NFC").trim();
  const split = raw.search(/[\n\r,，;、:：]/);
  // A single-line paste may start with a one-word formula name.
  const first = raw.slice(0, split < 0 ? raw.length : split);
  const inline = /\d\s*[gG]/.test(first);
  const end = inline ? first.search(/\s/) : split;
  if (end < 1) return bad("처방명 다음에 줄을 바꾸고 약재와 총량(g)을 입력해 주세요.");
  const name = raw.slice(0,end).trim();
  if (name.length > 80 || /\d\s*g$/i.test(name)) return bad("첫 줄에 처방명을 확인해 주세요.");
  const source = raw.slice(end).replace(/^[:：]/,"").trim();
  const lookup = typeof module !== "undefined" ? require("./herb-locations").herbLocations : herbLocations;
  const pair = /([\p{L}·()（）\s]+)(\d{1,7}(?:\.\d{1,3})?)\s*[gG](?=$|[\s,，;、])/uy;
  for (const line of source.split(/[\r\n,，;、]+/)) {
    let pos = 0;
    while (pos < line.length) {
      if (/\s/.test(line[pos])) { pos++; continue; }
      pair.lastIndex = pos;
      const match = pair.exec(line);
      if (!match) {
        errors.push("형식 확인 · " + line.slice(pos).trim());
        break;
      }
      pos = pair.lastIndex;
      const label = match[1].trim().replace(/（/g,"(").replace(/）/g,")");
      const herb = label.replace(/\s+/g,""), mg = Math.round(Number(match[2]) * 1000);
      // 용량을 빠뜨린 두 약재를 임의로 합치지 않는다.
      if (!/^\p{L}[\p{L}·]*(?:\([\p{L}·]+\))?$/u.test(label) && !lookup(herb).length) {
        errors.push("약재명 또는 띄어쓰기 확인 · " + label);
        continue;
      }
      if (herb.length > 50 || !mg) errors.push("약재명 또는 용량 확인 · " + match[0]);
      if (seen.has(herb)) errors.push("중복 약재 · " + herb);
      seen.add(herb);
      total += mg;
      items.push({herb, grams:mg / 1000});
    }
  }
  if (!items.length) errors.push("약재와 총량을 입력해 주세요. 예) 당귀 50g");
  if (items.length > 150) errors.push("약재는 150종까지 입력할 수 있습니다.");
  return {name, items, grams:total / 1000, errors};
}
if (typeof module !== "undefined") module.exports = {parseCareFormula};
