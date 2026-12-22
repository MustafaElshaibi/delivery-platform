#!/usr/bin/env node
// Secret scan of the tracked files and of the history reachable from HEAD (T-SEC-004).
// Usage: node scripts/secret-scan.mjs
// Reports rule, place and length. It never prints a matched value.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const print = (line) => process.stdout.write(`${line}\n`);
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1024 ** 3 });

// Formats that are secrets wherever they appear.
const FORMATS = {
  'private-key': /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----(?:\\n|\s)*[A-Za-z0-9+/]{40,}/,
  'private-key-header': /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/,
  'aws-access-key': /\bAKIA[0-9A-Z]{16}\b/,
  'google-api-key': /\bAIza[0-9A-Za-z_-]{35}\b/,
  'stripe-key': /\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,}\b/,
  'stripe-webhook-secret': /\bwhsec_[0-9A-Za-z]{24,}\b/,
  'github-token': /\b(?:gh[pousr]_[0-9A-Za-z]{36,}|github_pat_[0-9A-Za-z_]{40,})\b/,
  'slack-token': /\bxox[abprs]-[0-9A-Za-z-]{20,}\b/,
  'twilio-sid-or-key': /\b(?:AC|SK)[0-9a-f]{32}\b/,
  jwt: /\beyJ[0-9A-Za-z_-]{10,}\.eyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{20,}/,
  'url-with-password': /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@'"`$<{]+:[^\s/@'"`$<{]{6,}@[^\s'"`]+/,
};
// A value given to a name that says it is a secret.
const ASSIGNED =
  /(?:secret|password|passwd|token|api[_-]?key|private[_-]?key|encryption[_-]?key|_KEY)[A-Za-z0-9_]*["']?\s*[:=]\s*["']?([A-Za-z0-9+/_=-]{16,})/i;
// Values that say in clear that they are not real.
const PLACEHOLDER =
  /change-?me|dev[-_ ]?only|ci[-_ ]?only|test|example|dummy|fake|stub|placeholder|local|sample|not[-_ ]?a|e2e|ZGV2LW9ubHkt|x{6,}|0123456789|1234567890/i;
// Lockfiles and generated files hold hashes, not secrets.
const SKIP = /(?:^|\/)(?:pnpm-lock\.yaml|pubspec\.lock|openapi\.json|routeTree\.gen\.ts)$/;

/** Looks random: mixed classes, and not an identifier or a path. */
const random = (value) =>
  /[0-9]/.test(value) &&
  /[a-z]/.test(value) &&
  /[A-Z]/.test(value) &&
  new Set(value).size >= 12 &&
  !/^[A-Za-z]+(?:[_/-][A-Za-z0-9]+)*$/.test(value);

const findings = new Map();
function check(file, place, line) {
  if (SKIP.test(file)) return;
  const report = (rule, value) => {
    const note = PLACEHOLDER.test(value) ? 'marked-as-not-real' : 'REVIEW';
    const key = `${rule}\0${file}\0${value}`;
    if (!findings.has(key)) findings.set(key, { note, rule, file, place, length: value.length });
  };
  for (const [rule, pattern] of Object.entries(FORMATS)) {
    const match = line.match(pattern);
    if (match) report(rule, match[0]);
  }
  const assigned = line.match(ASSIGNED);
  if (assigned && random(assigned[1])) report('assigned-value', assigned[1]);
}

const tracked = git('ls-files', '-z').split('\0').filter(Boolean);
for (const file of tracked) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  if (text.includes('\0')) continue;
  text.split('\n').forEach((line, i) => check(file, `line ${i + 1}`, line));
}

let commit = '';
let file = '';
for (const line of git('log', '-p', '-m', '--no-textconv', '--format=commit %h', 'HEAD').split(
  '\n',
)) {
  if (line.startsWith('commit ')) commit = line.slice(7);
  else if (line.startsWith('+++ b/')) file = line.slice(6);
  else if (line.startsWith('+')) check(file, `commit ${commit}`, line.slice(1));
}

const envFiles = git('log', '--diff-filter=A', '--name-only', '--format=', 'HEAD')
  .split('\n')
  .filter((name) => /(?:^|\/)\.env(?:\.[^/]*)?$|\.(?:pem|p12|pfx|jks|keystore)$/.test(name))
  .filter((name) => !name.endsWith('.example'));

const rows = [...findings.values()];
const review = rows.filter((row) => row.note === 'REVIEW');
print(`tracked files: ${tracked.length}; commits: ${git('rev-list', '--count', 'HEAD').trim()}`);
print(`env or key files ever committed: ${envFiles.length ? envFiles.join(', ') : 'none'}`);
print(`matches marked as not real: ${rows.length - review.length}; to review: ${review.length}`);
for (const row of review) print(`${row.rule}  ${row.file}  ${row.place}  length ${row.length}`);
if (process.argv.includes('--all'))
  for (const row of rows.filter((r) => r.note !== 'REVIEW'))
    print(`  (not real) ${row.rule}  ${row.file}  ${row.place}`);
