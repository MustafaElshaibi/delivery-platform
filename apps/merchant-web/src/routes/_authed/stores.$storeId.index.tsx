import { useMutation } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { AffectedOrdersDialog, useAffectedCheck } from '../../components/affected-orders';
import { CoverageCard } from '../../components/coverage-card';
import { LaterOrdersCard } from '../../components/later-orders-card';
import { StorePicturesCard } from '../../components/store-pictures-card';
import {
  Alert,
  Badge,
  Button,
  Card,
  Notice,
  SelectField,
  TextField,
  Waiting,
} from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import { type StoreView, useBranch, useStoreCache } from '../../lib/branch';
import { toAsciiDigits } from '../../lib/digits';
import {
  closingForInput,
  describeInterval,
  endsNextDay,
  type Interval,
  intervalsForApi,
  sortIntervals,
} from '../../lib/hours';
import { formatMoney, minorToInput, parseMajor } from '../../lib/money';
import { useHydrated } from '../../lib/use-hydrated';
import { formatInZone, zonedLocalToIso } from '../../lib/zoned-time';
import type { Result } from '../../server/call';
import {
  addClosure,
  removeClosure,
  replaceHours,
  setBusy,
  setStoreStatus,
  updateStoreSettings,
} from '../../server/portal.functions';

export const Route = createFileRoute('/_authed/stores/$storeId/')({ component: BranchPage });

/** Mutation that writes the returned branch into the cache. */
function useStoreMutation<I>(storeId: string, fn: (input: I) => Promise<Result<StoreView>>) {
  const cache = useStoreCache(storeId);
  return useMutation({
    mutationFn: fn,
    onSuccess: (r) => {
      if (r.ok) cache.put(r.value);
    },
  });
}

function Failure({ result }: { result: Result<unknown> | undefined }) {
  const describe = useDescribeError();
  return result && !result.ok ? <Alert>{describe(result.error)}</Alert> : null;
}

/** A time in the branch's zone, in the reader's language. */
function useZonedTime(timeZone: string) {
  const locale = intlLocale(useLocale());
  return (iso: string) => formatInZone(iso, timeZone, locale);
}

function BranchPage() {
  const { storeId } = Route.useParams();
  const { store, membership, can } = useBranch(storeId);
  if (!store.data?.ok) return null; // the layout shows loading and errors
  const s = store.data.value;
  const awaitingApproval = membership?.merchantStatus === 'PENDING_REVIEW';
  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <StatusCard store={s} canEdit={can('store.settings')} awaitingApproval={awaitingApproval} />
        <BusyCard store={s} canEdit={can('orders.handle')} />
      </div>
      {/* Forms keep what the member typed; they start from the branch as loaded. */}
      <SettingsCard store={s} canEdit={can('store.settings')} />
      <LaterOrdersCard storeId={s.id} canEdit={can('store.settings')} />
      {(can('store.settings') || s.logoUrl || s.coverUrl) && (
        <StorePicturesCard
          store={s}
          canEdit={can('store.settings')}
          awaitingApproval={awaitingApproval}
        />
      )}
      <CoverageCard storeId={s.id} storeName={s.name} />
      <HoursCard store={s} canEdit={can('store.hours')} />
      <ClosuresCard store={s} canEdit={can('store.hours')} />
    </div>
  );
}

