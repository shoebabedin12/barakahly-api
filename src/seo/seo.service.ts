import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { assetUrl } from '../common/asset-url.js';

interface ProductRow {
  id: number;
  slug: string;
  sku: string;
  name: string;
  description: string | null;
  price: string;
  discount_price: string | null;
  stock: number;
  updated_at: Date | null;
  brand_name: string | null;
  category_name: string | null;
  image: string | null;
}

/**
 * Data source for the storefront's sitemap.xml and product-feed.xml.
 * Replaces Laravel's SitemapController + ProductFeedController (which
 * rendered XML straight from the DB) - the XML itself is now rendered by
 * the Next.js storefront, this only supplies the rows.
 */
@Injectable()
export class SeoService {
  constructor(private readonly dataSource: DataSource) {}

  async getCatalog() {
    // Image pick mirrors Laravel's `$product->primaryImage ?? $product->images->first()`.
    const products: ProductRow[] = await this.dataSource.query(
      `SELECT p.id, p.slug, p.sku, p.name, p.description, p.price, p.discount_price,
              p.stock, p.updated_at,
              b.name AS brand_name,
              c.name AS category_name,
              (SELECT pi.image FROM product_images pi
                 WHERE pi.product_id = p.id
                 ORDER BY pi.is_primary DESC, pi.sort_order ASC, pi.id ASC
                 LIMIT 1) AS image
         FROM products p
         LEFT JOIN brands b ON b.id = p.brand_id
         LEFT JOIN categories c ON c.id = p.category_id
        WHERE p.status = 1
        ORDER BY p.id ASC`,
    );

    // Blog posts are intentionally not included: the Next.js storefront has
    // no /blog pages, so sitemap entries for them would all 404.
    return {
      products: products.map((p) => ({
        id: Number(p.id),
        slug: p.slug,
        sku: p.sku,
        name: p.name,
        description: p.description,
        price: Number(p.price),
        discount_price: p.discount_price !== null ? Number(p.discount_price) : null,
        stock: Number(p.stock),
        brand: p.brand_name,
        category: p.category_name,
        image: assetUrl(p.image),
        updated_at: p.updated_at ? new Date(p.updated_at).toISOString() : null,
      })),
    };
  }
}
