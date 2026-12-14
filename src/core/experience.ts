export interface Range { min: number; max: number | null; text: string }

const NUM = '(\\d{1,2}(?:\\.\\d)?)';
const YRS = '(?:years?|yrs?|yoe)';

/**
 * Pull experience requirements out of free text.
 * Handles: "2 to 4 years", "2-4 yrs", "3+ years", "minimum 3 years", "at least 3 years",
 * "3 years and above / or more", "up to 3 years", "3 years of experience".
 */
export function extractRanges(raw: string): Range[] {
  const t = raw.replace(/[\u2013\u2014]/g, '-').replace(/\s+/g, ' ');
  const out: Range[] = [];
  const seen = new Set<number>();
  const add = (index: number, r: Range) => { if (!seen.has(index)) { seen.add(index); out.push(r); } };

  // 2-4 years / 2 to 4 years / 2 and 4 years / between 2 and 4 years
  for (const m of t.matchAll(new RegExp(`${NUM}\\s*(?:-|to|and)\\s*${NUM}\\s*\\+?\\s*${YRS}`, 'gi'))) {
    const a = +m[1], b = +m[2];
    if (a <= b && b <= 40) add(m.index!, { min: a, max: b, text: m[0] });
  }
  // 3+ years / 3 plus years / minimum|at least 3 years / 3 years and above|or more|minimum
  for (const m of t.matchAll(new RegExp(`(?:(?:minimum|min\\.?|at least|atleast|over|more than)\\s*(?:of\\s*)?)?${NUM}\\s*(\\+|plus)?\\s*${YRS}(?:\\s*(?:and above|& above|or more|and more|\\+|minimum|plus))?`, 'gi'))) {
    const n = +m[1];
    if (n > 40 || seen.has(m.index!)) continue;
    // skip if this number is the upper end of an already captured range
    if (out.some((r) => r.max === n && m.index! >= t.indexOf(r.text) && m.index! < t.indexOf(r.text) + r.text.length)) continue;
    const before = t.slice(Math.max(0, m.index! - 12), m.index!).toLowerCase();
    if (/(up to|upto|max(?:imum)?(?: of)?|less than|under|below)\s*$/.test(before)) add(m.index!, { min: 0, max: n, text: m[0] });
    else add(m.index!, { min: n, max: null, text: m[0] });
  }
  return out.filter((r, i) => !out.some((o, j) => j !== i && o.max !== null && r.max === null && t.indexOf(o.text) <= t.indexOf(r.text) && t.indexOf(r.text) < t.indexOf(o.text) + o.text.length));
}

export interface Verdict { apply: boolean; reason: string }

/** Prefer ranges mentioned next to "experience"; the job fits (apply = true) if the candidate's years falls in any of them. */
export function decide(text: string, years: number, whenUnknown: 'keep' | 'apply' | 'skip'): Verdict {
  const all = extractRanges(text);
  if (!all.length) return { apply: whenUnknown !== 'skip', reason: 'no experience requirement found' };
  const flat = text.replace(/[\u2013\u2014]/g, '-').replace(/\s+/g, ' ');
  const near = all.filter((r) => {
    const i = flat.indexOf(r.text);
    return /exp|yoe/i.test(flat.slice(Math.max(0, i - 60), i + r.text.length + 60));
  });
  const pool = near.length ? near : all;
  const hit = pool.find((r) => years >= r.min && (r.max === null || years <= r.max));
  const fmt = (r: Range) => (r.max === null ? `${r.min}+` : `${r.min}-${r.max}`);
  return hit
    ? { apply: true, reason: `${years}y fits ${fmt(hit)}` }
    : { apply: false, reason: `${years}y outside ${pool.slice(0, 3).map(fmt).join(', ')} yrs` };
}
