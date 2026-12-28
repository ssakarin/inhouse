const test = require("node:test");
const assert = require("node:assert/strict");
const {parseCareFormula} = require("./care-formula");

test("처방 입력부터 보관 위치까지 등록 약재의 공백을 무시한다", () => {
  const p = parseCareFormula("테스트\n토 창출 1g 가시 오가피 2g 발계 （ 토복령 ） 3g");
  assert.deepEqual(p.errors, []);
  assert.deepEqual(p.items.map(x=>herbLocation(x.herb)), ["C-7-5","C-6-3","D-2-3"]);
  assert.ok(parseCareFormula("테스트\n당귀 천궁 1g").errors.length);
  assert.ok(parseCareFormula("테스트\n토창출 1g 토 창출 2g").errors.length);
});
const {herbLocation, herbLocations, herbDrawers, cabinetRows} = require("./herb-locations");

test("칸 단위 교체와 비우기, 새 이름 추가를 검색과 위치 표시에 반영한다",()=>{
  const {storageLayout,defaultStorage,validStorageChange}=require("./herb-locations");
  const layout=storageLayout({"D-7-3":["새약재(새이름)","모려"],"D-6-6L":[],"제작대 오른쪽 하단":["가시오가피"]});
  assert.equal(layout.display("용골"),"제작대 상자칸 상단");
  assert.equal(layout.display("용골가루"),"제작대 상자칸 상단");
  assert.equal(layout.display("새 이름"),"D-7-3");
  assert.equal(layout.display("석고"),"제작대 상자칸 상단");
  assert.ok(layout.byCode.get("D-6-6R").includes("활석"));
  assert.equal(layout.display("자오가"),"제작대 오른쪽 하단 · C-6-3");
  assert.deepEqual(layout.search("가시 오"),layout.resolve("자오가"));
  for(const [code,names] of defaultStorage)assert.ok(validStorageChange(code,names));
  assert.equal(storageLayout().display("용골"),herbLocation("용골"));
});

test("제작대 위치를 기존 약장과 함께 찾고 가루는 상자칸만 강조한다", () => {
  assert.equal(herbLocation("숙 지황"),"제작대 상자칸 하단 · D-3-1");
  assert.equal(herbLocation("오적골(해표초)"),"제작대 상자칸 상단 · C-3-5");
  for (const name of ["용골 가루","(가루) 용골","용골(가루)"]) {
    assert.deepEqual(herbLocations(name),["제작대 상자칸 상단|용골"]);
  }
  assert.equal(herbLocation("야 관문"),"제작대 오른쪽 상단");
});

test("제작대 확정 라벨과 약장 소엽을 함께 검색한다", () => {
  for (const name of ["산장","대계초"]) assert.equal(herbLocation(name),"제작대 오른쪽 상단");
  for (const name of ["자소엽","소엽","자 소엽(소엽)","紫蘇葉","蘇葉"]) {
    assert.deepEqual(herbLocations(name),["제작대 오른쪽 상단|자소엽","C-2-2|소엽"]);
  }
  assert.equal(herbLocation("자엽"),"미정");
});

test("괄호 순서와 공백, 한자 병기에 관계없이 같은 라벨을 강조한다", () => {
  for (const [input, label] of [
    ["발계(토복령)", "토복령"], ["토복령 ( 발계 )", "발계"],
    ["가시 오가피（자오가）", "자오가"], ["머루근 (포도근)", "포도근"],
    ["부평(浮萍)", "부평"], ["浮萍 (부평)", "부평"],
    ["白芷(백지)", "백지"], ["모과(목과)", "목과"], ["(회) 우슬", "회우슬"],
  ]) {
    assert.notEqual(herbLocation(label), "미정");
    assert.deepEqual(herbLocations(input), herbLocations(label), input);
  }
});

test("같은 서랍이나 냉장 층의 다른 약재, 미등록 병기와 잘못된 괄호는 제외한다", () => {
  for (const input of ["석곡(부평)", "반하(사인)", "당귀(주초)", "부평(미등록)",
    "미등록(부평)", "부평()", "부평(浮萍", "부평(浮萍)(석곡)"]) {
    assert.equal(herbLocation(input), "미정", input);
  }
});

