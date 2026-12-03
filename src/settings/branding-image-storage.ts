import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import { diskStorage } from 'multer';
import type { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface.js';

/** Laravel validates `logo|image|max:2048` and `favicon|image|max:512` (KB). */
export const LOGO_MAX_BYTES = 2048 * 1024;
export const FAVICON_MAX_BYTES = 512 * 1024;

const ALLOWED_EXTENSIONS: Record<string, Set<string>> = {
  logo: new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']),
  // .ico on top of Laravel's `image` rule - it's the most common favicon format.
  favicon: new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.ico']),
};

/**
 * Root of Laravel's public storage disk (storage/app/public). Derived from
 * the same env var the product uploads already use, so there's nothing new
 * to configure; LARAVEL_STORAGE_ROOT overrides it if set.
 */
export function laravelStorageRoot(): string {
  if (process.env.LARAVEL_STORAGE_ROOT) return process.env.LARAVEL_STORAGE_ROOT;
  const products = process.env.LARAVEL_PUBLIC_STORAGE_PATH;
  if (products) return products.replace(/[/\\]products[/\\]?$/, '');
  return '../barakahly-commerce/storage/app/public';
}

/**
 * Logo + favicon uploads go to storage/app/public/branding - same folder
 * Laravel's `->store('branding', 'public')` used, so existing files and the
 * `${APP_URL}/storage/branding/<file>` URLs keep working on both backends.
 */
export function brandingMulterOptions(): MulterOptions {
  const destination = join(laravelStorageRoot(), 'branding');

  return {
    storage: diskStorage({
      destination: (_req, _file, callback) => {
        try {
          mkdirSync(destination, { recursive: true });
          callback(null, destination);
        } catch (error) {
          callback(error as Error, destination);
        }
      },
      filename: (_req, file, callback) => {
        callback(null, `${randomUUID()}${extname(file.originalname).toLowerCase()}`);
      },
    }),
    // Per-field limits (favicon is smaller) are enforced in the service.
    limits: { fileSize: LOGO_MAX_BYTES, files: 2 },
    fileFilter: (_req, file, callback) => {
      const allowed = ALLOWED_EXTENSIONS[file.fieldname];
      const ext = extname(file.originalname).toLowerCase();
      if (!allowed || !allowed.has(ext)) {
        callback(
          new BadRequestException(
            `The ${file.fieldname} must be an image (${[...(allowed ?? [])].join(', ')}).`,
          ),
          false,
        );
        return;
      }
      callback(null, true);
    },
  };
}
