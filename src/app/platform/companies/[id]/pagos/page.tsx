import Link from "next/link";
import { voidPaymentAction } from "@/app/actions/platform";
import { ConfirmAction } from "@/components/confirm-action";
import { PAYMENT_METHOD_LABELS, RecordPaymentButton } from "@/components/platform-payments";
import { BillingBadge } from "@/components/platform-billing-badge";
import { Alert, Card, EmptyState, Table, Td, Th } from "@/components/ui";
import { formatDateTime, formatMoney } from "@/lib/format";
import { load } from "@/server/auth/page";
import { getSession, requestMeta } from "@/server/auth/session";
import { BILLING_TZ, localDate, paymentPeriods, periodLabel, suggestPeriod } from "@/server/modules/platform/billing";
import { isSessionFresh, listCompanyPayments, PLATFORM_SESSION_MAX_AGE_HOURS, requirePlatformAdmin } from "@/server/modules/platform/service";
import { PLANS, type PlanId } from "@/server/platform/plans";

export const dynamic = "force-dynamic";
export const metadata = { title: "Pagos de la empresa" };

const formatDay = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}`;

// Cobros de la suscripción de una empresa: registrar, ver el historial y anular un pago mal registrado.
export default async function CompanyPaymentsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const pctx = await load(requirePlatformAdmin(await getSession(), (await requestMeta()).ip));
  if (!isSessionFresh(pctx.sessionCreatedAt)) {
    return <Alert tone="warning">Por seguridad, los pagos exigen haber iniciado sesión hace menos de {PLATFORM_SESSION_MAX_AGE_HOURS} horas. Sal y vuelve a ingresar.</Alert>;
  }
  const { company, payments, planSince, billing } = await load(listCompanyPayments(pctx, id));
  const plan = PLANS[company.plan as PlanId] ?? PLANS.free;
  const suggested = suggestPeriod(billing);
  const money = (v: string | null) => formatMoney(v, "COP");

  return (
    <div className="space-y-5">
      <div>
        <Link href="/platform" className="text-sm text-muted hover:text-ink">
          ← Todas las empresas
        </Link>
        <h1 className="mt-1 text-xl font-semibold">Pagos de {company.name}</h1>
        <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted">
          Plan {plan.label}
          {plan.monthlyPrice !== null && plan.monthlyPrice !== "0" && <> · {money(plan.monthlyPrice)} al mes</>}
          {company.plan !== "free" && <> · desde {formatDateTime(planSince, BILLING_TZ)}</>}
          <BillingBadge status={billing} />
        </p>
      </div>
      {company.plan === "free" && <Alert tone="primary">Esta empresa está en el plan Gratis: no se le cobra. Puedes registrar pagos igual (por ejemplo, de meses anteriores).</Alert>}
      <RecordPaymentButton
        organizationId={company.id}
        companyName={company.name}
        defaultAmount={plan.monthlyPrice && plan.monthlyPrice !== "0" ? plan.monthlyPrice : ""}
        defaultPeriod={suggested}
        periods={paymentPeriods(new Date(), suggested)}
        today={localDate(new Date())}
        variant="primary"
      />
      <Card title="Historial">
        {payments.length === 0 ? (
          <EmptyState title="Sin pagos registrados" />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Mes que paga</Th>
                <Th>Fecha</Th>
                <Th>Cómo</Th>
                <Th align="right">Valor</Th>
                <Th>Registró</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {payments.map((p) => (
                <tr key={p.id} className={p.voidedAt ? "text-muted" : undefined}>
                  <Td>
                    <span className={p.voidedAt ? "line-through" : "font-medium"}>{periodLabel(p.period)}</span>
                    {p.reference && <span className="block text-xs text-muted">Ref. {p.reference}</span>}
                    {p.note && <span className="block text-xs text-muted">{p.note}</span>}
                    {p.voidedAt && (
                      <span className="block text-xs text-danger">
                        Anulado por {p.voidedByName ?? "—"} el {formatDateTime(p.voidedAt, BILLING_TZ)}: {p.voidReason}
                      </span>
                    )}
                  </Td>
                  <Td>{formatDay(p.paidOn)}</Td>
                  <Td>{PAYMENT_METHOD_LABELS[p.method] ?? p.method}</Td>
                  <Td align="right" className={p.voidedAt ? "num line-through" : "num"}>
                    {money(p.amount)}
                  </Td>
                  <Td className="text-muted">{p.recordedByName}</Td>
                  <Td align="right">
                    {!p.voidedAt && (
                      <ConfirmAction
                        action={voidPaymentAction}
                        hidden={{ paymentId: p.id }}
                        label="Anular"
                        size="sm"
                        variant="secondary"
                        title={`¿Anular el pago de ${periodLabel(p.period)}?`}
                        description={`${money(p.amount)} del ${formatDay(p.paidOn)}. El pago queda en el historial tachado y deja de contar. No se puede deshacer: si te equivocas, regístralo de nuevo.`}
                        confirmLabel="Anular pago"
                        requireReason
                      />
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}
