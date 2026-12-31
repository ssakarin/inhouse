const CATEGORY_KEYS = Object.freeze({
  DEER_HERBAL: "deerHerbal",
  GENERAL_HERBAL: "generalHerbal",
  DIET_HERBAL: "dietHerbal",
  PHARMA_SINGLE: "pharmaSingle",
  PHARMA_PACKAGE: "pharmaPackage",
  PREMIUM_PILLS: "premiumPills",
  OTHER: "other"
});

// 가격표는 품목 판정의 보조 기준일 뿐이다. 실제 반영 금액은 항상
// patient_visits.noncovered_amount를 사용해 할인/추가 서비스가 그대로 보존된다.
const GENERAL_HERBAL_PRICE_ANCHORS = [
  250000, 300000, 470000, 570000, 690000, 810000, 1530000
];
const DEER_HERBAL_PRICE_ANCHORS = [
  350000, 400000, 450000, 500000, 600000, 650000, 760000, 850000,
  950000, 1080000, 1140000, 1150000, 1250000, 1350000, 1620000,
  1700000, 2040000, 2550000, 3060000
];

function normalizedText(value) {
  return String(value || "").normalize("NFC").replace(/\s+/g, " ").trim();
}

function packageEntries(value) {
  if (Array.isArray(value)) return value;
  return Object.values(value || {});
}

function hasPaidPharmaPackagePurchase(patient = {}, date = "") {
  return Object.entries(patient.packages || {}).some(([key, pkg]) => {
    if (!String(key || "").startsWith("p")) return false;
    return packageEntries(pkg?.purchases).some(entry =>
      normalizedText(entry?.date) === date
      && normalizedText(entry?.kind).toLowerCase() !== "bonus"
      && (Number(entry?.qty ?? entry?.totalQty ?? 0) || 0) > 0
    );
  });
}

function hasPharmaPackageUsage(patient = {}, date = "") {
  return Object.entries(patient.packages || {}).some(([key, pkg]) => {
    if (!String(key || "").startsWith("p")) return false;
    return packageEntries(pkg?.usages).some(entry =>
      normalizedText(entry?.date) === date
      && (Number(entry?.qty ?? entry?.totalQty ?? 0) || 0) > 0
    );
  });
}

function relativeDistance(value, anchor) {
  return Math.abs(value - anchor) / Math.max(1, anchor);
}

function closestDistance(value, anchors) {
  return Math.min(...anchors.map(anchor => relativeDistance(value, anchor)));
}

function inferHerbalCategoryFromPrice(amount) {
  const value = Number(amount || 0);
  if (value <= 0) return CATEGORY_KEYS.GENERAL_HERBAL;
  const generalDistance = closestDistance(value, GENERAL_HERBAL_PRICE_ANCHORS);
  const deerDistance = closestDistance(value, DEER_HERBAL_PRICE_ANCHORS);
  // 임의 할인 때문에 작은 차이는 단정하지 않고 일반한약으로 둔다.
  return deerDistance + 0.03 < generalDistance
    ? CATEGORY_KEYS.DEER_HERBAL
    : CATEGORY_KEYS.GENERAL_HERBAL;
}

