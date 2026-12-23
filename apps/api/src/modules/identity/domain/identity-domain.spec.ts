import { DomainError } from '../../../common/errors/domain-error.js';
import { decryptSecret, encryptSecret, hmacCode } from '../infrastructure/security-crypto.js';
import { type ClientTypeValue, lockMinutesAfter, mayUseClient } from './client-policy.js';
import { normalizeEmail, normalizePhone } from './identifiers.js';
import { assertAcceptablePassword } from './password-policy.js';
import {
  Permission,
  permissionsFor,
  permissionsForSession,
  permissionToManageRole,
  type Role,
} from './permissions.js';

describe('identifier normalization', () => {
  it('normalizes Yemeni national and international formats to E.164', () => {
    expect(normalizePhone('0771234567', 'YE')).toBe('+967771234567');
    expect(normalizePhone('771 234 567', 'YE')).toBe('+967771234567');
    expect(normalizePhone('+967 77 123 4567', 'YE')).toBe('+967771234567');
  });

  it('rejects invalid phone numbers and emails', () => {
    expect(() => normalizePhone('12', 'YE')).toThrow(DomainError);
    expect(() => normalizePhone('not a phone', 'YE')).toThrow(DomainError);
    expect(() => normalizeEmail('no-at-sign')).toThrow(DomainError);
  });

  it('lower-cases and trims emails', () => {
    expect(normalizeEmail('  Admin@Example.COM ')).toBe('admin@example.com');
  });
});

describe('password policy', () => {
  it('accepts long, uncommon passwords', () => {
    expect(() => assertAcceptablePassword('correct horse battery')).not.toThrow();
  });

  it('rejects short, common, repeated and identifier-containing passwords', () => {
    expect(() => assertAcceptablePassword('short')).toThrow(/policy/);
    expect(() => assertAcceptablePassword('password123')).toThrow(DomainError);
    expect(() => assertAcceptablePassword('aaaaaaaaaaaa')).toThrow(DomainError);
    expect(() => assertAcceptablePassword('my771234567pass', ['+967771234567'])).toThrow(
      DomainError,
    );
  });

  it('rejects words of the account and the platform, four characters or longer', () => {
    const context = { personName: 'Samira Al-Haddad', platformNames: ['وصّل', 'Wassel'] };
    const email = ['jane.doe@example.test'];
    for (const password of [
      'xx-SAMIRA-2026',
      'the haddad house',
      'wassel is great',
      'كلمة وصل السرية',
      'jane.doe secret',
    ]) {
      expect(() => assertAcceptablePassword(password, email, context)).toThrow(/policy/);
    }
    // "Al" is too short to refuse on; so is a three-letter email name.
    expect(() => assertAcceptablePassword('all calm horses', email, context)).not.toThrow();
    expect(() => assertAcceptablePassword('bob the builder', ['bob@x.test'])).not.toThrow();
  });

  it('rejects a password of the bundled common list in any letter case', () => {
    for (const password of ['1q2w3e4r5t', '1Q2W3E4R5T', 'Qwertyuiop']) {
      expect(() => assertAcceptablePassword(password)).toThrow(
        expect.objectContaining({ code: 'WEAK_PASSWORD' }),
      );
    }
  });
});

describe('login lockout', () => {
  it('is progressive and capped', () => {
    expect(lockMinutesAfter(4)).toBe(0);
    expect(lockMinutesAfter(5)).toBe(1);
    expect(lockMinutesAfter(7)).toBe(4);
    expect(lockMinutesAfter(50)).toBe(60);
  });
});

describe('roles and permissions', () => {
  it('uses permissions, and only SUPER_ADMIN may manage platform roles', () => {
    expect(permissionsFor(['SUPER_ADMIN']).has(Permission.ROLES_PLATFORM_MANAGE)).toBe(true);
    expect(permissionsFor(['OPS_ADMIN']).has(Permission.ROLES_PLATFORM_MANAGE)).toBe(false);
    expect(permissionsFor(['SUPPORT']).has(Permission.USERS_SUSPEND)).toBe(false);
    expect(permissionToManageRole('FINANCE')).toBe(Permission.ROLES_PLATFORM_MANAGE);
    expect(permissionToManageRole('COURIER')).toBe(Permission.ROLES_ACCOUNT_MANAGE);
  });

  it('restricts which accounts may use each client', () => {
    expect(mayUseClient('CUSTOMER_APP', ['CUSTOMER'])).toBe(true);
    expect(mayUseClient('COURIER_APP', ['CUSTOMER'])).toBe(false);
    expect(mayUseClient('ADMIN_WEB', ['CUSTOMER', 'COURIER'])).toBe(false);
    expect(mayUseClient('ADMIN_WEB', ['SUPPORT'])).toBe(true);
    expect(mayUseClient('MERCHANT_WEB', ['SUPER_ADMIN'])).toBe(false); // staff are not merchants
    expect(mayUseClient('MERCHANT_WEB', ['CUSTOMER'])).toBe(false);
    expect(mayUseClient('MERCHANT_WEB', ['CUSTOMER', 'MERCHANT'])).toBe(true); // derived from a membership
  });
});

