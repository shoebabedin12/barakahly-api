import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { DataSource, Repository } from 'typeorm';
import { assetUrl } from '../common/asset-url.js';
import { FAVICON_MAX_BYTES, laravelStorageRoot } from './branding-image-storage.js';
import { Setting } from './setting.entity.js';
import { parseSettingsForm, type SettingsFormInput } from './settings-form-parser.js';

export interface BrandingUploads {
  logo?: Express.Multer.File;
  favicon?: Express.Multer.File;
}

/** entity property -> DB column, for the activity-log change set (Laravel logs column names). */
const COLUMN_NAMES: Record<string, string> = {
  siteName: 'site_name',
  siteLogo: 'site_logo',
  siteFavicon: 'site_favicon',
  contactEmail: 'contact_email',
  contactPhone: 'contact_phone',
  address: 'address',
  shippingCharge: 'shipping_charge',
  currency: 'currency',
  facebook: 'facebook',
  facebookPixelId: 'facebook_pixel_id',
  clarityProjectId: 'clarity_project_id',
  gtmId: 'gtm_id',
  flashDealEndsAt: 'flash_deal_ends_at',
  instagram: 'instagram',
  youtube: 'youtube',
  whatsapp: 'whatsapp',
  metaTitle: 'meta_title',
  metaDescription: 'meta_description',
  mailHost: 'mail_host',
  mailPort: 'mail_port',
  mailEncryption: 'mail_encryption',
  mailUsername: 'mail_username',
  mailFromAddress: 'mail_from_address',
  mailFromName: 'mail_from_name',
  maintenanceMode: 'maintenance_mode',
};

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * The datetime column holds a naive wall-clock value (Laravel wrote the
 * admin's datetime-local input verbatim). mysql2 reads/writes Dates in the
 * process's local zone, so local getters/constructors round-trip that
 * naive value unchanged.
 */
function toNaive(date: Date | null): string | null {
  if (!date) return null;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function fromNaive(value: string | null): Date | null {
  if (!value) return null;
  const [d, t] = value.split(' ');
  const [y, m, day] = d.split('-').map(Number);
  const [h, mi, s] = t.split(':').map(Number);
  return new Date(y, m - 1, day, h, mi, s || 0);
}

/**
 * Admin side of the settings row - port of Admin\SettingController
 * (edit + update). The public, whitelisted view stays in SettingsService.
 */
@Injectable()
export class AdminSettingsService {
  private readonly logger = new Logger(AdminSettingsService.name);

  constructor(
    @InjectRepository(Setting)
    private readonly settings: Repository<Setting>,
    private readonly dataSource: DataSource,
  ) {}

  private async current(): Promise<Setting | null> {
    return this.settings.findOne({ where: {}, order: { id: 'ASC' as const } });
  }

  /** Everything the form needs. Never the SMTP password itself - only whether one is set. */
  async get() {
    const setting = await this.current();
    return this.serialize(setting);
  }

  private serialize(setting: Setting | null) {
    return {
      site_name: setting?.siteName ?? '',
      site_logo: setting?.siteLogo ?? null,
      site_logo_url: assetUrl(setting?.siteLogo ?? null),
      site_favicon: setting?.siteFavicon ?? null,
      site_favicon_url: assetUrl(setting?.siteFavicon ?? null),
      contact_email: setting?.contactEmail ?? null,
      contact_phone: setting?.contactPhone ?? null,
      address: setting?.address ?? null,
      shipping_charge: setting ? Number(setting.shippingCharge) : 0,
      currency: setting?.currency ?? 'BDT',
      facebook: setting?.facebook ?? null,
      facebook_pixel_id: setting?.facebookPixelId ?? null,
      clarity_project_id: setting?.clarityProjectId ?? null,
      gtm_id: setting?.gtmId ?? null,
      flash_deal_ends_at: toNaive(setting?.flashDealEndsAt ?? null),
      instagram: setting?.instagram ?? null,
      youtube: setting?.youtube ?? null,
      whatsapp: setting?.whatsapp ?? null,
      meta_title: setting?.metaTitle ?? null,
      meta_description: setting?.metaDescription ?? null,
      mail_host: setting?.mailHost ?? null,
      mail_port: setting?.mailPort ?? null,
      mail_encryption: setting?.mailEncryption ?? null,
      mail_username: setting?.mailUsername ?? null,
      mail_password_set: Boolean(setting?.mailPassword),
      mail_from_address: setting?.mailFromAddress ?? null,
      mail_from_name: setting?.mailFromName ?? null,
      maintenance_mode: Boolean(setting?.maintenanceMode),
      updated_at: setting?.updatedAt?.toISOString() ?? null,
    };
  }

  /** Validates the raw multipart body first; on any rejection the just-uploaded files are removed. */
  async updateFromForm(adminId: number, body: Record<string, string>, uploads: BrandingUploads) {
    let input: SettingsFormInput;
    try {
      input = parseSettingsForm(body ?? {});
    } catch (error) {
      await this.discardUploads(uploads);
      throw error;
    }
    return this.update(adminId, input, uploads);
  }

  private async update(adminId: number, input: SettingsFormInput, uploads: BrandingUploads) {
    if (uploads.favicon && uploads.favicon.size > FAVICON_MAX_BYTES) {
      await this.discardUploads(uploads);
      throw new BadRequestException('The favicon may not be greater than 512 kilobytes.');
    }

    const existing = await this.current();
    const setting = existing ?? this.settings.create();
    const before: Record<string, unknown> = existing ? this.snapshot(existing) : {};

    setting.siteName = input.siteName;
    setting.contactEmail = input.contactEmail;
    setting.contactPhone = input.contactPhone;
    setting.address = input.address;
    setting.shippingCharge = input.shippingCharge;
    setting.currency = input.currency;
    setting.facebook = input.facebook;
    setting.facebookPixelId = input.facebookPixelId;
    setting.clarityProjectId = input.clarityProjectId;
    setting.gtmId = input.gtmId;
    setting.flashDealEndsAt = fromNaive(input.flashDealEndsAt);
    setting.instagram = input.instagram;
    setting.youtube = input.youtube;
    setting.whatsapp = input.whatsapp;
    setting.metaTitle = input.metaTitle;
    setting.metaDescription = input.metaDescription;
    setting.mailHost = input.mailHost;
    setting.mailPort = input.mailPort;
    setting.mailEncryption = input.mailEncryption;
    setting.mailUsername = input.mailUsername;
    setting.mailFromAddress = input.mailFromAddress;
    setting.mailFromName = input.mailFromName;
    setting.maintenanceMode = input.maintenanceMode;

    // Laravel only touches the password when the field was filled in.
    if (input.mailPassword !== undefined) {
      setting.mailPassword = input.mailPassword;
    }

    const oldFiles: string[] = [];
    if (uploads.logo) {
      if (setting.siteLogo) oldFiles.push(setting.siteLogo);
      setting.siteLogo = `branding/${uploads.logo.filename}`;
    }
    if (uploads.favicon) {
      if (setting.siteFavicon) oldFiles.push(setting.siteFavicon);
      setting.siteFavicon = `branding/${uploads.favicon.filename}`;
    }

    const after = this.snapshot(setting);
    const changes: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(after)) {
      if (!existing || before[key] !== value) changes[COLUMN_NAMES[key] ?? key] = value;
    }
    // Laravel unsets mail_password from the logged changes; we never put it in the snapshot.
    const passwordChanged = input.mailPassword !== undefined && input.mailPassword !== existing?.mailPassword;
    const anythingChanged = Object.keys(changes).length > 0 || passwordChanged;

    if (anythingChanged || !existing) {
      setting.updatedAt = new Date();
    }

    let saved: Setting;
    try {
      saved = await this.settings.save(setting);
    } catch (error) {
      await this.discardUploads(uploads);
      throw error;
    }

    // Only now that the new paths are committed is it safe to drop the old files.
    await Promise.all(oldFiles.map((file) => this.deleteStorageFile(file)));

    await this.forgetLaravelCache();
    await this.recordActivity(adminId, saved.id, Object.keys(changes).length ? changes : null);

    return this.serialize(saved);
  }

  /** Comparable scalar view of the fields that the activity log tracks. */
  private snapshot(setting: Setting): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(COLUMN_NAMES)) {
      const value = (setting as unknown as Record<string, unknown>)[key];
      if (key === 'flashDealEndsAt') {
        out[key] = toNaive((value as Date | null) ?? null);
      } else if (key === 'shippingCharge') {
        out[key] = value === undefined || value === null ? null : Number(value).toFixed(2);
      } else if (key === 'maintenanceMode') {
        out[key] = Boolean(value);
      } else {
        out[key] = value ?? null;
      }
    }
    return out;
  }

  /**
   * Laravel caches Setting::current() for an hour in its database cache
   * store (`cache` table, key "<prefix>site_settings") and only clears it
   * from its own model events. While Laravel still serves the storefront
   * API, a save here must clear that row too, or Laravel keeps serving the
   * old settings for up to an hour.
   */
  private async forgetLaravelCache() {
    const prefix = process.env.LARAVEL_CACHE_PREFIX ?? 'barakahly-cache-';
    try {
      await this.dataSource.query('DELETE FROM `cache` WHERE `key` = ?', [`${prefix}site_settings`]);
    } catch (error) {
      this.logger.warn(`Could not clear Laravel settings cache: ${(error as Error).message}`);
    }
  }

  /** ActivityLog::record('updated', $setting, 'Updated site settings', $changes ?: null) */
  private async recordActivity(adminId: number, settingId: number, changes: Record<string, unknown> | null) {
    try {
      await this.dataSource.query(
        `INSERT INTO activity_logs
           (user_id, action, subject_type, subject_id, subject_label, description, changes, created_at, updated_at)
         VALUES (?, 'updated', ?, ?, NULL, 'Updated site settings', ?, NOW(), NOW())`,
        // Laravel's morph-style class name, so its activity log screen links it the same way.
        [adminId, 'App\\Models\\Setting', settingId, changes ? JSON.stringify(changes) : null],
      );
    } catch (error) {
      // An audit-log failure must not undo a successful save.
      this.logger.warn(`Could not record settings activity log: ${(error as Error).message}`);
    }
  }

  private async discardUploads(uploads: BrandingUploads) {
    await Promise.all(
      [uploads.logo, uploads.favicon]
        .filter((file): file is Express.Multer.File => Boolean(file))
        .map((file) => unlink(file.path).catch(() => undefined)),
    );
  }

  private async deleteStorageFile(relativePath: string) {
    // Only ever delete inside the branding folder.
    if (!/^branding\/[^/\\]+$/.test(relativePath)) return;
    try {
      await unlink(join(laravelStorageRoot(), relativePath));
    } catch {
      // already gone - nothing to clean up
    }
  }
}