function StatusCard({
  store,
  canEdit,
  awaitingApproval,
}: {
  store: StoreView;
  canEdit: boolean;
  awaitingApproval: boolean;
}) {
  const t = useT();
  const fn = useServerFn(setStoreStatus);
  const hydrated = useHydrated();
  const status = useStoreMutation(store.id, (to: 'ACTIVE' | 'PAUSED') =>
    fn({ data: { storeId: store.id, status: to } }),
  );
  // D-108: before a pause, the later orders it would leave open are shown.
  const pause = useAffectedCheck(store.id, () => status.mutate('PAUSED'));
  const managedByPlatform = store.status === 'SUSPENDED' || store.status === 'CLOSED';
  const label = t.storeStatus[store.status] ?? store.status;
  return (
    <Card title={t.settings.takingOrders}>
      <p className="mb-3 ws-body-sm">
        {t.settings.branchStatus}{' '}
        <Badge
          tone={store.status === 'ACTIVE' ? 'green' : store.status === 'PAUSED' ? 'amber' : 'red'}
        >
          <span data-testid="store-status" data-status={store.status}>
            {label}
          </span>
        </Badge>
      </p>
      {managedByPlatform && (
        <p className="ws-body-sm text-text-muted">{t.settings.managedByPlatform(label)}</p>
      )}
      <Failure result={status.data} />
      {awaitingApproval && <Waiting>{t.settings.opensAfterApproval}</Waiting>}
      {canEdit && !managedByPlatform && !awaitingApproval && (
        <div className="mt-3 flex gap-3">
          {store.status === 'PAUSED' ? (
            <Button
              disabled={!hydrated || status.isPending}
              onClick={() => status.mutate('ACTIVE')}
            >
              {t.settings.openBranch}
            </Button>
          ) : (
            <Button
              variant="ghost"
              disabled={!hydrated || status.isPending || pause.checking}
              onClick={() => void pause.run()}
            >
              {t.settings.pauseBranch}
            </Button>
          )}
        </div>
      )}
      <AffectedOrdersDialog check={pause} confirm="pause" />
    </Card>
  );
}

const BUSY_CHOICES = [15, 30, 45, 60, 90, 120];

