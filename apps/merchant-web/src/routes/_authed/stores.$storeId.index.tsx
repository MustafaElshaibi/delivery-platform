import { useMutation } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { StorePicturesCard } from '../../components/store-pictures-card';
import { Alert, Button, Card, Notice, SelectField, TextField } from '../../components/ui';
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
      <StatusCard store={s} canEdit={can('store.settings')} awaitingApproval={awaitingApproval} />
      <BusyCard store={s} canEdit={can('orders.handle')} />
      <StorePicturesCard
        store={s}
        canEdit={can('store.settings')}
        awaitingApproval={awaitingApproval}
      />
      {/* Forms keep what the member typed; they start from the branch as loaded. */}
      <SettingsCard store={s} canEdit={can('store.settings')} />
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
  const managedByPlatform = store.status === 'SUSPENDED' || store.status === 'CLOSED';
  const label = t.storeStatus[store.status] ?? store.status;
  return (
    <Card title={t.settings.takingOrders}>
      <p className="mb-3 text-sm">
        {t.settings.branchStatus}{' '}
        <strong data-testid="store-status" data-status={store.status}>
          {label}
        </strong>
      </p>
      {managedByPlatform && (
        <p className="text-sm text-slate-500">{t.settings.managedByPlatform(label)}</p>
      )}
      <Failure result={status.data} />
      {awaitingApproval && (
        <p className="text-sm text-amber-700">{t.settings.opensAfterApproval}</p>
      )}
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
              variant="danger"
              disabled={!hydrated || status.isPending}
              onClick={() => status.mutate('PAUSED')}
            >
              {t.settings.pauseBranch}
            </Button>
          )}
        </div>
      )}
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
      <p className="mb-3 text-sm text-slate-600">
        {busyUntil ? t.settings.busyUntil(at(busyUntil), store.timezone) : t.settings.busyIntro}
      </p>
      <Failure result={busy.data} />
      {canEdit && (
        <div className="flex items-end gap-3">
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
          <Button disabled={!hydrated || busy.isPending} onClick={() => busy.mutate(minutes)}>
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
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <dt className="text-slate-500">{t.settings.prepTime}</dt>
          <dd>{t.settings.minutes(store.prepTimeMinutes)}</dd>
          <dt className="text-slate-500">{t.settings.minimumOrder}</dt>
          <dd>
            {store.minimumOrderMinor ? (
              <bdi>{formatMoney(store.minimumOrderMinor, store.currency)}</bdi>
            ) : (
              t.settings.none
            )}
          </dd>
          <dt className="text-slate-500">{t.settings.phone}</dt>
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
        className="grid grid-cols-2 gap-4"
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
        <div className="col-span-2 space-y-3">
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
          <p className="text-sm text-slate-500">{t.settings.noHoursAlwaysClosed}</p>
        ) : (
          <ul className="space-y-1 text-sm">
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
          {rows.length === 0 && <p className="text-sm text-slate-500">{t.settings.noHours}</p>}
          {rows.map((r, i) => (
            <div key={i} className="flex items-end gap-3" data-testid="hours-row">
              <div className="w-40">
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
              <span className="w-32 pb-2 text-xs text-slate-500">
                {endsNextDay(r) ? t.settings.closesNextDay : ''}
              </span>
              <Button variant="ghost" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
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
          <p className="text-xs text-slate-500">{t.settings.hoursHelp}</p>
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

  return (
    <Card title={t.settings.closuresTitle}>
      {store.closures.length === 0 ? (
        <p className="mb-4 text-sm text-slate-500">{t.settings.noClosures}</p>
      ) : (
        <ul className="mb-4 divide-y divide-slate-100 text-sm" data-testid="closures">
          {store.closures.map((c) => (
            <li key={c.id} className="flex items-center gap-3 py-2">
              <span>
                {at(String(c.startsAt))}
                {t.settings.rangeArrow}
                {at(String(c.endsAt))}
              </span>
              <span className="text-slate-500">{c.reason}</span>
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
          className="grid grid-cols-2 gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate(undefined);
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
          <div className="col-span-2">
            <TextField
              label={t.settings.reason}
              value={reason}
              maxLength={300}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <div className="col-span-2 space-y-3">
            <Failure result={add.data} />
            <Button
              type="submit"
              disabled={!hydrated || add.isPending || !start || !end || reason.trim().length === 0}
            >
              {t.settings.addClosure}
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
