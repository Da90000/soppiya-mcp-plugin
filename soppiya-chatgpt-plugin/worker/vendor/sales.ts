import { z } from "zod";

const weekdays = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;

export const salesInput = z.strictObject({
  weekday: z
    .enum(weekdays)
    .optional()
    .describe("Compare this weekday across the same period."),
  timeZone: z
    .string()
    .min(1)
    .max(80)
    .optional()
    .describe(
      "IANA time zone, e.g. Asia/Dhaka. Defaults to the store time zone.",
    ),
  startDate: z.iso
    .date()
    .optional()
    .describe("Inclusive local date, YYYY-MM-DD."),
  endDate: z.iso
    .date()
    .optional()
    .describe("Inclusive local date, YYYY-MM-DD."),
  completedOnly: z
    .boolean()
    .default(false)
    .describe(
      "Count only completed orders. Cancellations are always excluded.",
    ),
  limit: z
    .int()
    .min(1)
    .max(50)
    .default(10)
    .describe("Maximum products per ranking."),
});
type Input = z.infer<typeof salesInput>;

export function calendar(timeZone: string) {
  if (!/^[a-zA-Z][a-zA-Z0-9_.+/-]{0,79}$/.test(timeZone)) return null;
  try {
    // Keep the supplied IANA name even if the runtime canonicalizes an alias.
    const formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    return { timeZone, formatter };
  } catch {
    return null;
  }
}

// Graph compares millisecond strings. Include a day on either side of UTC
// midnight, then apply the exact local dates (including DST) to each order.
export function salesFilters({ startDate, endDate }: Input) {
  if (!startDate && !endDate) return undefined;
  const day = 86_400_000;
  return {
    _min_createdAt: startDate && String(Date.parse(startDate) - day),
    _max_createdAt: endDate && String(Date.parse(endDate) + 2 * day - 1),
  };
}

export const salesFields = {
  status: z.enum(["pending", "confirmed", "completed", "cancelled"]),
  createdAt: z.union([
    z.string().regex(/^\d{13}$/),
    z.iso.datetime({ offset: true }),
  ]),
  total: z.number(),
  currency: z.object({ iso_4217_code: z.string().regex(/^[A-Z]{3}$/) }),
};
export const salesLine = z.object({
  quantity: z.int().positive(),
  product_title: z.string().trim().max(1000).nullable(),
  line_total: z.number(),
});
type SalesOrder = z.infer<z.ZodObject<typeof salesFields>> & {
  line_items: (z.infer<typeof salesLine> & {
    product: { _id: string; title: string | null } | null;
  })[];
};

// Keep integer minor units per currency. No cross-currency conversion.
class Amounts {
  private amounts = new Map<string, { digits: number; minor: number }>();
  add(currency: string, value: number) {
    let entry = this.amounts.get(currency);
    if (!entry) {
      const digits =
        new Intl.NumberFormat("en", {
          style: "currency",
          currency,
        }).resolvedOptions().maximumFractionDigits ?? 2;
      entry = { digits, minor: 0 };
      this.amounts.set(currency, entry);
    }
    // Shift decimal places before rounding so e.g. 1.005 BDT becomes 101 poisha.
    const [base, exponent = "0"] = Math.abs(value).toString().split("e");
    const minor =
      Math.sign(value) *
      Math.round(Number(base + "e" + (Number(exponent) + entry.digits)));
    entry.minor += minor;
    if (!Number.isSafeInteger(minor) || !Number.isSafeInteger(entry.minor))
      throw new RangeError("Amount outside reporting range");
  }
  totals() {
    return Object.fromEntries(
      Array.from(this.amounts, ([code, a]) => [code, a.minor / 10 ** a.digits]),
    );
  }
}

type Product = {
  productId: string | null;
  title: string;
  units: number;
  orders: number;
  lineValue: Amounts;
};

class Ranking {
  private products = new Map<string, Product>();
  private orderValue = new Amounts();
  private ordersByStatus = { pending: 0, confirmed: 0, completed: 0 };
  private units = 0;
  private orders = 0;
  private firstDate: string | null = null;
  private lastDate: string | null = null;

  add(order: SalesOrder, date: string) {
    if (order.status === "cancelled") return;
    const code = order.currency.iso_4217_code;
    this.orders++;
    this.ordersByStatus[order.status]++;
    this.orderValue.add(code, order.total);
    if (!this.firstDate || date < this.firstDate) this.firstDate = date;
    if (!this.lastDate || date > this.lastDate) this.lastDate = date;
    const counted = new Set<string>();
    for (const line of order.line_items) {
      const productId = line.product?._id ?? null;
      const title = line.product?.title?.trim() || line.product_title;
      if (!title) throw new Error("Missing product title");
      const key = productId ? "id:" + productId : "historical:" + title;
      let product = this.products.get(key);
      if (!product) {
        product = {
          productId,
          title,
          units: 0,
          orders: 0,
          lineValue: new Amounts(),
        };
        this.products.set(key, product);
      }
      if (!counted.has(key)) product.orders++;
      counted.add(key);
      product.units += line.quantity;
      this.units += line.quantity;
      if (!Number.isSafeInteger(this.units))
        throw new RangeError("Invalid quantity");
      product.lineValue.add(code, line.line_total);
    }
  }

  summary(limit: number) {
    const sorted = Array.from(this.products.values()).sort(
      (a, b) =>
        b.units - a.units ||
        a.title.localeCompare(b.title, "en") ||
        (a.productId ?? "").localeCompare(b.productId ?? "", "en"),
    );
    let rank = 0;
    return {
      orders: this.orders,
      ordersByStatus: this.ordersByStatus,
      firstDate: this.firstDate,
      lastDate: this.lastDate,
      units: this.units,
      orderValue: this.orderValue.totals(),
      productCount: sorted.length,
      cutoffTied:
        sorted.length > limit &&
        sorted[limit].units === sorted[limit - 1].units,
      products: sorted.slice(0, limit).map((product, i) => {
        if (sorted[i - 1]?.units !== product.units) rank = i + 1;
        return { rank, ...product, lineValue: product.lineValue.totals() };
      }),
    };
  }
}

export class SalesReport {
  private overall = new Ranking();
  private weekday = new Ranking();
  constructor(
    private input: Input,
    private local: NonNullable<ReturnType<typeof calendar>>,
  ) {}

  add(order: SalesOrder) {
    const { completedOnly, startDate, endDate, weekday } = this.input;
    if (
      order.status === "cancelled" ||
      (completedOnly && order.status !== "completed")
    )
      return;
    const ms = /^\d+$/.test(order.createdAt)
      ? Number(order.createdAt)
      : Date.parse(order.createdAt);
    const parts = Object.fromEntries(
      this.local.formatter.formatToParts(ms).map((p) => [p.type, p.value]),
    );
    const date = [parts.year, parts.month, parts.day].join("-");
    if ((startDate && date < startDate) || (endDate && date > endDate)) return;
    this.overall.add(order, date);
    if (weekday && weekdays[new Date(date).getUTCDay()] === weekday)
      this.weekday.add(order, date);
  }

  result() {
    const { startDate, endDate, weekday, completedOnly, limit } = this.input;
    return {
      timeZone: this.local.timeZone,
      startDate: startDate ?? null,
      endDate: endDate ?? null,
      completedOnly,
      basis:
        "Units ordered, excluding cancellations. Values are order and line totals by currency, before returns. Payment status is not considered.",
      overall: this.overall.summary(limit),
      ...(weekday && { weekday, weekdaySummary: this.weekday.summary(limit) }),
    };
  }
}
