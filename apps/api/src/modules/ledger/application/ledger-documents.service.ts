import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { MarketQueries } from '../../geo/geo.public.js';
import {
  type DocumentColumn,
  type DocumentContent,
  type DocumentFact,
  type DocumentLanguage,
  type DocumentRow,
  type DocumentTable,
  type LineBudget,
  type ReportName,
  ReportPage,
} from '../../reporting/reporting.public.js';
import { catalogueAccount } from '../domain/account-catalogue.js';
import { formatMinor } from '../domain/report-format.js';
import {
  ACCOUNT_TYPE_WORDS,
  LEDGER_WORDS,
  ledgerKindName,
  OWNER_WORDS,
} from '../domain/report-words.js';
import { AccountingReportsService } from './accounting-reports.service.js';
import { FinanceReportsService } from './finance-reports.service.js';
import {
  type AccountSummary,
  type EntryLine,
  LedgerReportsService,
} from './ledger-reports.service.js';
import { PartyNames } from './party-names.js';
import { type ResolvedScope, resolveReportScope } from './report-scope.js';

export const LEDGER_DOCUMENTS = [
  'account-statement',
  'merchant-statement',
  'courier-statement',
  'custody',
  'receivables',
  'payables',
  'suspense',
  'trial-balance',
  'general-ledger',
  'movements',
  'income-summary',
  'financial-position',
] as const satisfies readonly ReportName[];
export type LedgerDocument = (typeof LEDGER_DOCUMENTS)[number];

export interface LedgerDocumentInput {
  marketId: string;
  /** Period reports: both ends inclusive. */
  from?: Date;
  to?: Date;
  /** Reports at an instant. */
  asOf?: Date;
  accountId?: string;
  code?: string;
  ownerId?: string;
  ownerType?: string;
  /** Merchant and courier statements. */
  partyId?: string;
  includeZero?: boolean;
}

interface Party {
  ownerType: string;
  ownerId: string | null;
}

