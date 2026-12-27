// Kept as a file: browsers do not load <use> from a data: address.
import sprite from '@dp/design-system/sprite.svg?no-inline';

export type IconName =
  | 'alert'
  | 'back'
  | 'bag'
  | 'bike'
  | 'cash'
  | 'chart'
  | 'chat'
  | 'check'
  | 'chevron'
  | 'clock'
  | 'close'
  | 'home'
  | 'info'
  | 'phone'
  | 'plus'
  | 'pot'
  | 'receipt'
  | 'star'
  | 'store'
  | 'tag'
  | 'user';

/** Icons that point somewhere turn round in Arabic. */
const DIRECTIONAL = new Set<IconName>(['back', 'chevron']);

/** A decorative icon of the design system; the text beside it says what it means. */
export function Icon({
  name,
  small = false,
  className = '',
}: {
  name: IconName;
  small?: boolean;
  className?: string;
}) {
  return (
    <svg
      aria-hidden
      className={`ws-icon ${small ? 'ws-icon--sm' : ''} ${DIRECTIONAL.has(name) ? 'ws-flip' : ''} ${className}`}
    >
      <use href={`${sprite}#i-${name}`} />
    </svg>
  );
}
