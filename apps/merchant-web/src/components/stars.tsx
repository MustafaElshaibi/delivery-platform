/** A rating out of five, drawn as stars and read out as [label]. */
export function Stars({ value, label }: { value: number; label: string }) {
  return (
    <span role="img" aria-label={label} className="text-lg text-warning" dir="ltr">
      {'★'.repeat(value)}
      <span className="text-border">{'★'.repeat(5 - value)}</span>
    </span>
  );
}