/** The ledger reports as documents: the same service calls as the JSON and CSV answers. */
@Injectable()
export class LedgerDocuments {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerReportsService,
    private readonly finance: FinanceReportsService,
    private readonly accounting: AccountingReportsService,
    private readonly markets: MarketQueries,
    private readonly names: PartyNames,
  ) {}

  async build(
    report: LedgerDocument,
    input: LedgerDocumentInput,
    language: DocumentLanguage,
    lines: LineBudget,
  ): Promise<DocumentContent> {
    const scope = await resolveReportScope(this.prisma, input);
    const market = (await this.markets.names([input.marketId])).get(input.marketId);
    const page = new Page(report, language, scope.exponent, {
      market: market ?? input.marketId,
      currency: scope.currency,
    });
    switch (report) {
      case 'account-statement':
        return this.accountStatement(page, input, lines);
      case 'merchant-statement':
        return this.partyStatement(page, 'MERCHANT', input, lines);
      case 'courier-statement':
        return this.partyStatement(page, 'COURIER', input, lines);
      case 'custody':
      case 'receivables':
      case 'payables':
        return this.balances(page, report, input, lines);
      case 'suspense':
        return this.suspense(page, input, lines);
      case 'trial-balance':
        return this.trialBalance(page, { ...input, ...scope }, lines);
      case 'general-ledger':
        return this.generalLedger(page, { ...input, ...scope }, lines);
      case 'movements':
        return this.movements(page, input, lines);
      case 'income-summary':
        return this.incomeSummary(page, input, lines);
      case 'financial-position':
        return this.financialPosition(page, input, lines);
    }
  }

  private async namesOf(parties: readonly Party[], language: DocumentLanguage) {
    const names = await this.names.lookup(
      parties.map((p) => ({ partyType: p.ownerType, partyId: p.ownerId })),
      language,
    );
    return (p: Party) =>
      PartyNames.nameOf(names, { partyType: p.ownerType, partyId: p.ownerId }) ?? p.ownerId;
  }

  private async accountStatement(page: Page, input: LedgerDocumentInput, lines: LineBudget) {
    const range = rangeOf(input);
    let account: AccountSummary | undefined;
    const { rows, more } = await lines.gather<EntryLine>(async (cursor, limit) => {
      const found = await this.ledger.accountStatement({ ...input, ...range, cursor, limit });
      account = found.account;
      return { items: found.entries, nextCursor: found.nextCursor };
    });
    const { say } = page;
    const nameOf = await this.namesOf([account!], page.language);
    const facts = [page.named('account', page.accountName(account!))];
    if (account!.ownerId) facts.push(page.named('party', nameOf(account!) ?? ''));
    return page.ledgerDocument(
      [page.period(range), ...facts],
      [
        {
          title: null,
          columns: page.entryColumns(false),
          rows: [
            page.line(
              [
                null,
                say('opening'),
                null,
                null,
                null,
                null,
                null,
                page.money(account!.openingMinor),
              ],
              'total',
            ),
            ...rows.map((e) => page.entry(e, false)),
            page.line(
              [
                null,
                say('periodTotal'),
                null,
                null,
                null,
                page.money(account!.periodDebitMinor),
                page.money(account!.periodCreditMinor),
                page.money(account!.closingMinor),
              ],
              'total',
            ),
          ],
          empty: say('nothing'),
          more,
        },
      ],
    );
  }

  private async partyStatement(
    page: Page,
    type: 'MERCHANT' | 'COURIER',
    input: LedgerDocumentInput,
    lines: LineBudget,
  ) {
    if (!input.partyId) throw missing('partyId');
    const range = rangeOf(input);
    const found = await this.ledger.partyStatement(type, input.partyId, { ...input, ...range });
    const nameOf = await this.namesOf([found], page.language);
    const net = BigInt(found.netPositionMinor);
    const owes = net > 0n ? 'owesPlatform' : 'owedByPlatform';
    const facts = [page.fact(page.owner(type), nameOf(found) ?? '')];
    const table = page.summaryTable(found.accounts, lines);
    if (table.rows.length > 0) {
      const label =
        net === 0n ? page.say('position') : `${page.say('position')}: ${page.say(owes)}`;
      const amount = page.money((net < 0n ? -net : net).toString());
      table.rows.push(page.line([label, null, null, null, null, amount], 'total'));
    }
    return page.ledgerDocument([page.period(range), ...facts], [table]);
  }

  private async balances(
    page: Page,
    kind: 'custody' | 'receivables' | 'payables',
    input: LedgerDocumentInput,
    lines: LineBudget,
  ) {
    const asOf = instantOf(input);
    let totals = { totalDebitMinor: '0', totalCreditMinor: '0', totalBalanceMinor: '0' };
    const { rows, more } = await lines.gather(async (cursor, limit) => {
      const found = await this.ledger.balances(kind, { ...input, asOf, cursor, limit });
      totals = found;
      return found;
    });
    const nameOf = await this.namesOf(rows, page.language);
    const { say } = page;
    const table: DocumentTable = {
      title: null,
      columns: [
        page.column('party', 'text'),
        page.column('ownerType', 'text'),
        page.column('account', 'text'),
        page.optional('code', 'code'),
        page.column('debit', 'money'),
        page.column('credit', 'money'),
        page.column('balance', 'money'),
      ],
      rows: rows.map((r) =>
        page.line([
          nameOf(r) ?? page.owner('PLATFORM'),
          page.owner(r.ownerType),
          page.accountName(r),
          r.code,
          page.money(r.debitMinor),
          page.money(r.creditMinor),
          page.money(r.balanceMinor),
        ]),
      ),
      empty: say('nothing'),
      more,
    };
    if (rows.length > 0) {
      table.rows.push(
        page.line(
          [
            say('total'),
            null,
            null,
            null,
            page.money(totals.totalDebitMinor),
            page.money(totals.totalCreditMinor),
            page.money(totals.totalBalanceMinor),
          ],
          'total',
        ),
      );
    }
    return page.ledgerDocument([page.asOf(asOf)], [table]);
  }

  private async suspense(page: Page, input: LedgerDocumentInput, lines: LineBudget) {
    const range = rangeOf(input);
    let accounts: AccountSummary[] = [];
    const { rows, more } = await lines.gather<EntryLine>(async (cursor, limit) => {
      const found = await this.ledger.suspense({ ...input, ...range, cursor, limit });
      accounts = found.accounts;
      return { items: found.entries, nextCursor: found.nextCursor };
    });
    const summary = page.summaryTable(accounts, lines, false);
    return page.ledgerDocument(
      [page.period(range)],
      [
        { ...summary, title: page.say('accounts') },
        {
          title: page.say('entries'),
          columns: page.entryColumns(true),
          rows: rows.map((e) => page.entry(e, true)),
          empty: page.say('nothing'),
          more,
        },
      ],
    );
  }

  private async trialBalance(
    page: Page,
    input: LedgerDocumentInput & ResolvedScope,
    lines: LineBudget,
  ) {
    const asOf = instantOf(input);
    const found = await this.accounting.trialBalance(input.marketId, input.currency, asOf);
    const { rows, more } = lines.take(found.accounts);
    const nameOf = await this.namesOf(rows, page.language);
    return page.ledgerDocument(
      [page.asOf(asOf)],
      [
        {
          title: null,
          columns: [
            page.column('account', 'text'),
            page.optional('code', 'code'),
            page.column('party', 'text'),
            page.column('debit', 'money'),
            page.column('credit', 'money'),
            page.column('balance', 'money'),
          ],
          rows: [
            ...rows.map((a) =>
              page.line([
                page.accountName(a),
                a.code,
                a.ownerId ? nameOf(a) : page.owner('PLATFORM'),
                page.money(a.debitMinor),
                page.money(a.creditMinor),
                page.money(a.balanceMinor),
              ]),
            ),
            page.line(
              [
                page.say('total'),
                null,
                null,
                page.money(found.totalDebitMinor),
                page.money(found.totalCreditMinor),
                null,
              ],
              'total',
            ),
          ],
          empty: page.say('nothing'),
          more,
        },
      ],
      found.balanced,
    );
  }

  private async generalLedger(
    page: Page,
    input: LedgerDocumentInput & ResolvedScope,
    lines: LineBudget,
  ) {
    const range = rangeOf(input);
    // The ledger's own reading ends before `to`; every report here includes it.
    const scope = { ...input, from: range.from, to: new Date(range.to.getTime() + 1) };
    const { rows, more } = await lines.gather(async (cursor, take) => {
      const found = await this.accounting.ledgerEntries(scope, cursor, take + 1);
      const items = found.slice(0, take);
      return { items, nextCursor: found.length > take ? items.at(-1)!.id : null };
    });
    const nameOf = await this.namesOf(
      rows.map((r) => r.account),
      page.language,
    );
    return page.ledgerDocument(
      [page.period(range)],
      [
        {
          title: null,
          columns: [
            page.column('date', 'instant'),
            page.column('account', 'text'),
            page.column('party', 'text'),
            page.column('kind', 'text'),
            page.optional('description', 'text'),
            page.optional('source', 'code'),
            page.optional('transaction', 'code'),
            page.column('debit', 'money'),
            page.column('credit', 'money'),
          ],
          rows: rows.map((e) => {
            const amount = page.money(e.amountMinor.toString());
            const def = catalogueAccount(e.account.code);
            return page.line([
              e.transaction.occurredAt.toISOString(),
              page.accountName({
                nameAr: def?.nameAr ?? e.account.code,
                nameEn: def?.nameEn ?? e.account.code,
              }),
              e.account.ownerId ? nameOf(e.account) : page.owner('PLATFORM'),
              page.kind(e.transaction.kind),
              e.transaction.description,
              `${e.transaction.sourceType} ${e.transaction.sourceId}`,
              e.transaction.id,
              e.direction === 'DEBIT' ? amount : null,
              e.direction === 'CREDIT' ? amount : null,
            ]);
          }),
          empty: page.say('nothing'),
          more,
        },
      ],
    );
  }

  private async movements(page: Page, input: LedgerDocumentInput, lines: LineBudget) {
    const range = rangeOf(input);
    const found = await this.finance.movements({ ...input, ...range });
    const { rows, more } = lines.take(
      found.accounts.flatMap((a) => [
        page.line([
          page.accountName(a),
          null,
          page.money(a.openingMinor),
          page.money(a.periodDebitMinor),
          page.money(a.periodCreditMinor),
          page.money(a.closingMinor),
        ]),
        ...a.kinds.map((k) =>
          page.line(
            [
              page.kind(k.kind, k.reversal),
              String(k.transactionCount),
              null,
              page.money(k.debitMinor),
              page.money(k.creditMinor),
              null,
            ],
            'detail',
          ),
        ),
      ]),
    );
    return page.ledgerDocument(
      [page.period(range)],
      [
        {
          title: null,
          columns: [
            page.column('account', 'text'),
            page.optional('transactions', 'count'),
            page.column('opening', 'money'),
            page.column('debit', 'money'),
            page.column('credit', 'money'),
            page.column('closing', 'money'),
          ],
          rows,
          empty: page.say('nothing'),
          more,
        },
      ],
    );
  }

  private async incomeSummary(page: Page, input: LedgerDocumentInput, lines: LineBudget) {
    const range = rangeOf(input);
    const found = await this.finance.incomeSummary({ ...input, ...range });
    const { rows, more } = lines.take(
      found.lines.flatMap((l) => [
        page.line([page.accountName(l), page.type(l.type), null, page.money(l.netMinor)]),
        ...l.kinds.map((k) =>
          page.line(
            [
              page.kind(k.kind, k.reversal),
              null,
              String(k.transactionCount),
              page.money(k.netMinor),
            ],
            'detail',
          ),
        ),
      ]),
    );
    const total = (
      key: 'totalRevenue' | 'totalExpense' | 'operatingResult' | 'otherAccounts',
      minor: string,
    ) => page.line([page.say(key), null, null, page.money(minor)], 'total');
    return page.ledgerDocument(
      [page.period(range)],
      [
        {
          title: null,
          columns: [
            page.column('account', 'text'),
            page.column('type', 'text'),
            page.optional('transactions', 'count'),
            page.column('net', 'money'),
          ],
          rows: [
            ...rows,
            ...found.unclassified.map((u) =>
              page.line([
                u.code,
                page.say('unclassified'),
                null,
                page.money((BigInt(u.periodDebitMinor) - BigInt(u.periodCreditMinor)).toString()),
              ]),
            ),
            total('totalRevenue', found.totalRevenueMinor),
            total('totalExpense', found.totalExpenseMinor),
            total('operatingResult', found.operatingResultMinor),
            total('otherAccounts', found.check.otherAccountsNetDebitMinor),
          ],
          empty: page.say('nothing'),
          more,
        },
      ],
      found.check.balanced,
    );
  }

  private async financialPosition(page: Page, input: LedgerDocumentInput, lines: LineBudget) {
    const asOf = instantOf(input);
    const found = await this.finance.financialPosition({ ...input, asOf });
    const { rows, more } = lines.take(found.accounts);
    const total = (
      key: 'totalAssets' | 'totalLiabilities' | 'totalEquity' | 'cumulativeResult',
      minor: string,
    ) => page.line([page.say(key), null, null, null, page.money(minor)], 'total');
    return page.ledgerDocument(
      [page.asOf(asOf)],
      [
        {
          title: null,
          columns: [
            page.column('account', 'text'),
            page.column('type', 'text'),
            page.optional('owners', 'count'),
            page.column('opposite', 'money'),
            page.column('balance', 'money'),
          ],
          rows: [
            ...rows.map((a) =>
              page.line([
                page.accountName(a),
                page.type(a.type),
                a.ownerType === 'PLATFORM' ? null : String(a.ownersWithBalance),
                page.money(a.contraMinor),
                page.money(a.balanceMinor),
              ]),
            ),
            ...found.unclassified.map((u) =>
              page.line([
                u.code,
                page.say('unclassified'),
                null,
                null,
                page.money(u.netDebitMinor),
              ]),
            ),
            total('totalAssets', found.totalAssetsMinor),
            total('totalLiabilities', found.totalLiabilitiesMinor),
            total('totalEquity', found.totalEquityMinor),
            total('cumulativeResult', found.cumulativeResultMinor),
          ],
          empty: page.say('nothing'),
          more,
        },
      ],
      found.balanced,
    );
  }
}

