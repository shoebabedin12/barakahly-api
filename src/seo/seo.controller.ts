import { Controller, Get } from '@nestjs/common';
import { SeoService } from './seo.service.js';

/**
 * GET /api/v1/seo/catalog - every active product, for the storefront's
 * sitemap.xml and Google Merchant / Meta catalog
 * feed (product-feed.xml). Public data only (what product pages already show).
 */
@Controller('api/v1/seo')
export class SeoController {
  constructor(private readonly seoService: SeoService) {}

  @Get('catalog')
  getCatalog() {
    return this.seoService.getCatalog();
  }
}
