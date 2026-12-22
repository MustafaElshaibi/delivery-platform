import { Injectable } from '@nestjs/common';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { assertAcceptablePassword } from '../domain/password-policy.js';

/** The password policy with the platform's current name (from the branding, ASVS 6.2.11). */
@Injectable()
export class PasswordRules {
  constructor(private readonly policies: PolicyResolver) {}

  async assertAcceptable(
    password: string,
    identifiers: string[],
    personName?: string,
  ): Promise<void> {
    const brand = await this.policies.require('platform.branding', {});
    assertAcceptablePassword(password, identifiers, {
      ...(personName ? { personName } : {}),
      platformNames: [brand.nameAr, brand.nameEn],
    });
  }
}
