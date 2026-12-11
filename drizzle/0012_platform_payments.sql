CREATE TABLE "platform_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"amount" numeric(20, 4) NOT NULL,
	"period" date NOT NULL,
	"paid_on" date NOT NULL,
	"method" text NOT NULL,
	"reference" text,
	"note" text,
	"recorded_by" uuid NOT NULL,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	CONSTRAINT "platform_payments_amount_ck" CHECK ("platform_payments"."amount" > 0),
	CONSTRAINT "platform_payments_period_ck" CHECK (extract(day from "platform_payments"."period") = 1),
	CONSTRAINT "platform_payments_method_ck" CHECK ("platform_payments"."method" in ('transfer','cash','card','other')),
	CONSTRAINT "platform_payments_void_ck" CHECK (("platform_payments"."voided_at" is null) = ("platform_payments"."voided_by" is null) and ("platform_payments"."voided_at" is null) = ("platform_payments"."void_reason" is null))
);
--> statement-breakpoint
ALTER TABLE "platform_payments" ADD CONSTRAINT "platform_payments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_payments" ADD CONSTRAINT "platform_payments_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_payments" ADD CONSTRAINT "platform_payments_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "platform_payments_org_period_idx" ON "platform_payments" USING btree ("organization_id","period");--> statement-breakpoint
CREATE UNIQUE INDEX "platform_payments_idem_uq" ON "platform_payments" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
-- Seguridad de los cobros: solo administradores de plataforma (la misma variable app.platform_user_id de 0009),
-- revalidada contra platform_admins y la cuenta activa. Las empresas no ven sus filas.
ALTER TABLE "platform_payments" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "platform_payments" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY platform_payments_admin ON platform_payments USING (
  EXISTS (
    SELECT 1 FROM platform_admins pa
    JOIN users u ON u.id = pa.user_id
    WHERE pa.user_id = NULLIF(current_setting('app.platform_user_id', true), '')::uuid AND u.is_active
  )
) WITH CHECK (
  EXISTS (
    SELECT 1 FROM platform_admins pa
    JOIN users u ON u.id = pa.user_id
    WHERE pa.user_id = NULLIF(current_setting('app.platform_user_id', true), '')::uuid AND u.is_active
  )
);
--> statement-breakpoint
-- Solo inserción: la aplicación puede insertar y, como única modificación, anular (columnas voided_*).
REVOKE UPDATE, DELETE, TRUNCATE ON "platform_payments" FROM inventoryos_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON "platform_payments" TO inventoryos_app;
--> statement-breakpoint
GRANT UPDATE ("voided_at", "voided_by", "void_reason") ON "platform_payments" TO inventoryos_app;
--> statement-breakpoint
-- También para el dueño del esquema: nada se borra, y un pago se anula una sola vez sin cambiar sus datos.
CREATE OR REPLACE FUNCTION platform_payments_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'platform_payments es de solo inserción' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.voided_at IS NOT NULL OR NEW.voided_at IS NULL
     OR (to_jsonb(NEW) - 'voided_at' - 'voided_by' - 'void_reason') <> (to_jsonb(OLD) - 'voided_at' - 'voided_by' - 'void_reason') THEN
    RAISE EXCEPTION 'Un pago solo se puede anular, una vez' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER platform_payments_guard BEFORE UPDATE OR DELETE ON platform_payments FOR EACH ROW EXECUTE FUNCTION platform_payments_guard();
--> statement-breakpoint
CREATE TRIGGER platform_payments_no_truncate BEFORE TRUNCATE ON platform_payments FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
