import { POLICIES } from '../../configuration/domain/policy-registry.js';
import {
  ADJUSTMENT_TEMPLATES,
  approvalHash,
  ENABLEABLE_KINDS,
  isReversibleByAdjustment,
  isSettlementOwned,
  TEMPLATE_SPECS,
  type AdjustmentTerms,
} from './adjustment.js';
import { currentVersion, POSTING_RULES } from './posting-rules/registry.js';

describe('adjustment templates', () => {
  it('has a development rule for every template that can ever be enabled', () => {
    for (const template of ADJUSTMENT_TEMPLATES) {
      const spec = TEMPLATE_SPECS[template];
      if (spec.gate === 'NO_ACCOUNT') {
        expect(spec.ruleKey).toBeNull();
        continue;
      }
      const rule = currentVersion(spec.ruleKey!, POSTING_RULES);
      expect(rule?.review.status).toBe('DEVELOPMENT');
      expect(rule?.sourceType).toBe('ledger_adjustment');
      expect(rule?.kind).toBe(spec.ruleKey);
    }
  });

  it('keeps the policy schema in step with the enableable kinds', () => {
    const accepted = (kind: string) =>
      POLICIES['ledger.adjustments'].schema.safeParse({
        proposalExpiryHours: 72,
        enabledTemplates: [kind],
      }).success;
    for (const kind of [...ADJUSTMENT_TEMPLATES, 'REVERSAL']) {
      expect(accepted(kind)).toBe(ENABLEABLE_KINDS.includes(kind as never));
    }
    expect(ENABLEABLE_KINDS).not.toContain('COURIER_PAY_REDUCTION');
    expect(ENABLEABLE_KINDS).not.toContain('MERCHANT_RECEIVABLE_WRITE_OFF');
  });

  it('defaults the courier receivable offset to off and accepts it per market', () => {
    const policy = POLICIES['settlement.courier_receivable_offset'];
    expect(policy.defaultValue).toEqual({ enabled: false });
    expect(policy.scopes).toEqual(['MARKET']);
    expect(policy.schema.safeParse({ enabled: true }).success).toBe(true);
    expect(policy.schema.safeParse({ enabled: 'yes' }).success).toBe(false);
  });
});

describe('settlement-owned postings', () => {
  const posting = (kind: string, ruleKey: string | null, sourceType = 'x') => ({
    kind,
    ruleKey,
    sourceType,
  });
  it('are recognised by kind, rule key or source type', () => {
    expect(isSettlementOwned(posting('settlement.normalised', null))).toBe(true);
    expect(isSettlementOwned(posting('payout.settled', 'payout.settled.bank'))).toBe(true);
    expect(isSettlementOwned(posting('whatever', 'payout.fee.platform'))).toBe(true);
    expect(isSettlementOwned(posting('whatever', null, 'settlement_collection'))).toBe(true);
    expect(isSettlementOwned(posting('cash.delivery_collected', null, 'payment'))).toBe(false);
    expect(isSettlementOwned(posting('adjustment.merchant_goodwill_credit', null))).toBe(false);
  });
});

describe('approvalHash', () => {
  const terms: AdjustmentTerms = {
    id: '00000000-0000-7000-8000-000000000001',
    marketId: '00000000-0000-7000-8000-000000000002',
    currency: 'YER',
    kind: 'MERCHANT_GOODWILL_CREDIT',
    ruleVersion: 1,
    partyType: 'MERCHANT',
    partyId: '00000000-0000-7000-8000-000000000003',
    amountMinor: 2500n,
    reversesTransactionId: null,
    reason: 'Late delivery goodwill',
    evidenceFileId: null,
  };
  it('is stable and changes with every term', () => {
    const hash = approvalHash(terms);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(approvalHash({ ...terms })).toBe(hash);
    for (const change of [
      { amountMinor: 2501n },
      { partyId: '00000000-0000-7000-8000-000000000004' },
      { kind: 'COMMISSION_OVERCHARGED' as const },
      { reason: 'Another reason' },
      { ruleVersion: 2 },
      { currency: 'SAR' },
    ]) {
      expect(approvalHash({ ...terms, ...change })).not.toBe(hash);
    }
  });
});

describe('isReversibleByAdjustment', () => {
  it('allows only a posting made by an adjustment, and never a reversal', () => {
    expect(isReversibleByAdjustment({ sourceType: 'ledger_adjustment', reversesId: null })).toBe(
      true,
    );
    expect(isReversibleByAdjustment({ sourceType: 'ledger_adjustment', reversesId: 'x' })).toBe(
      false,
    );
    for (const sourceType of [
      'refund',
      'cash_discrepancy',
      'delivery_assignment',
      'payment_attempt',
      'ledger_transaction',
    ]) {
      expect(isReversibleByAdjustment({ sourceType, reversesId: null })).toBe(false);
    }
  });
});
