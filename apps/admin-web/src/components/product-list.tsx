import { type FormEvent, type ReactNode, useState } from 'react';
import { Badge, Button, TextField } from './ui';

export interface ProductRow {
  id: string;
  name: string;
  nameAr: string | null;
  description: string | null;
  categoryName: string;
  categoryNameAr: string | null;
  isActive: boolean;
  requiresPrescription: boolean;
  imageFileId: string | null;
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
  pictureAction,
}: {
  products: ProductRow[];
  locale: string;
  busy: boolean;
  texts: ProductListTexts;
  /** `required` is the new state of the mark. */
  onChange: (productId: string, required: boolean, reason: string) => Promise<boolean>;
  /** What staff can do with a product's picture. */
  pictureAction?: (product: ProductRow) => ReactNode;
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
    <ul className="divide-y divide-border">
      {products.map((p) => {
        const action = p.requiresPrescription ? texts.clear : texts.mark;
        const category = locale === 'ar' ? (p.categoryNameAr ?? p.categoryName) : p.categoryName;
        return (
          <li key={p.id} className="py-3" data-testid={`admin-product-${p.name}`}>
            <div className="flex items-start gap-3">
              {p.imageUrl ? (
                <img
                  src={p.imageUrl}
                  alt=""
                  className="size-14 flex-none rounded-control border border-border bg-white object-cover"
                />
              ) : (
                <span className="flex size-14 flex-none items-center justify-center rounded-control border border-dashed border-border text-center ws-caption text-text-muted">
                  {texts.noPicture}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2">
                  <bdi className="font-medium">{p.name}</bdi>
                  {p.nameAr && (
                    <bdi dir="rtl" className="text-text-muted">
                      {p.nameAr}
                    </bdi>
                  )}
                  {p.requiresPrescription && <Badge tone="warn">{texts.marked}</Badge>}
                  {!p.isActive && <Badge>{texts.inactive}</Badge>}
                </p>
                <p className="text-text-muted">
                  <bdi>{category}</bdi>
                </p>
                {p.description && (
                  <p className="text-text-muted">
                    <bdi>{p.description}</bdi>
                  </p>
                )}
                {p.imageUrl && pictureAction?.(p)}
              </div>
              {openFor !== p.id && (
                <Button
                  size="sm"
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
                className="mt-2 flex flex-wrap items-end gap-2"
                noValidate
                onSubmit={(e) => void submit(e, p)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') close();
                }}
              >
                <div className="min-w-64 flex-1">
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
