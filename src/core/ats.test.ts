import test from 'node:test';
import assert from 'node:assert/strict';
import { atsScore } from './ats.js';

test('scores a job description against the resume skills', () => {
  const r = atsScore('We need Playwright, TypeScript and REST API testing with Jenkins CI/CD. Selenium and Java are a plus. Docker.');
  assert.ok(r.matched.includes('playwright') && r.matched.includes('typescript') && r.matched.includes('jenkins'));
  assert.deepEqual(r.missing.sort(), ['docker', 'java', 'selenium']);
  assert.equal(r.score, Math.round((100 * r.matched.length) / r.mentioned));
});

test('java does not match javascript and git does not match digital', () => {
  const r = atsScore('javascript and digital');
  assert.ok(!r.matched.includes('java') && !r.missing.includes('java'));
  assert.ok(!r.matched.includes('git'));
});

test('empty description gives 0', () => assert.equal(atsScore('nothing relevant here').score, 0));
