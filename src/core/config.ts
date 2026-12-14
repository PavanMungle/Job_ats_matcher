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
    /** LinkedIn: one browser tab per job title, all working at the same time. false = one tab, titles one after another. */
    parallelTabs: z.boolean().default(false),
    maxPagesPerSearch: z.number().int().positive().default(3),
  }),
  limits: z.object({
    /** Stop each site after this many new matching jobs (`npm run scan -- --max=N` overrides it for one run). */
    maxMatchesPerRun: z.number().int().positive().default(500),
    /** LinkedIn: max new matches per job title per run, so every title gets a turn. 0 = no limit. */
    maxPerKeyword: z.number().int().nonnegative().default(0),
    /** Random pause between two job pages, so the sites are read at a human pace. */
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
    /** When a description states no experience requirement: 'keep' the job or 'skip' it ('apply' is the old name for 'keep'). */
    whenUnknown: z.enum(['keep', 'skip', 'apply']).default('keep'),
  }).prefault({}),
  plugins: z.array(z.string()).default([]),
});

export type Config = z.infer<typeof schema>;

export const ROOT = resolve(import.meta.dirname, '..', '..');

export function loadConfig(): Config {
  const path = resolve(ROOT, 'config', 'config.json');
  const example = resolve(ROOT, 'config', 'config.example.json');
  if (!existsSync(path)) {
    // First run on a new computer: start from the example automatically (no manual copy needed).
    if (!existsSync(example)) throw new Error('config/config.json not found and config/config.example.json is missing too.');
    copyFileSync(example, path);
    console.log('config/config.json was missing - created it from config.example.json. Edit it: job titles, locations, your experience and skills.');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, ''));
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
