/**
 * What the courier should do at the door (T-ORDER-017). Codes, not text, so that the courier
 * reads them in their own language. They never replace the handover rules (cash, PIN).
 */
export const DELIVERY_INSTRUCTIONS = ['CALL_ON_ARRIVAL', 'DO_NOT_RING'] as const;
export type DeliveryInstruction = (typeof DELIVERY_INSTRUCTIONS)[number];
