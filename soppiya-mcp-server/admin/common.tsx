import { useEffect, useRef, type ReactNode } from "react";
import {
  ArrowRight,
  Clock,
  Code2,
  Link2,
  PackageOpen,
  ShoppingBag,
  ShoppingCart,
  Tag,
  X,
  Layers,
  SquareCheck,
  type LucideIcon,
} from "lucide-react";
import type { Activity, Proposal } from "./api";

const names: Record<string, string> = {
  "store.read": "View store details",
  "products.read": "View products and pricing",
  "products.draft": "Create and edit product drafts",
  "products.change.request": "Request product and pricing changes",
  "inventory.read": "View inventory",
  "inventory.change.request": "Request stock changes",
  "orders.read": "View order summaries",
  "orders.change.request": "Request order and tracking changes",
  "collections.read": "View collections",
  "themes.read": "View themes, previews and files",
  "themes.draft": "Edit theme drafts",
  "themes.code.write": "Write Liquid in theme drafts",
  "themes.publish.request": "Request theme publication or restoration",
  "media.read": "Browse media",
  "media.draft": "Upload media to drafts",
  propose_price_update: "Update price",
  propose_order_confirmation: "Confirm order",
  propose_tracking_update: "Update shipment tracking",
  propose_order_tags: "Change order tags",
  propose_product_update: "Update product",
  propose_inventory_adjustment: "Adjust stock",
  publish: "Publish theme",
  restore: "Restore theme",
  id: "ID",
  sku: "SKU",
  themeId: "Theme ID",
  connect: "Connected app",
  disconnect: "Disconnected app",
  demo_price: "Requested sample price change",
  demo_restore: "Requested previous theme",
  demo_theme: "Requested sample theme change",
  update_staff: "Updated staff permissions",
  request_approval: "Requested theme approval",
  review_request_approval: "Reviewed theme code",
  approve_request_approval: "Approved theme change",
  reject_request_approval: "Rejected theme change",
  approve_propose_price_update: "Approved price change",
  review_publish: "Reviewed theme code",
  ok: "Done",
};
export function label(s: string) {
  return Object.hasOwn(names, s)
    ? names[s]
    : s
        .replace(/^approve_propose_/, "approved_")
        .replace(/^reject_propose_/, "rejected_")
        .replace(/^propose_/, "")
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replace(/[_./:-]+/g, " ")
        .trim()
        .replace(/^./, (c) => c.toUpperCase());
}
export function initials(name: string) {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
}
export function Brand() {
  return (
    <div className="brand">
      <span aria-hidden>
        <ShoppingBag size={32} />
        <b>S</b>
      </span>
      Soppiya
    </div>
  );
}
export function Glyph({
  icon: Icon,
  tone = "",
  large = false,
}: {
  icon: LucideIcon;
  tone?: string;
  large?: boolean;
}) {
  return (
    <span className={"glyph " + tone + (large ? " large" : "")}>
      <Icon size={large ? 29 : 23} aria-hidden />
    </span>
  );
}
export function DateLabel({
  at,
  time = false,
}: {
  at: string;
  time?: boolean;
}) {
  const d = new Date(at);
  return (
    <time dateTime={at} title={d.toLocaleString()}>
      {d.toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        ...(time
          ? { hour: "numeric", minute: "2-digit" }
          : { year: "numeric" }),
      })}
    </time>
  );
}
export function ViewAll({
  click,
  label,
}: {
  click: () => void;
  label: string;
}) {
  return (
    <button className="link" aria-label={"View all " + label} onClick={click}>
      View all <ArrowRight size={17} />
    </button>
  );
}
export function Panel({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="panel">
      <header className="panelHead">
        <h2>{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}
export function Empty({
  title,
  text,
  action,
}: {
  title: string;
  text: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      <p>{text}</p>
      {action}
    </div>
  );
}
export function Dialog({
  title,
  children,
  close,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby="dialog-title"
      className={wide ? "wide" : ""}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header className="dialogHead">
        <h2 id="dialog-title">{title}</h2>
        <button className="iconButton" aria-label="Close" onClick={close}>
          <X size={20} />
        </button>
      </header>
      {children}
    </dialog>
  );
}
export function reviewPending(r: Proposal) {
  return r.needsReview && !r.reviewedBy && r.status === "pending";
}
function actionIcon(action: string) {
  if (/code|review/.test(action)) return <Glyph icon={Code2} tone="violet" />;
  if (/theme|canvas|publish|restore/.test(action))
    return <Glyph icon={Layers} tone="violet" />;
  if (/order|tracking/.test(action))
    return <Glyph icon={ShoppingCart} tone="amber" />;
  if (/price|product/.test(action)) return <Glyph icon={Tag} />;
  if (/inventory|stock/.test(action))
    return <Glyph icon={PackageOpen} tone="blue" />;
  if (/approval|approve|reject/.test(action))
    return <Glyph icon={SquareCheck} tone="amber" />;
  if (/connect|login|auth/.test(action)) return <Glyph icon={Link2} />;
  return <Glyph icon={Clock} tone="blue" />;
}
export function ProposalList({
  requests,
  open,
}: {
  requests: Proposal[];
  open: (r: Proposal) => void;
}) {
  return requests.map((r) => (
    <div className="row" key={r.id}>
      {actionIcon(r.area + " " + r.kind)}
      <div className="rowInfo">
        <strong>{label(r.kind)}</strong>
        <small>
          {label(r.area)} · {r.client}
          {reviewPending(r)
            ? " · Code review"
            : r.status !== "pending"
              ? " · " + label(r.status)
              : r.reviewedBy
                ? " · Code reviewed"
                : ""}
        </small>
      </div>
      <DateLabel at={r.createdAt} />
      <button className="secondary small" onClick={() => open(r)}>
        {r.status === "pending" ? "Review" : "Details"}
      </button>
    </div>
  ));
}
export function EventList({ events }: { events: Activity[] }) {
  return events.length === 0 ? (
    <Empty
      title="No activity yet"
      text="Events will appear here when you or an AI app take action."
    />
  ) : (
    <div className="timeline">
      {events.map((event, i) => (
        <div className="row event" key={event.at + i}>
          {actionIcon(event.action)}
          <div className="rowInfo">
            <strong>{label(event.action)}</strong>
            <small>{event.actor}</small>
          </div>
          <DateLabel at={event.at} time />
          <span
            className={
              "status " +
              (/error|fail|denied|revoked|rejected|forbidden|invalid|stale/i.test(
                event.outcome,
              )
                ? "red"
                : /pending/i.test(event.outcome)
                  ? "amber"
                  : "")
            }
          >
            {label(event.outcome)}
          </span>
        </div>
      ))}
    </div>
  );
}
