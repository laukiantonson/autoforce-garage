import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core.js';

function fresh(limitRs = 1500) {
  const s = core.newState();
  const j = core.createJob(s, { limit_paise: limitRs * 100 });
  return { s, j };
}

test('plate normalisation and validation', () => {
  assert.equal(core.normPlate('mh12 ab-4521'), 'MH12AB4521');
  assert.ok(core.validPlate('MH 12 AB 4521'));
  assert.ok(!core.validPlate('hello'));
});

test('unknown codes are dropped and quantities bounded', () => {
  const { s, j } = fresh();
  core.applyCard(s, j, { lines: [{ code: 'NOPE', qty: 1 }, { code: 'SPARK_PLUG', qty: 99 }] });
  assert.equal(j.lines.length, 1);
  assert.equal(j.lines[0].qty, 10);
});

test('pricing is integer paise from the catalogue', () => {
  const { s, j } = fresh();
  core.applyCard(s, j, { lines: [{ code: 'ENGINE_OIL_CHANGE', qty: 1 }, { code: 'CHAIN_ADJUST', qty: 1 }] });
  assert.equal(j.estimate.total, 42000 + 10000 + 12000);
  assert.ok(Number.isInteger(j.estimate.total));
});

test('out of stock part is reserved from another branch', () => {
  const { s, j } = fresh();
  core.applyCard(s, j, { lines: [{ code: 'BRAKE_SHOE_REAR', qty: 1 }] });
  assert.equal(j.lines[0].source_branch, 'BANER');
  assert.match(j.lines[0].stock_note, /Reserved/);
});

test('reservations by other open jobs count against availability', () => {
  const s = core.newState();
  const a = core.createJob(s, {}); const b = core.createJob(s, {});
  core.applyCard(s, a, { lines: [{ code: 'BATTERY_12V', qty: 1 }] });
  core.applyCard(s, b, { lines: [{ code: 'BATTERY_12V', qty: 1 }] });
  assert.equal(a.lines[0].source_branch, 'KOTHRUD');
  assert.equal(b.lines[0].source_branch, 'BANER');
});

test('above limit needs customer approval, bound to revision', () => {
  const { s, j } = fresh(500);
  core.applyCard(s, j, { lines: [{ code: 'BRAKE_PAD_FRONT', qty: 1 }] });
  assert.equal(j.status, 'awaiting_customer');
  const rev = j.revision;
  core.recordCustomerDecision(s, j, { decision: 'approve', revision: rev });
  assert.equal(j.status, 'in_progress');
  core.applyCard(s, j, { lines: [{ code: 'BRAKE_PAD_FRONT', qty: 1 }, { code: 'OIL_FILTER', qty: 1 }] });
  assert.equal(j.revision, rev + 1);
  assert.equal(j.status, 'awaiting_customer', 'old approval must not carry over');
  assert.throws(() => core.recordCustomerDecision(s, j, { decision: 'approve', revision: rev }));
});

test('correction replaces the line (front -> rear)', () => {
  const { s, j } = fresh();
  core.applyCard(s, j, { lines: [{ code: 'BRAKE_PAD_FRONT', qty: 1 }] });
  core.applyCard(s, j, { lines: [{ code: 'BRAKE_SHOE_REAR', qty: 1 }] });
  assert.deepEqual(j.lines.map((l) => l.code), ['BRAKE_SHOE_REAR']);
});

test('discount needs manager; manager cannot replace customer consent', () => {
  const { s, j } = fresh(100);
  core.applyCard(s, j, { lines: [{ code: 'GENERAL_SERVICE', qty: 1 }], discount_percent: 10 });
  assert.equal(j.status, 'awaiting_customer');
  core.recordManagerDecision(s, j, { decision: 'approve', revision: j.revision });
  assert.equal(j.status, 'awaiting_customer');
  assert.throws(() => core.completeJob(s, j));
  core.recordCustomerDecision(s, j, { decision: 'approve', revision: j.revision });
  assert.equal(j.status, 'in_progress');
  assert.equal(j.estimate.discount, 4500);
});

test('discount is capped at 50%', () => {
  const { s, j } = fresh();
  core.applyCard(s, j, { lines: [{ code: 'GENERAL_SERVICE', qty: 1 }], discount_percent: 90 });
  assert.equal(j.flags.discount_pct, 50);
});

test('rejection closes the job and blocks completion', () => {
  const { s, j } = fresh(100);
  core.applyCard(s, j, { lines: [{ code: 'GENERAL_SERVICE', qty: 1 }] });
  core.recordCustomerDecision(s, j, { decision: 'reject', revision: j.revision });
  assert.equal(j.status, 'rejected');
  assert.throws(() => core.completeJob(s, j));
});

test('completion consumes stock from the source branch and logs it', () => {
  const { s, j } = fresh(5000);
  core.applyCard(s, j, { lines: [{ code: 'BRAKE_SHOE_REAR', qty: 1 }] });
  const before = s.stock.BRAKE_SHOE_REAR.BANER;
  core.completeJob(s, j);
  assert.equal(s.stock.BRAKE_SHOE_REAR.BANER, before - 1);
  assert.equal(j.status, 'completed');
  assert.ok(j.log.some((l) => l.action === 'job_completed'));
});
