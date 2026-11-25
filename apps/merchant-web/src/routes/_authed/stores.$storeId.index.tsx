import { useMutation } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import {
  Alert,
  Button,
  Card,
  describeFailure,
  Notice,
  SelectField,
  TextField,
} from '../../components/ui';
import { type StoreView, useBranch, useStoreCache } from '../../lib/branch';
import {
  closingForInput,
  DAY_NAMES,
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
  return result && !result.ok ? <Alert>{describeFailure(result.error)}</Alert> : null;
}

function BranchPage() {
  const { storeId } = Route.useParams();
  const { store, can } = useBranch(storeId);
  if (!store.data?.ok) return null; // the layout shows loading and errors
  const s = store.data.value;
  return (
    <div className="space-y-6">
      <StatusCard store={s} canEdit={can('store.settings')} />
      <BusyCard store={s} canEdit={can('orders.handle')} />
      {/* Forms keep what the member typed; they start from the branch as loaded. */}
      <SettingsCard store={s} canEdit={can('store.settings')} />
      <HoursCard store={s} canEdit={can('store.hours')} />
      <ClosuresCard store={s} canEdit={can('store.hours')} />
    </div>
  );
}

function StatusCard({ store, canEdit }: { store: StoreView; canEdit: boolean }) {
  const fn = useServerFn(setStoreStatus);
  const hydrated = useHydrated();
  const status = useStoreMutation(store.id, (to: 'ACTIVE' | 'PAUSED') =>
    fn({ data: { storeId: store.id, status: to } }),
  );
  const managedByPlatform = store.status === 'SUSPENDED' || store.status === 'CLOSED';
  return (
    <Card title="Taking orders">
      <p className="mb-3 text-sm">
        Branch status: <strong data-testid="store-status">{store.status}</strong>
      </p>
      {managedByPlatform && (
        <p className="text-sm text-slate-500">
          This branch is {store.status.toLowerCase()} by the platform.
        </p>
      )}
      <Failure result={status.data} />
      {canEdit && !managedByPlatform && (
        <div className="mt-3 flex gap-3">
          {store.status === 'PAUSED' ? (
            <Button
              disabled={!hydrated || status.isPending}
              onClick={() => status.mutate('ACTIVE')}
            >
              Open branch
            </Button>
          ) : (
            <Button
              variant="danger"
              disabled={!hydrated || status.isPending}
              onClick={() => status.mutate('PAUSED')}
            >
              Pause branch
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}

const BUSY_CHOICES = [15, 30, 45, 60, 90, 120];

function BusyCard({ store, canEdit }: { store: StoreView; canEdit: boolean }) {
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
    <Card title="Busy mode">
      <p className="mb-3 text-sm text-slate-600">
        {busyUntil
          ? `No new orders until ${formatInZone(busyUntil, store.timezone)} (${store.timezone}).`
          : 'Pause new orders for a while when the kitchen is overloaded.'}
      </p>
      <Failure result={busy.data} />
      {canEdit && (
        <div className="flex items-end gap-3">
          <div className="w-48">
            <SelectField
              label="Busy for"
              value={minutes}
              onChange={(e) => setMinutes(Number(e.target.value))}
            >
              {BUSY_CHOICES.map((m) => (
                <option key={m} value={m}>
                  {m} minutes
                </option>
              ))}
            </SelectField>
          </div>
          <Button disabled={!hydrated || busy.isPending} onClick={() => busy.mutate(minutes)}>
            Set busy
          </Button>
          {busyUntil && (
            <Button
              variant="ghost"
              disabled={!hydrated || busy.isPending}
              onClick={() => busy.mutate(null)}
            >
              End busy mode
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}

function SettingsCard({ store, canEdit }: { store: StoreView; canEdit: boolean }) {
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
  const prepMinutes = /^\d{1,3}$/.test(prep) ? Number(prep) : NaN;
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
      <Card title="Branch details">
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <dt className="text-slate-500">Preparation time</dt>
          <dd>{store.prepTimeMinutes} minutes</dd>
          <dt className="text-slate-500">Minimum order</dt>
          <dd>
            {store.minimumOrderMinor
              ? formatMoney(store.minimumOrderMinor, store.currency)
              : 'None'}
          </dd>
          <dt className="text-slate-500">Phone</dt>
          <dd>{store.phone ?? '—'}</dd>
        </dl>
      </Card>
    );
  }
  return (
    <Card title="Branch details">
      <form
        className="grid grid-cols-2 gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(undefined);
        }}
      >
        <TextField label="Branch name" value={name} onChange={(e) => setName(e.target.value)} />
        <TextField
          label="Arabic name"
          dir="rtl"
          value={nameAr}
          onChange={(e) => setNameAr(e.target.value)}
        />
        <TextField label="Phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
        <TextField
          label="Preparation time (minutes)"
          inputMode="numeric"
          value={prep}
          onChange={(e) => setPrep(e.target.value)}
          errors={
            Number.isNaN(prepMinutes) || prepMinutes < 1 || prepMinutes > 240
              ? ['1 to 240 minutes']
              : []
          }
        />
        <TextField
          label={`Minimum order (${store.currency.code})`}
          inputMode="decimal"
          value={minimum}
          hint="Leave empty for no minimum."
          onChange={(e) => setMinimum(e.target.value)}
          errors={
            minimum.trim() !== '' && minimumMinor === null ? [`Use at most ${exp} decimals`] : []
          }
        />
        <div className="col-span-2 space-y-3">
          <Failure result={save.data} />
          {save.data?.ok && <Notice>Branch details saved.</Notice>}
          <Button type="submit" disabled={!hydrated || !valid || save.isPending}>
            Save details
          </Button>
        </div>
      </form>
    </Card>
  );
}

function HoursCard({ store, canEdit }: { store: StoreView; canEdit: boolean }) {
  const fn = useServerFn(replaceHours);
  const hydrated = useHydrated();
  const [rows, setRows] = useState<Interval[]>(sortIntervals(store.hours));
  const save = useStoreMutation(store.id, () =>
    fn({ data: { storeId: store.id, intervals: intervalsForApi(rows) } }),
  );
  const update = (index: number, patch: Partial<Interval>) =>
    setRows(rows.map((r, i) => (i === index ? { ...r, ...patch } : r)));

  return (
    <Card title={`Opening hours (${store.timezone} time)`}>
      {!canEdit ? (
        store.hours.length === 0 ? (
          <p className="text-sm text-slate-500">
            No opening hours set: the branch is always closed.
          </p>
        ) : (
          <ul className="space-y-1 text-sm">
            {sortIntervals(store.hours).map((h) => (
              <li key={`${h.dayOfWeek}-${h.opens}`}>
                {DAY_NAMES[h.dayOfWeek]}: {describeInterval(h)}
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
          {rows.length === 0 && (
            <p className="text-sm text-slate-500">No opening hours: the branch is always closed.</p>
          )}
          {rows.map((r, i) => (
            <div key={i} className="flex items-end gap-3" data-testid="hours-row">
              <div className="w-40">
                <SelectField
                  label="Day"
                  value={r.dayOfWeek}
                  onChange={(e) => update(i, { dayOfWeek: Number(e.target.value) })}
                >
                  {DAY_NAMES.map((d, day) => (
                    <option key={d} value={day}>
                      {d}
                    </option>
                  ))}
                </SelectField>
              </div>
              <TextField
                label="Opens"
                type="time"
                value={r.opens}
                onChange={(e) => update(i, { opens: e.target.value })}
              />
              <TextField
                label="Closes"
                type="time"
                value={closingForInput(r.closes)}
                onChange={(e) => update(i, { closes: e.target.value })}
              />
              <span className="w-32 pb-2 text-xs text-slate-500">
                {endsNextDay(r) ? 'Closes the next day' : ''}
              </span>
              <Button variant="ghost" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                Remove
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
              Add opening period
            </Button>
            <Button type="submit" disabled={!hydrated || save.isPending}>
              Save opening hours
            </Button>
          </div>
          <Failure result={save.data} />
          {save.data?.ok && <Notice>Opening hours saved.</Notice>}
          <p className="text-xs text-slate-500">
            Saving replaces the whole week. A closing time at or before the opening time means the
            branch closes after midnight.
          </p>
        </form>
      )}
    </Card>
  );
}

function ClosuresCard({ store, canEdit }: { store: StoreView; canEdit: boolean }) {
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
    <Card title="Temporary closures">
      {store.closures.length === 0 ? (
        <p className="mb-4 text-sm text-slate-500">No upcoming closures.</p>
      ) : (
        <ul className="mb-4 divide-y divide-slate-100 text-sm" data-testid="closures">
          {store.closures.map((c) => (
            <li key={c.id} className="flex items-center gap-3 py-2">
              <span>
                {formatInZone(String(c.startsAt), store.timezone)} →{' '}
                {formatInZone(String(c.endsAt), store.timezone)}
              </span>
              <span className="text-slate-500">{c.reason}</span>
              {canEdit && (
                <Button
                  variant="ghost"
                  className="ml-auto"
                  disabled={!hydrated || remove.isPending}
                  onClick={() => remove.mutate(c.id)}
                >
                  Remove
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
            label={`Closed from (${store.timezone} time)`}
            type="datetime-local"
            value={startsAt}
            onChange={(e) => setStartsAt(e.target.value)}
          />
          <TextField
            label={`Until (${store.timezone} time)`}
            type="datetime-local"
            value={endsAt}
            onChange={(e) => setEndsAt(e.target.value)}
          />
          <div className="col-span-2">
            <TextField
              label="Reason"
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
              Add closure
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
