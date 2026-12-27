export type GuestCustomerAction = 'create' | 'claim' | 'refresh' | 'keep';

/**
 * What a guest order may do to the customer record its phone belongs to.
 * Knowing a phone number is not proof of owning it, so a guest is only ever
 * signed in to a record made by this very order ('create' with a password), or
 * to a passwordless one whose saved email they have just verified ('claim').
 *
 * - create:  no record yet, make one
 * - claim:   set the password they chose and sign them in
 * - refresh: passwordless guest record - record the order, update name/address
 * - keep:    someone's account, or one the shop disabled - record the order,
 *            change nothing
 */
export function guestCustomerAction(
  existing: {
    password: string | null;
    email: string | null;
    status: boolean;
  } | null,
  verifiedEmail: string | null,
): GuestCustomerAction {
  if (!existing) return 'create';
  if (existing.password || !existing.status) return 'keep';
  if (
    verifiedEmail &&
    existing.email?.toLowerCase() === verifiedEmail.toLowerCase()
  )
    return 'claim';
  return 'refresh';
}
