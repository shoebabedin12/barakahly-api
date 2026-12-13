/**
 * Bangladeshi mobile numbers arrive as 01XXXXXXXXX, +8801XXXXXXXXX,
 * 8801XXXXXXXXX or with spaces and dashes. Customers are stored in the
 * local form, and the couriers want it too, so everything is compared in
 * that form. Returns null when it isn't a BD mobile number at all.
 */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('880')) digits = digits.slice(2);
  else if (digits.startsWith('1') && digits.length === 10)
    digits = `0${digits}`;
  return /^01[3-9]\d{8}$/.test(digits) ? digits : null;
}

/** Every stored form one number may have been saved in, for an IN (...) lookup. */
export function phoneVariants(local: string): string[] {
  const rest = local.slice(1);
  return [local, `880${rest}`, `+880${rest}`, `+880 ${rest}`];
}
