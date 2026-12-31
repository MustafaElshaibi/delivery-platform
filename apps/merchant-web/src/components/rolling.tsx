/**
 * A number whose changed digits roll in. Read as one number; the digits keep their order in Arabic
 * because the run is left to right.
 */
export function Rolling({ value }: { value: number | string }) {
  const digits = [...String(value)];
  return (
    <span dir="ltr" className="ws-roll">
      {digits.map((digit, i) => (
        // Counted from the end: 99 → 100 keeps the place of the units.
        <span key={`${digits.length - i}-${digit}`}>{digit}</span>
      ))}
    </span>
  );
}