function classifyNoncoveredVisit({ patient = {}, visit = {}, date = "" } = {}) {
  const amount = Number(visit.noncovered_amount ?? visit.noncoveredAmount ?? 0) || 0;
  const entry = patient.visitHistory?.[date] || {};
  // 수기차트 대조로 보정된 내원은 노트의 처치·비고 글씨도 처치 기록처럼 읽는다
  // (엑셀·진료보드에 처치 기록이 없던 내원이 '기타'로 떨어지지 않도록).
  const handwrittenTreatments = String(entry.handwritten?.treatment || "")
    .split("+").map(normalizedText).filter(Boolean);
  const treatments = [
    ...(Array.isArray(entry.treatments) ? entry.treatments.map(normalizedText).filter(Boolean) : []),
    ...handwrittenTreatments
  ];
  const text = normalizedText([
    visit.chief_complaint,
    visit.diagnosis_code,
    entry.chiefComplaint,
    entry.memo2,
    entry.handwritten?.memo,
    ...(treatments || [])
  ].join(" "));

  if (amount === 25000 || amount === 50000 || hasPaidPharmaPackagePurchase(patient, date)) {
    return CATEGORY_KEYS.PHARMA_PACKAGE;
  }
  if (/다이어트|린다이어트/.test(text)) return CATEGORY_KEYS.DIET_HERBAL;
  if (/경옥고|공진단/.test(text)) return CATEGORY_KEYS.PREMIUM_PILLS;
  if (/녹용|상대|분골|기름분골/.test(text)) return CATEGORY_KEYS.DEER_HERBAL;

  const hasPharmaTreatment = treatments.some(treatment => treatment.includes("약침"));
  const hasHerbalContext = /처방|약상담|한약|치료약/.test(text)
    || normalizedText(visit.diagnosis_code) === "ZZ00";
  if (hasHerbalContext) return inferHerbalCategoryFromPrice(amount);
  if (hasPharmaTreatment) return CATEGORY_KEYS.PHARMA_SINGLE;

  // 진료 메모가 비어 있어도 가격표의 한약 가격대와 매우 가까운 큰 금액은
  // 녹용한약으로만 제한적으로 추정하고, 그 외에는 기타로 남긴다.
  if (amount >= 150000) {
    const deerDistance = closestDistance(amount, DEER_HERBAL_PRICE_ANCHORS);
    const generalDistance = closestDistance(amount, GENERAL_HERBAL_PRICE_ANCHORS);
    if (deerDistance <= 0.02 && deerDistance + 0.03 < generalDistance) {
      return CATEGORY_KEYS.DEER_HERBAL;
    }
  }
  return CATEGORY_KEYS.OTHER;
}

// 수기 대조 건만 분리한다. 본인부담금은 분류 대상에서 제외한다.
function validAllocation(parts, total) {
  return Array.isArray(parts) && parts.length > 0 && parts.length <= Object.keys(CATEGORY_KEYS).length &&
    parts.every(p => p && Object.values(CATEGORY_KEYS).includes(p.category) &&
      Number.isSafeInteger(p.amount) && p.amount > 0) &&
    new Set(parts.map(p => p.category)).size === parts.length &&
    parts.reduce((sum, p) => sum + p.amount, 0) === total;
}

function allocateNoncovered({ patient = {}, visit = {}, date = "" } = {}) {
  const amount = Number(visit.noncovered_amount ?? visit.nonCoveredAmount ?? 0) || 0;
  const entry = patient.visitHistory?.[date] || {};
  const note = entry.handwritten;
  const category = classifyNoncoveredVisit({ patient, visit, date });
  const single = (key, review = false) => ({ parts: [{ category: key, amount }], review });
  if (!note || amount <= 0) return single(category);
  if (validAllocation(note.manualParts, amount)) return { parts: note.manualParts, manual: true };
  if (!note.splitEnabled) return single(category);
  const text = [note.treatment, note.memo, entry.memo2, entry.chiefComplaint,
    ...(Array.isArray(entry.treatments) ? entry.treatments : [])].join(" ");
  const pack = hasPaidPharmaPackagePurchase(patient, date) || /패키지/.test(text);
  const pharma = /약침/.test(text);
  const deer = /녹용|상대|분골/.test(text);
  const herbal = deer || /한약|치료약|처방|약상담/.test(text) ||
    (visit.diagnosis_code || entry.diagnosisCode) === "ZZ00";
  if (/다이어트/.test(text)) return single(CATEGORY_KEYS.DIET_HERBAL, pack || pharma);
  if (/공진단|경옥고/.test(text)) return single(CATEGORY_KEYS.PREMIUM_PILLS, pack || pharma);
  if (!herbal && amount < 300000) return single(category);
  const prices = deer ? DEER_HERBAL_PRICE_ANCHORS : [...GENERAL_HERBAL_PRICE_ANCHORS, ...DEER_HERBAL_PRICE_ANCHORS];
  const candidates = prices.filter(price => {
    const rest = amount - price;
    return (pack ? [25000, 50000] : [5000, 25000, 50000]).includes(rest);
  });
  if (candidates.length === 1 && (pack || !prices.includes(amount))) {
    const price = candidates[0], rest = amount - price;
    const extra = rest === 5000 ? CATEGORY_KEYS.PHARMA_SINGLE : CATEGORY_KEYS.PHARMA_PACKAGE;
    return { parts: [
      { category: inferHerbalCategoryFromPrice(price), amount: price },
      { category: pack || pharma ? extra : CATEGORY_KEYS.OTHER, amount: rest }
    ], review: !herbal || (!pack && !pharma) || prices.includes(amount) };
  }
  if (amount < 300000 && !prices.includes(amount)) return single(category, pack || pharma);
  const key = deer ? CATEGORY_KEYS.DEER_HERBAL : inferHerbalCategoryFromPrice(amount);
  return single(key, !herbal || pack || pharma || !prices.includes(amount));
}

