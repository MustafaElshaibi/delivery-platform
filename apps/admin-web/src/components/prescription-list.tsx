import { Button, TextField } from './ui';

export interface PrescriptionListTexts {
  none: string;
  reason: string;
  clear: string;
}

/** A branch's marked products (D-069). Removing a mark needs a reason, kept in the audit log. */
export function PrescriptionList({
  products,
  reason,
  busy,
  texts,
  onReason,
  onClear,
}: {
  products: { id: string; name: string; nameAr: string | null }[];
  reason: string;
  busy: boolean;
  texts: PrescriptionListTexts;
  onReason: (value: string) => void;
  onClear: (productId: string) => void;
}) {
  if (products.length === 0) return <p className="text-slate-500">{texts.none}</p>;
  return (
    <div className="space-y-3">
      <TextField label={texts.reason} value={reason} onChange={(e) => onReason(e.target.value)} />
      <ul className="divide-y divide-slate-100">
        {products.map((p) => (
          <li key={p.id} className="flex items-center gap-3 py-2">
            <bdi className="font-medium">{p.name}</bdi>
            {p.nameAr && (
              <bdi dir="rtl" className="text-slate-500">
                {p.nameAr}
              </bdi>
            )}
            <Button
              variant="danger"
              className="ms-auto"
              aria-label={`${texts.clear}: ${p.name}`}
              disabled={busy || reason.trim().length < 3}
              onClick={() => onClear(p.id)}
            >
              {texts.clear}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
