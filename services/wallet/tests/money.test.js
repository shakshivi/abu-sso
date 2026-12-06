'use strict';
const { parseAmount, validateIdempotencyKey } = require('../src/money');

describe('parseAmount', () => {
  test.each([
    ['100', '100.00'],
    ['100.5', '100.50'],
    ['100.50', '100.50'],
    [100.5, '100.50'],
    ['0.01', '0.01'],
    [' 25 ', '25.00'],
  ])('accepts %p as %p', (input, expected) => {
    expect(parseAmount(input)).toBe(expected);
  });

  test.each([[0], ['0'], ['0.00'], [-5], ['-5'], ['abc'], [''], [null], [undefined], ['1.234'], ['1e3'], [NaN], [Infinity], [{}], [[]], ['10,00']])(
    'rejects %p',
    (input) => {
      expect(() => parseAmount(input)).toThrow(expect.objectContaining({ status: 400, code: 'invalid_amount' }));
    }
  );

  test('rejects amounts above the per-transaction limit', () => {
    expect(() => parseAmount('500000.01')).toThrow(expect.objectContaining({ code: 'invalid_amount' }));
    expect(parseAmount('500000')).toBe('500000.00');
  });
});

describe('validateIdempotencyKey', () => {
  test('accepts 8 to 64 URL-safe characters', () => {
    expect(validateIdempotencyKey('abcd1234')).toBe('abcd1234');
    expect(validateIdempotencyKey('a-b_C-1234567890')).toBe('a-b_C-1234567890');
    expect(validateIdempotencyKey('x'.repeat(64))).toHaveLength(64);
  });

  test.each([[undefined], [''], ['short'], ['x'.repeat(65)], ['has space 123'], ['semi;colon123'], [12345678]])('rejects %p', (key) => {
    expect(() => validateIdempotencyKey(key)).toThrow(expect.objectContaining({ status: 400, code: 'invalid_idempotency_key' }));
  });
});
