const test = require("node:test");
const assert = require("node:assert/strict");
const {herbLocation, herbDrawers} = require("./herb-locations");

test("한글과 한자 약재명이 같은 약장 위치로 연결된다", () => {
  for (const [code, korean, hanja] of herbDrawers) {
    assert.match(code, /^[ABCD]-[1-7]-[1-6][LR]?$/);
    assert.equal(herbLocation(korean), code);
    assert.equal(herbLocation(hanja), code);
  }
  assert.equal(herbLocation(" 당귀 "), "C-1-4");
  assert.equal(herbLocation("가자"), "A-1-2L");
  assert.equal(herbLocation("육두구"), "A-1-2R");
});

test("판독 보류, 미등록, 유사한 이름은 다른 약재로 연결하지 않는다", () => {
  for (const name of ["작약", "지황", "계피", "과루인", "당귀(주초)", "", null]) {
    assert.equal(herbLocation(name), "미정");
  }
  assert.equal(herbLocation("초작약"), "D-1-3");
  assert.equal(herbLocation("숙지황"), "D-3-1");
});
