import { canonicalJson, hashRequest } from './request-hash.js';

describe('request hashing', () => {
  it('is independent of object key order', () => {
    expect(hashRequest({ a: 1, b: { y: 2, x: [1, { q: 1, p: 2 }] } })).toBe(
      hashRequest({ b: { x: [1, { p: 2, q: 1 }], y: 2 }, a: 1 }),
    );
  });

  it('distinguishes different bodies and array orders', () => {
    expect(hashRequest({ qty: 1 })).not.toBe(hashRequest({ qty: 2 }));
    expect(hashRequest([1, 2])).not.toBe(hashRequest([2, 1]));
  });

  it('ignores undefined properties and handles empty bodies', () => {
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
    expect(canonicalJson(undefined)).toBe('null');
  });
});
