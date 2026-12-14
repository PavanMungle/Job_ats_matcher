import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixCandidates } from './fixes.js';

test('CTC 12.1 where a whole number of rupees is needed', () => {
  assert.deepEqual(fixCandidates("What's your current CTC?", '12.1', 'Enter a whole number between 10000 and 99999999'), ['1210000', '12']);
});
test('does not retry a value already tried', () => {
  assert.deepEqual(fixCandidates('Expected salary', '16', 'Please enter a whole number larger than 100000', ['1600000']), []);
});
test('non-salary decimal becomes a whole number', () => {
  assert.deepEqual(fixCandidates('Years of experience with Selenium', '2.5', 'Enter a whole number'), ['3']);
});
test('text in a numeric field keeps only the number', () => {
  assert.deepEqual(fixCandidates('Notice period', '30 days', 'Please enter a valid number'), ['30']);
});
test('nothing to suggest for a message it does not understand', () => {
  assert.deepEqual(fixCandidates('Anything', 'abc', 'Please enter a valid answer'), []);
});
