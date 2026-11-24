import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  exportPKCS8,
  generateKeyPair,
  importPKCS8,
  importSPKI,
  jwtVerify,
  type CryptoKey,
  type JWTPayload,
  SignJWT,
} from 'jose';
import { PinoLogger } from 'nestjs-pino';
import { createPublicKey } from 'node:crypto';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';

const ALG = 'EdDSA';

export interface AccessTokenClaims {
  userId: string;
  sessionId: string;
}

interface VerificationKey {
  kid: string;
  key: CryptoKey;
}

/**
 * Short-lived access JWTs (Ed25519). The signing key and kid come from the secret store;
 * previous public keys stay accepted during rotation (see docs/identity-and-access.md
 * "Key rotation"). In development/test an ephemeral key is generated when none is configured.
 *
 * The token only carries identity (sub, sid). Authorization data (status, roles, MFA) is read
 * from PostgreSQL on every request, so revocations and role changes apply immediately.
 */
@Injectable()
export class AccessTokenService implements OnModuleInit {
  private signingKey: CryptoKey | undefined;
  private signingKid = '';
  private readonly verificationKeys = new Map<string, CryptoKey>();

  constructor(
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(AccessTokenService.name);
  }

  async onModuleInit(): Promise<void> {
    if (this.env.JWT_PRIVATE_KEY && this.env.JWT_KEY_ID) {
      const pem = Buffer.from(this.env.JWT_PRIVATE_KEY, 'base64').toString('utf8');
      this.signingKey = await importPKCS8(pem, ALG, { extractable: true });
      this.signingKid = this.env.JWT_KEY_ID;
      const publicPem = createPublicKey(pem).export({ type: 'spki', format: 'pem' }).toString();
      this.verificationKeys.set(this.signingKid, await importSPKI(publicPem, ALG));
    } else {
      const pair = await generateKeyPair(ALG, { extractable: true });
      this.signingKey = pair.privateKey;
      this.signingKid = `ephemeral-${Date.now()}`;
      this.verificationKeys.set(this.signingKid, pair.publicKey);
      this.logger.warn('Using an ephemeral JWT signing key (development/test only)');
    }
    for (const previous of await this.parsePreviousKeys()) {
      this.verificationKeys.set(previous.kid, previous.key);
    }
  }

  get ttlSeconds(): number {
    return this.env.ACCESS_TOKEN_TTL_SECONDS;
  }

  async sign(claims: AccessTokenClaims): Promise<string> {
    if (!this.signingKey) throw new Error('AccessTokenService not initialised');
    return new SignJWT({ sid: claims.sessionId })
      .setProtectedHeader({ alg: ALG, kid: this.signingKid, typ: 'at+jwt' })
      .setSubject(claims.userId)
      .setIssuer(this.env.JWT_ISSUER)
      .setAudience(this.env.JWT_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${this.env.ACCESS_TOKEN_TTL_SECONDS}s`)
      .sign(this.signingKey);
  }

  /** Returns claims or null (bad signature, expired, wrong iss/aud/kid/typ). Never throws. */
  async verify(token: string): Promise<AccessTokenClaims | null> {
    try {
      const { payload } = await jwtVerify(
        token,
        async (header) => {
          const key = header.kid ? this.verificationKeys.get(header.kid) : undefined;
          if (!key) throw new Error('unknown kid');
          return key;
        },
        {
          algorithms: [ALG],
          issuer: this.env.JWT_ISSUER,
          audience: this.env.JWT_AUDIENCE,
          typ: 'at+jwt',
          clockTolerance: 5,
        },
      );
      return toClaims(payload);
    } catch {
      return null;
    }
  }

  /** Used by the key generation script. */
  static async generatePrivateKeyPem(): Promise<string> {
    const pair = await generateKeyPair(ALG, { extractable: true });
    return exportPKCS8(pair.privateKey);
  }

  /** Previous keys stay valid for verification only, until tokens signed with them expire. */
  private async parsePreviousKeys(): Promise<VerificationKey[]> {
    const raw = JSON.parse(this.env.JWT_PREVIOUS_PUBLIC_KEYS) as unknown;
    if (!Array.isArray(raw)) throw new Error('JWT_PREVIOUS_PUBLIC_KEYS must be a JSON array');
    const keys: VerificationKey[] = [];
    for (const entry of raw as Array<{ kid?: unknown; publicKey?: unknown }>) {
      if (typeof entry.kid !== 'string' || typeof entry.publicKey !== 'string') {
        throw new Error('JWT_PREVIOUS_PUBLIC_KEYS entries need string kid and publicKey');
      }
      const pem = Buffer.from(entry.publicKey, 'base64').toString('utf8');
      keys.push({ kid: entry.kid, key: await importSPKI(pem, ALG) });
    }
    return keys;
  }
}

function toClaims(payload: JWTPayload): AccessTokenClaims | null {
  const sid = payload['sid'];
  if (typeof payload.sub !== 'string' || typeof sid !== 'string') return null;
  return { userId: payload.sub, sessionId: sid };
}
