/**
 * The prescription mark of a product (D-069). A merchant may turn it on; once saved it is fixed
 * and only platform support removes it (the API refuses a merchant's `false`).
 */
export function PrescriptionField({
  name,
  saved,
  checked,
  disabled,
  texts,
  onChange,
}: {
  /** The product, for the accessible name in a list of rows. */
  name?: string;
  saved: boolean;
  checked: boolean;
  disabled?: boolean;
  texts: { label: string; hint: string; locked: string };
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="text-sm" data-testid="prescription-field">
      <label className="flex items-center gap-2 font-medium text-slate-700">
        <input
          type="checkbox"
          aria-label={name ? `${texts.label}: ${name}` : undefined}
          checked={saved || checked}
          disabled={saved || disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        {texts.label}
      </label>
      <p className="text-slate-500">{saved ? texts.locked : texts.hint}</p>
    </div>
  );
}