/** One ledger report being written in one language for one market. */
class Page extends ReportPage {
  constructor(
    report: ReportName,
    language: DocumentLanguage,
    readonly exponent: number,
    scope: { market: string; currency: string },
  ) {
    super(report, language, scope);
  }

  readonly say = (key: keyof typeof LEDGER_WORDS): string => LEDGER_WORDS[key][this.language];

  /** Every ledger report says that no accountant has approved the posting rules yet. */
  ledgerDocument(facts: DocumentFact[], tables: DocumentTable[], balanced = true): DocumentContent {
    return this.document(facts, tables, [
      ...(balanced ? [] : [this.say('notBalanced')]),
      this.say('development'),
    ]);
  }

  named(key: keyof typeof LEDGER_WORDS, value: string): DocumentFact {
    return this.fact(this.say(key), value);
  }

  column(key: keyof typeof LEDGER_WORDS, kind: DocumentColumn['kind']): DocumentColumn {
    return { key, label: this.say(key), kind };
  }

  money(minor: string): string {
    return formatMinor(BigInt(minor), this.exponent);
  }

  accountName(account: { nameAr: string; nameEn: string }): string {
    return this.language === 'ar' ? account.nameAr : account.nameEn;
  }

  owner(type: string): string {
    return OWNER_WORDS[type]?.[this.language] ?? type;
  }

