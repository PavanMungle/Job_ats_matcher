import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AnswerResolver, pickOption } from './answers.js';

test('first matching rule wins, unknown returns null', () => {
  const r = new AnswerResolver([
    { match: 'years.*selenium', answer: '6' },
    { match: 'years.*experience', answer: '5' },
  ]);
  assert.equal(r.resolve('How many years of experience with Selenium?'), '6');
  assert.equal(r.resolve('Years of work experience'), '5');
  assert.equal(r.resolve('Favourite colour'), null);
});

test('pickOption prefers exact then partial', () => {
  assert.equal(pickOption(['Select', 'Yes', 'No'], 'yes'), 1);
  assert.equal(pickOption(['Select', 'Yes, I do', 'No'], 'yes'), 1);
  assert.equal(pickOption(['A', 'B'], 'c'), -1);
});

test('pickOption maps a number onto year ranges', () => {
  const o = ['Fresher', '0 to 6 months', '1 to 2 years', '2 to 4 years', '4 to 6 years', '10+ years'];
  assert.equal(pickOption(o, '3'), 3);
  assert.equal(pickOption(o, '5'), 4);
  assert.equal(pickOption(o, '12'), 5);
  assert.equal(pickOption(['3 years', '13 years'], '3'), 0);
});

test('pickOption understands Indian-format money ranges', () => {
  const o = ['0 to 200000 INR', '2,00,000 to 5,00,000 INR', '11,00,000 to 15,00,000 INR', '15,00,000 to 20,00,000 INR'];
  assert.equal(pickOption(o, '1210000'), 2);
  assert.equal(pickOption(o, '1600000'), 3);
  assert.equal(pickOption(o, '100000'), 0);
});
