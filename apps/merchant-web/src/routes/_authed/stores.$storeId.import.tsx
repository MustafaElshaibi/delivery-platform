import type { components } from '@dp/api-client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Alert, BackLink, Button, Card, Loading, Notice, Waiting } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { catalogKey, stockKey, useBranch } from '../../lib/branch';
import { MAX_IMPORT_BYTES, saveTextFile, toBase64 } from '../../lib/import-file';
import { formatMoney } from '../../lib/money';
import { useHydrated } from '../../lib/use-hydrated';
import { confirmImport, getImportFile, previewImport } from '../../server/catalog-import.functions';

export const Route = createFileRoute('/_authed/stores/$storeId/import')({
  component: ImportPage,
});

type Plan = components['schemas']['CatalogImportPlanDto'];
type Change = components['schemas']['ImportChangeDto'];

/** A checked file: what is saved is this content, never the preview. */
interface Checked {
  fileBase64: string;
  /** One attempt to save this preview; a retry of the same click cannot import twice. */
  idempotencyKey: string;
  plan: Plan;
}

/** T-CATALOG-007: download the menu, upload it, see every change and error, then save all of it. */
function ImportPage() {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const { storeId } = Route.useParams();
  const { store, membership, can } = useBranch(storeId);
  const fileFn = useServerFn(getImportFile);
  const previewFn = useServerFn(previewImport);
  const confirmFn = useServerFn(confirmImport);
  const [file, setFile] = useState<File | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const download = useMutation({
    meta: { quiet: true },
    mutationFn: () => fileFn({ data: { storeId, language: locale } }),
    onSuccess: (r) => {
      if (r.ok) saveTextFile(r.value.fileName, r.value.content);
    },
  });
  const save = useMutation({
    mutationFn: (input: Checked) =>
      confirmFn({
        data: {
          storeId,
          fileBase64: input.fileBase64,
          fingerprint: input.plan.fingerprint,
          idempotencyKey: input.idempotencyKey,
        },
      }),
    onSuccess: async (r) => {
      if (!r.ok) return;
      setChecked(null);
      await queryClient.invalidateQueries({ queryKey: catalogKey(storeId) });
      await queryClient.invalidateQueries({ queryKey: stockKey(storeId) });
    },
  });
  const check = useMutation({
    meta: { quiet: true },
    mutationFn: async (chosen: File) => {
      if (chosen.size > MAX_IMPORT_BYTES) return setProblem(t.catalogImport.tooLarge);
      let fileBase64: string;
      try {
        // Read on every check, so a corrected file of the same name is the one checked.
        fileBase64 = toBase64(new Uint8Array(await chosen.arrayBuffer()));
      } catch {
        return setProblem(t.catalogImport.unreadable);
      }
      const r = await previewFn({ data: { storeId, fileBase64 } });
      if (!r.ok) return setProblem(describe(r.error));
      setChecked({ fileBase64, plan: r.value, idempotencyKey: crypto.randomUUID() });
    },
  });

  const reset = () => {
    setChecked(null);
    setProblem(null);
    save.reset();
    check.reset();
  };

  if (!store.data?.ok || !membership) return null;
  if (!can('catalog.manage')) return <Alert>{t.catalogImport.notAllowed}</Alert>;
  const result = save.data;

  return (
    <div className="space-y-4">
      <header className="space-y-2">
        <BackLink to="/stores/$storeId/catalog" params={{ storeId }} label={t.catalogImport.back} />
        <h2 className="ws-title">{t.catalogImport.title}</h2>
        <p className="ws-muted max-w-3xl">{t.catalogImport.intro}</p>
      </header>

      <Card title={t.catalogImport.fileStepTitle}>
        <ul className="ws-body-sm mb-4 list-disc space-y-1 ps-5">
          {t.catalogImport.rules.map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </ul>
        <Button
          variant="ghost"
          disabled={!hydrated || download.isPending}
          onClick={() => download.mutate()}
        >
          {t.catalogImport.download}
        </Button>
        {download.data && !download.data.ok && <Alert>{describe(download.data.error)}</Alert>}
      </Card>

      <Card title={t.catalogImport.uploadStepTitle}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            reset();
            if (file) check.mutate(file);
          }}
        >
          <label className="ws-field">
            <span className="ws-field__label">{t.catalogImport.choose}</span>
            <input
              type="file"
              accept=".csv,.tsv,.txt,text/csv"
              className="ws-input"
              disabled={!hydrated}
              onClick={(e) => {
                // So that choosing the corrected file of the same name counts as a choice.
                e.currentTarget.value = '';
                setFile(null);
                reset();
              }}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </label>
          <Button variant="soft" type="submit" disabled={!file || check.isPending}>
            {t.catalogImport.check}
          </Button>
        </form>
        {check.isPending && <Loading shape="table">{t.catalogImport.checking}</Loading>}
        {problem && <Alert>{problem}</Alert>}
        {check.isError && <Alert>{t.catalogImport.unreadable}</Alert>}
      </Card>

      {result?.ok && (
        <Notice>
          {t.catalogImport.saved(
            result.value.createdProducts,
            result.value.updatedProducts,
            result.value.createdCategories,
          )}
        </Notice>
      )}

      {checked && (
        <Card title={t.catalogImport.previewTitle} data-testid="import-preview">
          <PlanView plan={checked.plan} />
          {result && !result.ok && <Alert>{describe(result.error)}</Alert>}
          {save.isError && <Alert>{t.common.unexpected('NETWORK')}</Alert>}
          {result && !result.ok && result.error.code === 'CATALOG_CHANGED' ? (
            <Button variant="soft" onClick={() => file && (reset(), check.mutate(file))}>
              {t.catalogImport.checkAgain}
            </Button>
          ) : (
            checked.plan.canImport && (
              <Button disabled={save.isPending} onClick={() => save.mutate(checked)}>
                {save.isPending ? t.catalogImport.saving : t.catalogImport.save}
              </Button>
            )
          )}
        </Card>
      )}
    </div>
  );
}

