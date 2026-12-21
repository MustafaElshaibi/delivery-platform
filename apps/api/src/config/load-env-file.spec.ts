import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * The real loader at its real depth below a temporary repository root with its own `.env`, in a
 * real Node process (Jest's `process.env` is a copy that `loadEnvFile` does not reach).
 */
describe('loadLocalEnvFile', () => {
  let root: string;
  let loader: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'dp-env-'));
    const directory = join(root, 'apps/api/src/config');
    mkdirSync(directory, { recursive: true });
    loader = join(directory, 'load-env-file.ts');
    copyFileSync(resolve(import.meta.dirname, 'load-env-file.ts'), loader);
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    writeFileSync(join(root, '.env'), 'SMTP_URL=smtp://bogus.invalid:2525\n');
    writeFileSync(join(root, '.env.other'), 'SMTP_URL=smtp://other.invalid:2525\n');
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  /** SMTP_URL of a process started with `env` after it loaded its local env file. */
  function smtpUrl(env: Record<string, string>): string {
    const script = `const m = await import(${JSON.stringify(pathToFileURL(loader).href)});
      m.loadLocalEnvFile(); process.stdout.write(process.env.SMTP_URL ?? '');`;
    return execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { PATH: process.env.PATH, ...env },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  }

  it('reads the root .env by default (normal development)', () => {
    expect(smtpUrl({})).toBe('smtp://bogus.invalid:2525');
  });

  it('reads nothing with ENV_FILE=none, so a root .env has no effect', () => {
    expect(smtpUrl({ ENV_FILE: 'none' })).toBe('');
  });

  it('reads the file ENV_FILE names instead of .env', () => {
    expect(smtpUrl({ ENV_FILE: '.env.other' })).toBe('smtp://other.invalid:2525');
  });

  it('never overrides a variable of the real environment', () => {
    expect(smtpUrl({ SMTP_URL: 'smtp://real.invalid:25' })).toBe('smtp://real.invalid:25');
  });
});
