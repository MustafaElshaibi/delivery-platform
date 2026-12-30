import { useLocale, useT } from '../i18n/i18n';
import {
  atMoment,
  ledgerCsvHref,
  ledgerQuestion,
  type LedgerReport,
  type LedgerReportSearch,
  todayUtc,
} from '../lib/finance-reports';
import { useHydrated } from '../lib/use-hydrated';
import { LedgerAccountField, LedgerPartyField, type PartyType, useLedgerAccounts } from './choices';
import { MarketSelect, useMarketChoice, useMarketMoney } from './finance';
import { ReportView } from './report';
import { Card, CheckField, SelectField, TextField } from './ui';

const OWNERS: PartyType[] = ['MERCHANT', 'COURIER', 'CUSTOMER', 'EMPLOYEE'];
const monthBefore = (day: string) =>
  new Date(Date.parse(day) - 30 * 86_400_000).toISOString().slice(0, 10);

/**
 * Ledger reports of a market: choose what the report covers from lists, and it opens below as it
 * will be printed (T-SETTLEMENT-010). What was chosen is in the address, so a report can be linked to.
 */
export function LedgerReports({
  reports,
  search,
  onChange,
  canDesign,
}: {
  /** The reports of this page; the first one opens by itself. */
  reports: readonly LedgerReport[];
  search: LedgerReportSearch;
  /**
   * Adds a change to what the address holds by then. A second choice can come before the address of
   * the first is on the page, so nothing here repeats the rest of what was chosen.
   */
  onChange: (change: LedgerReportSearch) => void;
  canDesign: boolean;
}) {
  const words = useT().reportFiles;
  const { ledger } = words;
  const hydrated = useHydrated();
  const ar = useLocale() === 'ar';
  const report = search.report && reports.includes(search.report) ? search.report : reports[0]!;
  const { marketId } = useMarketChoice(search.marketId);
  const currency = useMarketMoney(report === 'general' ? marketId : undefined)?.currency;
  const accounts = useLedgerAccounts(report === 'account' ? marketId : undefined);
  const owner = accounts.find((a) => a.code === search.code)?.ownerType as
    'PLATFORM' | PartyType | undefined;
  const to = search.to ?? todayUtc();
  const from = search.from ?? monthBefore(to);
  const moment = atMoment(report);
  const balances = moment && report !== 'trial';
  const question = ledgerQuestion({ ...search, report, marketId, from, to }, owner);

  return (
    <div className="space-y-5">
      <Card title={ledger.scope}>
        {/* Disabled until React has hydrated: earlier input would be lost. */}
        <fieldset disabled={!hydrated} className="grid gap-4 sm:grid-cols-2">
          <div>
            <SelectField
              label={ledger.report}
              value={report}
              onChange={(e) =>
                // Whose account it was says nothing about another report.
                onChange({
                  report: e.target.value as LedgerReport,
                  code: undefined,
                  ownerType: undefined,
                  ownerId: undefined,
                  partyId: undefined,
                })
              }
              data-testid="ledger-report"
            >
              {reports.map((r) => (
                <option key={r} value={r}>
                  {ledger.names[r]}
                </option>
              ))}
            </SelectField>
            <p className="ws-field__hint mt-1">{ledger.about[report]}</p>
          </div>
          <MarketSelect
            value={marketId}
            onChange={(id) =>
              onChange({ marketId: id, code: undefined, ownerId: undefined, partyId: undefined })
            }
          />
          {report === 'account' && (
            <LedgerAccountField
              marketId={marketId}
              value={search.code}
              onChange={(code) => onChange({ code, ownerId: undefined })}
              data-testid="ledger-account"
            />
          )}
          {report === 'account' && owner && owner !== 'PLATFORM' && (
            <LedgerPartyField
              key={search.code}
              marketId={marketId}
              ownerType={owner}
              code={search.code}
              value={search.ownerId}
              onChange={(ownerId) => onChange({ ownerId })}
              data-testid="ledger-owner"
            />
          )}
          {(report === 'merchant' || report === 'courier') && (
            <LedgerPartyField
              key={report}
              marketId={marketId}
              ownerType={report === 'merchant' ? 'MERCHANT' : 'COURIER'}
              value={search.partyId}
              onChange={(partyId) => onChange({ partyId })}
              data-testid="ledger-party"
            />
          )}
          {balances && (
            <SelectField
              label={ledger.ownerType}
              value={search.ownerType ?? ''}
              onChange={(e) =>
                onChange({
                  ownerType: (e.target.value || undefined) as PartyType | undefined,
                  ownerId: undefined,
                })
              }
              data-testid="ledger-owner-type"
            >
              <option value="">{ledger.everyone}</option>
              {OWNERS.map((o) => (
                <option key={o} value={o}>
                  {ledger.owners[o]}
                </option>
              ))}
            </SelectField>
          )}
          {balances && search.ownerType && (
            <LedgerPartyField
              key={search.ownerType}
              marketId={marketId}
              ownerType={search.ownerType}
              value={search.ownerId}
              empty={ledger.everyone}
              onChange={(ownerId) => onChange({ ownerId })}
              data-testid="ledger-owner"
            />
          )}
          {!moment && (
            <TextField
              label={ledger.from}
              type="date"
              value={from}
              max={to}
              onChange={(e) => e.target.value && onChange({ from: e.target.value })}
            />
          )}
          <TextField
            label={moment ? ledger.asOf : ledger.to}
            type="date"
            value={to}
            hint={ledger.utc}
            onChange={(e) => e.target.value && onChange({ to: e.target.value })}
          />
          {balances && (
            <CheckField
              label={ledger.zero}
              checked={search.zero ?? false}
              onChange={(e) => onChange({ zero: e.target.checked || undefined })}
            />
          )}
        </fieldset>
      </Card>
      {question ? (
        <ReportView
          key={ar ? 'ar' : 'en'}
          question={question}
          csvHref={ledgerCsvHref(report, question, currency)}
          canDesign={canDesign}
        />
      ) : (
        <p className="ws-body-sm ws-muted" data-testid="report-not-ready">
          {words.notReady}
        </p>
      )}
    </div>
  );
}
