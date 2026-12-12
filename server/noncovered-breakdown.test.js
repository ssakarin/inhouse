const test = require("node:test");
const assert = require("node:assert/strict");
const {
  CATEGORY_KEYS,
  buildNoncoveredBreakdown,
  classifyNoncoveredVisit,
  hasPharmaPackageUsage,
  isHerbalPurchaseVisit,
  sheetCategoryKey
} = require("./noncovered-breakdown");

function patientWithVisit(date, entry = {}, packages = {}) {
  return { visitHistory: { [date]: entry }, packages };
}

test("uses the actual discounted amount and classifies a one-time pharma treatment", () => {
  const date = "2026-08-21";
  const visit = { noncovered_amount: 2500 };
  const patient = patientWithVisit(date, { treatments: ["약침1"] });
  assert.equal(classifyNoncoveredVisit({ patient, visit, date }), CATEGORY_KEYS.PHARMA_SINGLE);
  const result = buildNoncoveredBreakdown([{ patient_id: "p1", ...visit }], () => patient, date);
  assert.equal(result.amounts.pharmaSingle, 2500);
  assert.equal(result.totalAmount, 2500);
});

test("treats paid packages as first-payment package revenue but ignores bonus entries", () => {
  const date = "2026-08-21";
  const paid = patientWithVisit(date, { treatments: ["약침1"] }, {
    p13: { purchases: [{ date, qty: 13, kind: "purchase" }] }
  });
  const bonus = patientWithVisit(date, { treatments: ["약침1"], memo2: "약상담" }, {
    p13: { purchases: [{ date, qty: 13, kind: "bonus" }] }
  });
  assert.equal(classifyNoncoveredVisit({ patient: paid, visit: { noncovered_amount: 50000 }, date }), CATEGORY_KEYS.PHARMA_PACKAGE);
  assert.notEqual(classifyNoncoveredVisit({ patient: bonus, visit: { noncovered_amount: 300000 }, date }), CATEGORY_KEYS.PHARMA_PACKAGE);
});

test("classifies 25000 and 50000 won as pharma packages before text-based categories", () => {
  const date = "2026-08-21";
  for (const amount of [25000, 50000]) {
    for (const patient of [{}, patientWithVisit(date, { memo2: "다이어트 한약", treatments: ["약침1"] })]) {
      assert.equal(
        classifyNoncoveredVisit({ patient, visit: { noncovered_amount: amount }, date }),
        CATEGORY_KEYS.PHARMA_PACKAGE
      );
    }
  }
  assert.equal(classifyNoncoveredVisit({ visit: { noncovered_amount: 25001 }, date }), CATEGORY_KEYS.OTHER);
});

test("maps configured sheet labels to canonical categories", () => {
  assert.equal(sheetCategoryKey("약침(1회성)"), CATEGORY_KEYS.PHARMA_SINGLE);
  assert.equal(sheetCategoryKey("약침패키지"), CATEGORY_KEYS.PHARMA_PACKAGE);
  assert.equal(sheetCategoryKey("경옥고,공진단"), CATEGORY_KEYS.PREMIUM_PILLS);
  assert.equal(sheetCategoryKey("기타"), CATEGORY_KEYS.OTHER);
});

test("recognizes the current deer-herbal prices from the clinic price list", () => {
  const date = "2026-09-04";
  const patient = patientWithVisit(date, { memo2: "한약 상담" });
  for (const amount of [650000, 850000, 1150000, 1250000, 1620000, 1700000, 2550000]) {
    assert.equal(
      classifyNoncoveredVisit({ patient, visit: { noncovered_amount: amount }, date }),
      CATEGORY_KEYS.DEER_HERBAL,
      `${amount}원 should be classified as deer herbal medicine`
    );
  }
});

test("keeps every noncovered won in the detailed total", () => {
  const date = "2026-08-21";
  const patients = {
    a: patientWithVisit(date, { treatments: ["약침1"] }),
    b: patientWithVisit(date, { treatments: ["진찰"], memo2: "린다이어트 약상담" }),
    c: patientWithVisit(date, { treatments: [] })
  };
  const visits = [
    { patient_id: "a", noncovered_amount: 5000 },
    { patient_id: "b", noncovered_amount: 470000 },
    { patient_id: "c", noncovered_amount: 12300 }
  ];
  const result = buildNoncoveredBreakdown(visits, id => patients[id], date);
  assert.equal(result.amounts.pharmaSingle, 5000);
  assert.equal(result.amounts.dietHerbal, 470000);
  assert.equal(result.amounts.other, 12300);
  assert.equal(result.totalAmount, 487300);
});

test("counts package patients from actual usage, not purchase", () => {
  const date = "2026-09-06";
  const patient = {
    packages: {
      p1: {
        purchases: [{ date, qty: 13, kind: "purchase" }],
        usages: [{ date, qty: 0.5 }]
      }
    }
  };
  assert.equal(hasPharmaPackageUsage(patient, date), true);
  assert.equal(hasPharmaPackageUsage({ packages: { p1: { purchases: [{ date, qty: 13 }] } } }, date), false);
});

test("detects herbal purchases on a first visit without catching ordinary treatment fees", () => {
  const date = "2026-12-09";
  const check = (amount, entry = {}, packages = {}) => isHerbalPurchaseVisit({
    patient: patientWithVisit(date, entry, packages),
    visit: { noncovered_amount: amount, chief_complaint: "경추의 염좌 및 긴장" },
    date
  });
  assert.equal(check(400000), true);
  assert.equal(check(280000), true);
  assert.equal(check(816000), true);
  assert.equal(check(310000, { treatments: ["약침3"] }), true);
  assert.equal(check(120000, { memo2: "다이어트 한약" }), true);
  assert.equal(check(0), false);
  assert.equal(check(40000, { treatments: ["약침1", "복잡추나"] }), false);
  assert.equal(check(5000, { treatments: ["약침1"], memo2: "타병원 처방약 복용" }), false);
  assert.equal(check(62000), false);
  assert.equal(check(50000, { memo2: "한약 문의" }), false);
  assert.equal(check(200000, {}, { p13: { purchases: [{ date, qty: 52, kind: "purchase" }] } }), false);
  assert.equal(isHerbalPurchaseVisit({ patient: {}, visit: {}, date }), false);
});
