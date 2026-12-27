import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// The repository has no YAML dependency of its own: use the parser @nestjs/swagger ships with.
const require = createRequire(import.meta.url);
const yaml = createRequire(require.resolve('@nestjs/swagger'))('js-yaml') as {
  load(source: string): unknown;
};

const root = resolve(import.meta.dirname, '../../../../..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

interface Rule {
  alert: string;
  expr: string;
  for: string;
  labels: { severity: string };
  annotations: { summary: string; first_step: string; runbook: string };
}

const rules = (
  yaml.load(read('deploy/monitoring/alerts.yml')) as { groups: { rules: Rule[] }[] }
).groups.flatMap((group) => group.rules);

const dashboard = JSON.parse(read('deploy/monitoring/grafana/wassel-overview.json')) as {
  panels: { type: string; title: string; targets?: { expr: string }[] }[];
};
const expressions = [
  ...rules.map((rule) => rule.expr),
  ...dashboard.panels.flatMap((panel) => (panel.targets ?? []).map((target) => target.expr)),
];

/** Every Prometheus name the application's own instruments can produce. */
function applicationMetrics(): Set<string> {
  const names = new Set<string>();
  const add = (name: string, kind: string, seconds: boolean) => {
    const base = name.replaceAll('.', '_') + (seconds ? '_seconds' : '');
    if (kind === 'Counter') names.add(`${base}_total`);
    else if (kind === 'Histogram') {
      for (const suffix of ['bucket', 'count', 'sum']) names.add(`${base}_${suffix}`);
    } else names.add(base);
  };
  const source = join(root, 'apps/api/src');
  for (const file of readdirSync(source, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts') || file.endsWith('.spec.ts') || file.startsWith('generated'))
      continue;
    const found = readFileSync(join(source, file), 'utf8').matchAll(
      /create(?:Observable)?(Counter|Histogram|Gauge)\(\s*'([^']+)'(\s*,\s*\{[^}]*unit: 's')?/g,
    );
    for (const [, kind, name, unit] of found) add(name!, kind!, unit !== undefined);
  }
  // Emitted by the instrumentation libraries the application starts (start-telemetry.ts).
  add('http.server.request.duration', 'Histogram', true);
  add('db.client.operation.duration', 'Histogram', true);
  add('db.client.connection.count', 'Gauge', false);
  add('db.client.connection.pending_requests', 'Gauge', false);
  return names;
}

/** From Prometheus and from the optional exporters of deploy/monitoring/README.md. */
const EXTERNAL = new Set([
  'up',
  'node_memory_MemAvailable_bytes',
  'node_memory_MemTotal_bytes',
  'probe_success',
  'probe_ssl_earliest_cert_expiry',
  'node_filesystem_avail_bytes',
  'node_filesystem_size_bytes',
  'pg_up',
  'pg_stat_activity_count',
  'pg_settings_max_connections',
  'pg_stat_archiver_failed_count',
  'redis_up',
  'redis_memory_used_bytes',
  'redis_aof_last_write_status',
  // Written by deploy/backup/run.sh (tested below).
  'wassel_backup_last_successful_check_timestamp_seconds',
]);

/** Label names allowed in a query: bounded sets, never an id or personal data. */
const LABELS = new Set([
  'actor',
  'cause',
  'code',
  'fstype',
  'http_request_method',
  'http_response_status_code',
  'http_route',
  'instance',
  'job',
  'kind',
  'le',
  'mountpoint',
  'queue',
  'reason',
  'result',
  'source',
  'state',
  'status',
  '__name__',
]);

const FUNCTIONS = new Set([
  'absent',
  'absent_over_time',
  'and',
  'by',
  'delta',
  'histogram_quantile',
  'increase',
  'max',
  'min',
  'offset',
  'or',
  'rate',
  'sum',
  'time',
  'unless',
  'vector',
]);

function metricsIn(expr: string): string[] {
  // A selector by name (`{__name__=~"a|b"}`) names its metrics inside the braces.
  const byName = [...expr.matchAll(/__name__=~?"([^"]+)"/g)].flatMap(([, v]) => v!.split('|'));
  const bare = expr
    .replace(/\{[^}]*\}/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\boffset \w+/g, '')
    .replace(/\b(by) \([^)]*\)/g, '');
  const words = bare.match(/(?<![\w.])[a-zA-Z_]\w*/g) ?? [];
  return [...byName, ...words.filter((word) => !FUNCTIONS.has(word))];
}

