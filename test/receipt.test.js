'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseReceipt } = require('../src/receipt');

const today = new Date('2026-12-21T12:00:00Z');

test('reads a typical UK café receipt', () => {
  const r = parseReceipt(`GREGGS
High Street, Leeds
VAT No 123 4567 89
Date: 14/12/2026 12:41
Sausage Roll 1.30
Steak Bake 2.15
Coke 500ml 1.85
TOTAL £5.30
CARD 5.30
CHANGE 0.00`, { today });
  assert.deepEqual(r, { merchant: 'Greggs', amount: 5.3, amount_sure: true, date: '2026-12-14', category: 'Food & snacks', currency: 'GBP' });
});

test('prefers the grand total over subtotal and VAT, and reads written dates', () => {
  const r = parseReceipt(`Odeon Cinemas
Leicester Square
12 Nov 2026 19:05
Adult ticket 11.99
Popcorn 6.50
Subtotal 18.49
VAT 3.08
Amount due 18.49
Card payment 18.49`, { today });
  assert.equal(r.merchant, 'Odeon Cinemas');
  assert.equal(r.amount, 18.49);
  assert.equal(r.date, '2026-11-12');
  assert.equal(r.category, 'Entertainment');
});

test('total on the following line, US date order', () => {
  const r = parseReceipt(`TARGET
11/03/2026
NOTEBOOK 3.99
PENS 2.49
TOTAL
$6.48`, { today, monthFirst: true });
  assert.equal(r.amount, 6.48);
  assert.equal(r.date, '2026-11-03');
  assert.equal(r.category, 'School');
});

test('falls back to the largest amount when there is no TOTAL line, and ignores future dates', () => {
  const r = parseReceipt(`Corner Shop
Crisps 0.85
Drink 1.20
Sweets 0.99
3.04
Cash 5.00
Change 1.96
01/01/2031`, { today });
  assert.equal(r.amount, 3.04);
  assert.equal(r.amount_sure, false);
  assert.equal(r.date, null);
});

test('copes with unreadable text', () => {
  assert.deepEqual(parseReceipt('~~ ### ~~', { today }), { merchant: null, amount: null, amount_sure: false, date: null, category: null, currency: null });
});
