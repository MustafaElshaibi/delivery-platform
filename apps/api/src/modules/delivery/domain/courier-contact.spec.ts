import { firstNameOf, MESSAGE_MAX, messageText } from './courier-contact.js';

describe('courier contact rules (D-172)', () => {
  it('shows the first name only', () => {
    expect(firstNameOf('  Salem  Ahmed Ali')).toBe('Salem');
    expect(firstNameOf('سالم أحمد')).toBe('سالم');
    expect(firstNameOf('Salem')).toBe('Salem');
    expect(firstNameOf('   ')).toBeNull();
  });

  it('keeps line breaks and drops control characters', () => {
    expect(messageText('  one\r\ntwo\u0000\u0007 ')).toBe('one\ntwo');
  });

  it('refuses an empty or too long message, counting characters and not code units', () => {
    expect(() => messageText(' \u0000 ')).toThrow('Write a message.');
    expect(messageText('🛵'.repeat(MESSAGE_MAX))).toHaveLength(MESSAGE_MAX * 2);
    expect(() => messageText('a'.repeat(MESSAGE_MAX + 1))).toThrow('Write a message.');
  });
});
