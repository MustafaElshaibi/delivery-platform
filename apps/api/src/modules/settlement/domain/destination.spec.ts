import { sameBankAccount } from './destination.js';

describe('sameBankAccount', () => {
  const iban = 'GB82WEST12345698765432';

  it('matches by IBAN or by account number', () => {
    expect(sameBankAccount({ name: 'A', iban }, { name: 'B', iban })).toBe(true);
    expect(
      sameBankAccount(
        { name: 'A', accountNumber: '12345678', iban },
        { name: 'A', accountNumber: '12345678' },
      ),
    ).toBe(true);
  });

  it('does not match different numbers, or details without any', () => {
    expect(
      sameBankAccount({ name: 'A', accountNumber: '1111' }, { name: 'A', accountNumber: '2222' }),
    ).toBe(false);
    expect(sameBankAccount({ name: 'A' }, { name: 'A' })).toBe(false);
  });
});
