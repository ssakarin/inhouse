"use strict";

function needleType(label) {
  if (label === "침" || label === "전침") return label;
  if (label === "침 + 전침" || label === "전침 + 침") return "침 + 전침";
  return null;
}

function createNeedleHistory(db, encode, decode) {
  db.exec(`CREATE TABLE IF NOT EXISTS needle_history (
    patient_id TEXT NOT NULL REFERENCES patients(patient_id) ON DELETE CASCADE,
    treatment TEXT NOT NULL, data_json TEXT NOT NULL,
    PRIMARY KEY(patient_id, treatment)
  )`);
  const get = db.prepare("SELECT data_json FROM needle_history WHERE patient_id=? AND treatment=?");
  const put = db.prepare(`INSERT INTO needle_history(patient_id,treatment,data_json)
    SELECT patient_id,?,? FROM patients WHERE patient_id=?
    ON CONFLICT(patient_id,treatment) DO UPDATE SET data_json=excluded.data_json`);
  return {
    read(patientId, label) {
      const type = needleType(label);
      if (!patientId || !type) return null;
      const row = get.get(patientId, type);
      return row ? decode(row.data_json) : null;
    },
    save(patientId, safety, date) {
      const type = needleType(safety?.treatmentLabel);
      const count = safety?.insertedCount;
      if (!patientId || !type || !Number.isSafeInteger(count) || count < 0 || safety.status !== "pending") return;
      put.run(type, encode({count,date}), patientId);
    }
  };
}

function matchesNeedleStage(bed, expected, safety) {
  return !!bed && !bed.complete && !bed.bedCleaning &&
    bed.patientKey === expected.patientKey && bed.patientId === expected.patientId &&
    bed.timestamp === expected.timestamp && Number(bed.currentIndex || 0) === safety?.treatmentIndex &&
    JSON.stringify(bed.treatments) === JSON.stringify(expected.treatments) &&
    JSON.stringify(bed.needleSafety ?? null) === JSON.stringify(expected.safety ?? null) &&
    !!bed.running === expected.running;
}
module.exports = {createNeedleHistory, matchesNeedleStage};
