import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ProductPresenterService } from '../catalog/product-presenter.service.js';
import { Product } from '../products/product.entity.js';

const escapeXml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

/** strip_tags + decode the few entities rich-text descriptions contain. */
const plainText = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

/** Carbon::toAtomString() for a UTC timestamp. */
const atom = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, '+00:00');

@Injectable()
export class FeedsService {
  constructor(
    @InjectRepository(Product)
    private readonly products: Repository<Product>,
    private readonly presenter: ProductPresenterService,
  ) {}

  private get baseUrl() {
    return (process.env.STOREFRONT_URL ?? 'https://barakahly.com').replace(
      /\/+$/,
      '',
    );
  }

  async sitemap() {
    const base = this.baseUrl;
    const products = await this.products.find({
      where: { status: true },
      order: { id: 'ASC' },
    });
    const urls = [
      { loc: `${base}/`, priority: '1.0' },
      { loc: `${base}/products`, priority: '0.9' },
      { loc: `${base}/privacy-policy`, priority: '0.3' },
      { loc: `${base}/terms-and-conditions`, priority: '0.3' },
      { loc: `${base}/refund-policy`, priority: '0.3' },
      ...products.map((p) => ({
        loc: `${base}/products/${p.slug}`,
        lastmod: p.updatedAt ?? p.createdAt,
        priority: '0.7',
      })),
    ];

    const body = urls
      .map(
        (url) => `    <url>
        <loc>${escapeXml(url.loc)}</loc>
${'lastmod' in url && url.lastmod ? `        <lastmod>${atom(url.lastmod)}</lastmod>\n` : ''}        <priority>${url.priority}</priority>
    </url>`,
      )
      .join('\n');

    return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${body}
</urlset>
`;
  }

  /**
   * Facebook / Google catalog feed (RSS 2.0 with g: fields).
   *
   * - g:id is the product id, the same id the storefront's Pixel and GA4
   *   events send as content_ids / item_id, so events match catalog items.
   * - A product with active color/size variants becomes one item per
   *   variant ("<productId>-v<variantId>"), grouped by g:item_group_id =
   *   product id. The Pixel sends content_type "product_group" for those.
   * - Prices follow checkout: variant discount, variant price, product
   *   discount, product price. g:sale_price only when below g:price.
   * - These products have no GTIN/MPN, so g:identifier_exists is "no", and
   *   g:brand is only sent when a real brand is set in the admin.
   */
  async productFeed() {
    const base = this.baseUrl;
    const products = await this.products.find({
      where: { status: true },
      relations: { brand: true, category: true },
      order: { id: 'ASC' },
    });
    const ids = products.map((p) => p.id);
    const [images, variants] = await Promise.all([
      this.presenter.imagesFor(ids),
      this.presenter.variantsFor(ids, { color: true, size: true }),
    ]);
    const money = (value: number) => `${value.toFixed(2)} BDT`;
    const num = (value: string | null | undefined) =>
      value === null || value === undefined ? null : Number(value);

    const items = products.flatMap((product) => {
      const image = ProductPresenterService.primaryImage(
        images.get(product.id) ?? [],
      );
      if (!image) return [];

      const description =
        plainText(product.description || product.name).slice(0, 5000) ||
        product.name;
      const link = `${base}/products/${product.slug}`;
      const productPrice = Number(product.price);
      const productDiscount = num(product.discountPrice);
      const active = (variants.get(product.id) ?? []).filter((v) => v.status);

      const rows =
        active.length > 0
          ? active.map((v) => {
              const regular = num(v.price) ?? productPrice;
              return {
                id: `${product.id}-v${v.id}`,
                groupId: String(product.id),
                title: [product.name, v.color?.name, v.size?.name]
                  .filter(Boolean)
                  .join(' - '),
                regular,
                charged:
                  num(v.discountPrice) ??
                  num(v.price) ??
                  productDiscount ??
                  productPrice,
                stock: v.stock,
                image: v.image ?? image.image,
                color: v.color?.name ?? null,
                size: v.size?.name ?? null,
              };
            })
          : [
              {
                id: String(product.id),
                groupId: null,
                title: product.name,
                regular: productPrice,
                charged: productDiscount ?? productPrice,
                stock: product.stock,
                image: image.image,
                color: null,
                size: null,
              },
            ];

      return rows.map((row) =>
        [
          '    <item>',
          `        <g:id>${escapeXml(row.id)}</g:id>`,
          row.groupId
            ? `        <g:item_group_id>${escapeXml(row.groupId)}</g:item_group_id>`
            : null,
          `        <title>${escapeXml(row.title.slice(0, 150))}</title>`,
          `        <description>${escapeXml(description)}</description>`,
          `        <link>${escapeXml(link)}</link>`,
          `        <g:image_link>${escapeXml(`${base}/storage/${row.image}`)}</g:image_link>`,
          `        <g:availability>${row.stock > 0 ? 'in stock' : 'out of stock'}</g:availability>`,
          '        <g:condition>new</g:condition>',
          `        <g:price>${money(row.regular)}</g:price>`,
          row.charged < row.regular
            ? `        <g:sale_price>${money(row.charged)}</g:sale_price>`
            : null,
          row.color
            ? `        <g:color>${escapeXml(row.color)}</g:color>`
            : null,
          row.size ? `        <g:size>${escapeXml(row.size)}</g:size>` : null,
          product.brand?.name
            ? `        <g:brand>${escapeXml(product.brand.name)}</g:brand>`
            : null,
          '        <g:identifier_exists>no</g:identifier_exists>',
          product.category
            ? `        <g:product_type>${escapeXml(product.category.name)}</g:product_type>`
            : null,
          '    </item>',
        ]
          .filter(Boolean)
          .join('\n'),
      );
    });

    return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
<channel>
    <title>Barakahly Product Feed</title>
    <link>${base}</link>
    <description>Barakahly product catalog for Google Merchant Center and Facebook/Instagram Shop</description>
${items.join('\n')}
</channel>
</rss>
`;
  }
}
