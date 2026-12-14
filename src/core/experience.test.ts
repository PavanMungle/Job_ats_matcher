import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide } from './experience.js';

const d = (t: string) => decide(t, 3, 'apply');

test('ranges that include 3 apply', () => {
  assert.equal(d('Experience: 2 to 4 years in QA').apply, true);
  assert.equal(d('3-5 years of experience').apply, true);
  assert.equal(d('1+ years of experience').apply, true);
  assert.equal(d('2+ years experience required').apply, true);
  assert.equal(d('Minimum 3 years of experience').apply, true);
  assert.equal(d('3 years and above').apply, true);
  assert.equal(d('0 - 3 yrs experience').apply, true);
});

test('ranges that exclude 3 skip', () => {
  assert.equal(d('5+ years of experience').apply, false);
  assert.equal(d('4 to 8 years experience').apply, false);
  assert.equal(d('10+ yrs experience in test automation').apply, false);
  assert.equal(d('0-2 years of experience').apply, false);
  assert.equal(d('Up to 2 years experience').apply, false);
});

test('unknown follows whenUnknown', () => {
  assert.equal(decide('Great team, great culture', 3, 'apply').apply, true);
  assert.equal(decide('Great team, great culture', 3, 'skip').apply, false);
});

test('prefers the range next to the word experience', () => {
  const r = d('Total experience 2-4 years. Our company is 15 years old.');
  assert.equal(r.apply, true);
});
