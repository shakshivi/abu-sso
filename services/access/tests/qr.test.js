'use strict';
const { makeKeys } = require('./helpers');
const { signToken, verifyToken, loadKeys } = require('../src/qr');

const { privateKey, publicKey } = makeKeys();
const now = Date.UTC(2026, 11, 6, 12, 0, 0);
const payload = () => ({
  v: 1,
  cid: '11111111-1111-4111-8111-111111111111',
  sub: '22222222-2222-4222-8222-222222222222',
  name: 'Sample Student',
  jti: '33333333-3333-4333-8333-333333333333',
  iat: now / 1000,
  exp: now / 1000 + 60,
});

describe('QR token', () => {
  test('a signed token verifies with the public key and returns its payload', () => {
    const token = signToken(payload(), privateKey);
    expect(token.startsWith('abu1.')).toBe(true);
    expect(verifyToken(token, publicKey, now)).toMatchObject({ cid: payload().cid, name: 'Sample Student' });
  });

  test('a token signed with a different key is rejected', () => {
    const other = makeKeys();
    const token = signToken(payload(), other.privateKey);
    expect(() => verifyToken(token, publicKey, now)).toThrow(expect.objectContaining({ code: 'invalid_token' }));
  });

  test('changing any part of the payload invalidates the signature (tampering)', () => {
    const token = signToken(payload(), privateKey);
    const [prefix, body, sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...payload(), name: 'Someone Else' })).toString('base64url');
    expect(() => verifyToken(`${prefix}.${forged}.${sig}`, publicKey, now)).toThrow(expect.objectContaining({ code: 'invalid_token' }));
    expect(body).not.toBe(forged);
  });

  test.each([[''], ['garbage'], ['a.b'], ['abu1.only'], ['abu2.x.y'], [null], [undefined], [123], ['x'.repeat(5000)]])(
    'malformed input %p is rejected',
    (input) => {
      expect(() => verifyToken(input, publicKey, now)).toThrow(expect.objectContaining({ code: 'invalid_token' }));
    }
  );

  test('a token is valid until its expiry and rejected from that moment on', () => {
    const token = signToken(payload(), privateKey);
    expect(() => verifyToken(token, publicKey, now + 59_000)).not.toThrow();
    expect(() => verifyToken(token, publicKey, now + 60_000)).toThrow(expect.objectContaining({ code: 'expired' }));
  });

  test('an expired token still reports its (signature-verified) payload so the scan can be audited', () => {
    const token = signToken(payload(), privateKey);
    try {
      verifyToken(token, publicKey, now + 120_000);
    } catch (e) {
      expect(e.payload.cid).toBe(payload().cid);
      return;
    }
    throw new Error('expected an expiry error');
  });

  test('a validly signed token with missing or wrong fields is rejected', () => {
    const bad = { ...payload(), cid: 'not-a-uuid' };
    expect(() => verifyToken(signToken(bad, privateKey), publicKey, now)).toThrow(expect.objectContaining({ code: 'invalid_token' }));
    const noExp = { ...payload() };
    delete noExp.exp;
    expect(() => verifyToken(signToken(noExp, privateKey), publicKey, now)).toThrow(expect.objectContaining({ code: 'invalid_token' }));
  });
});

describe('loadKeys', () => {
  test('loads a key pair from PEM environment variables, including escaped newlines', () => {
    const priv = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const pub = publicKey.export({ type: 'spki', format: 'pem' });
    const loaded = loadKeys({ QR_PRIVATE_KEY_PEM: priv.replace(/\n/g, '\\n'), QR_PUBLIC_KEY_PEM: pub });
    const token = signToken(payload(), loaded.privateKey);
    expect(() => verifyToken(token, publicKey, now)).not.toThrow();
  });

  test('falls back to a temporary key pair with a warning when none is configured', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const loaded = loadKeys({});
    expect(warn).toHaveBeenCalled();
    expect(() => verifyToken(signToken(payload(), loaded.privateKey), loaded.publicKey, now)).not.toThrow();
    warn.mockRestore();
  });
});
