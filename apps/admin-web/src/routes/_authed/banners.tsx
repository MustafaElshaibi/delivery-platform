import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { type Market, useMarkets } from '../../components/promotions';
import {
  Alert,
  Badge,
  Button,
  Card,
  CheckField,
  Empty,
  Loading,
  Notice,
  PageHead,
  SelectField,
  TextField,
} from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { bannerBody, type BannerForm, emptyBannerForm, formOfBanner } from '../../lib/banners';
import { hasPermission } from '../../lib/permissions';
import { storeTypeName } from '../../lib/store-types';
import { useHydrated } from '../../lib/use-hydrated';
import { formatInZone } from '../../lib/zoned-time';
import {
  type Banner,
  bannerTargets,
  createBanner,
  listBanners,
  removeBanner,
  startBannerUpload,
  updateBanner,
} from '../../server/banners.functions';
import { completeUpload } from '../../server/files.functions';

/** Home banners per market (T-CONTENT-001, D-070). The API decides what may be linked. */
export const Route = createFileRoute('/_authed/banners')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'banners.manage')) throw redirect({ to: '/' });
  },
  component: BannersPage,
});

const KEY = 'admin-banners';
const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
const PICTURE_MAX = 2 * 1024 * 1024;
const TONE = { ACTIVE: 'good', SCHEDULED: 'info', OFF: 'plain', ENDED: 'plain' } as const;

