import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT } from './config.js';

export interface AnswerRule { match: string; answer: string }
export type QType = 'text' | 'number' | 'textarea' | 'select' | 'radio' | 'date';

export interface BankEntry {
  question: string;
  type: QType;
  options: string[];
  /** Fill this in. Empty = unanswered (jobs asking it get skipped). */
  answer: string;
  seen: number;
  jobs: string[];
  /** Other values to try, in order, if LinkedIn rejects `answer` (wrong format / range). */
  alts?: string[];
}

export const normalize = (q: string): string =>
  q.toLowerCase().replace(/\*/g, '').replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Persistent question -> answer store (config/answers.json). Edited by you, read by the automation. */
export class QuestionBank {
  private file = resolve(ROOT, 'config', 'answers.json');
  entries: Record<string, BankEntry> = {};
  constructor() {
    if (existsSync(this.file)) this.entries = JSON.parse(readFileSync(this.file, 'utf8').replace(/^\uFEFF/, ''));
  }
  get(q: string): BankEntry | undefined { return this.entries[normalize(q)]; }
  record(q: string, type: QType, options: string[], job: string): void {
    const k = normalize(q);
    if (!k) return;
    const e = (this.entries[k] ??= { question: q.replace(/\*/g, '').trim(), type, options, answer: '', seen: 0, jobs: [] });
    e.seen++;
    if (options.length) e.options = options;
    if (job && e.jobs.length < 3 && !e.jobs.includes(job)) e.jobs.push(job);
  }
  setAnswer(q: string, answer: string): void {
    const e = this.entries[normalize(q)];
    if (e) e.answer = answer;
  }
  /** Remember another value to try for this question (kept after the main answer). */
  addAlt(q: string, value: string): void {
    const e = this.entries[normalize(q)];
    if (!e || !value || e.answer === value) return;
    (e.alts ??= []);
    if (!e.alts.includes(value)) e.alts.push(value);
  }
  /** `value` was accepted by LinkedIn: make it the main answer; the old main answer stays as a fallback. */
  promote(q: string, value: string): void {
    const e = this.entries[normalize(q)];
    if (!e || !value || e.answer === value) return;
    const alts = (e.alts ?? []).filter((v) => v !== value);
    if (e.answer) alts.unshift(e.answer);
    e.answer = value;
    e.alts = alts;
  }
  save(): void { writeFileSync(this.file, JSON.stringify(this.entries, null, 2)); }
}

/** Answer lookup: bank (exact normalized question) first, then ordered regex rules from config. */
export class AnswerResolver {
  private rules: { re: RegExp; answer: string }[];
  constructor(rules: AnswerRule[], private bank?: QuestionBank) {
    this.rules = rules.map((r) => ({ re: new RegExp(r.match, 'i'), answer: r.answer }));
  }
  resolve(question: string): string | null {
    const b = this.bank?.get(question)?.answer;
    if (b) return b;
    const q = question.replace(/\s+/g, ' ').trim();
    return this.rules.find((r) => r.re.test(q))?.answer ?? null;
  }
}

/** Pick the option whose text best matches the wanted answer. Numbers also match ranges ("2 to 4 years", "3-5", "3+"). */
export function pickOption(options: string[], want: string): number {
  const w = want.toLowerCase().trim();
  const exact = options.findIndex((o) => o.toLowerCase().trim() === w);
  if (exact >= 0) return exact;
  if (/^\d+(\.\d+)?$/.test(w)) {
    const n = Number(w);
    let best = -1, bestWidth = Infinity;
    options.forEach((o, i) => {
      const t = o.toLowerCase().replace(/[\u2013\u2014]/g, '-').replace(/(\d),(?=\d)/g, '$1');
      let m = t.match(/(\d+(?:\.\d+)?)\s*(?:-|to)\s*(\d+(?:\.\d+)?)/);
      if (m && n >= +m[1] && n <= +m[2] && +m[2] - +m[1] < bestWidth) { best = i; bestWidth = +m[2] - +m[1]; return; }
      m = t.match(/^(\d+(?:\.\d+)?)\s*(?:years?|yrs?)?\s*(\+|plus|and above|or more)/);
      if (m && n >= +m[1] && 1000 < bestWidth) { best = i; bestWidth = 1000; return; }
      m = t.match(/^(\d+(?:\.\d+)?)\s*(?:years?|yrs?)?$/);
      if (m && +m[1] === n) { best = i; bestWidth = -1; }
    });
    if (best >= 0) return best;
  }
  return options.findIndex((o) => o.toLowerCase().includes(w));
}