// 초진 후 미재방문 명단에서 한약 환자를 빼기 위한 판정.
// 침·추나·약침만으로는 나오지 않는 큰 비급여는 글씨 단서가 없어도 한약으로 본다.
// 약침과 한약을 같은 날 결제하면 분류가 약침(1회성)이 되므로 금액을 함께 본다.
const HERBAL_PURCHASE_MIN_AMOUNT = 60000;
const HERBAL_PURCHASE_CERTAIN_AMOUNT = 150000;
const HERBAL_PURCHASE_CATEGORIES = new Set([
  CATEGORY_KEYS.DEER_HERBAL,
  CATEGORY_KEYS.GENERAL_HERBAL,
  CATEGORY_KEYS.DIET_HERBAL,
  CATEGORY_KEYS.PREMIUM_PILLS
]);

function isHerbalPurchaseVisit({ patient = {}, visit = {}, date = "" } = {}) {
  const amount = Number(visit?.noncovered_amount ?? visit?.noncoveredAmount ?? 0) || 0;
  if (amount < HERBAL_PURCHASE_MIN_AMOUNT) return false;
  const category = classifyNoncoveredVisit({ patient, visit, date });
  if (category === CATEGORY_KEYS.PHARMA_PACKAGE) return false;
  return amount >= HERBAL_PURCHASE_CERTAIN_AMOUNT || HERBAL_PURCHASE_CATEGORIES.has(category);
}

function sheetCategoryKey(label) {
  const text = normalizedText(label).replace(/[_\s]/g, "");
  if (!text) return "";
  if (text.includes("녹용") && text.includes("한약")) return CATEGORY_KEYS.DEER_HERBAL;
  if (text.includes("다이어트") && text.includes("한약")) return CATEGORY_KEYS.DIET_HERBAL;
  if (text.includes("약침") && text.includes("패키지")) return CATEGORY_KEYS.PHARMA_PACKAGE;
  if (text.includes("약침")) return CATEGORY_KEYS.PHARMA_SINGLE;
  if (text.includes("경옥고") || text.includes("공진단")) return CATEGORY_KEYS.PREMIUM_PILLS;
  if (text.includes("일반") && text.includes("한약")) return CATEGORY_KEYS.GENERAL_HERBAL;
  if (text === "기타" || text.startsWith("기타")) return CATEGORY_KEYS.OTHER;
  return "";
}

function buildNoncoveredBreakdown(visits = [], getPatient = () => null, date = "") {
  const amounts = Object.fromEntries(Object.values(CATEGORY_KEYS).map(key => [key, 0]));
  const visitCounts = Object.fromEntries(Object.values(CATEGORY_KEYS).map(key => [key, 0]));
  let visitCount = 0;
  for (const visit of visits) {
    const amount = Number(visit?.noncovered_amount ?? visit?.noncoveredAmount ?? 0) || 0;
    if (amount <= 0) continue;
    const patient = getPatient(visit.patient_id) || {};
    visitCount++;
    for (const part of allocateNoncovered({ patient, visit, date }).parts) {
      amounts[part.category] += part.amount;
      visitCounts[part.category] += 1;
    }
  }
  return {
    amounts,
    visitCounts,
    totalAmount: Object.values(amounts).reduce((sum, amount) => sum + amount, 0),
    visitCount
  };
}

module.exports = {
  CATEGORY_KEYS,
  allocateNoncovered, validAllocation,
  buildNoncoveredBreakdown,
  classifyNoncoveredVisit,
  hasPharmaPackageUsage,
  isHerbalPurchaseVisit,
  sheetCategoryKey
};
