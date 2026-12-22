import { check } from 'k6';
import http from 'k6/http';
import { API, PASSWORD } from './config.js';

// Tokens live 10 minutes by default: a virtual user signs in again when one expires.
const renewed = new Map();

export function login(account) {
  const res = http.post(
    `${API}/auth/login`,
    JSON.stringify({
      identifier: account.identifier,
      password: PASSWORD,
      clientType: account.clientType,
    }),
    { headers: { 'Content-Type': 'application/json' }, tags: { kind: 'auth', name: 'login' } },
  );
  if (res.status !== 200) {
    throw new Error(
      `Sign-in failed with ${res.status}: seeded accounts and rate limits (docs/load-testing.md)`,
    );
  }
  return res.json('data.accessToken');
}

/**
 * One API call. `name` groups the URL in the results, `kind` selects the threshold, and any status
 * in `expect` is a correct answer. Returns the response's `data`, or null.
 */
export function call(account, method, path, options) {
  const { name, kind = 'read', body, headers = {}, expect = [200, 201] } = options;
  const send = () =>
    http.request(method, `${API}${path}`, body === undefined ? null : JSON.stringify(body), {
      headers: {
        Authorization: `Bearer ${renewed.get(account.identifier) || account.token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      tags: { kind, name },
      responseCallback: http.expectedStatuses(401, ...expect),
    });
  let res = send();
  if (res.status === 401) {
    renewed.set(account.identifier, login(account));
    res = send();
  }
  const ok = check(res, { [`${name} answered as expected`]: (r) => expect.includes(r.status) });
  if (!ok || !res.body) return null;
  return { data: res.json('data'), headers: res.headers, status: res.status };
}
