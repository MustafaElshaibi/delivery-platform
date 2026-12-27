import { Injectable } from '@nestjs/common';
import { nameSpellings } from '../../../common/search/name-spellings.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { escapeLike, parseDirectorySearch } from '../domain/directory-search.js';
import { PLATFORM_ROLES } from '../domain/permissions.js';
import { maskEmail, maskPhone } from '../domain/identifiers.js';

export interface AccountFilter {
  /** Only accounts holding this role. */
  role?: 'CUSTOMER' | 'COURIER' | 'STAFF';
  /** Name, the end of a phone number, or (with `matchEmail`) an email. */
  q?: string;
  matchEmail?: boolean;
  suspended?: boolean;
  phoneVerified?: boolean;
}

/** One account in a staff list: contact details are always masked (D-023). */
export interface AccountSummary {
  userId: string;
  displayName: string;
  phoneMasked: string | null;
  emailMasked: string | null;
  phoneVerified: boolean;
  suspended: boolean;
  createdAt: Date;
}

type UserWhere = NonNullable<Parameters<PrismaService['user']['findMany']>[0]>['where'];

/**
 * Read-only account search for the staff directories (T-WEB-006). Text matches are served by the
 * trigram indexes on users (ADR-0030).
 */
@Injectable()
export class AccountDirectory {
  constructor(private readonly prisma: PrismaService) {}

  /** Throws INVALID_SEARCH for a search too short to be meaningful, before any scanning. */
  assertSearch(q: string | undefined): void {
    parseDirectorySearch(q);
  }

  /** Matching account ids below `after`, newest first. */
  async page(filter: AccountFilter, after: string | undefined, take: number): Promise<string[]> {
    const rows = await this.prisma.user.findMany({
      where: { AND: [this.where(filter), after ? { id: { lt: after } } : {}] },
      orderBy: { id: 'desc' },
      take,
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /** The next matching accounts after `after`, by name, for a staff picker. */
  async choices(
    filter: AccountFilter & { only?: readonly string[] },
    after: string | undefined,
    take: number,
  ): Promise<string[]> {
    const rows = await this.prisma.user.findMany({
      where: { AND: [this.where(filter), filter.only ? { id: { in: [...filter.only] } } : {}] },
      orderBy: [{ displayName: 'asc' }, { id: 'asc' }],
      take,
      ...(after ? { cursor: { id: after }, skip: 1 } : {}),
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /** The ids among `ids` that match. */
  async matching(ids: string[], filter: AccountFilter): Promise<Set<string>> {
    const rows = await this.prisma.user.findMany({
      where: { AND: [this.where(filter), { id: { in: ids } }] },
      select: { id: true },
    });
    return new Set(rows.map((r) => r.id));
  }

  /** Display names only (for staff screens that name a party); no contact details. */
  async displayNames(ids: string[]): Promise<Map<string, string>> {
    const rows = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, displayName: true },
    });
    return new Map(rows.flatMap((u) => (u.displayName ? [[u.id, u.displayName] as const] : [])));
  }

  async summaries(ids: string[]): Promise<Map<string, AccountSummary>> {
    const rows = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        displayName: true,
        phone: true,
        email: true,
        phoneVerifiedAt: true,
        status: true,
        createdAt: true,
      },
    });
    return new Map(
      rows.map((u) => [
        u.id,
        {
          userId: u.id,
          displayName: u.displayName,
          phoneMasked: u.phone ? maskPhone(u.phone) : null,
          emailMasked: u.email ? maskEmail(u.email) : null,
          phoneVerified: u.phoneVerifiedAt !== null,
          suspended: u.status === 'SUSPENDED',
          createdAt: u.createdAt,
        },
      ]),
    );
  }

  private where(filter: AccountFilter): NonNullable<UserWhere> {
    const search = parseDirectorySearch(filter.q);
    const and: NonNullable<UserWhere>[] = [];
    if (filter.role) {
      const role = filter.role === 'STAFF' ? { in: [...PLATFORM_ROLES] } : filter.role;
      and.push({ roles: { some: { role } } });
    }
    if (filter.suspended !== undefined) {
      and.push({ status: filter.suspended ? 'SUSPENDED' : { not: 'SUSPENDED' } });
    }
    if (filter.phoneVerified !== undefined) {
      and.push({ phoneVerifiedAt: filter.phoneVerified ? { not: null } : null });
    }
    if (search) {
      if (search.kind === 'phoneSuffix') and.push({ phone: { endsWith: search.value } });
      else {
        const like = (text: string) => ({
          contains: escapeLike(text),
          mode: 'insensitive' as const,
        });
        const matches: NonNullable<UserWhere>[] = [];
        if (search.kind === 'text') {
          const spellings = nameSpellings(search.value);
          matches.push(...spellings.map((name) => ({ displayName: like(name) })));
        }
        if (filter.matchEmail) matches.push({ email: like(search.value) });
        // An email typed into a search without email matching finds nobody, never everybody.
        and.push(matches.length ? { OR: matches } : { id: { in: [] } });
      }
    }
    return { AND: and };
  }
}
