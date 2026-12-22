import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

/**
 * ADR-0043: money leaves through a provider in exactly two places, and both ask the gate. A new
 * caller of a provider's refund or payout initiate fails here until it goes through the gate.
 */
const modules = resolve(import.meta.dirname, '..');

const sources = (directory: string): string[] =>
  readdirSync(join(modules, directory), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'))
    .map((name) => join(modules, directory, name));

const callers = (directories: string[], call: RegExp): string[] =>
  directories
    .flatMap(sources)
    .filter((file) => call.test(readFileSync(file, 'utf8')))
    .map((file) => relative(modules, file).replaceAll('\\', '/'))
    .sort();

const REFUND = 'payments/application/refund-execution.service.ts';
const PAYOUT = 'settlement/application/payout-provider.service.ts';

describe('outgoing provider money has two doors', () => {
  it('only the refund execution calls a provider refund', () => {
    expect(callers(['payments', 'settlement'], /\.refund\s*\(/)).toEqual([REFUND]);
  });

  it('only the payout provider service initiates a payout', () => {
    expect(callers(['settlement'], /\.initiate\s*\(/)).toEqual([PAYOUT]);
  });

  it.each([REFUND, PAYOUT])('%s asks the gate', (file) => {
    expect(readFileSync(join(modules, file), 'utf8')).toContain('this.gate.allows(tx)');
  });

  // Nothing that might be a repeat is sent before the provider was asked.
  it.each([
    [REFUND, 'adapter.refundStatus('],
    [PAYOUT, 'adapter.status('],
  ])('%s asks the provider before sending', (file, lookup) => {
    expect(readFileSync(join(modules, file), 'utf8')).toContain(lookup);
  });
});
