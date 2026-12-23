import type { IconName } from '../components/icon';

const FOOD = ['restaurant', 'home_kitchen', 'bakery'];
const GROCERIES = ['grocery', 'supermarket'];

/** The picture and tile colour of a branch's type (D-068), from the icon its type picked. */
export function storeTile(typeIcon: string): { icon: IconName; tile: string } {
  if (FOOD.includes(typeIcon)) return { icon: 'pot', tile: 'ws-tile--peach' };
  if (GROCERIES.includes(typeIcon)) return { icon: 'bag', tile: 'ws-tile--mint' };
  return { icon: 'store', tile: 'ws-tile--butter' };
}
