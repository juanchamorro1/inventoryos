"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/lib/action-state";
import { toErrorState } from "@/server/actions/run";
import { getSession, requestMeta } from "@/server/auth/session";
import { clearActiveOrganization, setActiveOrganization } from "@/server/modules/auth/service";
import { resetLink } from "@/server/modules/auth/recovery";
import { env } from "@/server/env";
import { archiveCompany, blockUser, changeCompanyOwner, createCompany, joinCompanySupport, leaveCompanySupport, issuePasswordResetLink, recordPayment, reissueOwnerInvitation, requirePlatformAdmin, restoreCompany, revokeUserSessions, setCompanyPlan, unblockUser, voidPayment } from "@/server/modules/platform/service";
import { formToObject } from "@/server/actions/run";

// Acciones de plataforma. La autorización se verifica en el servicio (requirePlatformAdmin + revalidación en la transacción).

async function platformContext() {
  const { ip } = await requestMeta();
  return requirePlatformAdmin(await getSession(), ip);
}

async function run(fn: () => Promise<string>): Promise<ActionState> {
  try {
    const message = await fn();
    revalidatePath("/platform");
    return { ok: true, message, at: Date.now() };
  } catch (err) {
    return toErrorState(err);
  }
}

export async function blockUserAction(_: ActionState, form: FormData): Promise<ActionState> {
  return run(async () => {
    await blockUser(await platformContext(), form.get("userId"), form.get("reason"));
    return "Cuenta bloqueada. Se cerraron todas sus sesiones.";
  });
}

export async function unblockUserAction(_: ActionState, form: FormData): Promise<ActionState> {
  return run(async () => {
    await unblockUser(await platformContext(), form.get("userId"));
    return "Cuenta desbloqueada. Deberá iniciar sesión de nuevo.";
  });
}

export async function setCompanyPlanAction(_: ActionState, form: FormData): Promise<ActionState> {
  return run(async () => {
    await setCompanyPlan(await platformContext(), form.get("organizationId"), form.get("plan"));
    return "Plan actualizado.";
  });
}

export async function archiveCompanyAction(_: ActionState, form: FormData): Promise<ActionState> {
  return run(async () => {
    await archiveCompany(await platformContext(), form.get("organizationId"), { confirmName: form.get("confirmName"), reason: form.get("reason") });
    return "Empresa eliminada. Puedes restaurarla desde la lista.";
  });
}

export async function restoreCompanyAction(_: ActionState, form: FormData): Promise<ActionState> {
  return run(async () => {
    await restoreCompany(await platformContext(), form.get("organizationId"));
    return "Empresa restaurada.";
  });
}

export async function joinCompanySupportAction(_: ActionState, form: FormData): Promise<ActionState> {
  const organizationId = String(form.get("organizationId") ?? "");
  try {
    await joinCompanySupport(await platformContext(), organizationId, form.get("reason"));
    const session = await getSession();
    if (session) await setActiveOrganization(session, organizationId);
  } catch (err) {
    return toErrorState(err);
  }
  redirect("/dashboard");
}

export async function leaveCompanySupportAction(_: ActionState, form: FormData): Promise<ActionState> {
  const organizationId = String(form.get("organizationId") ?? "");
  try {
    await leaveCompanySupport(await platformContext(), organizationId);
    const session = await getSession();
    if (session) await clearActiveOrganization(session, organizationId);
  } catch (err) {
    return toErrorState(err);
  }
  redirect("/platform");
}

export async function changeOwnerAction(_: ActionState, form: FormData): Promise<ActionState<{ link: string; email: string }>> {
  try {
    const result = await changeCompanyOwner(await platformContext(), form.get("organizationId"), formToObject(form));
    revalidatePath("/platform");
    if (result.status === "changed") return { ok: true, message: "Dueño actualizado.", at: Date.now() };
    return { ok: true, data: { link: `${env().APP_URL}/invite/${result.token}`, email: result.email }, at: Date.now() };
  } catch (err) {
    return toErrorState(err) as ActionState<{ link: string; email: string }>;
  }
}

export async function revokeUserSessionsAction(_: ActionState, form: FormData): Promise<ActionState> {
  return run(async () => {
    const n = await revokeUserSessions(await platformContext(), form.get("userId"));
    return n === 1 ? "Se cerró 1 sesión." : `Se cerraron ${n} sesiones.`;
  });
}

export async function issueResetLinkAction(_: ActionState, form: FormData): Promise<ActionState<{ link: string }>> {
  try {
    const { token } = await issuePasswordResetLink(await platformContext(), form.get("userId"));
    revalidatePath("/platform");
    return { ok: true, data: { link: resetLink(token) }, at: Date.now() };
  } catch (err) {
    return toErrorState(err) as ActionState<{ link: string }>;
  }
}

export async function createCompanyAction(_: ActionState, form: FormData): Promise<ActionState<{ link: string; email: string }>> {
  try {
    const d = formToObject(form);
    const { token } = await createCompany(await platformContext(), d);
    revalidatePath("/platform");
    return { ok: true, data: { link: `${env().APP_URL}/invite/${token}`, email: (d.ownerEmail ?? "").trim().toLowerCase() }, at: Date.now() };
  } catch (err) {
    return toErrorState(err) as ActionState<{ link: string; email: string }>;
  }
}

export async function reissueOwnerAction(_: ActionState, form: FormData): Promise<ActionState<{ link: string; email: string }>> {
  try {
    const { token, email } = await reissueOwnerInvitation(await platformContext(), form.get("organizationId"));
    revalidatePath("/platform");
    return { ok: true, data: { link: `${env().APP_URL}/invite/${token}`, email }, at: Date.now() };
  } catch (err) {
    return toErrorState(err) as ActionState<{ link: string; email: string }>;
  }
}

export async function recordPaymentAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    const { duplicate } = await recordPayment(await platformContext(), form.get("organizationId"), formToObject(form));
    revalidatePath("/platform", "layout");
    return { ok: true, message: duplicate ? "Ese pago ya estaba registrado." : "Pago registrado.", at: Date.now() };
  } catch (err) {
    return toErrorState(err);
  }
}

export async function voidPaymentAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    await voidPayment(await platformContext(), form.get("paymentId"), form.get("reason"));
    revalidatePath("/platform", "layout");
    return { ok: true, message: "Pago anulado.", at: Date.now() };
  } catch (err) {
    return toErrorState(err);
  }
}
