import type { OrderStatus, PaymentIssue, RefundState } from "@/db/generated/client";
import type { CartPurchase } from "@/features/cart";

export type OrderCartLine = { perfumeVariantId: string; quantity: number };
export type CheckoutInput = {
  customerName: string;
  whatsappNumber: string;
  email?: string;
  deliveryState: string;
  deliveryCity: string;
  deliveryAddress: string;
  orderNote?: string;
};
export type OrderFilters = { query?: string; status?: OrderStatus };

export type OrderLine = {
  name: string;
  sizeLabel: string;
  quantity: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
  imageUrl?: string;
};

export type OnlineOrderStatus = {
  deliveryFeeMinor: number;
  totalMinor: number;
  phase: "checking" | "paid" | "expired" | "cancelled" | "review";
  canResume: boolean;
  canRestart: boolean;
  needsStaff: boolean;
};

export type OnlinePaymentAdmin = {
  canDispatch: boolean;
  held: boolean;
  issueOpen: boolean;
  canCancel: boolean;
  attempts: Array<{
    reference: string;
    closed: boolean;
    uncertain: boolean;
    captures: Array<{
      transactionId: string;
      amountMinor: string;
      currency: string;
      verifiedAt: Date;
      issue: PaymentIssue | null;
      refundState: RefundState;
      refundCheckedAt: Date | null;
    }>;
  }>;
};

export type PublicOrder = {
  reference: string;
  subtotalMinor: number;
  status: OrderStatus;
  createdAt: Date;
  usesCurrentCatalogueDetails: boolean;
  items: OrderLine[];
  online?: OnlineOrderStatus;
};

export type AdminOrder = PublicOrder & {
  legacy: boolean;
  payment?: OnlinePaymentAdmin;
  customerName: string;
  whatsappNumber: string;
  email: string | null;
  deliveryState: string;
  deliveryCity: string;
  deliveryAddress: string;
  orderNote: string | null;
  events: Array<{
    id: string;
    fromStatus: OrderStatus | null;
    toStatus: OrderStatus;
    createdAt: Date;
  }>;
};

export type AdminOrderRow = {
  reference: string;
  customerName: string;
  whatsappNumber: string;
  subtotalMinor: number;
  status: OrderStatus;
  createdAt: Date;
  itemCount: number;
  totalMinor?: number;
  paymentNeedsReview?: boolean;
};

export type CheckoutForm = Required<CheckoutInput> & { customCity: string };

export type CheckoutCart = {
  items: OrderCartLine[];
  purchaseId?: string;
  lines: Array<{
    perfumeVariantId: string;
    requestedQuantity: number;
    name?: string;
    sizeLabel?: string;
    unitPriceMinor?: number;
    lineAmountMinor: number;
    imageUrl?: string;
    isValid: boolean;
  }>;
  subtotalMinor: number;
  hasInvalidLines: boolean;
  resolutionState: "loading" | "idle" | "resolving" | "error";
  refreshCart: () => void;
  clearCart: (purchase: CartPurchase) => void;
  restoreCart: (purchase: CartPurchase) => void;
};