function BannersPage() {
  const t = useT();
  const { profile } = Route.useRouteContext();
  const hydrated = useHydrated();
  const markets = useMarkets(profile);
  const [chosen, setChosen] = useState('');
  const market = markets.find((m) => m.id === chosen) ?? markets[0];
  return (
    <div className="space-y-6">
      <PageHead title={t.banners.title} intro={t.banners.intro} />
      <SelectField
        label={t.banners.market}
        value={market?.id ?? ''}
        disabled={!hydrated}
        onChange={(e) => setChosen(e.target.value)}
      >
        {markets.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </SelectField>
      {market && <MarketBanners key={market.id} market={market} />}
    </div>
  );
}

function MarketBanners({ market }: { market: Market }) {
  const t = useT();
  const describe = useDescribeError();
  const listFn = useServerFn(listBanners);
  const banners = useQuery({
    queryKey: [KEY, market.id],
    queryFn: () => listFn({ data: { marketId: market.id } }),
  });
  const [editing, setEditing] = useState<string | null>(null);
  // A new form after each banner added.
  const [round, setRound] = useState(0);
  const refresh = useRefresh();
  if (banners.isPending) return <Loading>{t.common.loading}</Loading>;
  if (banners.isError || !banners.data.ok) {
    return (
      <Alert>
        {banners.data && !banners.data.ok ? describe(banners.data.error) : t.banners.failed}
      </Alert>
    );
  }
  return (
    <>
      {banners.data.value.length === 0 && <Empty icon="store">{t.banners.none}</Empty>}
      {banners.data.value.map((banner) => (
        <BannerCard
          key={banner.id}
          banner={banner}
          market={market}
          editing={editing === banner.id}
          onEdit={(open) => setEditing(open ? banner.id : null)}
        />
      ))}
      <div data-testid="add-banner">
        <Card title={t.banners.addTitle}>
          <Editor
            key={round}
            market={market}
            onSaved={async () => {
              setRound((n) => n + 1);
              await refresh(market.id);
            }}
          />
        </Card>
      </div>
    </>
  );
}

function useRefresh() {
  const queryClient = useQueryClient();
  return (marketId: string) => queryClient.invalidateQueries({ queryKey: [KEY, marketId] });
}

function BannerCard({
  banner,
  market,
  editing,
  onEdit,
}: {
  banner: Banner;
  market: Market;
  editing: boolean;
  onEdit: (open: boolean) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const refresh = useRefresh();
  const updateFn = useServerFn(updateBanner);
  const removeFn = useServerFn(removeBanner);
  const [asking, setAsking] = useState(false);
  const state = banner.state as keyof typeof TONE;
  const change = useMutation({
    mutationFn: async (action: 'toggle' | 'remove') => {
      const ofThis = { bannerId: banner.id, expectedVersion: banner.version };
      const result =
        action === 'remove'
          ? await removeFn({ data: ofThis })
          : await updateFn({ data: { ...ofThis, enabled: !banner.enabled } });
      return result.ok ? null : result.error;
    },
    onSuccess: () => refresh(market.id),
  });
  const when = (iso: string) =>
    formatInZone(iso, market.timeZone, locale === 'ar' ? 'ar-YE-u-nu-latn' : 'en-GB');
  const link = banner.link;
  const linkName = link && localName(link, locale);
  return (
    <section data-testid={`banner-${banner.altEn}`} className="ws-card p-4">
      <div className="flex flex-wrap items-start gap-4">
        {banner.imageUrl && (
          <img
            src={banner.imageUrl}
            alt={locale === 'ar' ? banner.altAr : banner.altEn}
            className="aspect-[2/1] w-48 rounded-control border border-border object-cover"
          />
        )}
        <div className="min-w-0 flex-1 space-y-1">
          <p className="flex flex-wrap items-center gap-2">
            <span data-testid="banner-state" data-state={state}>
              <Badge tone={TONE[state]}>{t.banners.state[state]}</Badge>
            </span>
            <span className="ws-body-sm text-text-muted">
              {t.banners.positionOf(banner.position)}
            </span>
          </p>
          <p className="ws-body-sm">
            <bdi>{locale === 'ar' ? banner.altAr : banner.altEn}</bdi>
          </p>
          <p className="ws-body-sm text-text-muted">
            {linkName ? <bdi>{t.banners.opens(linkName)}</bdi> : t.banners.noLink}
          </p>
          {link && !link.available && (
            <p className="ws-body-sm text-danger">{t.banners.unavailable}</p>
          )}
          <p className="ws-body-sm text-text-muted">
            <bdi>{t.banners.runs(when(banner.startsAt), when(banner.endsAt))}</bdi>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" size="sm" disabled={!hydrated} onClick={() => onEdit(!editing)}>
            {editing ? t.banners.close : t.banners.edit}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={!hydrated || change.isPending}
            onClick={() => change.mutate('toggle')}
          >
            {banner.enabled ? t.banners.switchOff : t.banners.switchOn}
          </Button>
          <Button variant="ghost" size="sm" disabled={!hydrated} onClick={() => setAsking(true)}>
            {t.banners.remove}
          </Button>
        </div>
      </div>
      {asking && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <p className="ws-body-sm">{t.banners.confirmRemove}</p>
          <Button
            variant="danger"
            size="sm"
            disabled={change.isPending}
            onClick={() => change.mutate('remove')}
          >
            {t.banners.confirm}
          </Button>
          <Button variant="quiet" size="sm" onClick={() => setAsking(false)}>
            {t.banners.keep}
          </Button>
        </div>
      )}
      {change.data && <Alert>{describe(change.data)}</Alert>}
      {editing && (
        <div className="mt-4 border-t border-border pt-4">
          <Editor
            // A change elsewhere gives a new version: start again from it.
            key={banner.version}
            market={market}
            banner={banner}
            onSaved={async () => {
              await refresh(market.id);
              onEdit(false);
            }}
          />
        </div>
      )}
    </section>
  );
}

function localName(named: { name: string; nameAr: string | null }, locale: string): string {
  return locale === 'ar' ? (named.nameAr ?? named.name) : named.name;
}

/** Adds a banner, or changes `banner`. */
function Editor({
  market,
  banner,
  onSaved,
}: {
  market: Market;
  banner?: Banner;
  onSaved: () => Promise<void>;
}) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const createFn = useServerFn(createBanner);
  const updateFn = useServerFn(updateBanner);
  const targetsFn = useServerFn(bannerTargets);
  const [form, setForm] = useState<BannerForm>(() =>
    banner ? formOfBanner(banner, market.timeZone) : emptyBannerForm(),
  );
  const [q, setQ] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const set = (change: Partial<BannerForm>) => setForm((f) => ({ ...f, ...change }));
  const targets = useQuery({
    queryKey: ['admin-banner-targets', market.id, q],
    queryFn: () => targetsFn({ data: { marketId: market.id, ...(q ? { q } : {}) } }),
    enabled: form.linkType !== '',
  });
  const found = targets.data?.ok ? targets.data.value : { stores: [], storeTypes: [] };
  // The link already there stays a choice, also when the search or a switch-off leaves it out.
  const current = banner?.link;
  const stores =
    current?.storeId && !found.stores.some((s) => s.id === current.storeId)
      ? [{ id: current.storeId, name: current.name, nameAr: current.nameAr }, ...found.stores]
      : found.stores;
  const types =
    current?.storeTypeCode && !found.storeTypes.some((s) => s.code === current.storeTypeCode)
      ? [
          {
            code: current.storeTypeCode,
            name: current.name,
            nameAr: current.nameAr ?? current.name,
          },
          ...found.storeTypes,
        ]
      : found.storeTypes;
  const save = useMutation({
    mutationFn: (body: Parameters<typeof createFn>[0]['data']) => {
      const { marketId, ...fields } = body;
      return banner
        ? updateFn({
            data: { bannerId: banner.id, expectedVersion: banner.version, ...fields },
          })
        : createFn({ data: { marketId, ...fields } });
    },
    onSuccess: async (result) => {
      if (result.ok) await onSaved();
    },
  });
  return (
    <form
      className="grid gap-4 sm:grid-cols-2"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const result = bannerBody(form, market.timeZone);
        if (!result.ok) {
          return setProblem(
            {
              picture: t.banners.needPicture,
              text: t.banners.needTexts,
              link: t.banners.needLink,
              times: t.banners.badTimes,
              position: t.banners.positionHint,
            }[result.problem],
          );
        }
        setProblem(null);
        save.mutate({ marketId: market.id, ...result.body });
      }}
    >
      <div className="sm:col-span-2">
        <PictureUpload
          replacing={Boolean(banner)}
          uploaded={form.imageFileId !== (banner?.imageFileId ?? '')}
          onUploaded={(imageFileId) => set({ imageFileId })}
        />
      </div>
      <TextField
        label={t.banners.altAr}
        dir="rtl"
        maxLength={150}
        value={form.altAr}
        onChange={(e) => set({ altAr: e.target.value })}
      />
      <TextField
        label={t.banners.altEn}
        dir="ltr"
        maxLength={150}
        value={form.altEn}
        onChange={(e) => set({ altEn: e.target.value })}
      />
      <p className="ws-caption text-text-muted sm:col-span-2">{t.banners.altHint}</p>
      <SelectField
        label={t.banners.link}
        value={form.linkType}
        onChange={(e) => set({ linkType: e.target.value as BannerForm['linkType'] })}
      >
        <option value="">{t.banners.linkNone}</option>
        <option value="STORE">{t.banners.linkStore}</option>
        <option value="STORE_TYPE">{t.banners.linkType}</option>
      </SelectField>
      {form.linkType === 'STORE' && (
        <div className="space-y-2">
          <TextField
            label={t.banners.searchStore}
            maxLength={80}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <SelectField
            label={t.banners.store}
            value={form.storeId}
            onChange={(e) => set({ storeId: e.target.value })}
          >
            <option value="">{t.banners.choose}</option>
            {stores.map((s) => (
              <option key={s.id} value={s.id}>
                {localName(s, locale)}
              </option>
            ))}
          </SelectField>
        </div>
      )}
      {form.linkType === 'STORE_TYPE' && (
        <SelectField
          label={t.banners.storeType}
          value={form.storeTypeCode}
          onChange={(e) => set({ storeTypeCode: e.target.value })}
        >
          <option value="">{t.banners.choose}</option>
          {types.map((type) => (
            <option key={type.code} value={type.code}>
              {storeTypeName(type, locale)}
            </option>
          ))}
        </SelectField>
      )}
      {form.linkType === '' && <span />}
      <TextField
        type="datetime-local"
        label={t.banners.starts}
        value={form.starts}
        onChange={(e) => set({ starts: e.target.value })}
      />
      <TextField
        type="datetime-local"
        label={t.banners.ends}
        value={form.ends}
        onChange={(e) => set({ ends: e.target.value })}
      />
      <p className="ws-caption text-text-muted sm:col-span-2">{t.banners.times(market.timeZone)}</p>
      <TextField
        label={t.banners.position}
        hint={t.banners.positionHint}
        inputMode="numeric"
        value={form.position}
        onChange={(e) => set({ position: e.target.value })}
      />
      <CheckField
        label={t.banners.enabled}
        checked={form.enabled}
        onChange={(e) => set({ enabled: e.target.checked })}
      />
      <div className="space-y-2 sm:col-span-2">
        {problem && <Alert>{problem}</Alert>}
        {save.data && !save.data.ok && <Alert>{describe(save.data.error)}</Alert>}
        <Button type="submit" disabled={!hydrated || save.isPending}>
          {banner ? t.banners.save : t.banners.add}
        </Button>
      </div>
    </form>
  );
}

