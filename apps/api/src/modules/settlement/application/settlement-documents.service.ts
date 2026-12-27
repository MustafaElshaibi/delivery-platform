import { Injectable } from '@nestjs/common';
import { MarketQueries } from '../../geo/geo.public.js';
import {
  catalogueAccount,
  formatMinor,
  ledgerKindName,
  PartyNames,
} from '../../ledger/ledger.public.js';
import {
  type DocumentColumn,
  type DocumentContent,
  type DocumentLanguage,
  type DocumentRow,
  type DocumentTable,
  type LineBudget,
  type ReportName,
  ReportPage,
} from '../../reporting/reporting.public.js';
import { SETTLEMENT_WORDS, settlementName } from '../domain/report-words.js';
import { type PayoutReportInput, SettlementReportsService } from './settlement-reports.service.js';
import { SettlementReadService } from './settlement-read.service.js';

type Word = keyof typeof SETTLEMENT_WORDS;

/** The settlement reports as documents: the figures of the JSON answers, nothing worked out here. */
@Injectable()
export class SettlementDocuments {
  constructor(
    private readonly reports: SettlementReportsService,
    private readonly reads: SettlementReadService,
    private readonly markets: MarketQueries,
    private readonly names: PartyNames,
  ) {}

  private async page(
    report: ReportName,
    language: DocumentLanguage,
    scope: { marketId: string; currency: string; exponent: number },
  ) {
    const names = await this.markets.names([scope.marketId]);
    return new Page(report, language, scope.exponent, {
      market: names.get(scope.marketId) ?? scope.marketId,
      currency: scope.currency,
    });
  }

  async payouts(
    input: PayoutReportInput,
    language: DocumentLanguage,
    lines: LineBudget,
  ): Promise<DocumentContent> {
    const found = await this.reports.payouts(input);
    const page = await this.page('payouts', language, found);
    const { say, name, money } = page;
    const group = (g: { stream: string; method: string; count: number; amountMinor: string }) => [
      name('stream', g.stream),
      name('method', g.method),
      String(g.count),
      money(g.amountMinor),
    ];
    const groupColumns = [
      page.column('stream', 'text'),
      page.column('method', 'text'),
      page.column('count', 'count'),
      page.column('amount', 'money'),
    ];
    const differences = lines.take(found.differences);
    const tables: DocumentTable[] = [
      page.table(
        'settled',
        [...groupColumns, page.column('fee', 'money')],
        found.settled.map((g) => page.line([...group(g), money(g.feeMinor)])),
      ),
      page.table(
        'returned',
        groupColumns,
        found.returned.map((g) => page.line(group(g))),
      ),
      page.table(
        'collections',
        groupColumns.slice(1),
        found.collections.map((c) =>
          page.line([name('method', c.channel), String(c.count), money(c.amountMinor)]),
        ),
      ),
      page.table(
        'ledgerCheck',
        [
          page.column('check', 'text'),
          page.column('records', 'money'),
          page.column('ledger', 'money'),
          page.column('result', 'text'),
        ],
        found.ledgerCheck.map((c) =>
          page.line([
            name('check', c.check),
            money(c.reportMinor),
            money(c.ledgerMinor),
            say(c.matches ? 'matches' : 'differs'),
          ]),
        ),
      ),
    ];
    if (found.differences.length > 0) {
      tables.push({
        ...page.table(
          'differences',
          [
            page.column('check', 'text'),
            page.column('result', 'text'),
            page.optional('record', 'code'),
            page.optional('transaction', 'code'),
            page.column('records', 'money'),
            page.column('ledger', 'money'),
          ],
          differences.rows.map((d) =>
            page.line([
              name('check', d.check),
              name('result', d.result),
              d.recordId,
              d.ledgerTransactionId,
              d.reportMinor === null ? null : money(d.reportMinor),
              d.ledgerMinor === null ? null : money(d.ledgerMinor),
            ]),
          ),
        ),
        title: `${say('differences')} (${found.differenceCount})`,
        more: differences.more || found.differenceCount > found.differences.length,
      });
    }
    return page.document([page.period(input)], tables, [
      ...(found.matches ? [] : [say('mismatch')]),
      say('development'),
    ]);
  }

