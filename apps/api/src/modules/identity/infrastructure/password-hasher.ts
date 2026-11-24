import { Injectable } from '@nestjs/common';
import argon2 from 'argon2';

/**
 * Argon2id with OWASP-recommended parameters (m=19 MiB, t=2, p=1). Parameters are encoded in each
 * hash, so they can be raised later; `needsRehash` upgrades hashes on next successful login.
 */
const OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

@Injectable()
export class PasswordHasher {
  /** Pre-computed hash used to equalize timing when the account does not exist. */
  private dummyHash: Promise<string> | undefined;

  hash(password: string): Promise<string> {
    return argon2.hash(password, OPTIONS);
  }

  async verify(hash: string, password: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, password);
    } catch {
      return false;
    }
  }

  needsRehash(hash: string): boolean {
    return argon2.needsRehash(hash, OPTIONS);
  }

  /** Spends the same time as a real verification (prevents user enumeration by timing). */
  async verifyAgainstDummy(password: string): Promise<void> {
    this.dummyHash ??= this.hash('dummy-password-for-timing-only');
    await this.verify(await this.dummyHash, password);
  }
}
