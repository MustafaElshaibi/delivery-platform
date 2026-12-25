import type { AppEnv } from '../../../config/env.js';
import { SmtpAdapter } from '../infrastructure/smtp.adapter.js';
import { smtpDestinationProblem } from './smtp-destination.js';

const rules = { hosts: ['smtp.example.com'], ports: [465, 587], deployed: true };

describe('Saved SMTP destinations (ASVS 1.3.6)', () => {
  it('allows only a listed host on a listed port', () => {
    expect(smtpDestinationProblem('smtp.example.com', 587, rules)).toBeNull();
    expect(smtpDestinationProblem(' SMTP.Example.com ', 465, rules)).toBeNull();
    expect(smtpDestinationProblem('smtp.example.com', 6379, rules)).toBe('PORT');
    for (const host of [
      '127.0.0.1',
      '169.254.169.254',
      'postgres',
      'smtp.example.com.attacker.example',
      'evil-smtp.example.com',
      'smtp.example.com.',
      '',
    ]) {
      expect(smtpDestinationProblem(host, 587, rules)).toBe('HOST');
    }
  });

  it('allows nothing on a deployed server without a list, and anything on a local one', () => {
    const empty = { ...rules, hosts: [] };
    expect(smtpDestinationProblem('smtp.example.com', 587, empty)).toBe('HOST');
    expect(smtpDestinationProblem('127.0.0.1', 1025, { ...empty, deployed: false })).toBeNull();
    // A list, once given, holds everywhere.
    expect(smtpDestinationProblem('127.0.0.1', 1025, { ...rules, deployed: false })).toBe('HOST');
  });

  it('refuses to send through settings saved before the list excluded them', async () => {
    const env = {
      NODE_ENV: 'production',
      SMTP_ALLOWED_HOSTS: ['smtp.example.com'],
      SMTP_ALLOWED_PORTS: [587],
    } as unknown as AppEnv;
    const adapter = new SmtpAdapter(env, {} as never);
    await expect(
      adapter.send({ referenceId: 'r', channel: 'EMAIL', target: 'a@example.com' } as never, {
        host: '10.0.0.5',
        port: '587',
        username: 'u',
        password: 'p',
        from: 'a@example.com',
      }),
    ).resolves.toEqual({ outcome: 'REJECTED', errorClass: 'DESTINATION_NOT_ALLOWED' });
  });
});
