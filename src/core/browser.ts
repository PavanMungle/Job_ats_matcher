import { chromium, type BrowserContext } from 'playwright';
import { resolve } from 'node:path';
import { ROOT } from './config.js';

/** Persistent profile: you log in once by hand, the session is reused. Credentials never touch this code. */
export async function launch(headless = false): Promise<BrowserContext> {
  const ctx = await chromium.launchPersistentContext(resolve(ROOT, '.browser-profile'), {
    headless,
    viewport: { width: 1366, height: 850 },
    args: ['--disable-blink-features=AutomationControlled'],
  });
  // fail fast instead of waiting 30s on every missing/blocked element
  ctx.setDefaultTimeout(6000);
  ctx.setDefaultNavigationTimeout(60000); // page loads can be slow; only element actions fail fast
  return ctx;
}