describe('secret handling', () => {
  const key = {
    purpose: 'mfa' as const,
    current: Buffer.alloc(32, 7).toString('base64'),
    previous: [],
  };

  it('encrypts TOTP secrets with authenticated encryption', () => {
    const sealed = encryptSecret(key, 'JBSWY3DPEHPK3PXP');
    expect(sealed).not.toContain('JBSWY3DPEHPK3PXP');
    expect(decryptSecret(key, sealed)).toBe('JBSWY3DPEHPK3PXP');
    // Change a byte, not a character: the last base64url character holds unused bits.
    const parts = sealed.split('.');
    const ciphertext = Buffer.from(parts.pop()!, 'base64url');
    ciphertext[ciphertext.length - 1]! ^= 1;
    const tampered = [...parts, ciphertext.toString('base64url')].join('.');
    expect(() => decryptSecret(key, tampered)).toThrow();
  });

  it('binds OTP hashes to their challenge', () => {
    expect(hmacCode('s'.repeat(32), 'challenge-1', '123456')).not.toBe(
      hmacCode('s'.repeat(32), 'challenge-2', '123456'),
    );
  });
});

describe('application-scoped sessions (DC-002)', () => {
  it('limits a session to what its application may do', () => {
    const courierCustomer = ['CUSTOMER', 'COURIER'] as const;
    expect([...permissionsForSession(courierCustomer, 'CUSTOMER_APP')].sort()).toEqual([
      Permission.ADDRESSES_OWN,
      Permission.ORDERS_OWN,
      Permission.SUPPORT_OWN,
    ]);
    expect([...permissionsForSession(courierCustomer, 'COURIER_APP')].sort()).toEqual([
      Permission.COURIER_WORK,
      Permission.SUPPORT_OWN,
    ]);
    const staffCourier = permissionsForSession(['OPS_ADMIN', 'COURIER'], 'ADMIN_WEB');
    expect(staffCourier.has(Permission.COURIERS_MANAGE)).toBe(true);
    expect(staffCourier.has(Permission.COURIER_WORK)).toBe(false);
    expect([...permissionsForSession(['MERCHANT', 'CUSTOMER'], 'MERCHANT_WEB')].sort()).toEqual([
      Permission.MERCHANT_PORTAL,
      Permission.SUPPORT_OWN,
    ]);
    // Asking for support is self-service: no staff role implies it.
    expect(permissionsForSession(['SUPER_ADMIN'], 'ADMIN_WEB').has(Permission.SUPPORT_OWN)).toBe(
      false,
    );
    expect(permissionsForSession(['OPS_ADMIN'], 'CUSTOMER_APP').size).toBe(0);
  });
});

describe('whether an application still serves an account', () => {
  const SERVES: Record<Role, readonly ClientTypeValue[]> = {
    SUPER_ADMIN: ['ADMIN_WEB'],
    OPS_ADMIN: ['ADMIN_WEB'],
    FINANCE: ['ADMIN_WEB'],
    SUPPORT: ['ADMIN_WEB'],
    CUSTOMER: ['CUSTOMER_APP'],
    COURIER: ['COURIER_APP'],
    MERCHANT: ['MERCHANT_WEB'],
  };
  const CLIENTS = ['CUSTOMER_APP', 'COURIER_APP', 'MERCHANT_WEB', 'ADMIN_WEB'] as const;

  it('serves a courier who is also a customer until the COURIER role goes', () => {
    expect(mayUseClient('COURIER_APP', ['CUSTOMER', 'COURIER'])).toBe(true);
    expect(mayUseClient('COURIER_APP', ['CUSTOMER'])).toBe(false);
  });

  it.each(CLIENTS)('%s serves exactly its own roles', (client) => {
    for (const [role, clients] of Object.entries(SERVES)) {
      expect([role, mayUseClient(client, [role as Role])]).toEqual([
        role,
        clients.includes(client),
      ]);
    }
    expect(mayUseClient(client, [])).toBe(false);
  });

  it.each([
    ['COURIER_APP', 'CUSTOMER'],
    ['CUSTOMER_APP', 'COURIER'],
    ['CUSTOMER_APP', 'MERCHANT'],
    ['MERCHANT_WEB', 'CUSTOMER'],
    ['MERCHANT_WEB', 'COURIER'],
  ] as const)(
    '%s is closed to a %s whose only permission there is support.own',
    (client, remaining) => {
      // The session still holds a permission, which must not count as belonging.
      expect([...permissionsForSession([remaining], client)]).toEqual([Permission.SUPPORT_OWN]);
      expect(mayUseClient(client, [remaining])).toBe(false);
    },
  );
});
