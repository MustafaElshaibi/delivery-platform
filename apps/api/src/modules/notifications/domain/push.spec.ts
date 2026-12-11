import { TEMPLATE_KEYS } from './template-registry.js';
import {
  builtInPushText,
  classifyFcmErrorCode,
  normalizeLocale,
  pushData,
  tokenHint,
} from './push.js';
import { KEY_OF_NOTIFICATION_TYPE } from './template-registry.js';

describe('push rules', () => {
  it.each([
    ['messaging/registration-token-not-registered', 'INVALID_TOKEN'],
    ['messaging/invalid-registration-token', 'INVALID_TOKEN'],
    ['messaging/invalid-argument', 'REJECTED'],
    ['messaging/payload-size-limit-exceeded', 'REJECTED'],
    ['messaging/server-unavailable', 'TRANSIENT'],
    ['messaging/internal-error', 'TRANSIENT'],
    ['messaging/message-rate-exceeded', 'TRANSIENT'],
    ['messaging/something-new', 'TRANSIENT'],
  ])('%s is %s', (code, status) => {
    expect(classifyFcmErrorCode(code).status).toBe(status);
  });

  it('has built-in text in both languages for every notification type, with no variables', () => {
    for (const type of KEY_OF_NOTIFICATION_TYPE.keys()) {
      for (const locale of ['ar', 'en'] as const) {
        const { title, body } = builtInPushText(type, locale);
        expect(title.length).toBeGreaterThan(0);
        expect(title.length).toBeLessThanOrEqual(65);
        expect(body.length).toBeLessThanOrEqual(178);
        expect(`${title}${body}`).not.toMatch(/\{\{|\d/);
      }
    }
    expect(builtInPushText('UNKNOWN_FUTURE_TYPE', 'en').title).toBe('New notification');
  });

  it('every in-app notification type has a PUSH-capable template key', () => {
    for (const key of KEY_OF_NOTIFICATION_TYPE.values()) {
      expect(TEMPLATE_KEYS.find((k) => k.key === key)?.channels).toContain('PUSH');
    }
  });

  it('the data map carries the type and ids only', () => {
    expect(
      pushData('n1', 'ORDER_ACCEPTED', {
        orderId: 'o1',
        deliveryId: 'd1',
        reasonCode: 'OUT_OF_STOCK',
        address: '12 Some Street',
        phone: '+249123',
        total: 1500,
      }),
    ).toEqual({ notificationId: 'n1', type: 'ORDER_ACCEPTED', orderId: 'o1', deliveryId: 'd1' });
  });

  it('hints show only the end of a token; locales fall back to Arabic', () => {
    expect(tokenHint('abcdefghijklmnopqrstuvwxyz')).toBe('…uvwxyz');
    expect(normalizeLocale('en-GB')).toBe('en');
    expect(normalizeLocale(undefined)).toBe('ar');
    expect(normalizeLocale('fr')).toBe('ar');
  });
});
