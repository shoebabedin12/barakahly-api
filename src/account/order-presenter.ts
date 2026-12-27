import { assetUrl } from '../common/asset-url.js';
import { iso8601 } from '../common/iso-date.js';
import type { OrderItem } from '../orders/order-item.entity.js';
import { recipientPhone, type Order } from '../orders/order.entity.js';
import type { ProductImage } from '../products/product-image.entity.js';
import { trackingUrl } from '../couriers/courier-clients.js';

/** OrderResource; `items` only when they were loaded (whenLoaded). */
export function presentOrder(
  order: Order,
  items?: OrderItem[],
  imagesByProduct?: Map<number, ProductImage[]>,
  /** Phone for the courier's tracking link; null leaves it out. */
  trackingPhone: string | null = recipientPhone(order),
) {
  return {
    id: order.id,
    order_number: order.orderNumber,
    subtotal: Number(order.subtotal),
    shipping_charge: Number(order.shippingCharge),
    discount_amount: Number(order.discountAmount),
    total_amount: Number(order.totalAmount),
    payment_method: order.paymentMethod,
    payment_status: order.paymentStatus,
    order_status: order.orderStatus,
    shipping_address: order.shippingAddress,
    // The courier's own tracking page, once the parcel is booked.
    courier: order.courier
      ? {
          name:
            order.courier === 'steadfast'
              ? 'Steadfast'
              : order.courier === 'pathao'
                ? 'Pathao'
                : order.courier,
          tracking_code:
            order.courierTrackingCode ?? order.courierConsignmentId,
          tracking_url: trackingUrl(
            order.courier,
            order.courierConsignmentId,
            order.courierTrackingCode,
            trackingPhone,
          ),
        }
      : null,
    created_at: iso8601(order.createdAt),
    ...(items
      ? {
          items: items.map((item) => {
            const image = item.productId
              ? imagesByProduct?.get(item.productId)?.[0]
              : undefined;
            return {
              id: item.id,
              product_id: item.productId,
              product_variant_id: item.productVariantId,
              product_name: item.productName,
              variant_color: item.variantColor,
              variant_size: item.variantSize,
              price: Number(item.price),
              quantity: item.quantity,
              subtotal: Number(item.subtotal),
              image: image ? assetUrl(image.image) : null,
            };
          }),
        }
      : {}),
  };
}
