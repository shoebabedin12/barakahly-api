import { describe, expect, it } from 'vitest';
import { guestCustomerAction } from './guest-customer.js';

describe('guestCustomerAction', () => {
  it('creates a record for a new phone', () => {
    expect(guestCustomerAction(null, null)).toBe('create');
    expect(guestCustomerAction(null, 'a@b.com')).toBe('create');
  });

  it('never touches an account that has a password', () => {
    const account = { password: 'hash', email: 'a@b.com' };
    expect(guestCustomerAction(account, null)).toBe('keep');
    expect(guestCustomerAction(account, 'a@b.com')).toBe('keep');
  });

  it('only lets the verified owner of the saved email claim a guest record', () => {
    const guest = { password: null, email: 'Owner@b.com' };
    expect(guestCustomerAction(guest, 'owner@b.com')).toBe('claim');
    expect(guestCustomerAction(guest, 'attacker@b.com')).toBe('refresh');
    expect(guestCustomerAction(guest, null)).toBe('refresh');
    expect(
      guestCustomerAction({ password: null, email: null }, 'attacker@b.com'),
    ).toBe('refresh');
  });
});