function BusyCard({ store, canEdit }: { store: StoreView; canEdit: boolean }) {
  const t = useT();
  const at = useZonedTime(store.timezone);
  const fn = useServerFn(setBusy);
  const hydrated = useHydrated();
  const [minutes, setMinutes] = useState(30);
  const busy = useStoreMutation(store.id, (value: number | null) =>
    fn({ data: { storeId: store.id, minutes: value } }),
  );
  const busyUntil =
    store.busyUntil && Date.parse(String(store.busyUntil)) > Date.now()
      ? String(store.busyUntil)
      : null;
  return (
    <Card title={t.settings.busyTitle}>
      <p className="mb-3 ws-body-sm text-text-muted">
        {busyUntil ? t.settings.busyUntil(at(busyUntil), store.timezone) : t.settings.busyIntro}
      </p>
      <Failure result={busy.data} />
      {canEdit && (
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-48">
            <SelectField
              label={t.settings.busyFor}
              value={minutes}
              onChange={(e) => setMinutes(Number(e.target.value))}
            >
              {BUSY_CHOICES.map((m) => (
                <option key={m} value={m}>
                  {t.settings.minutes(m)}
                </option>
              ))}
            </SelectField>
          </div>
          <Button
            variant="ghost"
            disabled={!hydrated || busy.isPending}
            onClick={() => busy.mutate(minutes)}
          >
            {t.settings.setBusy}
          </Button>
          {busyUntil && (
            <Button
              variant="ghost"
              disabled={!hydrated || busy.isPending}
              onClick={() => busy.mutate(null)}
            >
              {t.settings.endBusy}
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}

function SettingsCard({ store, canEdit }: { store: StoreView; canEdit: boolean }) {
  const t = useT();
  const fn = useServerFn(updateStoreSettings);
  const hydrated = useHydrated();
  const exp = store.currency.exponent;
  const [name, setName] = useState(store.name);
  const [nameAr, setNameAr] = useState(store.nameAr ?? '');
  const [phone, setPhone] = useState(store.phone ?? '');
  const [prep, setPrep] = useState(String(store.prepTimeMinutes));
  const [minimum, setMinimum] = useState(
    store.minimumOrderMinor ? minorToInput(store.minimumOrderMinor, exp) : '',
  );
  const minimumMinor = minimum.trim() === '' ? null : parseMajor(minimum, exp);
  const prepText = toAsciiDigits(prep.trim());
  const prepMinutes = /^\d{1,3}$/.test(prepText) ? Number(prepText) : NaN;
  const valid =
    name.trim().length > 0 &&
    prepMinutes >= 1 &&
    prepMinutes <= 240 &&
    (minimum.trim() === '' || minimumMinor !== null);
  const save = useStoreMutation(store.id, () =>
    fn({
      data: {
        storeId: store.id,
        name,
        nameAr: nameAr.trim() || null,
        phone: phone.trim() || null,
        prepTimeMinutes: prepMinutes,
        minimumOrderMinor: minimumMinor,
      },
    }),
  );

  if (!canEdit) {
    return (
      <Card title={t.settings.detailsTitle}>
        <dl className="grid grid-cols-2 gap-2 ws-body-sm">
          <dt className="text-text-muted">{t.settings.prepTime}</dt>
          <dd>{t.settings.minutes(store.prepTimeMinutes)}</dd>
          <dt className="text-text-muted">{t.settings.minimumOrder}</dt>
          <dd>
            {store.minimumOrderMinor ? (
              <bdi>{formatMoney(store.minimumOrderMinor, store.currency)}</bdi>
            ) : (
              t.settings.none
            )}
          </dd>
          <dt className="text-text-muted">{t.settings.phone}</dt>
          <dd>
            <bdi>{store.phone ?? '—'}</bdi>
          </dd>
        </dl>
      </Card>
    );
  }
  return (
    <Card title={t.settings.detailsTitle}>
      <form
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(undefined);
        }}
      >
        <TextField
          label={t.settings.branchName}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <TextField
          label={t.settings.arabicName}
          dir="rtl"
          value={nameAr}
          onChange={(e) => setNameAr(e.target.value)}
        />
        <TextField
          label={t.settings.phone}
          dir="ltr"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
        />
        <TextField
          label={t.settings.prepTimeMinutes}
          inputMode="numeric"
          dir="ltr"
          value={prep}
          onChange={(e) => setPrep(e.target.value)}
          errors={
            Number.isNaN(prepMinutes) || prepMinutes < 1 || prepMinutes > 240
              ? [t.settings.prepRange]
              : []
          }
        />
        <TextField
          label={t.settings.minimumOrderIn(store.currency.code)}
          inputMode="decimal"
          dir="ltr"
          value={minimum}
          hint={t.settings.noMinimumHint}
          onChange={(e) => setMinimum(e.target.value)}
          errors={
            minimum.trim() !== '' && minimumMinor === null ? [t.settings.maxDecimals(exp)] : []
          }
        />
        <div className="sm:col-span-2 space-y-3">
          <Failure result={save.data} />
          {save.data?.ok && <Notice>{t.settings.detailsSaved}</Notice>}
          <Button type="submit" disabled={!hydrated || !valid || save.isPending}>
            {t.settings.saveDetails}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function HoursCard({ store, canEdit }: { store: StoreView; canEdit: boolean }) {
  const t = useT();
  const fn = useServerFn(replaceHours);
  const hydrated = useHydrated();
  const [rows, setRows] = useState<Interval[]>(sortIntervals(store.hours));
  const save = useStoreMutation(store.id, () =>
    fn({ data: { storeId: store.id, intervals: intervalsForApi(rows) } }),
  );
  const update = (index: number, patch: Partial<Interval>) =>
    setRows(rows.map((r, i) => (i === index ? { ...r, ...patch } : r)));

  return (
    <Card title={t.settings.hoursTitle(store.timezone)}>
      {!canEdit ? (
        store.hours.length === 0 ? (
          <p className="ws-body-sm text-text-muted">{t.settings.noHoursAlwaysClosed}</p>
        ) : (
          <ul className="space-y-1 ws-body-sm">
            {sortIntervals(store.hours).map((h) => (
              <li key={`${h.dayOfWeek}-${h.opens}`}>
                {t.days[h.dayOfWeek]}: <bdi>{describeInterval(h, t.settings.pastMidnight)}</bdi>
              </li>
            ))}
          </ul>
        )
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(undefined);
          }}
        >
          {rows.length === 0 && <p className="ws-body-sm text-text-muted">{t.settings.noHours}</p>}
          {rows.map((r, i) => (
            <div
              key={i}
              className="grid grid-cols-2 items-end gap-3 border-b border-border pb-4 sm:flex sm:flex-wrap"
              data-testid="hours-row"
            >
              <div className="col-span-2 sm:w-44">
                <SelectField
                  label={t.settings.day}
                  value={r.dayOfWeek}
                  onChange={(e) => update(i, { dayOfWeek: Number(e.target.value) })}
                >
                  {t.days.map((d, day) => (
                    <option key={d} value={day}>
                      {d}
                    </option>
                  ))}
                </SelectField>
              </div>
              <TextField
                label={t.settings.opens}
                type="time"
                value={r.opens}
                onChange={(e) => update(i, { opens: e.target.value })}
              />
              <TextField
                label={t.settings.closes}
                type="time"
                value={closingForInput(r.closes)}
                onChange={(e) => update(i, { closes: e.target.value })}
              />
              <span className="ws-caption ws-muted sm:w-32 sm:pb-4">
                {endsNextDay(r) ? t.settings.closesNextDay : ''}
              </span>
              <Button
                variant="quiet"
                size="sm"
                className="sm:mb-1"
                onClick={() => setRows(rows.filter((_, j) => j !== i))}
              >
                {t.common.remove}
              </Button>
            </div>
          ))}
          <div className="flex gap-3">
            <Button
              variant="ghost"
              onClick={() =>
                setRows([
                  ...rows,
                  {
                    dayOfWeek: rows.at(-1) ? (rows.at(-1)!.dayOfWeek + 1) % 7 : 0,
                    opens: '10:00',
                    closes: '23:00',
                  },
                ])
              }
            >
              {t.settings.addPeriod}
            </Button>
            <Button type="submit" disabled={!hydrated || save.isPending}>
              {t.settings.saveHours}
            </Button>
          </div>
          <Failure result={save.data} />
          {save.data?.ok && <Notice>{t.settings.hoursSaved}</Notice>}
          <p className="ws-caption text-text-muted">{t.settings.hoursHelp}</p>
        </form>
      )}
    </Card>
  );
}

function ClosuresCard({ store, canEdit }: { store: StoreView; canEdit: boolean }) {
  const t = useT();
  const at = useZonedTime(store.timezone);
  const addFn = useServerFn(addClosure);
  const removeFn = useServerFn(removeClosure);
  const hydrated = useHydrated();
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [reason, setReason] = useState('');
  const start = zonedLocalToIso(startsAt, store.timezone);
  const end = zonedLocalToIso(endsAt, store.timezone);
  const add = useStoreMutation(store.id, () =>
    addFn({ data: { storeId: store.id, startsAt: start ?? '', endsAt: end ?? '', reason } }),
  );
  const remove = useStoreMutation(store.id, (closureId: string) =>
    removeFn({ data: { storeId: store.id, closureId } }),
  );
  // D-108: before the closure is saved, the later orders it affects are shown.
  const check = useAffectedCheck(store.id, () => add.mutate(undefined));

  return (
    <Card title={t.settings.closuresTitle}>
      {store.closures.length === 0 ? (
        <p className="mb-4 ws-body-sm text-text-muted">{t.settings.noClosures}</p>
      ) : (
        <ul className="mb-4 divide-y divide-border ws-body-sm" data-testid="closures">
          {store.closures.map((c) => (
            <li key={c.id} className="flex items-center gap-3 py-2">
              <span>
                {at(String(c.startsAt))}
                {t.settings.rangeArrow}
                {at(String(c.endsAt))}
              </span>
              <span className="text-text-muted">{c.reason}</span>
              {canEdit && (
                <Button
                  variant="ghost"
                  className="ms-auto"
                  disabled={!hydrated || remove.isPending}
                  onClick={() => remove.mutate(c.id)}
                >
                  {t.common.remove}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <Failure result={remove.data} />
      {canEdit && (
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (start && end) void check.run({ startsAt: start, endsAt: end });
          }}
        >
          <TextField
            label={t.settings.closedFrom(store.timezone)}
            type="datetime-local"
            value={startsAt}
            onChange={(e) => setStartsAt(e.target.value)}
          />
          <TextField
            label={t.settings.until(store.timezone)}
            type="datetime-local"
            value={endsAt}
            onChange={(e) => setEndsAt(e.target.value)}
          />
          <div className="sm:col-span-2">
            <TextField
              label={t.settings.reason}
              value={reason}
              maxLength={300}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <div className="sm:col-span-2 space-y-3">
            <Failure result={add.data} />
            <Button
              type="submit"
              disabled={
                !hydrated ||
                add.isPending ||
                check.checking ||
                !start ||
                !end ||
                reason.trim().length === 0
              }
            >
              {t.settings.addClosure}
            </Button>
          </div>
        </form>
      )}
      <AffectedOrdersDialog check={check} confirm="closure" />
    </Card>
  );
}
