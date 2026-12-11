"use client";

import { useActionState, useEffect, useId, useRef, useState } from "react";
import { recordPaymentAction } from "@/app/actions/platform";
import { initialState, type ActionState } from "@/lib/action-state";
import { Alert, buttonClass, cx, inputClass } from "./ui";

export const PAYMENT_METHOD_LABELS: Record<string, string> = { transfer: "Transferencia", cash: "Efectivo", card: "Tarjeta", other: "Otro" };

const newKey = () => crypto.randomUUID();

/**
 * Registrar un pago de la suscripción. Los campos son controlados para que un error no borre lo escrito, y la clave de
 * idempotencia evita duplicar el pago si se envía dos veces; se renueva solo cuando el pago queda registrado.
 */
export function RecordPaymentButton({
  organizationId,
  companyName,
  defaultAmount,
  defaultPeriod,
  periods,
  today,
  variant = "secondary",
}: {
  organizationId: string;
  companyName: string;
  defaultAmount: string;
  defaultPeriod: string;
  periods: { value: string; label: string }[];
  today: string;
  variant?: "primary" | "secondary";
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const fieldId = useId();
  const [state, action, pending] = useActionState<ActionState, FormData>(recordPaymentAction, initialState);
  const blank = { period: defaultPeriod, paidOn: today, amount: defaultAmount, method: "transfer", reference: "", note: "", idempotencyKey: "" };
  const [values, setValues] = useState(blank);
  const set = (k: keyof typeof blank) => (e: { target: { value: string } }) => setValues((v) => ({ ...v, [k]: e.target.value }));

  useEffect(() => {
    if (state.ok) ref.current?.close();
  }, [state]);

  const open = () => {
    // Cada apertura es un pago nuevo, con su propia clave de idempotencia.
    setValues({ ...blank, idempotencyKey: newKey() });
    ref.current?.showModal();
  };
  const err = (k: string) => state.fieldErrors?.[k]?.[0];

  return (
    <>
      <button type="button" className={buttonClass(variant, "sm")} onClick={open}>
        Registrar pago
      </button>
      {state.ok && state.message && <p className="text-xs text-success" role="status">{state.message}</p>}
      <dialog ref={ref} className="m-auto w-[min(92vw,480px)] rounded-xl border border-border bg-surface p-0 text-left text-ink shadow-xl">
        <form action={action} className="space-y-4 p-5">
          <h2 className="text-lg font-semibold">Pago de {companyName}</h2>
          <input type="hidden" name="organizationId" value={organizationId} />
          <input type="hidden" name="idempotencyKey" value={values.idempotencyKey} />
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor={`${fieldId}-period`} className="mb-1 block text-sm font-medium">
                Mes que paga
              </label>
              <select id={`${fieldId}-period`} name="period" value={values.period} onChange={set("period")} className={inputClass}>
                {periods.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
              {err("period") && <p className="mt-1 text-xs text-danger">{err("period")}</p>}
            </div>
            <div>
              <label htmlFor={`${fieldId}-paidOn`} className="mb-1 block text-sm font-medium">
                Fecha del pago
              </label>
              <input id={`${fieldId}-paidOn`} name="paidOn" type="date" max={today} value={values.paidOn} onChange={set("paidOn")} required className={inputClass} />
              {err("paidOn") && <p className="mt-1 text-xs text-danger">{err("paidOn")}</p>}
            </div>
            <div>
              <label htmlFor={`${fieldId}-amount`} className="mb-1 block text-sm font-medium">
                Valor
              </label>
              <input id={`${fieldId}-amount`} name="amount" inputMode="decimal" value={values.amount} onChange={set("amount")} required autoComplete="off" className={inputClass} />
              {err("amount") && <p className="mt-1 text-xs text-danger">{err("amount")}</p>}
            </div>
            <div>
              <label htmlFor={`${fieldId}-method`} className="mb-1 block text-sm font-medium">
                Cómo pagó
              </label>
              <select id={`${fieldId}-method`} name="method" value={values.method} onChange={set("method")} className={inputClass}>
                {Object.entries(PAYMENT_METHOD_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label htmlFor={`${fieldId}-reference`} className="mb-1 block text-sm font-medium">
              Referencia <span className="font-normal text-muted">(opcional, p. ej. número de la transferencia)</span>
            </label>
            <input id={`${fieldId}-reference`} name="reference" maxLength={120} value={values.reference} onChange={set("reference")} autoComplete="off" className={inputClass} />
          </div>
          <div>
            <label htmlFor={`${fieldId}-note`} className="mb-1 block text-sm font-medium">
              Nota <span className="font-normal text-muted">(opcional)</span>
            </label>
            <textarea id={`${fieldId}-note`} name="note" maxLength={300} value={values.note} onChange={set("note")} className={cx(inputClass, "h-auto min-h-16 py-2")} />
          </div>
          {/* Si el error es de un campo, ya se muestra junto a él. */}
          {state.error && !Object.keys(state.fieldErrors ?? {}).length && <Alert>{state.error}</Alert>}
          <div className="flex justify-end gap-2">
            <button type="button" className={buttonClass("secondary")} onClick={() => ref.current?.close()}>
              Cancelar
            </button>
            <button type="submit" className={buttonClass("primary")} disabled={pending}>
              {pending ? "Guardando…" : "Guardar pago"}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
