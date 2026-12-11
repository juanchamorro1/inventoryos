import { dec } from "../../platform/decimal";
import { PLANS, type PlanId } from "../../platform/plans";

// Estado de cobro de cada empresa: cálculo puro sobre los pagos registrados, sin acceso a la base.
// Reglas:
//   - Cada mes del plan de pago se cubre con pagos cuyo «mes que cubre» es ese mes (se pueden sumar abonos).
//   - Un mes vence el día DUE_DAY (hora de Colombia). Los meses anteriores al plan actual no se cobran,
//     y el primer mes vence como pronto FIRST_MONTH_GRACE_DAYS días después de pasar al plan.
//   - Solo se revisan los últimos MAX_MONTHS meses.

export const BILLING_TZ = "America/Bogota";
export const DUE_DAY = 10;
export const FIRST_MONTH_GRACE_DAYS = 10;
export const MAX_MONTHS = 12;

export type BillingPayment = { period: string; amount: string; paidOn: string };
export type BillingInput = { plan: string; planSince: Date; payments: BillingPayment[] };

export type BillingStatus =
  | { kind: "free" }
  | { kind: "no_price"; paidThisMonth: boolean }
  | { kind: "paid" }
  | { kind: "pending"; dueOn: string; amount: string }
  | { kind: "overdue"; months: string[]; amount: string };

/** Fecha local (AAAA-MM-DD) en la zona de cobro. */
export function localDate(d: Date, tz = BILLING_TZ): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** Primer día del mes de una fecha AAAA-MM-DD. */
export const monthOf = (ymd: string) => `${ymd.slice(0, 7)}-01`;

/** Suma meses a un AAAA-MM-01. */
export function addMonths(period: string, n: number): string {
  const y = Number(period.slice(0, 4));
  const m = Number(period.slice(5, 7)) - 1 + n;
  const yy = y + Math.floor(m / 12);
  const mm = ((m % 12) + 12) % 12;
  return `${String(yy).padStart(4, "0")}-${String(mm + 1).padStart(2, "0")}-01`;
}

const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export const isPeriod = (s: string) => /^\d{4}-(0[1-9]|1[0-2])-01$/.test(s);

export function billingStatus(input: BillingInput, now = new Date()): BillingStatus {
  const plan = PLANS[input.plan as PlanId] ?? PLANS.free;
  if (input.plan === "free" || plan.monthlyPrice === "0") return { kind: "free" };
  const today = localDate(now);
  const current = monthOf(today);
  const paidBy = new Map<string, ReturnType<typeof dec>>();
  for (const p of input.payments) paidBy.set(p.period, (paidBy.get(p.period) ?? dec(0)).plus(p.amount));
  if (plan.monthlyPrice === null) return { kind: "no_price", paidThisMonth: (paidBy.get(current) ?? dec(0)).gt(0) };

  const price = dec(plan.monthlyPrice);
  const since = localDate(input.planSince);
  const firstDue = addDays(since, FIRST_MONTH_GRACE_DAYS);
  let start = monthOf(since);
  if (start < addMonths(current, -(MAX_MONTHS - 1))) start = addMonths(current, -(MAX_MONTHS - 1));

  const overdue: string[] = [];
  let owed = dec(0);
  let pending: { dueOn: string; amount: string } | null = null;
  for (let m = start; m <= current; m = addMonths(m, 1)) {
    const missing = price.minus(paidBy.get(m) ?? 0);
    if (missing.lte(0)) continue;
    const nominal = `${m.slice(0, 8)}${String(DUE_DAY).padStart(2, "0")}`;
    const dueOn = nominal > firstDue ? nominal : firstDue;
    if (today >= dueOn) {
      overdue.push(m);
      owed = owed.plus(missing);
    } else {
      pending = { dueOn, amount: missing.toFixed(0) };
    }
  }
  if (overdue.length) return { kind: "overdue", months: overdue, amount: owed.toFixed(0) };
  if (pending) return { kind: "pending", ...pending };
  return { kind: "paid" };
}

/** Cobrado en el mes en curso (por fecha de pago, no por el mes que cubre). */
export function collectedThisMonth(payments: BillingPayment[], now = new Date()): string {
  const current = monthOf(localDate(now)).slice(0, 7);
  return payments.filter((p) => p.paidOn.slice(0, 7) === current).reduce((s, p) => s.plus(p.amount), dec(0)).toFixed(0);
}

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
/** «noviembre de 2026». */
export const periodLabel = (period: string) => `${MONTHS[Number(period.slice(5, 7)) - 1]} de ${period.slice(0, 4)}`;

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Meses que se ofrecen al registrar un pago: los 6 anteriores, el actual y 2 por adelantado (más el que se proponga). */
export function paymentPeriods(now = new Date(), include?: string) {
  const current = monthOf(localDate(now));
  const list = Array.from({ length: 9 }, (_, i) => addMonths(current, i - 6));
  if (include && isPeriod(include) && !list.includes(include)) list.unshift(include);
  return list.map((value) => ({ value, label: capitalize(periodLabel(value)) }));
}

/** Mes que se propone al registrar un pago: el más antiguo que debe; si está al día, el siguiente. */
export function suggestPeriod(status: BillingStatus, now = new Date()): string {
  const current = monthOf(localDate(now));
  if (status.kind === "overdue") return status.months[0]!;
  if (status.kind === "paid") return addMonths(current, 1);
  return current;
}
