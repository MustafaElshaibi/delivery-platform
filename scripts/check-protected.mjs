#!/usr/bin/env node
// Checks the "never" rules of AGENTS.md that git can prove, against the merge base with main:
// the approved plan is unchanged (§1), migrations already on main are unchanged (§5), and pnpm's
// release-age rule has no exceptions (§7a). Uncommitted changes count.
// Usage: node scripts/check-protected.mjs [base]   (default origin/main)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
process.chdir(git('rev-parse', '--show-toplevel'));

const base = git('merge-base', process.argv[2] ?? 'origin/main', 'HEAD');
// Without rename detection a renamed file shows as deleted, so moving a migration is caught too.
const changed = git(
  'diff',
  '--no-renames',
  '--name-only',
  '--diff-filter=a',
  base,
  '--',
  'delivery_platform_final_technical_plan.md',
  ':(glob)apps/api/prisma/migrations/*/migration.sql',
);

const problems = changed ? changed.split('\n').map((file) => `changed since main: ${file}`) : [];
if (/^\s*['"]?minimumReleaseAgeExclude/m.test(readFileSync('pnpm-workspace.yaml', 'utf8'))) {
  problems.push('pnpm-workspace.yaml: remove minimumReleaseAgeExclude');
}

for (const problem of problems) process.stderr.write(`${problem}\n`);
if (problems.length > 0) process.exit(1);
process.stdout.write(`Protected files unchanged since ${base.slice(0, 7)}.\n`);
