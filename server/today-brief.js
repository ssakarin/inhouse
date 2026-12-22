'use strict';
// Today's booked patients who need a look before the day starts: notes left for them, and
// those whose latest outcome score says the previous treatment made them worse.
const outcomeScores = require('../outcome-scores');

const isDateKey = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
const objectOf = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

// Memo 2 belongs to a visit. Use today's if already written, else the previous visit's, never an older one.
function latestMemo2(patient, today) {
  const notes = { ...objectOf(patient.memo2History), ...objectOf(patient.memo2ByDate) };
  const visits = objectOf(patient.visitHistory);
  for (const [date, visit] of Object.entries(visits)) if (typeof visit?.memo2 === 'string') notes[date] = visit.memo2;
  const text = (date) => String(notes[date] || '').trim();
  if (!Object.keys(notes).some(isDateKey)) return { text: String(patient.memo2 || '').trim(), date: '' };
  if (text(today)) return { text: text(today), date: today };
  const previous = [...new Set([...Object.keys(visits), ...(patient.visitDates || []), ...Object.keys(notes)])]
    .filter((date) => isDateKey(date) && date < today)
    .sort()
    .pop();
  return { text: text(previous), date: previous || '' };
}

function buildTodayBrief({ date, group, patientOf, beds = {} }) {
  const memos = [], worse = [];
  let unmatched = 0;
  for (const booking of group?.patients || []) {
    const patient = booking.patientId ? patientOf(booking.patientId) : null;
    if (!patient) {
      unmatched++;
      continue;
    }
    const row = {
      time: booking.time || '',
      name: booking.name || patient.name || '',
      chartNo: booking.chartNo || '',
      doctorId: booking.doctorId || '',
      doctorName: booking.doctorName || ''
    };
    const memo1 = String(patient.memo1 || '').trim();
    const memo2 = latestMemo2(patient, date);
    if (memo1 || memo2.text) memos.push({ ...row, memo1, memo2: memo2.text, memo2Date: memo2.text ? memo2.date : '' });
    const last = outcomeScores.listOutcomes(outcomeScores.withLiveOutcomes(patient, beds, true)).pop();
    if (last && last.score <= 2) worse.push({ ...row, score: last.score, label: last.label, scoreDate: last.date, ...(last.patientReason ? { patientReason: true } : {}) });
  }
  worse.sort((a, b) => a.score - b.score);
  return { date, known: Boolean(group), count: group?.count ?? null, unmatched, memos, worse };
}

module.exports = { buildTodayBrief };