  async inFlight(marketId: string, language: DocumentLanguage): Promise<DocumentContent> {
    const found = await this.reports.inFlight(marketId);
    const page = await this.page('in-flight', language, found);
    const { say, name, money } = page;
    const { statements: s, collections: c } = found;
    const waiting = (label: Word, count: number, minor: string | null) =>
      page.line([say(label), String(count), minor === null ? null : money(minor)]);
    return page.document(
      [page.fact(say('asOf'), found.asOf, 'instant')],
      [
        page.table(
          'payouts',
          [
            page.column('status', 'text'),
            page.column('count', 'count'),
            page.column('amount', 'money'),
          ],
          found.payouts.map((p) =>
            page.line([name('payout', p.status), String(p.count), money(p.amountMinor)]),
          ),
        ),
        page.table(
          'statements',
          [
            page.column('state', 'text'),
            page.column('count', 'count'),
            page.column('amount', 'money'),
          ],
          [
            waiting('pendingApproval', s.pendingApprovalCount, null),
            waiting('toPay', s.payable.count, s.payable.amountMinor),
            waiting('toCollect', s.receivable.count, s.receivable.amountMinor),
            waiting('unconfirmed', c.count, c.amountMinor),
          ],
        ),
        page.table(
          'cases',
          [
            page.column('caseKind', 'text'),
            page.column('count', 'count'),
            page.column('escalated', 'count'),
          ],
          found.cases.map((k) =>
            page.line([name('case', k.kind), String(k.count), String(k.escalated)]),
          ),
        ),
      ],
      [say('development')],
    );
  }

  async statement(
    statementId: string,
    language: DocumentLanguage,
    lines: LineBudget,
  ): Promise<DocumentContent> {
    const s = await this.reads.statement(statementId);
    const page = await this.page('settlement-statement', language, s);
    const { say, name, money } = page;
    const names = await this.names.lookup([s], language);
    const { rows, more } = await lines.gather(async (cursor, limit) => {
      const found = await this.reads.lines(statementId, {
        afterLine: cursor === undefined ? undefined : Number(cursor),
        limit,
      });
      const next = found.nextAfterLine;
      return { items: found.lines, nextCursor: next === null ? null : String(next) };
    });
    const at = (iso: string) => iso.slice(0, 16).replace('T', ' ');
    const start = s.periodStart ? page.ordered(at(s.periodStart)) : say('start');
    const total = (label: Word, minor: string) => page.line([say(label), money(minor)]);
    return page.document(
      [
        page.fact(name('party', s.partyType), PartyNames.nameOf(names, s) ?? s.partyId),
        page.fact(say('stream'), name('stream', s.stream)),
        page.fact(say('period'), `${start} ${say('to')} ${page.ordered(at(s.periodEnd))}`),
        page.fact(say('status'), name('statement', s.status)),
        page.fact(say('statement'), s.id, 'code'),
      ],
      [
        page.table(
          'totals',
          [page.column('item', 'text'), page.column('amount', 'money')],
          [
            total('broughtForward', s.broughtForwardMinor),
            total('periodNet', s.periodNetMinor),
            total('payable', s.payableMinor),
            total('receivable', s.receivableMinor),
            total('paid', s.paidMinor),
            total('collected', s.collectedMinor),
          ],
        ),
        {
          ...page.table(
            'lines',
            [
              page.column('lineNo', 'count'),
              page.column('date', 'instant'),
              page.column('kind', 'text'),
              page.column('order', 'code'),
              page.column('account', 'text'),
              page.optional('source', 'code'),
              page.column('effect', 'money'),
            ],
            [
              ...rows.map((l) =>
                page.line([
                  String(l.lineNo),
                  l.occurredAt,
                  l.kind ? ledgerKindName(l.kind, language) : say('broughtForward'),
                  l.orderNumber,
                  accountName(l.accountCode, language),
                  l.sourceType && `${l.sourceType} ${l.sourceId ?? ''}`,
                  money(l.effectMinor),
                ]),
              ),
              page.line([null, say('total'), null, null, null, null, money(s.netMinor)], 'total'),
            ],
          ),
          more,
        },
      ],
      [say('development')],
    );
  }
}

function accountName(code: string, language: DocumentLanguage): string {
  const def = catalogueAccount(code);
  return (language === 'ar' ? def?.nameAr : def?.nameEn) ?? code;
}

class Page extends ReportPage {
  constructor(
    report: ReportName,
    language: DocumentLanguage,
    private readonly exponent: number,
    scope: { market: string; currency: string },
  ) {
    super(report, language, scope);
  }

  readonly say = (key: Word): string => SETTLEMENT_WORDS[key][this.language];
  readonly name = (group: Parameters<typeof settlementName>[0], value: string): string =>
    settlementName(group, value, this.language);
  readonly money = (minor: string): string => formatMinor(BigInt(minor), this.exponent);

  column(key: Word, kind: DocumentColumn['kind']): DocumentColumn {
    return { key, label: this.say(key), kind };
  }

  table(title: Word, columns: DocumentColumn[], rows: DocumentRow[]): DocumentTable {
    return { title: this.say(title), columns, rows, empty: this.say('none') };
  }
}
