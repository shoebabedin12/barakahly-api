import { BadRequestException } from '@nestjs/common';

/**
 * Admin settings form (multipart/form-data, so every field arrives as a
 * string). Mirrors the rules in Laravel's Admin\SettingController@update,
 * including Laravel's ConvertEmptyStringsToNull behaviour (blank -> null).
 *
 * One addition over Laravel: the three tracking IDs are format-checked.
 * The storefront refuses to load an ID that doesn't match these patterns
 * (it's interpolated into inline JS), so a typo would otherwise silently
 * turn tracking off.
 */

export interface SettingsFormInput {
  siteName: string;
  contactEmail: string | null;
  contactPhone: string | null;
  address: string | null;
  shippingCharge: string;
  currency: string;
  facebook: string | null;
  facebookPixelId: string | null;
  clarityProjectId: string | null;
  gtmId: string | null;
  /** Naive local datetime exactly as typed ("YYYY-MM-DD HH:mm:ss"), like the Blade form stored it. */
  flashDealEndsAt: string | null;
  instagram: string | null;
  youtube: string | null;
  whatsapp: string | null;
  metaTitle: string | null;
  metaDescription: string | null;
  mailHost: string | null;
  mailPort: string | null;
  mailEncryption: string | null;
  mailUsername: string | null;
  /** undefined = keep the current password (Laravel only updates it when filled). */
  mailPassword: string | undefined;
  mailFromAddress: string | null;
  mailFromName: string | null;
  maintenanceMode: boolean;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function str(body: Record<string, string>, key: string): string | null {
  const value = body[key];
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function isUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function parseSettingsForm(body: Record<string, string>): SettingsFormInput {
  const errors: string[] = [];

  const maxLen = (label: string, value: string | null, max: number) => {
    if (value !== null && value.length > max) errors.push(`The ${label} may not be greater than ${max} characters.`);
  };

  const siteName = str(body, 'site_name');
  if (!siteName) errors.push('The site name field is required.');
  maxLen('site name', siteName, 255);

  const contactEmail = str(body, 'contact_email');
  if (contactEmail && !EMAIL.test(contactEmail)) errors.push('The contact email must be a valid email address.');

  const contactPhone = str(body, 'contact_phone');
  maxLen('contact phone', contactPhone, 20);

  const shippingCharge = str(body, 'shipping_charge');
  if (shippingCharge === null) {
    errors.push('The shipping charge field is required.');
  } else if (!/^-?\d+(\.\d+)?$/.test(shippingCharge)) {
    errors.push('The shipping charge must be a number.');
  }

  const currency = str(body, 'currency');
  if (!currency) errors.push('The currency field is required.');
  maxLen('currency', currency, 10);

  const facebook = str(body, 'facebook');
  const instagram = str(body, 'instagram');
  const youtube = str(body, 'youtube');
  for (const [label, value] of [
    ['facebook', facebook],
    ['instagram', instagram],
    ['youtube', youtube],
  ] as const) {
    if (value && !isUrl(value)) errors.push(`The ${label} link must be a valid URL (starting with https://).`);
  }

  const facebookPixelId = str(body, 'facebook_pixel_id');
  if (facebookPixelId && !/^\d{5,20}$/.test(facebookPixelId)) {
    errors.push('The Facebook Pixel ID must be digits only (e.g. 123456789012345).');
  }

  const clarityProjectId = str(body, 'clarity_project_id');
  if (clarityProjectId && !/^[a-z0-9]{5,20}$/i.test(clarityProjectId)) {
    errors.push('The Clarity project ID must be letters and numbers only (e.g. xpd9a958dc).');
  }

  const gtmId = str(body, 'gtm_id');
  if (gtmId && !/^GTM-[A-Z0-9]{4,12}$/i.test(gtmId)) {
    errors.push('The Google Tag Manager ID must look like GTM-XXXXXXX.');
  }

  let flashDealEndsAt: string | null = null;
  const flashRaw = str(body, 'flash_deal_ends_at');
  if (flashRaw) {
    // <input type="datetime-local"> sends "YYYY-MM-DDTHH:mm" (seconds optional).
    const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2})?$/.exec(flashRaw);
    if (!match || Number.isNaN(new Date(`${match[1]}T${match[2]}`).getTime())) {
      errors.push('The flash deal end time is not a valid date.');
    } else {
      flashDealEndsAt = `${match[1]} ${match[2]}${match[3] ?? ':00'}`;
    }
  }

  const whatsapp = str(body, 'whatsapp');
  maxLen('whatsapp', whatsapp, 20);

  const metaTitle = str(body, 'meta_title');
  maxLen('meta title', metaTitle, 255);

  const metaDescription = str(body, 'meta_description');
  maxLen('meta description', metaDescription, 500);

  const mailHost = str(body, 'mail_host');
  maxLen('mail host', mailHost, 255);

  const mailPort = str(body, 'mail_port');
  maxLen('mail port', mailPort, 10);

  const mailEncryption = str(body, 'mail_encryption');
  if (mailEncryption !== null && mailEncryption !== 'tls' && mailEncryption !== 'ssl') {
    errors.push('The mail encryption must be TLS, SSL or none.');
  }

  const mailUsername = str(body, 'mail_username');
  maxLen('mail username', mailUsername, 255);

  // Not trimmed - a password may legitimately start/end with spaces.
  const rawPassword = typeof body.mail_password === 'string' ? body.mail_password : '';
  const mailPassword = rawPassword === '' ? undefined : rawPassword;
  if (mailPassword !== undefined && mailPassword.length > 255) {
    errors.push('The mail password may not be greater than 255 characters.');
  }

  const mailFromAddress = str(body, 'mail_from_address');
  if (mailFromAddress && !EMAIL.test(mailFromAddress)) errors.push('The mail from address must be a valid email address.');

  const mailFromName = str(body, 'mail_from_name');
  maxLen('mail from name', mailFromName, 255);

  // $request->boolean('maintenance_mode')
  const maintenanceMode = ['1', 'true', 'on', 'yes'].includes((body.maintenance_mode ?? '').toLowerCase());

  if (errors.length) {
    throw new BadRequestException(errors);
  }

  return {
    siteName: siteName!,
    contactEmail,
    contactPhone,
    address: str(body, 'address'),
    shippingCharge: shippingCharge!,
    currency: currency!,
    facebook,
    facebookPixelId,
    clarityProjectId,
    gtmId,
    flashDealEndsAt,
    instagram,
    youtube,
    whatsapp,
    metaTitle,
    metaDescription,
    mailHost,
    mailPort,
    mailEncryption,
    mailUsername,
    mailPassword,
    mailFromAddress,
    mailFromName,
    maintenanceMode,
  };
}
