import { Body, Controller, Get, Put, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { CurrentAdmin } from '../admin-auth/decorators/current-admin.decorator.js';
import { AdminJwtGuard, type AdminJwtPayload } from '../admin-auth/guards/admin-jwt.guard.js';
import { AdminSettingsService } from './admin-settings.service.js';
import { brandingMulterOptions } from './branding-image-storage.js';

/**
 * Admin settings screen - port of Admin\SettingController (GET edit / PUT
 * update). Multipart because logo + favicon upload with the form, same as
 * the Blade form did.
 */
@Controller('api/v1/admin/settings')
@UseGuards(AdminJwtGuard)
export class AdminSettingsController {
  constructor(private readonly adminSettings: AdminSettingsService) {}

  @Get()
  get() {
    return this.adminSettings.get();
  }

  @Put()
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'logo', maxCount: 1 },
        { name: 'favicon', maxCount: 1 },
      ],
      brandingMulterOptions(),
    ),
  )
  async update(
    @CurrentAdmin() admin: AdminJwtPayload,
    @Body() body: Record<string, string>,
    @UploadedFiles() files: { logo?: Express.Multer.File[]; favicon?: Express.Multer.File[] } = {},
  ) {
    const data = await this.adminSettings.updateFromForm(admin.sub, body, {
      logo: files?.logo?.[0],
      favicon: files?.favicon?.[0],
    });
    return { message: 'Settings updated successfully.', data };
  }
}
