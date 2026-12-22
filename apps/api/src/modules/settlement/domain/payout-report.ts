/**
 * The payout report (T-SETTLEMENT-005): settlement rows matched one to one with ledger postings.
 * Framework-free. The period of an event is the ledger posting's occurrence time. A posting
 * without a row, a row without its posting and differing amounts all stay visible and make the
 * check fail.
 */
export const REPORT_CHECKS = ['SETTLED', 'FEE', 'RETURNED', 'COLLECTION'] as const;
export type ReportCheckName = (typeof REPORT_CHECKS)[number];

export const CHECK_POSTINGS: Record<ReportCheckName, { kind: string; reversal: boolean }> = {
  SETTLED: { kind: 'payout.settled', reversal: false },
  FEE: { kind: 'payout.fee', reversal: false },
  RETURNED: { kind: 'payout.settled', reversal: true },
  COLLECTION: { kind: 'settlement.collection_received', reversal: false },
};

/** The kinds to read from the ledger (their reversals come with them). */
export const REPORT_KINDS = [...new Set(Object.values(CHECK_POSTINGS).map((p) => p.kind))];

export interface LedgerPosting {
  transactionId: string;
  marketId: string | null;
  kind: string;
  reversal: boolean;
  sourceId: string;
  occurredAt: Date;
  amountMinor: bigint;
}

/** What one payout or collection row says it posted. */
export interface ReportRecord {
  check: ReportCheckName;
  recordId: string;
  stream: string;
  partyType: string;
  partyId: string;
  /** Payout method, or collection channel. */
  method: string;
  /** The amount of the event: the payout, the fee, the returned or the collected amount. */
  valueMinor: bigint;
  ledgerTransactionId: string;
  /** The `source_id` the posting must carry. */
  sourceId: string;
  /** The row's own time, used only for a row whose posting is missing. */
  recordedAt: Date;
}

export type EventResult = 'OK' | 'NO_RECORD' | 'NO_POSTING' | 'AMOUNT_DIFFERS';

export interface ReportEvent {
  check: ReportCheckName;
  result: EventResult;
  /** Null for a posting no row accounts for. */
  record: ReportRecord | null;
  ledgerTransactionId: string;
  occurredAt: Date;
  /** Signed like the check; null when the posting is missing. */
  ledgerMinor: bigint | null;
}

/**
 * Which check a posting belongs to. A reversal of a fee or of a collection has no settlement
 * event: it takes from the ledger side of that check, so the check fails.
 */
export function checkOfPosting(
  p: LedgerPosting,
): { check: ReportCheckName; sign: 1n | -1n } | null {
  for (const check of REPORT_CHECKS) {
    const want = CHECK_POSTINGS[check];
    if (want.kind === p.kind && want.reversal === p.reversal) return { check, sign: 1n };
  }
  const check = REPORT_CHECKS.find((c) => CHECK_POSTINGS[c].kind === p.kind);
  return check && p.reversal ? { check, sign: -1n } : null;
}

export function isPostingOf(
  posting: LedgerPosting | undefined,
  record: ReportRecord,
  marketId: string,
): boolean {
  const want = CHECK_POSTINGS[record.check];
  return (
    posting !== undefined &&
    posting.transactionId === record.ledgerTransactionId &&
    posting.marketId === marketId &&
    posting.kind === want.kind &&
    posting.reversal === want.reversal &&
    posting.sourceId === record.sourceId
  );
}

/** One event per posting of the period; `records` are the rows that point at these postings. */
export function matchPostings(
  marketId: string,
  postings: readonly LedgerPosting[],
  records: readonly ReportRecord[],
): ReportEvent[] {
  const byPosting = new Map(records.map((r) => [`${r.check}:${r.ledgerTransactionId}`, r]));
  return postings.flatMap((posting) => {
    const found = checkOfPosting(posting);
    if (!found) return [];
    const candidate =
      found.sign === 1n ? byPosting.get(`${found.check}:${posting.transactionId}`) : undefined;
    const record = candidate && isPostingOf(posting, candidate, marketId) ? candidate : null;
    const result: EventResult = !record
      ? 'NO_RECORD'
      : record.valueMinor !== posting.amountMinor
        ? 'AMOUNT_DIFFERS'
        : 'OK';
    return [
      {
        check: found.check,
        result,
        record,
        ledgerTransactionId: posting.transactionId,
        occurredAt: posting.occurredAt,
        ledgerMinor: found.sign * posting.amountMinor,
      },
    ];
  });
}

