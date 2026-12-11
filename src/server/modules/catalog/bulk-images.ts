import "server-only";
import { and, count, eq, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { productImages, products, productVariants } from "../../db/schema";
import { withTenantTx } from "../../db/tx";
import type { TenantContext } from "../../platform/context";
import { ValidationError } from "../../platform/errors";
import { requirePermission } from "../../platform/permissions";
import { MAX_IMAGES_PER_PRODUCT } from "./images";

// Subida de fotos en lote: cada archivo se asigna al producto cuya referencia (SKU) o código de barras coincide
// con el nombre del archivo. «DRA-LASH-BOOST-SERUM.jpg», «dra-lash-boost-serum_2.png» y «DRA-LASH-BOOST-SERUM (3).webp»
// van al mismo producto. Aquí solo se empareja; la subida de cada archivo usa addProductImageInBatch.

export const MAX_BATCH_FILES = 500;
export const IMAGE_EXTENSIONS = ["jpg", "jpeg", "png", "webp"] as const;

/** Nombre sin carpeta ni extensión, sin espacios sobrantes. */
export function fileStem(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  return base.replace(/\.[a-z0-9]{2,5}$/i, "").trim();
}

/**
 * Claves con las que se busca el producto, de la más exacta a la más flexible:
 * el nombre tal cual y, si termina en un número de copia («_2», «-3», « (4)»), también sin él.
 */
export function matchKeys(name: string): string[] {
  const stem = fileStem(name).toLowerCase();
  if (!stem) return [];
  const keys = [stem];
  const stripped = stem.replace(/\s*\(\d{1,2}\)$/, "").replace(/[\s_-]+\d{1,2}$/, "").trim();
  if (stripped && stripped !== stem) keys.push(stripped);
  return keys;
}

export type FileMatch =
  | { name: string; status: "match"; productId: string; productName: string; sku: string; existingImages: number; by: "sku" | "barcode" }
  | { name: string; status: "no_match" }
  | { name: string; status: "not_image" };

const namesSchema = z.array(z.string().min(1).max(255)).min(1, "Selecciona al menos una foto.").max(MAX_BATCH_FILES, `Máximo ${MAX_BATCH_FILES} fotos por lote.`);

/**
 * Empareja nombres de archivo con productos de la empresa (solo lectura; aislado por RLS).
 * «at» es la hora de la base de datos al revisar: marca el inicio del lote para «solo productos sin foto».
 */
export async function matchImageFiles(ctx: TenantContext, rawNames: unknown): Promise<{ matches: FileMatch[]; at: Date }> {
  const { rows: [clock] } = await withTenantTx(ctx, (tx) => tx.execute<{ at: string | Date }>(sql`select now() as at`));
  const at = new Date(clock!.at);
  return { matches: await matchNames(ctx, rawNames), at };
}

async function matchNames(ctx: TenantContext, rawNames: unknown): Promise<FileMatch[]> {
  requirePermission(ctx, "catalog.write");
  const parsed = namesSchema.safeParse(rawNames);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]!.message);
  const names = parsed.data;
  const isImage = (n: string) => new RegExp(`\\.(${IMAGE_EXTENSIONS.join("|")})$`, "i").test(n);
  const keys = [...new Set(names.filter(isImage).flatMap(matchKeys))];
  if (!keys.length) return names.map((name) => ({ name, status: isImage(name) ? "no_match" : "not_image" }));

  const rows = await withTenantTx(ctx, (tx) =>
    tx
      .select({ productId: products.id, productName: products.name, sku: productVariants.sku, barcode: productVariants.barcode })
      .from(productVariants)
      .innerJoin(products, and(eq(products.organizationId, productVariants.organizationId), eq(products.id, productVariants.productId)))
      .where(or(inArray(sql`lower(${productVariants.sku})`, keys), inArray(sql`lower(${productVariants.barcode})`, keys))),
  );
  const bySku = new Map(rows.map((r) => [r.sku.toLowerCase(), r]));
  const byBarcode = new Map(rows.filter((r) => r.barcode).map((r) => [r.barcode!.toLowerCase(), r]));
  const productIds = [...new Set(rows.map((r) => r.productId))];
  const counts = productIds.length
    ? await withTenantTx(ctx, (tx) =>
        tx
          .select({ productId: productImages.productId, n: count() })
          .from(productImages)
          .where(inArray(productImages.productId, productIds))
          .groupBy(productImages.productId),
      )
    : [];
  const imagesOf = new Map(counts.map((c) => [c.productId, c.n]));

  return names.map((name): FileMatch => {
    if (!isImage(name)) return { name, status: "not_image" };
    for (const key of matchKeys(name)) {
      const sku = bySku.get(key);
      const hit = sku ?? byBarcode.get(key);
      if (hit) return { name, status: "match", productId: hit.productId, productName: hit.productName, sku: hit.sku, existingImages: imagesOf.get(hit.productId) ?? 0, by: sku ? "sku" : "barcode" };
    }
    return { name, status: "no_match" };
  });
}

export { MAX_IMAGES_PER_PRODUCT };
