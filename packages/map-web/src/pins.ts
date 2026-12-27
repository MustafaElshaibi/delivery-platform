import icons from '@dp/design-system/map-icons.json';
import { PIN } from './palette';
import type { MapPin } from './types';

/** Drawn at twice its size, so it stays sharp on dense screens. */
export const PIN_SCALE = 2;

export const pinName = ({ shape, icon, tone, selected }: MapPin) =>
  `${shape}-${icon}-${tone}${selected ? '-selected' : ''}`;

/**
 * The three shapes tell who it is without colour: a circle moves (courier), a rounded square stands
 * (store), a drop points at a door (customer). Colour and icon then add the state and the kind.
 */
export function pinSvg({ shape, icon, tone, selected }: MapPin): string {
  const { fill, glyph, ring } = PIN[tone];
  const size = shape === 'customer' ? [44, 54] : [44, 44];
  const outline = `fill="${fill}" stroke="${ring}" stroke-width="2.5"${
    tone === 'stale' ? ' stroke-dasharray="4 3"' : ''
  }`;
  const body = {
    courier: `<circle cx="22" cy="22" r="16" ${outline}/>`,
    store: `<rect x="7" y="7" width="30" height="30" rx="10" ${outline}/>`,
    customer: `<path d="M22 50C22 50 37 35 37 21A15 15 0 0 0 7 21C7 35 22 50 22 50Z" ${outline}/>`,
  }[shape];
  const halo = selected
    ? shape === 'store'
      ? '<rect x="2.5" y="2.5" width="39" height="39" rx="14" fill="none" stroke="#ff5a00" stroke-width="3"/>'
      : `<circle cx="22" cy="${shape === 'customer' ? 21 : 22}" r="20" fill="none" stroke="#ff5a00" stroke-width="3"/>`
    : '';
  const top = shape === 'customer' ? 11 : 12;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size[0]! * PIN_SCALE}" height="${size[1]! * PIN_SCALE}" viewBox="0 0 ${size.join(' ')}">` +
    `${halo}${body}<path transform="translate(12 ${top}) scale(0.833)" d="${icons[icon]}" fill="none" ` +
    `stroke="${glyph}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
  );
}

export const pinUrl = (pin: MapPin) =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(pinSvg(pin))}`;
