import { Injectable, type StreamableFile } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { DeliveryService } from '../../delivery/delivery.public.js';
import { CityQueries, MarketQueries } from '../../geo/geo.public.js';
import {
  MembershipAccess,
  MerchantQueries,
  type WindowView,
} from '../../merchants/merchants.public.js';
import { PaymentsService, RefundsService } from '../../payments/payments.public.js';
import { PromotionPricing } from '../../promotions/promotions.public.js';
import type { Principal } from '../../identity/identity.public.js';
import { type DocumentLanguage, ReportDocuments } from '../../reporting/reporting.public.js';
import { revisionLines } from '../domain/order-revision.js';
import { orderNumberText } from '../domain/order-number.js';
import { localDateTime } from '../domain/receipt.js';
import { receiptDocument } from '../domain/receipt-document.js';
import { deliveryWindowOf } from './delivery-window.js';
import { orderNotFound } from './order.service.js';

export interface ReceiptView {
  number: string;
  currency: string;
  currencyExponent: number;
  timeZone: string;
  orderedAt: Date;
  orderedAtLocal: string;
  deliveredAt: Date;
  deliveredAtLocal: string;
  /** The window the customer chose, for an order for a later time (T-ORDER-011). */
  deliveryWindow: WindowView | null;
  seller: {
    storeName: string;
    storeNameAr: string | null;
    merchantName: string;
    merchantNameAr: string | null;
  };
  deliveredBy: 'WASSEL' | 'STORE';
  items: {
    productName: string;
    productNameAr: string | null;
    variantName: string | null;
    options: { groupName: string; name: string; priceMinor: string }[];
    quantity: number;
    unitPriceMinor: string;
    lineTotalMinor: string;
  }[];
  discount: { label: string; labelAr: string | null; amountMinor: string } | null;
  totals: {
    itemsSubtotalMinor: string;
    discountMinor: string;
    deliveryFeeMinor: string;
    serviceFeeMinor: string;
    taxMinor: string;
    cashRoundingMinor: string;
    payableMinor: string;
  };
  payment: { method: 'CASH' | 'ONLINE'; paidMinor: string | null };
  refunds: { amountMinor: string; refundedAtLocal: string }[];
  support: { phone: string | null; email: string | null } | null;
}

const include = {
  items: { orderBy: { position: 'asc' as const }, include: { options: true } },
  revisions: { orderBy: { revisionNumber: 'desc' as const }, take: 1 },
};

/**
 * The receipt of a delivered order (T-ORDER-014), built only from what the order recorded: the
 * seller names, line snapshots, the latest revision and the money records. Never from today's
 * catalogue or prices. Commission, courier pay, who funded a discount and anybody's contact data
 * are not read into the view.
 */
