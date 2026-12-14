import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT } from './config.js';
import { log } from './logger.js';
import { MatchStore, appliedElsewhere } from './match.js';
import { resumeFileName } from './tailor.js';

const esc = (s: string) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const chips = (a: string[] | undefined, cls: string) => (a ?? []).map((s) => `<span class="chip ${cls}">${esc(s)}</span>`).join('');

/** data/job-report.html: one page with everything: the shortlisted jobs ranked by ATS score, their links, tailored resumes, and what was skipped and why. */
export function writeFullReport(): string | null {
  const all = new MatchStore().all();
  const done = appliedElsewhere();
  const jobs = all.filter((r) => r.verdict === 'match' && !done.has(r.id)).sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || b.at.localeCompare(a.at));
  const skips = all.filter((r) => r.verdict === 'skip');
  const why: Record<string, number> = {};
  skips.forEach((r) => { const k = (r.reason ?? 'other').replace(/\d+y outside.*/, 'experience outside your range').replace(/^companyBlacklist.*/, 'service-based / blacklisted company').replace(/^titleFilter.*/, 'title not relevant').replace(/Easy Apply job.*/, 'Easy Apply job (not wanted)').replace(/^experienceFilter.*/, 'experience outside your range'); why[k] = (why[k] ?? 0) + 1; });
  const resumeDir = resolve(ROOT, 'resume', 'tailored');
  const rows = jobs.map((j, i) => {
    const pdf = resumeFileName(j);
    const hasPdf = existsSync(resolve(resumeDir, pdf));
    const sc = j.score ?? 0;
    return `<tr><td>${i + 1}</td><td><div class="bar"><i style="width:${sc}%"></i></div><b>${sc}%</b></td>
      <td><b>${esc(j.title)}</b><br>${esc(j.company)} · ${esc(j.location)}<br><small>${esc(j.source ?? 'LinkedIn')} · ${esc(j.applyType ?? '')} · found ${esc(j.at.slice(0, 16).replace('T', ' '))}</small></td>
      <td>${esc(j.experience || '-')}<br><small>${esc(j.pay || 'pay not stated')}</small></td>
      <td>${chips(j.skills, 'ok')}</td><td>${chips(j.missing, 'no')}</td>
      <td><a class="btn" href="${esc(j.url)}" target="_blank">Open job</a>${hasPdf ? `<br><a class="btn alt" href="../resume/tailored/${encodeURIComponent(pdf)}" target="_blank">Tailored resume</a>` : '<br><small>no resume yet (npm run resumes)</small>'}</td></tr>`;
  }).join('');
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Job match report</title><style>
  body{font-family:Segoe UI,Arial,sans-serif;margin:24px;color:#1b1f24;background:#f6f7f9}h1{margin:0 0 4px}.sub{color:#586069;margin-bottom:16px}
  .cards{display:flex;gap:12px;flex-wrap:wrap;margin-bottom:18px}.card{background:#fff;border:1px solid #d8dee4;border-radius:8px;padding:12px 18px}.card b{font-size:22px;display:block}
  table{border-collapse:collapse;width:100%;background:#fff;border:1px solid #d8dee4}th,td{border-bottom:1px solid #eaeef2;padding:8px 10px;vertical-align:top;text-align:left;font-size:13px}th{background:#eef1f4;position:sticky;top:0}
  .bar{background:#e5e9ed;border-radius:4px;height:8px;width:90px;margin-bottom:3px}.bar i{display:block;height:8px;border-radius:4px;background:#2da44e}
  .chip{display:inline-block;border-radius:10px;padding:1px 8px;margin:1px;font-size:11.5px}.ok{background:#dafbe1;color:#116329}.no{background:#ffebe9;color:#82071e}
  .btn{display:inline-block;background:#0969da;color:#fff;text-decoration:none;padding:3px 10px;border-radius:5px;margin:2px 0;font-size:12px}.alt{background:#6e7781}small{color:#6e7781}h2{margin-top:26px}
  </style></head><body><h1>Job match report</h1><div class="sub">Company-website jobs only · ranked by ATS score (share of the skills a job asks for that are in your resume) · generated ${esc(new Date().toLocaleString())} · nothing is applied automatically</div>
  <div class="cards"><div class="card"><b>${all.length}</b>jobs read</div><div class="card"><b>${jobs.length}</b>shortlisted</div><div class="card"><b>${jobs.filter((j) => (j.score ?? 0) >= 70).length}</b>ATS 70%+</div><div class="card"><b>${skips.length}</b>skipped</div></div>
  <table><tr><th>#</th><th>ATS</th><th>Job</th><th>Experience / pay</th><th>Skills you have</th><th>Skills missing from resume</th><th>Links</th></tr>${rows || '<tr><td colspan="7">No matches yet. Run: npm run scan</td></tr>'}</table>
  <h2>Why jobs were skipped</h2><table style="width:auto"><tr><th>Reason</th><th>Jobs</th></tr>${Object.entries(why).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v}</td></tr>`).join('')}</table>
  </body></html>`;
  const out = resolve(ROOT, 'data', 'job-report.html');
  try { writeFileSync(out, html); log.ok(`Full report: data/job-report.html  (${jobs.length} shortlisted, ${all.length} read)`); return out; }
  catch (e) { log.warn(`Could not write data/job-report.html: ${(e as Error).message}`); return null; }
}
