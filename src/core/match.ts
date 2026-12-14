import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT } from './config.js';
import { extractRanges } from './experience.js';
import { parseSalaryRangeLpa } from './salary.js';
import { atsScore } from './ats.js';
import { writeXlsx, type Cell } from './xlsx.js';
import { log } from './logger.js';
import type { Job } from './types.js';

export interface MatchRecord {
  id: string;
  at: string;
  title: string;
  company: string;
  location: string;
  url: string;
  /** match = shown in the report; skip = looked at and filtered out (kept so it is not opened again). */
  verdict: 'match' | 'skip';
  reason?: string;
  applyType?: string;
  /** Where the job was found (LinkedIn when empty). */
  source?: string;
  experience?: string;
  pay?: string;
  /** ATS score 0-100: share of the skills the job asks for that are in your resume. */
  score?: number;
  skills?: string[];
  missing?: string[];
}

const dir = resolve(ROOT, 'data');
const file = resolve(dir, 'matches.json');

/** Every job the scan has already looked at (so a later scan only reads new ones). */
export class MatchStore {
  private records: Record<string, MatchRecord> = {};
  constructor() {
    mkdirSync(dir, { recursive: true });
    if (existsSync(file)) this.records = JSON.parse(readFileSync(file, 'utf8'));
  }
  has(id: string): boolean { return !!this.records[id]; }
  save(r: MatchRecord): void {
    this.records[r.id] = r;
    writeFileSync(file, JSON.stringify(this.records, null, 2));
  }
  all(): MatchRecord[] { return Object.values(this.records); }
}

/** Job ids already applied to by the Easy Apply project (the folder above this one), so they are never listed as new matches. */
export function appliedElsewhere(): Set<string> {
  try {
    const f = resolve(ROOT, '..', 'data', 'applications.json');
    if (!existsSync(f)) return new Set();
    const a = JSON.parse(readFileSync(f, 'utf8')) as Record<string, { outcome: string }>;
    return new Set(Object.keys(a).filter((k) => a[k].outcome === 'applied'));
  } catch { return new Set(); }
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Read the job description: what experience it asks, the stated pay, and which of your skills it mentions. */
export function analyze(job: Job, resumeSkills: string[]): { experience: string; pay: string; skills: string[]; missing: string[]; score: number } {
  const text = `${job.title}\n${job.header ?? ''}\n${job.description ?? ''}`;
  const exp = extractRanges(job.description ?? '')[0]?.text ?? '';
  const r = parseSalaryRangeLpa(text);
  const pay = r ? (r.min === 0 ? `up to ${r.max} LPA` : Number.isFinite(r.max) ? `${r.min} - ${r.max} LPA` : `${r.min}+ LPA`) : '';
  const a = atsScore(text, resumeSkills);
  return { experience: exp, pay, skills: a.matched, missing: a.missing, score: a.score };
}

const pad = (n: number) => String(n).padStart(2, '0');
const day = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Rebuild data/job-matches.xlsx: the jobs that fit you, best match (most of your skills) first, with a link to each. */
export function writeMatchesReport(): string | null {
  const done = appliedElsewhere();
  const m = new MatchStore().all().filter((r) => r.verdict === 'match' && !done.has(r.id)).sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || b.at.localeCompare(a.at)); // best match first, then newest
  const rows: Cell[][] = [['#', 'ATS score %', 'Source', 'Company', 'Job title', 'Location', 'Experience asked', 'Pay stated', 'Apply type', 'Skills you have', 'Skills missing from resume', 'Found', 'Link']];
  m.forEach((r, i) => {
    const d = new Date(r.at);
    rows.push([i + 1, r.score ?? 0, r.source ?? 'LinkedIn', r.company, r.title, r.location, r.experience ?? '', r.pay ?? '', r.applyType ?? '', (r.skills ?? []).join(', '), (r.missing ?? []).join(', '), `${day(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`, { text: 'Open job', url: r.url }]);
  });
  const out = resolve(ROOT, 'data', 'job-matches.xlsx');
  try {
    writeXlsx(out, [{ name: 'Matches', widths: [5, 11, 10, 30, 46, 26, 16, 16, 17, 50, 40, 17, 12], rows }]);
    log.ok(`Matching-jobs report updated: data/job-matches.xlsx  (${m.length} jobs)`);
    return out;
  } catch (e) {
    log.warn(`Could not update data/job-matches.xlsx (${(e as Error).message}). If it is open in Excel, close it and run: npm run matches`);
    return null;
  }
}
