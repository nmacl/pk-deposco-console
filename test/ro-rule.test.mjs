import { test } from 'node:test';
import assert from 'node:assert/strict';
import { returnLineTarget } from '../dist/ro/rule.js';

const rule = { wms: new Set(['WESTERLY']), holding: new Set(['RETURN', 'DROPSHIP']), from: 'SRTO009400' };
const line = (o) => ({ type: 'Item', webshopVariantCode: 'SKU-1', quantity: 2, locationCode: 'RETURN', stockItem: true, ...o });

test('return lines: which go to Deposco and which get moved to the warehouse', () => {
  assert.equal(returnLineTarget('SRTO009400', line({ locationCode: 'WESTERLY', stockItem: false }), rule), 'wms');
  assert.equal(returnLineTarget('SRTO009400', line(), rule), 'flip');
  assert.equal(returnLineTarget('SRTO009400', line({ locationCode: 'dropship' }), rule), 'flip');
  assert.equal(returnLineTarget('SRTO009400', line({ stockItem: false }), rule), null);      // not stocked
  assert.equal(returnLineTarget('SRTO009400', line({ locationCode: 'ODENTIRE' }), rule), null); // decorator
  assert.equal(returnLineTarget('SRTO009399', line(), rule), null);                           // before go-live
  assert.equal(returnLineTarget('SRTO009400', line(), { ...rule, from: '' }), null);          // rule off
  assert.equal(returnLineTarget('SRTO009400', line({ webshopVariantCode: '' }), rule), null);
  assert.equal(returnLineTarget('SRTO009400', line({ type: 'G/L Account' }), rule), null);
});
