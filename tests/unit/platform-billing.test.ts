import { describe, expect, it } from "vitest";
import { addMonths, billingStatus, collectedThisMonth, localDate, paymentPeriods, suggestPeriod } from "@/server/modules/platform/billing";
import { summarizeCompanies, type OverviewCompany } from "@/server/modules/platform/overview";

// 20 de noviembre de 2026, mediodía en Bogotá.
const now = new Date("2026-11-20T17:00:00Z");
const since = (ymd: string) => new Date(`${ymd}T17:00:00Z`);
const pay = (period: string, amount = "35000", paidOn = "2026-11-02") => ({ period, amount, paidOn });

describe("estado de cobro", () => {
  it("usa la fecha de Colombia, no la UTC", () => {
    // 1 de diciembre a las 02:00 UTC todavía es 30 de noviembre en Bogotá.
    expect(localDate(new Date("2026-12-01T02:00:00Z"))).toBe("2026-11-30");
  });

  it("suma meses cruzando el año", () => {
    expect(addMonths("2026-11-01", 2)).toBe("2027-01-01");
    expect(addMonths("2026-01-01", -1)).toBe("2025-12-01");
  });

  it("el plan Gratis no se cobra y el Empresarial sin precio no se marca como deuda", () => {
    expect(billingStatus({ plan: "free", planSince: since("2025-01-01"), payments: [] }, now)).toEqual({ kind: "free" });
    expect(billingStatus({ plan: "enterprise", planSince: since("2025-01-01"), payments: [] }, now)).toEqual({ kind: "no_price", paidThisMonth: false });
    expect(billingStatus({ plan: "enterprise", planSince: since("2025-01-01"), payments: [pay("2026-11-01", "500000")] }, now)).toEqual({ kind: "no_price", paidThisMonth: true });
  });

  it("al día cuando cada mes desde que tiene el plan está cubierto", () => {
    const s = billingStatus({ plan: "pro", planSince: since("2026-09-15"), payments: [pay("2026-09-01"), pay("2026-10-01"), pay("2026-11-01")] }, now);
    expect(s).toEqual({ kind: "paid" });
  });

  it("debe los meses vencidos y suma lo que falta, incluidos abonos parciales", () => {
    const s = billingStatus({ plan: "pro", planSince: since("2026-08-20"), payments: [pay("2026-08-01"), pay("2026-10-01", "20000")] }, now);
    expect(s).toEqual({ kind: "overdue", months: ["2026-09-01", "2026-10-01", "2026-11-01"], amount: String(35000 + 15000 + 35000) });
  });

  it("antes del día 10 el mes en curso está pendiente, no atrasado", () => {
    const early = new Date("2026-11-05T17:00:00Z");
    const s = billingStatus({ plan: "pro", planSince: since("2026-06-01"), payments: ["06", "07", "08", "09", "10"].map((m) => pay(`2026-${m}-01`)) }, early);
    expect(s).toEqual({ kind: "pending", dueOn: "2026-11-10", amount: "35000" });
  });

  it("quien acaba de pasar a un plan de pago tiene 10 días para su primer pago", () => {
    expect(billingStatus({ plan: "pro", planSince: since("2026-11-15"), payments: [] }, now)).toEqual({ kind: "pending", dueOn: "2026-11-25", amount: "35000" });
    expect(billingStatus({ plan: "pro", planSince: since("2026-11-05"), payments: [] }, now)).toEqual({ kind: "overdue", months: ["2026-11-01"], amount: "35000" });
  });

  it("solo revisa los últimos 12 meses", () => {
    const s = billingStatus({ plan: "pro", planSince: since("2020-01-01"), payments: [] }, now);
    expect(s.kind === "overdue" && s.months).toHaveLength(12);
    expect(s).toMatchObject({ amount: String(12 * 35000) });
  });

  it("propone el mes más antiguo que debe o, si está al día, el siguiente", () => {
    expect(suggestPeriod({ kind: "overdue", months: ["2026-09-01", "2026-10-01"], amount: "70000" }, now)).toBe("2026-09-01");
    expect(suggestPeriod({ kind: "paid" }, now)).toBe("2026-12-01");
    expect(suggestPeriod({ kind: "pending", dueOn: "2026-11-25", amount: "35000" }, now)).toBe("2026-11-01");
    expect(paymentPeriods(now, "2025-01-01").map((p) => p.value)).toEqual(["2025-01-01", "2026-05-01", "2026-06-01", "2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01", "2026-12-01", "2027-01-01"]);
    expect(paymentPeriods(now)[6]).toEqual({ value: "2026-11-01", label: "Noviembre de 2026" });
  });

  it("cobrado este mes cuenta por fecha de pago", () => {
    expect(collectedThisMonth([pay("2026-10-01", "35000", "2026-11-03"), pay("2026-11-01", "35000", "2026-10-30"), pay("2026-11-01", "1000", "2026-11-20")], now)).toBe("36000");
  });
});

describe("panel con cobros", () => {
  const company = (over: Partial<OverviewCompany>): OverviewCompany => ({
    organizationId: "org",
    name: "Empresa",
    plan: "pro",
    isDemo: false,
    createdAt: since("2026-01-01"),
    lastLoginAt: since("2026-11-19"),
    members: 1,
    products: 5,
    variants: 5,
    sales30d: 0,
    ownerPending: false,
    ...over,
  });

  it("cuenta atrasos, lo adeudado y los pone en «Requieren atención»", () => {
    const s = summarizeCompanies(
      [
        company({ name: "Debe uno", billing: { kind: "overdue", months: ["2026-11-01"], amount: "35000" } }),
        company({ name: "Debe dos", billing: { kind: "overdue", months: ["2026-10-01", "2026-11-01"], amount: "70000" } }),
        company({ name: "Al día", billing: { kind: "paid" } }),
        company({ name: "Demo", isDemo: true, billing: { kind: "overdue", months: ["2026-11-01"], amount: "35000" } }),
      ],
      now,
    );
    expect(s).toMatchObject({ overdue: 2, owed: "105000" });
    expect(s.attention.filter((a) => a.tone === "danger").map((a) => [a.name, a.reason])).toEqual([
      ["Debe uno", "Debe noviembre de 2026"],
      ["Debe dos", "Debe 2 meses (desde octubre de 2026)"],
    ]);
  });
});
