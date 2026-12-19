/**
 * Input of the online completion posting P3 (docs/payment-lifecycle.md §8). The lines themselves
 * are the registry rule `online.order_completed.platform_courier` (ledger/domain/posting-rules/
 * online-rules.ts, T-SETTLEMENT-002 R9); this module keeps only the order snapshot's shape.
 */
import type { OnlineCompletedRuleInput } from '../../ledger/ledger.public.js';

export type OnlineCompletedInput = OnlineCompletedRuleInput;