  type(type: string | null): string {
    return type ? (ACCOUNT_TYPE_WORDS[type]?.[this.language] ?? type) : this.say('unclassified');
  }

  kind(kind: string, reversal = false): string {
    const name = ledgerKindName(kind, this.language);
    return reversal ? `${name} (${this.say('reversal')})` : name;
  }

  entryColumns(withAccount: boolean): DocumentColumn[] {
    return [
      this.column('date', 'instant'),
      ...(withAccount ? [this.column('account', 'text')] : []),
      this.column('kind', 'text'),
      this.optional('description', 'text'),
      this.optional('source', 'code'),
      this.optional('transaction', 'code'),
      this.column('debit', 'money'),
      this.column('credit', 'money'),
      this.column('balance', 'money'),
    ];
  }

  entry(e: EntryLine, withAccount: boolean): DocumentRow {
    const def = catalogueAccount(e.accountCode);
    const account = { nameAr: def?.nameAr ?? e.accountCode, nameEn: def?.nameEn ?? e.accountCode };
    return this.line([
      e.occurredAt,
      ...(withAccount ? [this.accountName(account)] : []),
      this.kind(e.kind),
      e.description,
      `${e.sourceType} ${e.sourceId}`,
      e.transactionId,
      e.direction === 'DEBIT' ? this.money(e.debitMinor) : null,
      e.direction === 'CREDIT' ? this.money(e.creditMinor) : null,
      this.money(e.runningBalanceMinor),
    ]);
  }

