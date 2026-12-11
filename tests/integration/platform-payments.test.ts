import pg from "pg";
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { platformAuditLogs, platformPayments } from "@/server/db/schema";
import { setTxSetting, withGlobalTx, withTenantTx } from "@/server/db/tx";
import { createSession, resolveSession } from "@/server/modules/auth/service";
import { localDate, monthOf } from "@/server/modules/platform/billing";
import { listBilling, listCompanyPayments, recordPayment, requirePlatformAdmin, setCompanyPlan, voidPayment, type PlatformContext } from "@/server/modules/platform/service";
import { createOrg, expectPgError, expectReject, grantPlatformAdmin, type OrgFixture } from "./helpers";

async function platformAdmin(): Promise<PlatformContext> {
  const org = await createOrg("Operador cobros");
  await grantPlatformAdmin(org.owner.userId);
  const { token } = await createSession(org.owner.userId);
  return requirePlatformAdmin((await resolveSession(token))!, "203.0.113.20");
}

const notAdmin = (org: OrgFixture): PlatformContext => ({ userId: org.owner.userId, ip: null, sessionCreatedAt: new Date() });
const today = () => localDate(new Date());
const current = () => monthOf(today());

async function asOwner<T>(fn: (c: pg.Client) => Promise<T>) {
  const c = new pg.Client({ connectionString: process.env.TEST_DATABASE_OWNER_URL });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

describe("cobros de la suscripción", () => {
  it("registra un pago, la empresa queda al día y queda en la auditoría", async () => {
    const admin = await platformAdmin();
    const org = await createOrg("Cliente que paga");
    await setCompanyPlan(admin, org.organizationId, "pro");
    expect((await listCompanyPayments(admin, org.organizationId)).billing.kind).toBe("pending");

    const { paymentId, duplicate } = await recordPayment(admin, org.organizationId, { period: current(), paidOn: today(), amount: "35.000", method: "transfer", reference: "TRX-1" });
    expect(duplicate).toBe(false);
    const data = await listCompanyPayments(admin, org.organizationId);
    expect(data.billing).toEqual({ kind: "paid" });
    expect(data.payments).toHaveLength(1);
    expect(data.payments[0]).toMatchObject({ id: paymentId, amount: "35000.0000", period: current(), method: "transfer", reference: "TRX-1", voidedAt: null });

    const billing = (await listBilling(admin)).get(org.organizationId)!;
    expect(billing).toMatchObject({ lastPaidOn: today(), payments: [{ period: current(), amount: "35000.0000", paidOn: today() }] });

    const logs = await withGlobalTx((tx) => tx.select({ data: platformAuditLogs.data }).from(platformAuditLogs).where(sql`${platformAuditLogs.action} = 'platform.payment_recorded' and ${platformAuditLogs.data} ->> 'paymentId' = ${paymentId}`));
    expect(logs[0]!.data).toMatchObject({ organizationId: org.organizationId, amount: "35000.0000", period: current() });
  });

  it("los abonos se suman hasta cubrir el mes", async () => {
    const admin = await platformAdmin();
    const org = await createOrg("Cliente abonos");
    await setCompanyPlan(admin, org.organizationId, "pro");
    await recordPayment(admin, org.organizationId, { period: current(), paidOn: today(), amount: "20000", method: "cash" });
    expect((await listCompanyPayments(admin, org.organizationId)).billing).toMatchObject({ kind: "pending", amount: "15000" });
    await recordPayment(admin, org.organizationId, { period: current(), paidOn: today(), amount: "15000", method: "cash" });
    expect((await listCompanyPayments(admin, org.organizationId)).billing).toEqual({ kind: "paid" });
  });

  it("con la misma clave no duplica el pago", async () => {
    const admin = await platformAdmin();
    const org = await createOrg("Cliente doble clic");
    const key = randomUUID();
    const input = { period: current(), paidOn: today(), amount: "35000", method: "transfer", idempotencyKey: key };
    const [a, b] = await Promise.all([recordPayment(admin, org.organizationId, input), recordPayment(admin, org.organizationId, input)]);
    expect(a.paymentId).toBe(b.paymentId);
    expect([a.duplicate, b.duplicate].sort()).toEqual([false, true]);
    expect((await listCompanyPayments(admin, org.organizationId)).payments).toHaveLength(1);
  });

  it("valida el valor, el mes y la fecha", async () => {
    const admin = await platformAdmin();
    const org = await createOrg("Cliente validación");
    const base = { period: current(), paidOn: today(), amount: "35000", method: "transfer" };
    await expectReject(recordPayment(admin, org.organizationId, { ...base, amount: "0" }), /Validation/);
    await expectReject(recordPayment(admin, org.organizationId, { ...base, amount: "abc" }), /Validation/);
    await expectReject(recordPayment(admin, org.organizationId, { ...base, period: `${today().slice(0, 7)}-15` }), /Validation/);
    await expectReject(recordPayment(admin, org.organizationId, { ...base, paidOn: "2999-01-01" }), /Validation.*futura/);
    await expectReject(recordPayment(admin, org.organizationId, { ...base, method: "bitcoin" }), /Validation/);
    await expectReject(recordPayment(admin, randomUUID(), base), /NotFound/);
  });

  it("anular: deja el pago en el historial, deja de contar y no se puede anular dos veces", async () => {
    const admin = await platformAdmin();
    const org = await createOrg("Cliente anulación");
    await setCompanyPlan(admin, org.organizationId, "pro");
    const { paymentId } = await recordPayment(admin, org.organizationId, { period: current(), paidOn: today(), amount: "35000", method: "transfer" });
    await expectReject(voidPayment(admin, paymentId, ""), /Validation/);
    await voidPayment(admin, paymentId, "Lo registré en la empresa equivocada");
    const data = await listCompanyPayments(admin, org.organizationId);
    expect(data.billing.kind).toBe("pending");
    expect(data.payments[0]).toMatchObject({ id: paymentId, voidReason: "Lo registré en la empresa equivocada" });
    expect(data.payments[0]!.voidedAt).toBeInstanceOf(Date);
    expect((await listBilling(admin)).get(org.organizationId)).toMatchObject({ payments: [], lastPaidOn: null });
    await expectReject(voidPayment(admin, paymentId, "Otra vez"), /Conflict/);
  });

  it("quien no es administrador de plataforma no registra, no anula ni ve pagos", async () => {
    const admin = await platformAdmin();
    const org = await createOrg("Cliente ajeno");
    const { paymentId } = await recordPayment(admin, org.organizationId, { period: current(), paidOn: today(), amount: "35000", method: "transfer" });
    await expectReject(recordPayment(notAdmin(org), org.organizationId, { period: current(), paidOn: today(), amount: "1", method: "cash" }), /NotFound/);
    await expectReject(voidPayment(notAdmin(org), paymentId, "Intento del cliente"), /NotFound/);
    await expectReject(listCompanyPayments(notAdmin(org), org.organizationId), /NotFound/);
    await expectReject(listBilling(notAdmin(org)), /NotFound/);
  });

  it("la empresa no ve sus pagos y fijar la variable sin ser administrador no basta", async () => {
    const admin = await platformAdmin();
    const org = await createOrg("Cliente RLS cobros");
    await recordPayment(admin, org.organizationId, { period: current(), paidOn: today(), amount: "35000", method: "transfer" });
    const asTenant = await withTenantTx(org.owner, (tx) => tx.select({ id: platformPayments.id }).from(platformPayments));
    expect(asTenant).toEqual([]);
    const forged = await withGlobalTx(async (tx) => {
      await setTxSetting(tx, "app.platform_user_id", org.owner.userId);
      return tx.select({ id: platformPayments.id }).from(platformPayments);
    });
    expect(forged).toEqual([]);
    // Tampoco puede insertar uno falso a nombre de su empresa.
    await expectPgError(
      withTenantTx(org.owner, (tx) => tx.insert(platformPayments).values({ organizationId: org.organizationId, amount: "35000", period: current(), paidOn: today(), method: "cash", recordedBy: org.owner.userId })),
      "42501",
    );
  });

  it("solo inserción: la aplicación no borra ni cambia montos, y el dueño de la base tampoco", async () => {
    const admin = await platformAdmin();
    const org = await createOrg("Cliente inmutable");
    const { paymentId } = await recordPayment(admin, org.organizationId, { period: current(), paidOn: today(), amount: "35000", method: "transfer" });
    const asAdminTx = <T,>(fn: Parameters<typeof withGlobalTx<T>>[0]) =>
      withGlobalTx(async (tx) => {
        await setTxSetting(tx, "app.platform_user_id", admin.userId);
        return fn(tx);
      });
    await expectPgError(asAdminTx((tx) => tx.execute(sql`update platform_payments set amount = 1 where id = ${paymentId}`)), "42501");
    await expectPgError(asAdminTx((tx) => tx.execute(sql`delete from platform_payments where id = ${paymentId}`)), "42501");

    // El dueño también pasa por RLS (FORCE): fija la variable del administrador en cada transacción.
    await asOwner(async (c) => {
      const run = async (q: string) => {
        await c.query("begin");
        try {
          await c.query("select set_config('app.platform_user_id', $1, true)", [admin.userId]);
          const r = await c.query(q, [paymentId]);
          await c.query("commit");
          return r;
        } catch (err) {
          await c.query("rollback");
          throw err;
        }
      };
      await expect(run("update platform_payments set amount = 1 where id = $1")).rejects.toThrow(/solo se puede anular/);
      await expect(run("delete from platform_payments where id = $1")).rejects.toThrow(/solo inserción/);
      expect((await run("update platform_payments set voided_at = now(), voided_by = recorded_by, void_reason = 'prueba' where id = $1")).rowCount).toBe(1);
      await expect(run("update platform_payments set voided_at = null, voided_by = null, void_reason = null where id = $1")).rejects.toThrow(/solo se puede anular/);
    });
  });
});
