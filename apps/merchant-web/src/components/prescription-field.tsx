import { CheckField } from './ui';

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
    <div data-testid="prescription-field">
      <CheckField
        label={texts.label}
        aria-label={name ? `${texts.label}: ${name}` : undefined}
        checked={saved || checked}
        disabled={saved || disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <p className="ws-caption text-text-muted">{saved ? texts.locked : texts.hint}</p>
    </div>
  );
}
