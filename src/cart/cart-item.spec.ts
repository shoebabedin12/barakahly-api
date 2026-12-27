import { describe, expect, it } from 'vitest';
import {
  type CartItem,
  cartOriginalPrice,
  cartSubtotal,
  cartUnitPrice,
} from './cart-item.entity.js';

const line = (
  product: { price: string; discountPrice: string | null },
  variant: { price: string | null; discountPrice: string | null } | null,
  quantity = 1,
) => ({ product, variant, quantity }) as unknown as CartItem;

describe('cart prices', () => {
  it("charges a variant's sale price, as the product card and feed show it", () => {
    const item = line(
      { price: '950.00', discountPrice: '699.00' },
      { price: '950.00', discountPrice: '699.00' },
      2,
    );
    expect(cartUnitPrice(item)).toBe(699);
    expect(cartSubtotal(item)).toBe(1398);
    expect(cartOriginalPrice(item)).toBe(950);
  });

  it("charges a variant's own price when it has no sale price", () => {
    const item = line(
      { price: '950.00', discountPrice: '699.00' },
      { price: '1200.00', discountPrice: null },
    );
    expect(cartUnitPrice(item)).toBe(1200);
    expect(cartOriginalPrice(item)).toBeNull();
  });

  it('falls back to the product when the variant has no prices', () => {
    const item = line(
      { price: '950.00', discountPrice: '699.00' },
      { price: null, discountPrice: null },
    );
    expect(cartUnitPrice(item)).toBe(699);
    expect(cartOriginalPrice(item)).toBe(950);
  });

  it('prices products without variants as before', () => {
    expect(cartUnitPrice(line({ price: '100', discountPrice: '80' }, null))).toBe(80);
    const full = line({ price: '100', discountPrice: null }, null);
    expect(cartUnitPrice(full)).toBe(100);
    expect(cartOriginalPrice(full)).toBeNull();
  });
});
