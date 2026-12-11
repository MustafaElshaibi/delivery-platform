import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useEffect, useState } from 'react';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import {
  archiveTemplate,
  type NotificationTemplate,
  previewTemplate,
  publishTemplate,
  rollbackTemplate,
  saveTemplateDraft,
  setWhatsappApproval,
  templateCatalog,
  templateList,
} from '../../server/notification-templates.functions';

/**
 * Notification templates (T-NOTIFY-002, ADR-0037): the text of every message the platform sends,
 * per language and scope, with versions. Keys, channels and variables come from code; this page
 * only edits text. Publishing, archiving and rolling back need a recent proof of identity.
 */
export const Route = createFileRoute('/_authed/notification-templates')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'notifications.templates.read')) {
      throw redirect({ to: '/' });
    }
  },
  component: TemplatesPage,
});

type Channel = 'IN_APP' | 'PUSH' | 'EMAIL' | 'SMS' | 'WHATSAPP';
type Scope = 'GLOBAL' | 'COUNTRY' | 'MARKET';
const SELECT = 'w-full rounded-md border border-slate-300 px-3 py-2 text-sm';
const AREA = 'w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm';

function TemplatesPage() {
  const t = useT().notificationTemplates;
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const client = useQueryClient();
  const { profile } = Route.useRouteContext();
  const canManage = hasPermission(profile, 'notifications.templates.manage');
  const canPublish = hasPermission(profile, 'notifications.templates.publish');

  const catalogFn = useServerFn(templateCatalog);
  const listFn = useServerFn(templateList);
  const previewFn = useServerFn(previewTemplate);
  const saveFn = useServerFn(saveTemplateDraft);
  const publishFn = useServerFn(publishTemplate);
  const archiveFn = useServerFn(archiveTemplate);
  const rollbackFn = useServerFn(rollbackTemplate);
  const approvalFn = useServerFn(setWhatsappApproval);
  const catalog = useQuery({ queryKey: ['template-catalog'], queryFn: () => catalogFn() });
  const list = useQuery({ queryKey: ['templates'], queryFn: () => listFn() });
  const keys = catalog.data?.ok ? catalog.data.value.keys : [];
  const templates = list.data?.ok ? list.data.value.templates : [];
  const markets = list.data?.ok ? list.data.value.markets : [];

  const [key, setKey] = useState('');
  const [channel, setChannel] = useState<Channel>('SMS');
  const [locale, setLocale] = useState<'ar' | 'en'>('ar');
  const [scope, setScope] = useState<Scope>('GLOBAL');
  const [country, setCountry] = useState('');
  const [marketId, setMarketId] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [approvalName, setApprovalName] = useState('');

  const def = keys.find((k) => k.key === key);
  useEffect(() => {
    if (!key && keys[0]) setKey(keys[0].key);
  }, [key, keys]);
  useEffect(() => {
    // A channel the key is not sent on is replaced by one it is.
    if (def && !def.channels.includes(channel)) setChannel(def.channels[0] as Channel);
  }, [def, channel]);

  const current = templates.find(
    (x) =>
      x.key === key &&
      x.channel === channel &&
      x.locale === locale &&
      x.scope === scope &&
      (x.country ?? '') === (scope === 'COUNTRY' ? country : '') &&
      (x.marketId ?? '') === (scope === 'MARKET' ? marketId : ''),
  );
  const builtIn = def?.builtIn.find((b) => b.channel === channel && b.locale === locale);
  const hasTitle = channel !== 'SMS' && channel !== 'WHATSAPP';
  const live = current?.versions.find((v) => v.status === 'PUBLISHED');

  const apply = useMutation({
    mutationFn: (run: () => Promise<{ ok: boolean }>) => run(),
    onSuccess: (result) => {
      if (result.ok) void client.invalidateQueries({ queryKey: ['templates'] });
    },
  });
  const preview = useMutation({
    mutationFn: () => previewFn({ data: { key, channel, title: hasTitle ? title : null, body } }),
  });
  const result = apply.data as { ok: boolean; error?: Parameters<typeof describe>[0] } | undefined;
  const failure =
    (catalog.data && !catalog.data.ok && catalog.data.error) ||
    (list.data && !list.data.ok && list.data.error) ||
    (result && !result.ok && result.error) ||
    (preview.data && !preview.data.ok && preview.data.error) ||
    undefined;
  const checked = preview.data?.ok ? preview.data.value : undefined;

  const target = (v: { version: number }, current: NotificationTemplate) => ({
    data: { id: current.id, version: v.version },
  });

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">{t.title}</h1>
      <p className="text-sm text-slate-600">{t.intro}</p>
      {failure && <Alert>{describe(failure)}</Alert>}

      <Card title={t.choose}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">{t.key}</span>
            <select className={SELECT} value={key} onChange={(e) => setKey(e.target.value)}>
              {keys.map((k) => (
                <option key={k.key} value={k.key}>
                  {k.key}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">{t.channel}</span>
            <select
              className={SELECT}
              value={channel}
              onChange={(e) => setChannel(e.target.value as Channel)}
            >
              {(def?.channels ?? []).map((c) => (
                <option key={c} value={c}>
                  {t.channels[c as Channel]}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">{t.language}</span>
            <select
              className={SELECT}
              value={locale}
              onChange={(e) => setLocale(e.target.value as 'ar' | 'en')}
            >
              <option value="ar">{t.languages.ar}</option>
              <option value="en">{t.languages.en}</option>
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">{t.scope}</span>
            <select
              className={SELECT}
              value={scope}
              onChange={(e) => setScope(e.target.value as Scope)}
            >
              <option value="GLOBAL">{t.scopes.GLOBAL}</option>
              <option value="COUNTRY">{t.scopes.COUNTRY}</option>
              <option value="MARKET">{t.scopes.MARKET}</option>
            </select>
          </label>
          {scope === 'COUNTRY' && (
            <TextField
              label={t.countryCode}
              value={country}
              maxLength={2}
              onChange={(e) => setCountry(e.target.value.toUpperCase())}
            />
          )}
          {scope === 'MARKET' && (
            <label className="block text-sm">
              <span className="mb-1 block font-medium text-slate-700">{t.market}</span>
              <select
                className={SELECT}
                value={marketId}
                onChange={(e) => setMarketId(e.target.value)}
              >
                <option value="" />
                {markets.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {def && <p className="mt-3 text-sm text-slate-600">{def.description}</p>}
        <p className="mt-2 text-sm" data-testid="template-state">
          {live ? t.liveVersion(live.version) : t.builtInInUse}
        </p>
      </Card>

      {def && (
        <Card title={t.variables}>
          <ul className="flex flex-wrap gap-2 text-sm" data-testid="template-variables">
            {def.variables.map((v) => (
              <li
                key={v.name}
                className="rounded-md border border-slate-300 px-2 py-1 font-mono"
                title={v.description}
              >
                {`{{${v.name}}}`}
                {v.sensitive && (
                  <span className="ms-2 font-sans text-xs text-red-700">{t.sensitive}</span>
                )}
                {v.required && <span className="ms-2 font-sans text-xs">{t.requiredVar}</span>}
              </li>
            ))}
          </ul>
          {channel === 'PUSH' && <p className="mt-3 text-sm text-slate-600">{t.pushRule}</p>}
        </Card>
      )}

      {builtIn && (
        <Card title={t.builtInTitle}>
          <p className="mb-2 text-xs text-slate-500">{t.builtInHint}</p>
          {builtIn.title && <p className="font-medium">{builtIn.title}</p>}
          <pre className="whitespace-pre-wrap text-sm" data-testid="template-built-in">
            {builtIn.body}
          </pre>
        </Card>
      )}

      <Card title={t.editor}>
        <div className="space-y-3">
          {hasTitle && (
            <TextField
              label={t.titleField}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          )}
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">{t.bodyField}</span>
            <textarea
              className={AREA}
              rows={6}
              value={body}
              dir={locale === 'ar' ? 'rtl' : 'ltr'}
              onChange={(e) => setBody(e.target.value)}
            />
          </label>
          <div className="flex flex-wrap gap-3">
            <Button
              variant="ghost"
              disabled={!hydrated || body.trim() === '' || preview.isPending}
              onClick={() => preview.mutate()}
            >
              {t.preview}
            </Button>
            <Button
              disabled={!hydrated || !canManage || body.trim() === '' || apply.isPending}
              onClick={() =>
                apply.mutate(() =>
                  saveFn({
                    data: {
                      key,
                      channel,
                      locale,
                      scope,
                      title: hasTitle ? title : null,
                      body,
                      country: scope === 'COUNTRY' ? country : null,
                      marketId: scope === 'MARKET' && marketId ? marketId : null,
                    },
                  }),
                )
              }
            >
              {t.saveDraft}
            </Button>
          </div>
          {checked && (
            <div role="status" className="rounded-md border border-slate-200 p-3 text-sm">
              <p className="mb-1 text-xs font-medium">{t.previewTitle}</p>
              {checked.valid ? (
                <>
                  {checked.title && <p className="font-medium">{checked.title}</p>}
                  <pre className="whitespace-pre-wrap" data-testid="template-preview">
                    {checked.body}
                  </pre>
                </>
              ) : (
                <ul data-testid="template-issues">
                  {checked.issues.map((i) => (
                    <li key={`${i.field}-${i.code}-${i.detail ?? ''}`}>
                      {t.issues[i.code as keyof typeof t.issues] ?? i.code}
                      {i.detail ? `: ${i.detail}` : ''}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </Card>

      {current && (
        <Card title={t.versions}>
          <ul className="space-y-3" data-testid="template-versions">
            {current.versions.map((v) => (
              <li
                key={v.id}
                data-testid={`version-${v.version}`}
                className="rounded-md border border-slate-200 p-3 text-sm"
              >
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-medium">{t.versionN(v.version)}</span>
                  <span data-testid={`version-status-${v.version}`}>
                    {t.statuses[v.status as 'DRAFT']}
                  </span>
                  {v.sourceVersion !== null && <span>{t.copiedFrom(v.sourceVersion)}</span>}
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setTitle(v.title ?? '');
                      setBody(v.body);
                    }}
                  >
                    {t.load}
                  </Button>
                  {canPublish && v.status === 'DRAFT' && (
                    <Button
                      disabled={apply.isPending}
                      onClick={() => apply.mutate(() => publishFn(target(v, current)))}
                    >
                      {t.publish}
                    </Button>
                  )}
                  {canPublish && v.status !== 'DRAFT' && v.status !== 'PUBLISHED' && (
                    <Button
                      variant="ghost"
                      disabled={apply.isPending}
                      onClick={() => apply.mutate(() => rollbackFn(target(v, current)))}
                    >
                      {t.rollback}
                    </Button>
                  )}
                  {canPublish && v.status !== 'ARCHIVED' && (
                    <Button
                      variant="danger"
                      disabled={apply.isPending}
                      onClick={() => apply.mutate(() => archiveFn(target(v, current)))}
                    >
                      {t.archive}
                    </Button>
                  )}
                </div>
                {v.title && <p className="mt-2 font-medium">{v.title}</p>}
                <pre className="mt-1 whitespace-pre-wrap">{v.body}</pre>
                {channel === 'WHATSAPP' && v.status !== 'ARCHIVED' && (
                  <div className="mt-2 flex flex-wrap items-end gap-3">
                    <span>
                      {t.whatsapp.state}: {t.whatsapp.states[v.whatsappApproval as 'PENDING']}
                      {v.whatsappTemplateName ? ` (${v.whatsappTemplateName})` : ''}
                    </span>
                    {canManage && (
                      <>
                        <TextField
                          label={t.whatsapp.providerName}
                          value={approvalName}
                          onChange={(e) => setApprovalName(e.target.value)}
                        />
                        {(['PENDING', 'APPROVED', 'REJECTED'] as const).map((status) => (
                          <Button
                            key={status}
                            variant="ghost"
                            onClick={() =>
                              apply.mutate(() =>
                                approvalFn({
                                  data: {
                                    id: current.id,
                                    version: v.version,
                                    status,
                                    providerTemplateName: approvalName || null,
                                  },
                                }),
                              )
                            }
                          >
                            {t.whatsapp.states[status]}
                          </Button>
                        ))}
                      </>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
