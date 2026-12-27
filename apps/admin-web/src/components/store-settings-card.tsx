import { useMutation } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useId, useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { useHydrated } from '../lib/use-hydrated';
import {
  type Result,
  setStoreDeliveryMode,
  setStoreInventoryMode,
} from '../server/merchants.functions';
import { Alert, Button, Card, Notice } from './ui';

const DELIVERY = ['PLATFORM_ONLY', 'STORE_ONLY', 'STORE_FIRST_THEN_PLATFORM'] as const;
const INVENTORY = ['AVAILABILITY_ONLY', 'TRACKED'] as const;

/** The two settings of a branch that only staff may change (T-WEB-021). */
export function StoreSettingsCard({
  store,
  onChanged,
  onClose,
}: {
  store: { id: string; name: string; deliveryMode: string; inventoryMode: string };
  onChanged: () => Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  const s = t.storeSettings;
  const deliveryFn = useServerFn(setStoreDeliveryMode);
  const inventoryFn = useServerFn(setStoreInventoryMode);
  return (
    <Card title={s.title(store.name)} data-testid="store-settings">
      <div className="grid gap-6 lg:grid-cols-2">
        <Choice
          title={s.delivery}
          note={s.deliveryNote}
          save={s.saveDelivery}
          saved={store.deliveryMode}
          options={DELIVERY.map((mode) => ({
            mode,
            label: t.deliveryMode[mode] ?? mode,
            hint: s.deliveryHint[mode],
          }))}
          change={(deliveryMode) => deliveryFn({ data: { storeId: store.id, deliveryMode } })}
          onChanged={onChanged}
        />
        <Choice
          title={s.inventory}
          save={s.saveInventory}
          saved={store.inventoryMode}
          options={INVENTORY.map((mode) => ({
            mode,
            label: s.inventoryMode[mode],
            hint: s.inventoryHint[mode],
          }))}
          change={(inventoryMode) => inventoryFn({ data: { storeId: store.id, inventoryMode } })}
          onChanged={onChanged}
        />
      </div>
      <div className="mt-4">
        <Button size="sm" variant="ghost" onClick={onClose}>
          {t.common.close}
        </Button>
      </div>
    </Card>
  );
}

/** One setting with what each choice means. Saved by itself, so an error names its setting. */
function Choice<M extends string>({
  title,
  note,
  options,
  saved,
  save,
  change,
  onChanged,
}: {
  title: string;
  note?: string;
  options: { mode: M; label: string; hint: string }[];
  saved: string;
  save: string;
  change: (mode: M) => Promise<Result<object>>;
  onChanged: () => Promise<void>;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const id = useId();
  const [picked, setPicked] = useState<M | null>(null);
  const mutation = useMutation({
    mutationFn: change,
    onSuccess: async (r) => {
      if (!r.ok) return;
      await onChanged();
      setPicked(null);
    },
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (picked) mutation.mutate(picked);
      }}
    >
      <fieldset disabled={!hydrated || mutation.isPending}>
        <legend className="ws-title-sm">{title}</legend>
        {note && <p className="mt-1 ws-body-sm ws-muted">{note}</p>}
        <div className="mt-3 space-y-3">
          {options.map(({ mode, label, hint }) => (
            <div key={mode} className="flex items-start gap-3">
              <input
                type="radio"
                id={`${id}-${mode}`}
                name={id}
                className="mt-0.5 size-5 shrink-0 accent-primary"
                aria-describedby={`${id}-${mode}-hint`}
                checked={(picked ?? saved) === mode}
                onChange={() => {
                  mutation.reset();
                  setPicked(mode === saved ? null : mode);
                }}
              />
              <div>
                <label htmlFor={`${id}-${mode}`} className="font-medium">
                  {label}
                </label>
                <p id={`${id}-${mode}-hint`} className="ws-body-sm ws-muted">
                  {hint}
                </p>
              </div>
            </div>
          ))}
        </div>
      </fieldset>
      <div className="mt-4 space-y-3">
        {mutation.isError && <Alert>{t.common.unexpected('NETWORK')}</Alert>}
        {mutation.data && !mutation.data.ok && <Alert>{describe(mutation.data.error)}</Alert>}
        {mutation.data?.ok && <Notice>{t.storeSettings.saved}</Notice>}
        <Button type="submit" disabled={!hydrated || !picked || mutation.isPending}>
          {save}
        </Button>
      </div>
    </form>
  );
}
