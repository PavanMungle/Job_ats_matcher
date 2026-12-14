import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from './match.js';

test('analyze reads experience, pay and the ATS score', () => {
  const job = { id: '1', title: 'SDET', company: 'X', location: 'Bengaluru', url: 'u', header: '₹12L/yr - ₹20L/yr', description: 'We need 3-5 years of experience with Playwright, Selenium and Java. Postman API testing. Jenkins CI/CD.' };
  const a = analyze(job, ['playwright', 'postman', 'api testing', 'jenkins', 'ci/cd']);
  assert.ok(a.skills.includes('playwright') && a.skills.includes('jenkins'));
  assert.deepEqual(a.missing.sort(), ['java', 'selenium']);
  assert.ok(a.score > 50 && a.score < 100);
  assert.match(a.experience, /3/);
  assert.equal(a.pay, '12 - 20 LPA');
});
