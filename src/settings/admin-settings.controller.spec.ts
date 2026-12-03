import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AdminJwtGuard } from '../admin-auth/guards/admin-jwt.guard.js';
import { Setting } from './setting.entity.js';

/**
 * HTTP-level test of PUT/GET /api/v1/admin/settings with real multer
 * uploads into a temp "Laravel storage" folder. The settings repository
 * and raw queries are in-memory fakes, so no MySQL is needed.
 */

const storageRoot = mkdtempSync(join(tmpdir(), 'barakahly-settings-'));
process.env.LARAVEL_STORAGE_ROOT = storageRoot;
process.env.APP_URL = 'http://assets.test';

const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5f1d0a30000000049454e44ae426082',
  'hex',
);

const baseForm: Record<string, string> = {
  site_name: 'Barakahly',
  shipping_charge: '60',
  currency: 'BDT',
  gtm_id: 'GTM-ABC1234',
  facebook_pixel_id: '123456789012345',
  flash_deal_ends_at: '2026-12-31T23:59',
  mail_password: '',
  maintenance_mode: '1',
};

describe('AdminSettingsController', () => {
  let app: INestApplication;
  let row: Setting;
  const queries: { sql: string; params: unknown[] }[] = [];

  beforeAll(async () => {
    // Imported after LARAVEL_STORAGE_ROOT is set: multer's destination is fixed at decoration time.
    const { AdminSettingsController } = await import('./admin-settings.controller.js');
    const { AdminSettingsService } = await import('./admin-settings.service.js');

    mkdirSync(join(storageRoot, 'branding'), { recursive: true });
    writeFileSync(join(storageRoot, 'branding', 'old-logo.png'), PNG);

    row = Object.assign(new Setting(), {
      id: 1,
      siteName: 'Old name',
      siteLogo: 'branding/old-logo.png',
      siteFavicon: null,
      shippingCharge: '50.00',
      currency: 'BDT',
      mailPassword: 'existing-secret',
      maintenanceMode: false,
      flashDealEndsAt: null,
      updatedAt: null,
    });

    const repo = {
      findOne: async () => row,
      create: () => new Setting(),
      save: async (entity: Setting) => {
        row = entity;
        return entity;
      },
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [AdminSettingsController],
      providers: [
        AdminSettingsService,
        { provide: getRepositoryToken(Setting), useValue: repo },
        {
          provide: DataSource,
          useValue: {
            query: async (sql: string, params: unknown[] = []) => {
              queries.push({ sql, params });
              return [];
            },
          },
        },
      ],
    })
      .overrideGuard(AdminJwtGuard)
      .useValue({
        canActivate: (ctx: { switchToHttp: () => { getRequest: () => Record<string, unknown> } }) => {
          ctx.switchToHttp().getRequest().adminUser = { sub: 7, email: 'admin@test' };
          return true;
        },
      })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    rmSync(storageRoot, { recursive: true, force: true });
  });

  it('GET never returns the SMTP password', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/admin/settings').expect(200);
    expect(res.body.mail_password).toBeUndefined();
    expect(res.body.mail_password_set).toBe(true);
    expect(res.body.site_logo_url).toBe('http://assets.test/storage/branding/old-logo.png');
  });

  it('PUT saves fields, swaps the logo file, clears Laravel cache and logs activity', async () => {
    queries.length = 0;

    let req = request(app.getHttpServer()).put('/api/v1/admin/settings');
    for (const [key, value] of Object.entries(baseForm)) req = req.field(key, value);
    const res = await req.attach('logo', PNG, 'new-logo.png').expect(200);

    expect(res.body.message).toBe('Settings updated successfully.');
    expect(res.body.data.site_name).toBe('Barakahly');
    expect(res.body.data.maintenance_mode).toBe(true);
    expect(res.body.data.flash_deal_ends_at).toBe('2026-12-31 23:59:00');
    expect(res.body.data.gtm_id).toBe('GTM-ABC1234');

    // Blank password field kept the stored one.
    expect(row.mailPassword).toBe('existing-secret');

    // New logo written to branding/, old one removed.
    const files = readdirSync(join(storageRoot, 'branding'));
    expect(files).not.toContain('old-logo.png');
    expect(files).toHaveLength(1);
    expect(row.siteLogo).toBe(`branding/${files[0]}`);

    const cacheClear = queries.find((q) => q.sql.includes('DELETE FROM `cache`'));
    expect(cacheClear?.params).toEqual(['barakahly-cache-site_settings']);

    const log = queries.find((q) => q.sql.includes('INSERT INTO activity_logs'));
    expect(log?.params[0]).toBe(7);
    expect(log?.params[1]).toBe('App\\Models\\Setting');
    const changes = JSON.parse(log?.params[3] as string);
    expect(changes.site_name).toBe('Barakahly');
    expect(changes.shipping_charge).toBe('60.00');
    expect(changes).not.toHaveProperty('mail_password');
  });

  it('rejects an invalid form and deletes the file it just uploaded', async () => {
    const before = readdirSync(join(storageRoot, 'branding'));

    let req = request(app.getHttpServer()).put('/api/v1/admin/settings');
    for (const [key, value] of Object.entries({ ...baseForm, gtm_id: 'bad' })) req = req.field(key, value);
    const res = await req.attach('favicon', PNG, 'icon.png').expect(400);

    expect(res.body.message).toEqual(['The Google Tag Manager ID must look like GTM-XXXXXXX.']);
    expect(readdirSync(join(storageRoot, 'branding'))).toEqual(before);
  });

  it('rejects a non-image upload', async () => {
    let req = request(app.getHttpServer()).put('/api/v1/admin/settings');
    for (const [key, value] of Object.entries(baseForm)) req = req.field(key, value);
    const res = await req.attach('logo', Buffer.from('<?php echo 1;'), 'shell.php').expect(400);

    expect(String(res.body.message)).toContain('The logo must be an image');
    expect(existsSync(join(storageRoot, 'branding', 'shell.php'))).toBe(false);
  });

  it('rejects a favicon over 512 KB and cleans it up', async () => {
    const before = readdirSync(join(storageRoot, 'branding'));

    let req = request(app.getHttpServer()).put('/api/v1/admin/settings');
    for (const [key, value] of Object.entries(baseForm)) req = req.field(key, value);
    const big = Buffer.concat([PNG, Buffer.alloc(600 * 1024)]);
    const res = await req.attach('favicon', big, 'big.png').expect(400);

    expect(res.body.message).toBe('The favicon may not be greater than 512 kilobytes.');
    expect(readdirSync(join(storageRoot, 'branding'))).toEqual(before);
  });
});
