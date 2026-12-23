import { type FormEvent, useState } from 'react';
import { Button, TextField } from './ui';

export interface ProductRow {
  id: string;
  name: string;
  nameAr: string | null;
  description: string | null;
  categoryName: string;
  categoryNameAr: string | null;
  isActive: boolean;
  requiresPrescription: boolean;
  imageUrl: string | null;
}

export interface ProductListTexts {
  marked: string;
  inactive: string;
  noPicture: string;
  mark: string;
  clear: string;
  reason: string;
  confirm: string;
  cancel: string;
}

/**
 * A branch's products for staff (D-069). Mark and Clear each open a reason field on the row; the
 * reason is kept in the audit log.
 */
export function ProductList({
  products,
  locale,
  busy,
  texts,
  onChange,
}: {
  products: ProductRow[];
  locale: string;
  busy: boolean;
  texts: ProductListTexts;
  /** `required` is the new state of the mark. */
  onChange: (productId: string, required: boolean, reason: string) => Promise<boolean>;
}) {
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const close = () => {
    setOpenFor(null);
    setReason('');
  };
  const submit = async (event: FormEvent, p: ProductRow) => {
    event.preventDefault();
    if (reason.trim().length < 3) return;
    if (await onChange(p.id, !p.requiresPrescription, reason.trim())) close();
  };

  return (
    <ul className="divide-y divide-slate-100">
      {products.map((p) => {
        const action = p.requiresPrescription ? texts.clear : texts.mark;
        const category = locale === 'ar' ? (p.categoryNameAr ?? p.categoryName) : p.categoryName;
        return (
          <li key={p.id} className="py-3" data-testid={`admin-product-${p.name}`}>
            <div className="flex items-start gap-3">
              {p.imageUrl ? (
                <img src={p.imageUrl} alt="" className="h-14 w-14 rounded object-cover" />
              ) : (
                <span className="flex h-14 w-14 items-center justify-center rounded border border-dashed border-slate-300 text-center text-xs text-slate-400">
                  {texts.noPicture}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2">
                  <bdi className="font-medium">{p.name}</bdi>
                  {p.nameAr && (
                    <bdi dir="rtl" className="text-slate-500">
                      {p.nameAr}
                    </bdi>
                  )}
                  {p.requiresPrescription && (
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">
                      {texts.marked}
                    </span>
                  )}
                  {!p.isActive && (
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">
                      {texts.inactive}
                    </span>
                  )}
                </p>
                <p className="text-slate-500">
                  <bdi>{category}</bdi>
                </p>
                {p.description && (
                  <p className="text-slate-600">
                    <bdi>{p.description}</bdi>
                  </p>
                )}
              </div>
              {openFor !== p.id && (
                <Button
                  variant="ghost"
                  aria-label={`${action}: ${p.name}`}
                  disabled={busy}
                  onClick={() => {
                    setOpenFor(p.id);
                    setReason('');
                  }}
                >
                  {action}
                </Button>
              )}
            </div>
            {openFor === p.id && (
              <form
                className="mt-2 flex items-end gap-2"
                noValidate
                onSubmit={(e) => void submit(e, p)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') close();
                }}
              >
                <div className="flex-1">
                  <TextField
                    label={texts.reason}
                    value={reason}
                    autoFocus
                    maxLength={500}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </div>
                <Button
                  type="submit"
                  variant={p.requiresPrescription ? 'danger' : 'primary'}
                  disabled={busy || reason.trim().length < 3}
                >
                  {`${texts.confirm}: ${action}`}
                </Button>
                <Button type="button" variant="ghost" onClick={close}>
                  {texts.cancel}
                </Button>
              </form>
            )}
          </li>
        );
      })}
    </ul>
  );
}
