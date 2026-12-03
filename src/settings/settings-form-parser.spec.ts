import { BadRequestException } from '@nestjs/common';
import { parseSettingsForm } from './settings-form-parser.js';

const valid = {
  site_name: '  Barakahly ',
  contact_email: 'hello@barakahly.com',
  contact_phone: '01700000000',
  address: '',
  shipping_charge: '60',
  currency: 'BDT',
  facebook: 'https://facebook.com/barakahly',
  facebook_pixel_id: '123456789012345',
  clarity_project_id: 'xpd9a958dc',
  gtm_id: 'GTM-ABC1234',
  flash_deal_ends_at: '2026-12-31T23:59',
  instagram: '',
  youtube: '',
  whatsapp: '8801700000000',
  meta_title: 'Shop',
  meta_description: 'Quality products',
  mail_host: '',
  mail_port: '',
  mail_encryption: '',
  mail_username: '',
  mail_password: '',
  mail_from_address: '',
  mail_from_name: '',
  maintenance_mode: '0',
};

function errorsFor(body: Record<string, string>): string[] {
  try {
    parseSettingsForm(body);
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return ((error as BadRequestException).getResponse() as { message: string[] }).message;
  }
  return [];
}

describe('parseSettingsForm', () => {
  it('parses a valid form, trimming and turning blanks into null', () => {
    const input = parseSettingsForm(valid);
    expect(input.siteName).toBe('Barakahly');
    expect(input.address).toBeNull();
    expect(input.instagram).toBeNull();
    expect(input.mailEncryption).toBeNull();
    expect(input.maintenanceMode).toBe(false);
    expect(input.flashDealEndsAt).toBe('2026-12-31 23:59:00');
  });

  it('keeps the current mail password when the field is blank', () => {
    expect(parseSettingsForm(valid).mailPassword).toBeUndefined();
    expect(parseSettingsForm({ ...valid, mail_password: ' secret ' }).mailPassword).toBe(' secret ');
  });

  it('reads maintenance_mode like $request->boolean()', () => {
    expect(parseSettingsForm({ ...valid, maintenance_mode: '1' }).maintenanceMode).toBe(true);
    expect(parseSettingsForm({ ...valid, maintenance_mode: 'on' }).maintenanceMode).toBe(true);
    const { maintenance_mode: _omit, ...withoutFlag } = valid;
    expect(parseSettingsForm(withoutFlag).maintenanceMode).toBe(false);
  });

  it('requires site name, shipping charge and currency', () => {
    const errors = errorsFor({ ...valid, site_name: ' ', shipping_charge: '', currency: '' });
    expect(errors).toEqual(
      expect.arrayContaining([
        'The site name field is required.',
        'The shipping charge field is required.',
        'The currency field is required.',
      ]),
    );
  });

  it('rejects malformed values', () => {
    const errors = errorsFor({
      ...valid,
      contact_email: 'nope',
      shipping_charge: '12abc',
      facebook: 'facebook.com/x',
      facebook_pixel_id: 'abc',
      clarity_project_id: 'x y',
      gtm_id: 'G-12345',
      flash_deal_ends_at: 'tomorrow',
      mail_encryption: 'starttls',
      whatsapp: '1'.repeat(21),
    });
    expect(errors).toHaveLength(9);
  });

  it('rejects script injection through the tracking IDs', () => {
    const errors = errorsFor({ ...valid, gtm_id: "GTM-1');alert(1);//" });
    expect(errors).toEqual(['The Google Tag Manager ID must look like GTM-XXXXXXX.']);
  });
});
