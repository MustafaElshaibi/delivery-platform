// Checks deploy/monitoring with the real promtool (`pnpm monitoring:check`): the rules, their test
// cases and every dashboard query. It needs Docker and fails without it.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const IMAGE = 'prom/prometheus:v3.17.0';
const source = resolve(import.meta.dirname, '../deploy/monitoring');

function fail(message) {
  console.error(`monitoring:check FAILED: ${message}`);
  process.exit(1);
}

if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) {
  fail(`Docker is not available. It is needed to run promtool from ${IMAGE}; nothing was checked.`);
}

const dashboard = JSON.parse(readFileSync(join(source, 'grafana/wassel-overview.json'), 'utf8'));
const queries = dashboard.panels.flatMap((panel) => (panel.targets ?? []).map((t) => t.expr));

// The dashboard's queries as recording rules, so that promtool parses and evaluates them too.
const recorded = [
  'groups:',
  '  - name: dashboard',
  '    rules:',
  ...queries.flatMap((expr, i) => [
    `      - record: dashboard:query_${i}`,
    `        expr: ${JSON.stringify(expr)}`,
  ]),
  '',
].join('\n');
const tests = readFileSync(join(source, 'alerts.test.yml'), 'utf8');
const combined = tests.replace('  - alerts.yml\n', '  - alerts.yml\n  - dashboard.rules.yml\n');
if (combined === tests) fail('alerts.test.yml no longer lists alerts.yml in rule_files');

const work = mkdtempSync(join(tmpdir(), 'monitoring-check-'));
let failed;
try {
  for (const file of ['alerts.yml', 'alerts.test.yml']) {
    copyFileSync(join(source, file), join(work, file));
  }
  writeFileSync(join(work, 'dashboard.rules.yml'), recorded);
  writeFileSync(join(work, 'dashboard.test.yml'), combined);
  // promtool runs as an unprivileged user in the container.
  chmodSync(work, 0o755);
  for (const file of [
    'alerts.yml',
    'alerts.test.yml',
    'dashboard.rules.yml',
    'dashboard.test.yml',
  ]) {
    chmodSync(join(work, file), 0o644);
  }

  const promtool = (...args) => {
    const run = spawnSync(
      'docker',
      // prettier-ignore
      ['run', '--rm', '--network', 'none', '--entrypoint', 'promtool', '-v', `${work}:/m:ro`, IMAGE, ...args],
      { stdio: 'inherit' },
    );
    if (run.status !== 0) failed ??= `promtool ${args.join(' ')}`;
  };
  promtool('check', 'rules', '/m/alerts.yml', '/m/dashboard.rules.yml');
  promtool('test', 'rules', '/m/alerts.test.yml');
  // The same cases with the dashboard queries evaluated against their series.
  promtool('test', 'rules', '/m/dashboard.test.yml');
} finally {
  rmSync(work, { recursive: true, force: true });
}
if (failed) fail(failed);
process.stdout.write(
  `monitoring:check passed: rules, test cases and ${queries.length} dashboard queries.\n`,
);