function labelsIn(expr: string): string[] {
  const grouped = [...expr.matchAll(/\bby \(([^)]*)\)/g)].flatMap(([, list]) => list!.split(','));
  const selected = [...expr.matchAll(/\{([^}]*)\}/g)].flatMap(([, body]) =>
    [...body!.matchAll(/(\w+)\s*(?:=~|!~|!=|=)/g)].map(([, name]) => name!),
  );
  return [...grouped, ...selected].map((name) => name.trim());
}

/** GitHub's heading anchors. */
const anchors = (markdown: string) =>
  [...markdown.matchAll(/^#{2,3} (.+)$/gm)].map(([, heading]) =>
    heading!
      .toLowerCase()
      .replace(/[^\w\- ]/g, '')
      .trim()
      .replaceAll(' ', '-'),
  );

describe('monitoring files (T-OPS-002)', () => {
  const known = applicationMetrics();

  it('uses only metrics that the code or a documented exporter emits', () => {
    const unknown = expressions
      .flatMap(metricsIn)
      .filter((name) => !known.has(name) && !EXTERNAL.has(name));
    expect([...new Set(unknown)]).toEqual([]);
    // The extraction itself works: a renamed instrument would be reported above.
    expect(expressions.flatMap(metricsIn)).toContain('payments_outgoing_held');
    expect(known.has('outbox_oldest_age_seconds')).toBe(true);
  });

  it('groups and selects only by bounded labels', () => {
    expect(expressions.flatMap(labelsIn).filter((label) => !LABELS.has(label))).toEqual([]);
  });

  it('gives every rule a name, severity, duration, first step and existing runbook section', () => {
    expect(rules.length).toBeGreaterThan(30);
    expect(new Set(rules.map((rule) => rule.alert)).size).toBe(rules.length);
    for (const rule of rules) {
      expect(rule.expr).toBeTruthy();
      expect(rule.for).toMatch(/^\d+[smh]$/);
      expect(['warning', 'critical']).toContain(rule.labels.severity);
      expect(rule.annotations.summary).toBeTruthy();
      expect(rule.annotations.first_step).toBeTruthy();
      const [file, anchor] = rule.annotations.runbook.split('#');
      expect(anchors(read(file!))).toContain(anchor);
    }
  });

  it('has a promtool case in which each rule fires', () => {
    const fired = new Set(
      [...read('deploy/monitoring/alerts.test.yml').matchAll(/alertname="(\w+)"/g)].map(
        ([, name]) => name,
      ),
    );
    expect(rules.map((rule) => rule.alert).filter((name) => !fired.has(name))).toEqual([]);
  });

  it('has a dashboard row for the API, worker, money and dispatch, with queries', () => {
    const rows = dashboard.panels.filter((panel) => panel.type === 'row');
    expect(rows.map((row) => row.title)).toEqual(['API', 'Worker', 'Money', 'Dispatch']);
    for (const panel of dashboard.panels.filter((p) => p.type !== 'row')) {
      expect(panel.targets?.length).toBeGreaterThan(0);
    }
  });

  it('records a backup check only when it passes', () => {
    const work = mkdtempSync(join(tmpdir(), 'backup-metric-'));
    try {
      const check = (dockerExit: number) => {
        // A stand-in for `docker compose`, which run.sh calls for both checks.
        writeFileSync(join(work, 'docker'), `#!/bin/sh\nexit ${dockerExit}\n`);
        chmodSync(join(work, 'docker'), 0o755);
        execFileSync('sh', [join(root, 'deploy/backup/run.sh'), 'check'], {
          env: { PATH: `${work}:${process.env.PATH}`, BACKUP_METRICS_DIR: work },
          stdio: 'ignore',
        });
      };
      expect(() => check(1)).toThrow();
      expect(readdirSync(work)).toEqual(['docker']);
      check(0);
      expect(readFileSync(join(work, 'wassel_backup.prom'), 'utf8')).toMatch(
        /^wassel_backup_last_successful_check_timestamp_seconds \d+\n$/,
      );
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
