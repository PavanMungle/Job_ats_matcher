/** Salary range handling for "expected salary" questions. All numbers are in lakhs per annum (LPA). */
export interface Range { min: number; max: number }

const NUM = '(\\d{1,3}(?:,\\d{2,3})*(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)';
const toNum = (s: string) => Number(s.replace(/,/g, ''));
const MONTHLY = /per month|\/\s*month|monthly|\bpm\b|per annum.*per month/i;

/** Convert a figure with its unit to LPA. Returns null when it is not an INR yearly amount we understand. */
function lpa(value: number, unit: string): number | null {
  const u = unit.toLowerCase().replace(/[.\s]/g, '');
  if (/^(l|lac|lacs|lakh|lakhs|lpa)$/.test(u)) return value;
  if (/^(cr|crore|crores)$/.test(u)) return value * 100;
  if (/^(m|mn|mil|million|millions)$/.test(u)) return value * 10; // 1 million rupees = 10 lakh
  if (/^(k)$/.test(u)) return value / 100; // 1200k = 12 LPA
  if (u === '' && value >= 100000) return value / 100000; // plain rupees, e.g. 1200000
  return null;
}

/**
 * Find an INR salary range in a job's title / highlights / description, e.g.
 * "₹12L/yr - ₹20L/yr", "10-16 LPA", "INR 12,00,000 - 18,00,000", "Rs 8 to 12 lakhs", "up to 20 LPA".
 * Dollar / pound amounts and monthly figures are ignored. Returns null if nothing usable is found.
 */
export function parseSalaryRangeLpa(text: string): Range | null {
  const t = text.replace(/–|—|−/g, '-').replace(/\s+/g, ' ');
  const sane = (r: Range) => (r.min > 0 && r.max >= r.min && r.max <= 300 ? r : null);
  const near = (idx: number, len: number) => t.slice(Math.max(0, idx - 25), idx + len + 25);

  // 1) range with units on one or both numbers:  "₹12L/yr - ₹20L/yr", "10-16 LPA", "8 to 12 lakhs", "12,00,000 - 18,00,000"
  const rangeRe = new RegExp(`(?:₹|rs\\.?|inr)?\\s*${NUM}\\s*(l|lacs?|lakhs?|lpa|cr|crores?|k|m|mn|mil|millions?)?(?![a-z])(?:\\s*/\\s*(?:yr|year|annum|pa))?\\s*(?:-|to)\\s*(?:₹|rs\\.?|inr)?\\s*${NUM}\\s*(l|lacs?|lakhs?|lpa|cr|crores?|k|m|mn|mil|millions?)?(?![a-z])`, 'gi');
  for (const m of t.matchAll(rangeRe)) {
    const ctx = near(m.index ?? 0, m[0].length);
    if (/\$|usd|£|€|eur|gbp/i.test(ctx) || MONTHLY.test(ctx)) continue;
    const hasMoneyMark = /₹|rs\.?|inr|lpa|lakh|lac|\bcr\b|crore|million/i.test(m[0]) || /ctc|salary|compensation|package|lpa|lakh|per annum/i.test(ctx);
    if (!hasMoneyMark) continue;
    const u2 = m[4] ?? m[2] ?? '';
    const a = lpa(toNum(m[1]), m[2] ?? u2);
    const b = lpa(toNum(m[3]), u2);
    if (a !== null && b !== null) { const r = sane({ min: Math.min(a, b), max: Math.max(a, b) }); if (r) return r; }
  }
  // 2) "up to 20 LPA", "max 20 LPA", "upto ₹25L"
  const upTo = new RegExp(`(?:up\\s?to|upto|max(?:imum)?|not more than)\\s*(?:₹|rs\\.?|inr)?\\s*${NUM}\\s*(l|lacs?|lakhs?|lpa|cr|crores?|m|mn|mil|millions?)(?![a-z])`, 'i').exec(t);
  if (upTo && !MONTHLY.test(near(upTo.index, upTo[0].length)) && !/\$|usd/i.test(near(upTo.index, upTo[0].length))) {
    const v = lpa(toNum(upTo[1]), upTo[2]);
    if (v !== null && v > 0 && v <= 300) return { min: 0, max: v };
  }
  // 3) "12 LPA and above", "minimum 12 LPA", "12+ LPA"
  const from = new RegExp(`(?:min(?:imum)?|starting(?: from)?|from)\\s*(?:₹|rs\\.?|inr)?\\s*${NUM}\\s*(l|lacs?|lakhs?|lpa|m|mn|mil|millions?)(?![a-z])|${NUM}\\s*\\+?\\s*(l|lacs?|lakhs?|lpa|m|mn|mil|millions?)(?![a-z])\\s*(?:\\+|and above|or more|onwards)`, 'i').exec(t);
  if (from) {
    const v = lpa(toNum(from[1] ?? from[3]), from[2] ?? from[4]);
    if (v !== null && v > 0 && v <= 300) return { min: v, max: Infinity };
  }
  return null;
}

/** Fit our expected value to the job's range: inside -> keep; above the range -> their maximum; below it -> the middle of the range. */
export function fitToRange(mine: number, r: Range): number {
  if (mine >= r.min && mine <= r.max) return mine;
  if (mine > r.max) return r.max;
  // below the range
  if (!Number.isFinite(r.max)) return r.min; // only a minimum is known
  if (r.min === 0) return mine; // "up to X" and we are below X: ours is fine
  return Math.round(((r.min + r.max) / 2) * 10) / 10;
}

/** "What is your expected CTC / salary expectation?" - but not current / last drawn. */
export function isExpectedSalaryQuestion(q: string): boolean {
  return /expected|expectation|desired|\bectc\b|\be-?ctc\b/i.test(q) && /ctc|salary|compensation|package|lpa|pay|remuneration|ectc/i.test(q) && !/current|present|last drawn|\bcctc\b/i.test(q);
}

/**
 * Given our normal answer (e.g. "16", "16 LPA", "1600000") adjust it for the job's range. Keeps the same style:
 * a plain number in lakhs stays in lakhs, a rupee figure stays in rupees, "16 LPA" stays "N LPA".
 */
export function adjustExpected(answer: string, r: Range): string | null {
  const m = answer.trim().match(/^(₹|rs\.?|inr)?\s*([\d,]+(?:\.\d+)?)\s*(lpa|lakhs?|lacs?|l)?$/i);
  if (!m) return null;
  const raw = toNum(m[2]);
  const rupees = !m[3] && raw >= 100000;
  const mineLpa = rupees ? raw / 100000 : raw;
  if (!(mineLpa > 0 && mineLpa < 300)) return null;
  const fitted = Math.round(fitToRange(mineLpa, r) * 10) / 10;
  if (fitted === mineLpa) return null; // already fine
  const num = Number.isInteger(fitted) ? String(fitted) : fitted.toFixed(1);
  if (rupees) return String(Math.round(fitted * 100000));
  return m[3] ? `${num} ${m[3].toUpperCase() === 'L' ? 'L' : 'LPA'}` : num;
}
