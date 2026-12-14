import { resolve } from 'node:path';
import { writeFileSync } from 'node:fs';
import { ROOT } from './config.js';
import { Store } from './store.js';
import { writeXlsx, type Cell } from './xlsx.js';
import { log } from './logger.js';

const pad = (n: number) => String(n).padStart(2, '0');
const day = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Rebuild data/jobs-report.xlsx: one sheet with only the jobs applied to, newest on the top row. */
export function writeJobsReport(): string | null {
  const applied = new Store().all()
    .filter((r) => r.outcome === 'applied')
    .sort((a, b) => b.at.localeCompare(a.at)); // newest first: a new application goes on the top row

  const rows: Cell[][] = [['#', 'Applied date', 'Time', 'Company', 'Job title', 'Location', 'LinkedIn link', 'Company site', 'Job ID']];
  applied.forEach((r, i) => {
    const d = new Date(r.at);
    rows.push([applied.length - i, day(d), `${pad(d.getHours())}:${pad(d.getMinutes())}`, r.company, r.title, r.location, { text: 'Open job', url: r.url }, r.siteUrl ? { text: 'Open application page', url: r.siteUrl } : '', r.id]);
  });

  const out = resolve(ROOT, 'data', 'jobs-report.xlsx');
  try {
    writeXlsx(out, [{ name: 'Applied', widths: [5, 13, 9, 32, 44, 26, 12, 14], rows }]);
    log.ok(`Excel report updated: data/jobs-report.xlsx  (${applied.length} applied in total)`);
    return out;
  } catch (e) {
    // most likely the file is open in Excel (locked). Keep ONE report file: it is rebuilt completely next time.
    log.warn(`Could not update data/jobs-report.xlsx (${(e as Error).message}). If it is open in Excel, close it and run: npm run excel`);
    return null;
  }
}

/** Rebuild data/questions-answered.json: for every job that asked form questions, which questions and what was filled in (newest first). */
export function writeQuestionsReport(): string | null {
  const jobs = new Store().all()
    .filter((r) => r.qa?.length)
    .sort((a, b) => b.at.localeCompare(a.at))
    .map((r) => ({
      date: day(new Date(r.at)),
      time: `${pad(new Date(r.at).getHours())}:${pad(new Date(r.at).getMinutes())}`,
      company: r.company,
      job: r.title,
      outcome: r.outcome,
      ...(r.reason ? { reason: r.reason } : {}),
      link: r.url,
      questions: r.qa!.map((q) => ({ question: q.question, answer: q.answer })),
    }));
  const out = resolve(ROOT, 'data', 'questions-answered.json');
  try {
    writeFileSync(out, JSON.stringify(jobs, null, 2));
    log.ok(`Questions report updated: data/questions-answered.json  (${jobs.length} jobs with questions)`);
    return out;
  } catch (e) {
    log.warn(`Could not write data/questions-answered.json: ${(e as Error).message}`);
    return null;
  }
}