/** A row that says it posted, but the ledger has no such posting. */
export function orphanEvent(record: ReportRecord): ReportEvent {
  return {
    check: record.check,
    result: 'NO_POSTING',
    record,
    ledgerTransactionId: record.ledgerTransactionId,
    occurredAt: record.recordedAt,
    ledgerMinor: null,
  };
}

export const MAX_DIFFERENCES = 100;

interface PayoutGroup {
  stream: string;
  partyType: string;
  method: string;
  count: number;
  amount: bigint;
  fee: bigint;
}

/** Sums events into the report. Fed page by page, so nothing but the totals is held. */
export class PayoutReportTotals {
  private readonly settled = new Map<string, PayoutGroup>();
  private readonly returned = new Map<string, PayoutGroup>();
  private readonly collections = new Map<string, { count: number; amount: bigint }>();
  private readonly sides = new Map(
    REPORT_CHECKS.map((c) => [c, { report: 0n, ledger: 0n, failed: false }]),
  );
  private readonly differences: {
    check: ReportCheckName;
    result: Exclude<EventResult, 'OK'>;
    recordId: string | null;
    ledgerTransactionId: string;
    reportMinor: string | null;
    ledgerMinor: string | null;
  }[] = [];
  private differenceCount = 0;

  add(event: ReportEvent): void {
    const { record } = event;
    const side = this.sides.get(event.check)!;
    side.ledger += event.ledgerMinor ?? 0n;
    side.report += record?.valueMinor ?? 0n;
    if (event.result !== 'OK') {
      side.failed = true;
      this.differenceCount += 1;
      if (this.differences.length < MAX_DIFFERENCES) {
        this.differences.push({
          check: event.check,
          result: event.result,
          recordId: record?.recordId ?? null,
          ledgerTransactionId: event.ledgerTransactionId,
          reportMinor: record?.valueMinor.toString() ?? null,
          ledgerMinor: event.ledgerMinor?.toString() ?? null,
        });
      }
    }
    if (!record) return;
    if (record.check === 'COLLECTION') {
      const found = this.collections.get(record.method) ?? { count: 0, amount: 0n };
      this.collections.set(record.method, {
        count: found.count + 1,
        amount: found.amount + record.valueMinor,
      });
      return;
    }
    const groups = record.check === 'RETURNED' ? this.returned : this.settled;
    const key = `${record.stream}|${record.partyType}|${record.method}`;
    const group = groups.get(key) ?? {
      stream: record.stream,
      partyType: record.partyType,
      method: record.method,
      count: 0,
      amount: 0n,
      fee: 0n,
    };
    groups.set(key, group);
    // A fee is counted when it was posted, which may be a later period than its payout.
    if (record.check === 'FEE') group.fee += record.valueMinor;
    else {
      group.count += 1;
      group.amount += record.valueMinor;
    }
  }

  result() {
    const sorted = <V>(map: Map<string, V>) =>
      [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
    const ledgerCheck = REPORT_CHECKS.map((check) => {
      const side = this.sides.get(check)!;
      return {
        check,
        ...CHECK_POSTINGS[check],
        reportMinor: side.report.toString(),
        ledgerMinor: side.ledger.toString(),
        matches: !side.failed && side.report === side.ledger,
      };
    });
    return {
      settled: sorted(this.settled).map(([, { amount, fee, ...g }]) => ({
        ...g,
        amountMinor: amount.toString(),
        feeMinor: fee.toString(),
      })),
      returned: sorted(this.returned).map(([, { amount, fee: _fee, ...g }]) => ({
        ...g,
        amountMinor: amount.toString(),
      })),
      collections: sorted(this.collections).map(([channel, c]) => ({
        channel,
        count: c.count,
        amountMinor: c.amount.toString(),
      })),
      ledgerCheck,
      matches: ledgerCheck.every((c) => c.matches),
      differenceCount: this.differenceCount,
      differences: this.differences,
    };
  }
}