@Injectable()
export class OrderReceiptService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: MembershipAccess,
    private readonly merchants: MerchantQueries,
    private readonly cities: CityQueries,
    private readonly markets: MarketQueries,
    private readonly deliveries: DeliveryService,
    private readonly payments: PaymentsService,
    private readonly refunds: RefundsService,
    private readonly promotions: PromotionPricing,
    private readonly policies: PolicyResolver,
    private readonly documents: ReportDocuments,
  ) {}

  /** A receipt as a PDF in the platform's design: the same for the customer and the store. */
  file(
    receipt: ReceiptView,
    options: { language: DocumentLanguage; inline: boolean },
  ): Promise<StreamableFile> {
    return this.documents.receipt({
      ...options,
      content: receiptDocument(receipt, options.language),
      number: receipt.number.replace(/\D/g, ''),
    });
  }

  /** The customer's own order; any other is 404. */
  async forCustomer(orderId: string, customerId: string): Promise<ReceiptView> {
    const order = await this.load({ id: orderId, customerId });
    if (!order) throw orderNotFound();
    return this.build(order);
  }

  /** The same receipt for a member who handles the orders of the order's branch (else 404). */
  async forMerchant(principal: Principal, orderId: string): Promise<ReceiptView> {
    const order = await this.load({ id: orderId });
    if (!order) throw orderNotFound();
    await this.access.forStore(principal, order.storeId, 'orders.handle', {
      write: false,
      notFound: orderNotFound,
    });
    return this.build(order);
  }

  private load(where: { id: string; customerId?: string }) {
    return this.prisma.order.findFirst({ where, include });
  }

  private async build(o: NonNullable<Awaited<ReturnType<typeof this.load>>>): Promise<ReceiptView> {
    if (o.status !== 'COMPLETED' || !o.closedAt) {
      throw new DomainError(
        'CONFLICT',
        'RECEIPT_NOT_AVAILABLE',
        'A receipt exists only for a delivered order.',
      );
    }
    const store = await this.merchants.storeContext(o.storeId);
    const market = await this.markets.get(o.marketId);
    if (!store || !market) throw new Error(`Order ${o.id} points at a missing store or market`);
    const timeZone = (await this.cities.timezones([store.cityId])).get(store.cityId) ?? 'UTC';
    const local = (at: Date) => localDateTime(at, timeZone);

    const revision = o.revisions[0];
    const effective = new Map(
      revision ? revisionLines(revision.lines).map((l) => [l.orderItemId, l]) : [],
    );
    const money = revision ?? o;
    const discountMinor = money.merchantDiscountMinor + money.platformDiscountMinor;
    const promotion =
      o.promotionId && discountMinor > 0n
        ? (await this.promotions.labels(this.prisma, [o.promotionId])).get(o.promotionId)
        : undefined;
    const delivery = await this.deliveries.legForOrder(o.id);
    const paid = await this.payments.paidForOrder(o.id);
    const branding = await this.policies.require('platform.branding', { marketId: o.marketId });

    return {
      number: `#${orderNumberText(o.orderNumber)}`,
      currency: o.currency,
      currencyExponent: market.currencyExponent,
      timeZone,
      orderedAt: o.createdAt,
      orderedAtLocal: local(o.createdAt),
      deliveredAt: o.closedAt,
      deliveredAtLocal: local(o.closedAt),
      deliveryWindow: deliveryWindowOf(o),
      seller: {
        storeName: o.sellerStoreName,
        storeNameAr: o.sellerStoreNameAr,
        merchantName: o.sellerMerchantName,
        merchantNameAr: o.sellerMerchantNameAr,
      },
      deliveredBy: delivery?.leg === 'STORE' ? 'STORE' : 'WASSEL',
      items: o.items.flatMap((i) => {
        // An item the store could not supply is not part of what was sold.
        const quantity = effective.get(i.id)?.quantity ?? (revision ? 0 : i.quantity);
        if (quantity === 0) return [];
        return [
          {
            productName: i.productName,
            productNameAr: i.productNameAr,
            variantName: i.variantName,
            options: i.options.map((op) => ({
              groupName: op.groupName,
              name: op.name,
              priceMinor: op.priceMinor.toString(),
            })),
            quantity,
            unitPriceMinor: i.unitPriceMinor.toString(),
            lineTotalMinor: effective.get(i.id)?.lineTotalMinor ?? i.lineTotalMinor.toString(),
          },
        ];
      }),
      discount: promotion
        ? {
            label: promotion.label,
            labelAr: promotion.labelAr,
            amountMinor: discountMinor.toString(),
          }
        : null,
      totals: {
        itemsSubtotalMinor: money.itemsSubtotalMinor.toString(),
        discountMinor: discountMinor.toString(),
        deliveryFeeMinor: money.deliveryFeeMinor.toString(),
        serviceFeeMinor: money.serviceFeeMinor.toString(),
        taxMinor: money.taxMinor.toString(),
        cashRoundingMinor: money.cashRoundingMinor.toString(),
        payableMinor: money.payableMinor.toString(),
      },
      payment: { method: o.paymentMethod, paidMinor: paid?.toString() ?? null },
      refunds: (await this.refunds.madeForOrder(o.id)).map((r) => ({
        amountMinor: r.amountMinor.toString(),
        refundedAtLocal: local(r.refundedAt),
      })),
      support:
        branding.supportPhone || branding.supportEmail
          ? { phone: branding.supportPhone, email: branding.supportEmail }
          : null,
    };
  }
}