  /** Opening, movement and closing of a few accounts. */
  summaryTable(
    accounts: readonly AccountSummary[],
    lines: LineBudget,
    withCode = true,
  ): DocumentTable {
    const { rows, more } = lines.take(accounts);
    return {
      title: null,
      columns: [
        this.column('account', 'text'),
        ...(withCode ? [this.optional('code', 'code')] : []),
        this.column('opening', 'money'),
        this.column('debit', 'money'),
        this.column('credit', 'money'),
        this.column('closing', 'money'),
      ],
      rows: rows.map((a) =>
        this.line([
          this.accountName(a),
          ...(withCode ? [a.code] : []),
          this.money(a.openingMinor),
          this.money(a.periodDebitMinor),
          this.money(a.periodCreditMinor),
          this.money(a.closingMinor),
        ]),
      ),
      empty: this.say('nothing'),
      more,
    };
  }
}

function rangeOf(input: LedgerDocumentInput): { from: Date; to: Date } {
  if (!input.from) throw missing('from');
  if (!input.to) throw missing('to');
  return { from: input.from, to: input.to };
}

function instantOf(input: LedgerDocumentInput): Date {
  if (!input.asOf) throw missing('asOf');
  return input.asOf;
}

const missing = (field: string) =>
  new DomainError('INVALID_INPUT', 'REPORT_QUESTION_INCOMPLETE', `This report needs ${field}.`, [
    { field, issue: 'required for this report' },
  ]);