function PlanView({ plan }: { plan: Plan }) {
  const t = useT().catalogImport;
  const money = (minor: string) => <span dir="ltr">{formatMoney(minor, plan.currency)}</span>;
  const value = (change: Change, raw: string | null) => {
    if (raw === null || raw === '') return <span className="text-text-muted">{t.empty}</span>;
    if (change.field === 'price' || change.field === 'variantPrice') return money(raw);
    if (change.field === 'requiresPrescription') return raw === 'true' ? t.yes : t.no;
    return <bdi className="whitespace-pre-wrap">{raw}</bdi>;
  };
  const marks =
    plan.creates.some((p) => p.requiresPrescription) ||
    plan.updates.some((u) => u.changes.some((c) => c.field === 'requiresPrescription'));

  return (
    <div className="mb-4 space-y-5">
      <p className="ws-body-sm ws-muted">{t.nothingSaved}</p>
      <p data-testid="import-summary">
        {t.summary(plan.creates.length, plan.updates.length, plan.unchanged)}
      </p>

      {plan.errorCount > 0 && (
        <section data-testid="import-errors">
          <Alert>{t.errorsTitle(plan.errorCount)}</Alert>
          {plan.errorCount > plan.errors.length && (
            <p className="ws-body-sm ws-muted">{t.moreErrors(plan.errors.length)}</p>
          )}
          <div className="overflow-x-auto">
            <table className="ws-table">
              <thead>
                <tr>
                  <th>{t.row}</th>
                  <th>{t.column}</th>
                  <th>{t.problem}</th>
                </tr>
              </thead>
              <tbody>
                {plan.errors.map((e, i) => (
                  <tr key={i}>
                    <td>{e.row}</td>
                    <td>
                      <bdi>{e.column}</bdi>
                    </td>
                    <td>{t.rowErrors[e.code] ?? e.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {plan.errorCount === 0 && !plan.canImport && <Waiting>{t.noChanges}</Waiting>}
      {marks && <Waiting>{t.prescriptionWarning}</Waiting>}

      {plan.newCategories.length > 0 && (
        <section>
          <h3 className="ws-field__label mb-2">{t.newCategories}</h3>
          <ul className="list-disc ps-5">
            {plan.newCategories.map((c) => (
              <li key={c.name}>
                <bdi>{c.name}</bdi>
                {c.nameAr && <bdi className="ms-2 text-text-muted">{c.nameAr}</bdi>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {plan.creates.length > 0 && (
        <section data-testid="import-creates">
          <h3 className="ws-field__label mb-2">{t.newProducts}</h3>
          <div className="overflow-x-auto">
            <table className="ws-table">
              <thead>
                <tr>
                  <th>{t.row}</th>
                  <th>{t.product}</th>
                  <th>{t.category}</th>
                  <th className="ws-end">{t.price}</th>
                </tr>
              </thead>
              <tbody>
                {plan.creates.map((p) => (
                  <tr key={p.row}>
                    <td>{p.row}</td>
                    <td>
                      <bdi>{p.name}</bdi>
                      {p.nameAr && <bdi className="ms-2 text-text-muted">{p.nameAr}</bdi>}
                      {p.description && (
                        <bdi className="ws-body-sm block text-text-muted">{p.description}</bdi>
                      )}
                      {p.requiresPrescription && (
                        <span className="ws-body-sm block">{t.fields.requiresPrescription}</span>
                      )}
                    </td>
                    <td>
                      <bdi>{p.category}</bdi>
                    </td>
                    <td className="ws-end">
                      {p.sizes.length === 0
                        ? money(p.priceMinor)
                        : p.sizes.map((s) => (
                            <div key={s.row}>
                              <bdi>{s.name}</bdi> {money(s.priceMinor)}
                            </div>
                          ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {plan.updates.length > 0 && (
        <section data-testid="import-changes">
          <h3 className="ws-field__label mb-2">{t.changes}</h3>
          <div className="overflow-x-auto">
            <table className="ws-table">
              <thead>
                <tr>
                  <th>{t.row}</th>
                  <th>{t.product}</th>
                  <th>{t.what}</th>
                  <th>{t.oldValue}</th>
                  <th>{t.newValue}</th>
                </tr>
              </thead>
              <tbody>
                {plan.updates.flatMap((u) =>
                  u.changes.map((c, i) => (
                    <tr key={`${u.productId}-${i}`}>
                      <td>{c.row}</td>
                      <td>
                        <bdi>{u.name}</bdi>
                        {c.size !== null && (
                          <span className="ws-body-sm block text-text-muted">{t.size(c.size)}</span>
                        )}
                      </td>
                      <td>{t.fields[c.field] ?? c.field}</td>
                      <td>{value(c, c.from)}</td>
                      <td className="font-medium">{value(c, c.to)}</td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
