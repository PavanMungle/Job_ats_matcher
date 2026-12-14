import { DEFAULT_RESUME_SKILLS } from './ats.js';
import { readFileSync, existsSync, copyFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

const schema = z.object({
  search: z.object({
    keywords: z.array(z.string()).min(1),
    locations: z.array(z.string()).min(1),
    // 'any' | 'week' | 'month' | '<N>h' (e.g. 6h, 12h, 24h, 48h) | '<N>d' (e.g. 3d)
    postedWithin: z.string().regex(/^(any|week|month|\d+h|\d+d)$/i).default('24h'),
    easyApplyOnly: z.boolean().default(false),
    /** One browser tab per job title, all working at the same time. false = one tab, titles one after another. */
    parallelTabs: z.boolean().default(false),
    maxPagesPerSearch: z.number().int().positive().default(3),
  }),
  limits: z.object({
    maxApplicationsPerRun: z.number().int().positive().default(10),
    maxApplicationsPerDay: z.number().int().positive().default(25),
    /** Max applications per search keyword per run, so every job title gets a turn. 0 = no limit. */
    maxPerKeyword: z.number().int().nonnegative().default(0),
    minDelayMs: z.number().int().nonnegative().default(2500),
    maxDelayMs: z.number().int().nonnegative().default(7000),
  }),
  match: z.object({
    /** Skills that are in your resume (ATS scoring). Names come from the vocabulary in src/core/ats.ts. */
    resumeSkills: z.array(z.string()).default(DEFAULT_RESUME_SKILLS),
    /** Skills you have really used that are not on the base resume. Tailored resumes (npm run resumes) list the ones a job asks for. */
    alsoUsed: z.array(z.string()).default([]),
  }).prefault({}),
  filters: z.object({
    titleMustInclude: z.array(z.string()).default([]),
    titleMustNotInclude: z.array(z.string()).default([]),
    companyBlacklist: z.array(z.string()).default([]),
  }),
  experience: z.object({
    years: z.number().default(3),
    /** What to do when the description states no experience requirement. */
    whenUnknown: z.enum(['apply', 'skip']).default('apply'),
  }).prefault({}),
  /** Email a reminder when a question has been waiting for your answer in the terminal. Off unless enabled. */
  notify: z.object({
    enabled: z.boolean().default(false),
    afterSeconds: z.number().int().positive().default(90),
    /** After the reminder email, wait this many more minutes for an answer, then skip the job and move on. */
    skipAfterMinutes: z.number().positive().default(5),
    smtpHost: z.string().default(''),
    smtpPort: z.number().int().default(587),
    /** true for port 465 (TLS from the start); false for 587 (STARTTLS). */
    secure: z.boolean().default(false),
    user: z.string().default(''),
    /** App password. Or leave empty and set the NOTIFY_SMTP_PASS environment variable instead. */
    pass: z.string().default(''),
    from: z.string().default(''),
    to: z.string().default(''),
  }).prefault({}),
  plugins: z.array(z.string()).default([]),
  resumePath: z.string().default(''),
  answers: z.array(z.object({ match: z.string(), answer: z.string() })).default([]),
});

export type Config = z.infer<typeof schema>;

export const ROOT = resolve(import.meta.dirname, '..', '..');

/** Read secrets from the project's .env file (KEY=value per line) into process.env; real environment variables win. */
function loadDotEnv(): void {
  const file = resolve(ROOT, '.env');
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || m[1] in process.env) continue;
    process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
  }
}
loadDotEnv();

export function loadConfig(): Config {
  const path = resolve(ROOT, 'config', 'config.json');
  const example = resolve(ROOT, 'config', 'config.example.json');
  if (!existsSync(path)) {
    // First run on a new computer: start from the example automatically (no manual copy needed).
    if (!existsSync(example)) throw new Error('config/config.json not found and config/config.example.json is missing too.');
    copyFileSync(example, path);
    console.log('config/config.json was missing - created it from config.example.json. Edit it to add your own answers.');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    throw new Error(`config/config.json is not valid JSON (${(e as Error).message}). Fix it, or delete it to start again from the example.`);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n');
    throw new Error(`config/config.json has problems:\n${issues}\nFix those fields, or delete the file to start again from the example.`);
  }
  return parsed.data;
}
