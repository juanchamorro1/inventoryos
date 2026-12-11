import { formatMoney } from "@/lib/format";
import { periodLabel, type BillingStatus } from "@/server/modules/platform/billing";
import { Badge } from "./ui";

const formatDay = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}`;

/** Estado de cobro de una empresa en una etiqueta. */
export function BillingBadge({ status }: { status: BillingStatus }) {
  switch (status.kind) {
    case "free":
      return <Badge>No paga</Badge>;
    case "no_price":
      return status.paidThisMonth ? <Badge tone="success">Pagó este mes</Badge> : <Badge>Sin precio definido</Badge>;
    case "paid":
      return <Badge tone="success">Al día</Badge>;
    case "pending":
      return <Badge tone="warning">Vence el {formatDay(status.dueOn)}</Badge>;
    case "overdue":
      return (
        <Badge tone="danger">
          Debe {status.months.length === 1 ? periodLabel(status.months[0]!) : `${status.months.length} meses`} · {formatMoney(status.amount, "COP")}
        </Badge>
      );
  }
}
