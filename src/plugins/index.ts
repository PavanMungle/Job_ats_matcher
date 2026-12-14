import type { Config } from '../core/config.js';
import type { Job, Plugin } from '../core/types.js';
import { decide } from '../core/experience.js';

type Factory = (cfg: Config) => Plugin;

/** Register new plugins here, then list their key in config.plugins. */
export const registry: Record<string, Factory> = {
  /** Apply only when the candidate's years of experience fits the range the description asks for. */
  experienceFilter: (cfg) => ({
    name: 'experienceFilter',
    filterJob(job: Job) {
      const v = decide(job.description ?? '', cfg.experience.years, cfg.experience.whenUnknown);
      return v.apply ? null : v.reason;
    },
  }),
  titleFilter: (cfg) => ({
    name: 'titleFilter',
    filterJob(job: Job) {
      const t = job.title.toLowerCase();
      const { titleMustInclude: inc, titleMustNotInclude: exc } = cfg.filters;
      const bad = exc.find((w) => t.includes(w.toLowerCase()));
      if (bad) return `title contains "${bad}"`;
      if (inc.length && !inc.some((w) => t.includes(w.toLowerCase()))) return 'title missing required keyword';
      return null;
    },
  }),
  companyBlacklist: (cfg) => ({
    name: 'companyBlacklist',
    filterJob(job: Job) {
      const c = job.company.toLowerCase();
      return cfg.filters.companyBlacklist.some((b) => c.includes(b.toLowerCase())) ? 'company blacklisted' : null;
    },
  }),
};

export function loadPlugins(cfg: Config): Plugin[] {
  return cfg.plugins.map((n) => {
    const f = registry[n];
    if (!f) throw new Error(`Unknown plugin "${n}". Known: ${Object.keys(registry).join(', ')}`);
    return f(cfg);
  });
}

