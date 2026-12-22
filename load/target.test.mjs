import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveTarget } from './lib/target.js';

test('refuses to run without an explicit target', () => {
  assert.throws(() => resolveTarget({}), /set BASE_URL/);
});

test('accepts this machine without confirmation', () => {
  assert.equal(resolveTarget({ BASE_URL: 'http://127.0.0.1:3000/' }), 'http://127.0.0.1:3000');
});

test('needs the host named again for any other server', () => {
  const BASE_URL = 'https://api.staging.example.test';
  assert.throws(() => resolveTarget({ BASE_URL }), /LOAD_ALLOW_HOST/);
  assert.throws(
    () => resolveTarget({ BASE_URL, LOAD_ALLOW_HOST: 'other.test' }),
    /LOAD_ALLOW_HOST/,
  );
  assert.equal(resolveTarget({ BASE_URL, LOAD_ALLOW_HOST: 'api.staging.example.test' }), BASE_URL);
});

test('refuses a forbidden host and its subdomains, even when confirmed', () => {
  for (const BASE_URL of ['https://shop.example', 'https://API.shop.example.']) {
    const host = new URL(BASE_URL).hostname.replace(/\.$/, '');
    const env = { BASE_URL, LOAD_ALLOW_HOST: host, LOAD_FORBIDDEN_HOSTS: 'shop.example' };
    assert.throws(() => resolveTarget(env), /production or payment provider/);
  }
});

test('never targets a payment provider', () => {
  const env = { BASE_URL: 'https://api.stripe.com', LOAD_ALLOW_HOST: 'api.stripe.com' };
  assert.throws(() => resolveTarget(env), /payment provider/);
});

test('refuses anything but scheme, host and port', () => {
  for (const BASE_URL of ['api.example.test', 'http://user:pw@localhost', 'http://localhost/api']) {
    assert.throws(() => resolveTarget({ BASE_URL }), /must be http/);
  }
});
