// Pure-function tests for the PO receipt planner (overage spec). Run: npm test (builds first).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planReceipt } from '../dist/po/plan.js';

const line = (o) => ({ lineNo: 10000, type: 'Item', itemNo: '100043987', variantCode: '00004', webshopVariantCode: '25523-BLK-SM', locationCode: 'WESTERLY',
  quantity: 100, quantityReceived: 0, deposcoOverage: false, deposcoAddedItem: false, overageOfLineNo: 0, ...o });
const rcpt = (seq, item, quantity) => ({ lineNumber: `WSP1-${seq}`, item, quantity });

test('102 received on a line of 100 → 100 on the line, 2 as a new overage line', () => {
  const p = planReceipt([line()], [rcpt(10000, '25523-BLK-SM', 102)]);
  assert.deepEqual(p.lines, [{ lineNo: 10000, quantity: 100 }]);
  assert.deepEqual(p.overages, [{ lineNo: 10000, quantity: 2, item: '25523-BLK-SM', ordered: 100, deposco: 102 }]);
  assert.equal(p.added.length, 0);
});

test('split shipments: 15 then 7 on a line of 20 → second pass sends 5 on the line, 2 overage', () => {
  const p = planReceipt([line({ quantity: 20, quantityReceived: 15 })], [rcpt(10000, '25523-BLK-SM', 15), rcpt(10000, '25523-BLK-SM', 7)]);
  assert.deepEqual(p.lines, [{ lineNo: 10000, quantity: 5 }]);
  assert.equal(p.overages[0].quantity, 2);
});

test('same line goes over again: existing overage line is grown by the new units only', () => {
  const bc = [line({ quantity: 100, quantityReceived: 100 }), line({ lineNo: 20000, quantity: 2, quantityReceived: 2, deposcoOverage: true, overageOfLineNo: 10000 })];
  const p = planReceipt(bc, [rcpt(10000, '25523-BLK-SM', 105)]);
  assert.equal(p.lines.length, 0);
  assert.deepEqual(p.overages, [{ lineNo: 10000, quantity: 3, item: '25523-BLK-SM', ordered: 100, deposco: 105 }]);
});

test('in sync when original + overage lines already hold what Deposco received', () => {
  const bc = [line({ quantityReceived: 100 }), line({ lineNo: 20000, quantity: 2, quantityReceived: 2, deposcoOverage: true, overageOfLineNo: 10000 })];
  const p = planReceipt(bc, [rcpt(10000, '25523-BLK-SM', 102)]);
  assert.equal(p.lines.length + p.overages.length + p.added.length, 0);
  assert.equal(p.stats.inSync, 1);
});

test('wrong item received against the black line → added item, black line stays unreceived', () => {
  const p = planReceipt([line()], [rcpt(10000, '25523-NAV-SM', 4)]);
  assert.equal(p.lines.length, 0);
  assert.equal(p.stats.noDeposco, 1);
  assert.equal(p.added.length, 1);
  assert.equal(p.added[0].item, '25523-NAV-SM');
  assert.equal(p.added[0].quantity, 4);
  assert.equal(p.added[0].existing, null);
  assert.match(p.added[0].why, /line 10000/);
});

test('receipt on a Deposco line BC does not have → added item; existing added line is grown', () => {
  const bc = [line(), line({ lineNo: 20000, itemNo: '100043987', variantCode: '00009', webshopVariantCode: '25523-NAV-SM', quantity: 3, quantityReceived: 3, deposcoAddedItem: true })];
  const p = planReceipt(bc, [rcpt(3, '25523-nav-sm', 5)]);
  assert.equal(p.added.length, 1);
  assert.equal(p.added[0].quantity, 2);
  assert.equal(p.added[0].existing.lineNo, 20000);
});

test('BC ahead and unparseable receipts are counted, never posted', () => {
  const p = planReceipt([line({ quantityReceived: 10 })], [rcpt(10000, '25523-BLK-SM', 8), { lineNumber: 'junk', item: 'X', quantity: 1 }]);
  assert.equal(p.lines.length, 0);
  assert.equal(p.stats.bcAhead, 1);
  assert.equal(p.stats.unparseable, 1);
});
