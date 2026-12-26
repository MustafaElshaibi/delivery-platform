import type { components } from '@dp/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { toAsciiDigits } from '../lib/digits';
import { useHydrated } from '../lib/use-hydrated';
import { getLaterSettings, updateLaterSettings } from '../server/portal.functions';
import { Alert, Button, Card, CheckField, Notice, TextField } from './ui';

type Settings = components['schemas']['StoreLaterOrdersDto'];

/** A typed whole number in range with any digits; null when empty, NaN when not valid. */
export function optionalCount(text: string, max: number): number | null {
  const ascii = toAsciiDigits(text.trim());
  if (ascii === '') return null;
  const n = /^\d{1,4}$/.test(ascii) ? Number(ascii) : NaN;
  return n >= 1 && n <= max ? n : NaN;
}

/**
 * The branch's settings for orders for a later time (D-102, D-107): the switch, the shortest
 * notice and the places per window, beside the market's values. Only the owner and managers
 * change them (the API decides); everyone in the branch sees whether customers are offered it.
 */
export function LaterOrdersCard({ storeId, canEdit }: { storeId: string; canEdit: boolean }) {
  const t = useT();
  const describe = useDescribeError();
  const getFn = useServerFn(getLaterSettings);
  const query = useQuery({
    queryKey: ['later-orders', storeId],
    queryFn: () => getFn({ data: { storeId } }),
  });
  if (!query.data) return null;
  return (
    <Card title={t.later.settings.title} data-testid="later-orders">
      {query.data.ok ? (
        <SettingsBody storeId={storeId} settings={query.data.value} canEdit={canEdit} />
      ) : (
        <Alert>{describe(query.data.error)}</Alert>
      )}
    </Card>
  );
}

function SettingsBody({
  storeId,
  settings,
  canEdit,
}: {
  storeId: string;
  settings: Settings;
  canEdit: boolean;
}) {
  const t = useT();
  const words = t.later.settings;
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const updateFn = useServerFn(updateLaterSettings);
  const [enabled, setEnabled] = useState(settings.enabled);
  const [notice, setNotice] = useState(String(settings.minNoticeMinutes ?? ''));
  const [perWindow, setPerWindow] = useState(String(settings.ordersPerWindow ?? ''));
  const save = useMutation({
    mutationFn: (body: {
      enabled?: boolean;
      minNoticeMinutes?: number | null;
      ordersPerWindow?: number | null;
    }) => updateFn({ data: { storeId, ...body } }),
    onSuccess: async (result) => {
      if (result.ok) {
        setEnabled(result.value.enabled);
        await queryClient.invalidateQueries({ queryKey: ['later-orders', storeId] });
      }
    },
  });
  const market = settings.market;
  const reason = settings.unavailableReason;
  const noticeValue = optionalCount(notice, 1440);
  const perWindowValue = optionalCount(perWindow, 500);
  const editable = canEdit && settings.allowed && reason !== 'STOCK_COUNTED';

  return (
    <div className="space-y-4">
      <p className="ws-body-sm text-text-muted">
        {words.intro(market.daysAhead, market.windowMinutes)}
      </p>
      <p
        className={`ws-banner ${reason ? 'ws-banner--warning' : 'bg-success-soft'}`}
        data-testid="later-orders-state"
        data-reason={reason ?? 'OFFERED'}
      >
        {reason ? (words.unavailable[reason] ?? reason) : words.offered}
      </p>
      {editable ? (
        <form
          className="grid gap-4 sm:grid-cols-2"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate({
              enabled,
              minNoticeMinutes: noticeValue,
              ordersPerWindow: perWindowValue,
            });
          }}
        >
          <CheckField
            label={words.enabled}
            className="sm:col-span-2"
            checked={enabled}
            disabled={!hydrated}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          <TextField
            label={words.notice}
            inputMode="numeric"
            dir="ltr"
            value={notice}
            hint={words.noticeHint(market.minNoticeMinutes)}
            errors={Number.isNaN(noticeValue) ? [words.noticeRange] : []}
            onChange={(e) => setNotice(e.target.value)}
          />
          <TextField
            label={words.perWindow}
            inputMode="numeric"
            dir="ltr"
            value={perWindow}
            hint={words.perWindowHint(market.ordersPerWindow)}
            errors={Number.isNaN(perWindowValue) ? [words.perWindowRange] : []}
            onChange={(e) => setPerWindow(e.target.value)}
          />
          <div className="sm:col-span-2">
            <Button
              type="submit"
              disabled={
                !hydrated ||
                save.isPending ||
                Number.isNaN(noticeValue) ||
                Number.isNaN(perWindowValue)
              }
            >
              {words.save}
            </Button>
          </div>
        </form>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-2 ws-body-sm">
            <dt className="text-text-muted">{words.enabled}</dt>
            <dd>{settings.enabled ? words.on : words.off}</dd>
            <dt className="text-text-muted">{words.notice}</dt>
            <dd>
              {settings.minNoticeMinutes === null
                ? words.marketValue(words.minutes(market.minNoticeMinutes))
                : words.minutes(settings.minNoticeMinutes)}
            </dd>
            <dt className="text-text-muted">{words.perWindow}</dt>
            <dd>
              {settings.ordersPerWindow === null
                ? words.marketValue(String(market.ordersPerWindow))
                : settings.ordersPerWindow}
            </dd>
          </dl>
          {/* Switching off is possible even when the market or the kind no longer allows it. */}
          {canEdit && settings.enabled && (
            <Button
              variant="ghost"
              disabled={!hydrated || save.isPending}
              onClick={() => save.mutate({ enabled: false })}
            >
              {words.switchOff}
            </Button>
          )}
        </>
      )}
      {save.data && !save.data.ok && <Alert>{describe(save.data.error)}</Alert>}
      {save.data?.ok && <Notice>{words.saved}</Notice>}
    </div>
  );
}
