import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { ROOT } from './config.js';
import { log } from './logger.js';
import { MatchStore, type MatchRecord } from './match.js';

interface Profile {
  name: string; headline: string; contact: string[]; years: string; summaryRest: string;
  skillGroups: { label: string; skills: string[] }[];
  experience: { company: string; dates: string; role: string; bullets: string[] }[];
  education: string[];
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const norm = (s: string) => s.toLowerCase();

/** How the job's wording for a skill is shown on the resume (same skill, the job's term). */
const DISPLAY: Record<string, string> = {
  javascript: 'JavaScript', typescript: 'TypeScript', python: 'Python', playwright: 'Playwright', git: 'Git', jira: 'JIRA', jenkins: 'Jenkins', selenium: 'Selenium', java: 'Java', docker: 'Docker',
  'ci/cd': 'CI/CD', 'rest api': 'REST APIs', 'api testing': 'API Testing', sql: 'SQL', aws: 'AWS', gcp: 'GCP', 'power bi': 'Power BI', rag: 'RAG Applications',
  'ai tools': 'AI Tools', jmeter: 'JMeter', soapui: 'SoapUI', browserstack: 'BrowserStack', 'page object model': 'Page Object Model (POM)', 'c#': 'C#', '.net': '.NET',
  mysql: 'MySQL', postgresql: 'PostgreSQL', testng: 'TestNG', junit: 'JUnit', bdd: 'BDD', tdd: 'TDD', 'github actions': 'GitHub Actions', 'gitlab ci': 'GitLab CI', 'azure devops': 'Azure DevOps',
};
const show = (s: string) => DISPLAY[s] ?? s.replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** Resume for one job: only your real experience, reordered and worded for that job. Extra skills are only those you confirmed in config (match.alsoUsed). */
export function buildHtml(p: Profile, job: MatchRecord, alsoUsed: string[]): { html: string; keywords: string[]; covered: number; total: number } {
  const wanted = [...(job.skills ?? []), ...(job.missing ?? [])];
  const confirmed = new Set(alsoUsed.map(norm));
  const resumeHas = new Set((job.skills ?? []).map(norm));
  const extras = wanted.filter((w) => !resumeHas.has(norm(w)) && confirmed.has(norm(w)));
  const covered = wanted.filter((w) => resumeHas.has(norm(w)) || confirmed.has(norm(w))).length;
  const jobWords = wanted.map(norm);

  const relevance = (text: string) => jobWords.reduce((n, w) => n + (norm(text).includes(w) ? 1 : 0), 0);
  const groups = p.skillGroups.map((g) => ({ ...g, skills: [...g.skills].sort((a, b) => relevance(b) - relevance(a)) }))
    .sort((a, b) => a.skills.reduce((n, s) => n + relevance(s), 0) < b.skills.reduce((n, s) => n + relevance(s), 0) ? 1 : -1);
  const top = [...new Set([...(job.skills ?? []).map(show)].slice(0, 6))];
  const summary = `${p.headline.split('|')[1]?.trim() ?? 'QA Automation Engineer'} with ${p.years} years of experience in ${p.summaryRest.split('.')[0].replace(/^./, (c) => c)}. Hands-on with ${top.join(', ')}. ${p.summaryRest.split('.').slice(1).join('.').trim()}`.replace(/\s+\./g, '.');
  const exp = p.experience.map((e, i) => ({ ...e, bullets: [...e.bullets].sort((a, b) => relevance(b) - relevance(a)).slice(0, i === 0 ? 7 : 5) }));
  // Technologies line under the most recent role: the job's skills that are on your resume, then the extra ones you confirmed in config (no new claims about outcomes)
  const techLine = [...new Set([...(job.skills ?? []), ...extras].map((x) => show(x)))].join(', ');
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    body{font-family:Arial,Helvetica,sans-serif;font-size:9.6pt;color:#111;margin:0;line-height:1.28}
    h1{text-align:center;font-size:20pt;margin:0}.sub{text-align:center;font-size:10.5pt}.contact{text-align:center;font-size:8.8pt;margin-bottom:4px}
    h2{font-size:10.5pt;border-bottom:1.3px solid #111;margin:9px 0 3px;padding-bottom:1px}
    .row{display:flex;justify-content:space-between;font-weight:bold}.role{font-style:italic}ul{margin:2px 0 4px 16px;padding:0}li{margin:1px 0;text-align:justify}
  </style></head><body>
  <h1>${esc(p.name)}</h1><div class="sub">${esc(p.headline)}</div><div class="contact">${p.contact.map(esc).join(' | ')}</div>
  <h2>PROFESSIONAL SUMMARY</h2><div>${esc(summary)}</div>
  <h2>TECHNICAL SKILLS</h2>
  ${groups.map((g) => `<div><b>${esc(g.label)}:</b> ${g.skills.map(esc).join(', ')}</div>`).join('')}
  ${extras.length ? `<div><b>Additional Tools &amp; Technologies:</b> ${extras.map((s) => esc(show(s))).join(', ')}</div>` : ''}
  <h2>PROFESSIONAL EXPERIENCE</h2>
  ${exp.map((e) => `<div class="row"><span>${esc(e.company)}</span><span>${esc(e.dates)}</span></div><div class="role">${esc(e.role)}</div><ul>${e.bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>${e === exp[0] && techLine ? `<div><b>Technologies:</b> ${esc(techLine)}</div>` : ''}`).join('')}
  <h2>EDUCATION</h2>${p.education.map((l, i) => `<div>${i === 0 ? `<b>${esc(l)}</b>` : esc(l)}</div>`).join('')}
  </body></html>`;
  return { html, keywords: wanted, covered, total: wanted.length };
}

/** File name of a job's tailored resume in resume/tailored/. */
export function resumeFileName(job: MatchRecord): string {
  return `${job.company}-${job.title}`.replace(/[^a-z0-9]+/gi, '_').slice(0, 70) + '.pdf';
}

/** One tailored PDF per shortlisted job in resume/tailored/. Returns what was written. */
export async function writeTailoredResumes(alsoUsed: string[], minAts = 0): Promise<{ file: string; job: MatchRecord; covered: number; total: number }[]> {
  const pf = resolve(ROOT, 'resume', 'profile.json');
  if (!existsSync(pf)) throw new Error('resume/profile.json is missing (your resume content as JSON).');
  const profile = JSON.parse(readFileSync(pf, 'utf8')) as Profile;
  const jobs = new MatchStore().all().filter((r) => r.verdict === 'match' && (r.score ?? 0) >= minAts).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const dir = resolve(ROOT, 'resume', 'tailored');
  mkdirSync(dir, { recursive: true });
  const out: { file: string; job: MatchRecord; covered: number; total: number }[] = [];
  const browser = await chromium.launch({ headless: true });
  try {
    for (const job of jobs) {
      const b = buildHtml(profile, job, alsoUsed);
      const page = await browser.newPage();
      await page.setContent(b.html);
      const name = resumeFileName(job).replace(/\.pdf$/, '');
      const file = resolve(dir, `${name}.pdf`);
      await page.pdf({ path: file, format: 'A4', margin: { top: '12mm', bottom: '12mm', left: '14mm', right: '14mm' } });
      await page.close();
      out.push({ file, job, covered: b.covered, total: b.total });
      log.ok(`tailored resume: resume/tailored/${name}.pdf  (${b.covered}/${b.total} of the job's skills on it)`);
    }
  } finally {
    await browser.close();
  }
  return out;
}
