import { DomainError } from '../../../common/errors/domain-error.js';

/** Who wrote a message of a delivery. */
export type MessageAuthor = 'CUSTOMER' | 'COURIER';

/** The longest message, in characters (also a CHECK on the table). */
export const MESSAGE_MAX = 500;

/** Policy `delivery.contact`: what the customer may use to reach the courier (D-172). */
export interface ContactRules {
  showName: boolean;
  call: boolean;
  chat: boolean;
}

/** The part of the courier's name a customer sees: the first word, never the family name. */
export function firstNameOf(displayName: string): string | null {
  return displayName.trim().split(/\s+/u)[0] || null;
}

// Control characters, except the line break and the tab. The joiners Arabic needs stay.
// eslint-disable-next-line no-control-regex -- removing them is the point
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/gu;

/** The text to store: line breaks unified, control characters removed, trimmed. */
export function messageText(raw: string): string {
  const text = raw.replace(/\r\n?/gu, '\n').replace(CONTROL, '').trim();
  const length = [...text].length;
  if (length < 1 || length > MESSAGE_MAX) {
    throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Write a message.', [
      { field: 'body', issue: `1 to ${MESSAGE_MAX} characters` },
    ]);
  }
  return text;
}
