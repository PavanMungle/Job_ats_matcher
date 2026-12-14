import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT } from './config.js';
import type { ApplicationRecord } from './types.js';

const dir = resolve(ROOT, 'data');
const file = resolve(dir, 'applications.json');

/** Tiny JSON-file store. Swap for SQLite later without touching callers. */
export class Store {
  private records: Record<string, ApplicationRecord> = {};

  constructor() {
    mkdirSync(dir, { recursive: true });
    if (existsSync(file)) this.records = JSON.parse(readFileSync(file, 'utf8'));
  }

  /** Jobs we are done with. Dry-runs, failures and missing-answer skips are retried on later runs. */
  seen(id: string): boolean {
    const r = this.records[id];
    if (!r) return false;
    if (r.outcome === 'applied') return true;
    // Skips caused by a missing answer are retried once answers are added; other skips (experience, blacklist, already applied) are final.
    return r.outcome === 'skipped' && !r.reason?.startsWith('no answer rule');
  }

  save(rec: ApplicationRecord): void {
    this.records[rec.id] = rec;
    writeFileSync(file, JSON.stringify(this.records, null, 2));
  }

  appliedToday(): number {
    const today = new Date().toISOString().slice(0, 10);
    return Object.values(this.records).filter((r) => r.outcome === 'applied' && r.at.startsWith(today)).length;
  }

  all(): ApplicationRecord[] {
    return Object.values(this.records);
  }
}