function PictureUpload({
  replacing,
  uploaded,
  onUploaded,
}: {
  replacing: boolean;
  uploaded: boolean;
  onUploaded: (fileId: string) => void;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const startFn = useServerFn(startBannerUpload);
  const completeFn = useServerFn(completeUpload);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function upload(file: File) {
    setError(null);
    const type = PICTURE_TYPES.find((p) => p === file.type);
    if (!type) return setError(t.banners.wrongType);
    if (file.size > PICTURE_MAX) return setError(t.banners.tooLarge);
    setBusy(true);
    try {
      const ticket = await startFn({
        data: { contentType: type, sizeBytes: file.size, fileName: file.name },
      });
      if (!ticket.ok) return setError(describe(ticket.error));
      const put = await fetch(ticket.value.uploadUrl, {
        method: 'PUT',
        body: file,
        headers: { 'Content-Type': ticket.value.headers['Content-Type'] },
      });
      if (!put.ok) return setError(t.banners.uploadFailed);
      const done = await completeFn({ data: { fileId: ticket.value.fileId } });
      if (!done.ok) return setError(describe(done.error));
      onUploaded(done.value.id);
    } catch {
      setError(t.banners.uploadFailed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2 ws-body-sm">
      <label className="ws-field">
        <span className="ws-field__label">{t.banners.picture}</span>
        <input
          type="file"
          className="file-input"
          accept={PICTURE_TYPES.join(',')}
          disabled={!hydrated || busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void upload(file);
          }}
        />
        <span className="ws-field__hint">
          {t.banners.pictureHint}
          {replacing ? ` ${t.banners.replaceHint}` : ''}
        </span>
      </label>
      {uploaded && <Notice data-testid="banner-uploaded">{t.banners.uploaded}</Notice>}
      {error && <Alert>{error}</Alert>}
    </div>
  );
}