test("전체 사진의 4구역 162개 서랍과 하단 넓은 서랍", () => {
  for (const [block,rows] of Object.entries(cabinetRows)) {
    assert.deepEqual(rows.map(row=>row.split(" ").length),
      "AB".includes(block) ? [6,6,6,6,6,6,6] : [5,5,5,6,6,6,6]);
  }
  assert.equal(new Set(herbDrawers.map(([code])=>code.replace(/[LR]$/,""))).size,162);
  assert.equal(herbLocation("도인"),"D-7-6R · 냉장 2층");
});

test("각인 대신 한글 라벨 위치를 한자 검색에도 적용", () => {
  for (const [code,korean,hanja] of herbDrawers) {
    if (korean==="미정" || korean.endsWith("?")) continue;
    assert.ok(herbLocation(korean).split(" · ").includes(code),korean);
    if (hanja) assert.equal(herbLocation(hanja),herbLocation(korean));
  }
  assert.equal(herbLocation(" 당귀 "), "B-7-2");
  assert.equal(herbLocation("當歸"), "B-7-2");
  assert.equal(herbLocation("나복자"), "C-1-4");
  assert.equal(herbLocation("가자"), "A-1-2L");
  assert.equal(herbLocation("육두구"), "A-1-2R");
  assert.equal(herbLocation("자노아"),"B-2-5");
  assert.equal(herbLocation("애엽"),"B-2-5");
  assert.equal(herbLocation("작약"),"B-7-3");
});

test("냉장고 층별 표기, 중복 보관, 판독 보류", () => {
  assert.equal(herbLocation("산조인"),"A-1-3 · 냉장 1층");
  assert.equal(herbLocation("모과"),"냉장 2층");
  assert.equal(herbLocation("인삼"),"냉장 3층");
  assert.equal(herbLocation("반하"),"냉장 옆문");
  assert.equal(herbLocation("대추"),"냉동");
  for (const name of ["초작약","계피","당귀(주초)","자하거","",null]) {
    assert.equal(herbLocation(name),"미정");
  }
});

test("왼쪽 아래 정정 라벨과 별칭은 오른쪽 아래 기존 약재와 구분한다", () => {
  for (const [name,code] of Object.entries({
    양총피:"C-2-5", 연조미후도:"C-4-3", 자오가:"C-6-3", 가시오가피:"C-6-3",
    포도근:"C-6-4", 머루근:"C-6-4", 망초:"C-7-1", 오가피:"D-4-3", 앵도육:"D-6-2",
  })) assert.equal(herbLocation(name),code);
});

test("오른쪽 아래 확정 라벨과 같은 서랍의 약재", () => {
  for (const [name,code] of Object.entries({
    토복령:"D-2-3", 발계:"D-2-3", 적복령:"D-2-3", 패장:"D-3-5",
    장엽대황:"D-4-4", 익모초:"D-4-4", 송화분:"D-6-3",
  })) assert.equal(herbLocation(name),code);
});

test("냉장고 손글씨와 3층 인쇄 라벨 구분", () => {
  assert.equal(herbLocation("원장"),"냉장 3층");
  assert.equal(herbLocation("전충"),"냉장 옆문");
  assert.equal(herbLocation("건율"),"냉장 3층");
});

test("석곡과 부평은 같은 서랍에 있다", () => {
  for (const name of ["석곡","부평","浮萍"]) assert.equal(herbLocation(name),"C-1-2");
});

test("토창출은 창출과 구분하고 지모와 서랍을 공유한다", () => {
  assert.equal(herbLocation("토창출"), "C-7-5");
  assert.equal(herbLocation("지모"), "C-7-5 · 냉장 3층");
  assert.equal(herbLocation("창출"), "D-2-1");
  assert.equal(herbLocation("토강활"), "미정");
});

test("오른쪽 아래 5행 5열 라벨은 홍맥이다", () => {
  assert.equal(herbLocation("홍맥"), "D-5-5");
  assert.equal(herbLocation("흑맥"), "미정");
});
