import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSalaryRangeLpa, fitToRange, adjustExpected, isExpectedSalaryQuestion } from './salary.js';

test('parses common INR ranges', () => {
  assert.deepEqual(parseSalaryRangeLpa('Pay: ₹12L/yr - ₹20L/yr'), { min: 12, max: 20 });
  assert.deepEqual(parseSalaryRangeLpa('Salary 10-16 LPA based on experience'), { min: 10, max: 16 });
  assert.deepEqual(parseSalaryRangeLpa('CTC: INR 12,00,000 - 18,00,000 per annum'), { min: 12, max: 18 });
  assert.deepEqual(parseSalaryRangeLpa('Rs 8 to 12 lakhs'), { min: 8, max: 12 });
  assert.deepEqual(parseSalaryRangeLpa('compensation up to 25 LPA'), { min: 0, max: 25 });
});
test('parses amounts written in millions (1 million = 10 lakh)', () => {
  assert.deepEqual(parseSalaryRangeLpa('Salary: ₹1.2M - ₹1.8M per year'), { min: 12, max: 18 });
  assert.deepEqual(parseSalaryRangeLpa('Compensation 1.2 to 1.8 million INR'), { min: 12, max: 18 });
  assert.deepEqual(parseSalaryRangeLpa('up to 2 million rupees annual salary'), { min: 0, max: 20 });
  assert.equal(parseSalaryRangeLpa('Revenue of $1.2M - $1.8M'), null);
  assert.equal(parseSalaryRangeLpa('5-8 lead engineers needed, CTC discussed'), null);
});
test('ignores experience ranges, dollars and monthly pay', () => {
  assert.equal(parseSalaryRangeLpa('3-5 years of experience in testing'), null);
  assert.equal(parseSalaryRangeLpa('$90,000 - $120,000 per year'), null);
  assert.equal(parseSalaryRangeLpa('₹40,000 - ₹50,000 per month'), null);
});
test('fits our value to the range', () => {
  assert.equal(fitToRange(16, { min: 12, max: 20 }), 16);      // inside -> keep
  assert.equal(fitToRange(16, { min: 8, max: 12 }), 12);       // above -> their maximum
  assert.equal(fitToRange(16, { min: 20, max: 28 }), 24);      // below -> middle
  assert.equal(fitToRange(16, { min: 0, max: 25 }), 16);       // "up to 25" and we are below -> keep
});
test('keeps the answer style (lakhs / rupees / LPA text)', () => {
  assert.equal(adjustExpected('16', { min: 8, max: 12 }), '12');
  assert.equal(adjustExpected('1600000', { min: 8, max: 12 }), '1200000');
  assert.equal(adjustExpected('16 LPA', { min: 20, max: 28 }), '24 LPA');
  assert.equal(adjustExpected('16', { min: 12, max: 20 }), null);
  assert.equal(adjustExpected('negotiable', { min: 12, max: 20 }), null);
});
test('only expected-salary questions', () => {
  assert.equal(isExpectedSalaryQuestion('What is your expected CTC?'), true);
  assert.equal(isExpectedSalaryQuestion('Salary expectations (LPA)'), true);
  assert.equal(isExpectedSalaryQuestion('ECTC'), true);
  assert.equal(isExpectedSalaryQuestion('What is your current CTC?'), false);
});
