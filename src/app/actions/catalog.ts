"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/lib/action-state";
import { formToObject, jsonField, withContext } from "@/server/actions/run";
import { importProductRows, type ImportResult } from "@/server/modules/catalog/csv";
import { addProductImage, addProductImageInBatch, deleteProductImage, moveProductImage, setPrimaryImage, updateImageAlt } from "@/server/modules/catalog/images";
import { matchImageFiles, type FileMatch } from "@/server/modules/catalog/bulk-images";
import {
  createBrand,
  createCategory,
  createProductWithVariants,
  getProduct,
  createTaxRate,
  deleteBrand,
  deleteCategory,
  deleteTaxRate,
  setDefaultTaxRate,
  setProductStatus,
  updateProduct,
} from "@/server/modules/catalog/service";
import { postManualDocument } from "@/server/modules/inventory/service";
import { listLocationOptions } from "@/server/modules/warehouses/service";
import { can } from "@/server/platform/permissions";
import { normalizeNumber } from "@/lib/parse-number";
import { ValidationError } from "@/server/platform/errors";

function productPayload(form: FormData) {
  const data = formToObject(form);
  const empty = (v?: string) => (v ? v : null);
  return {
    name: data.name,
    description: data.description,
    categoryId: empty(data.categoryId),
    brandId: empty(data.brandId),
    categoryName: empty(data.categoryName),
    brandName: empty(data.brandName),
    taxRateId: empty(data.taxRateId),
    supplierName: empty(data.supplierName),
    retailMargin: data.retailMargin ?? "",
    wholesaleMargin: data.wholesaleMargin ?? "",
    acceptBelowCost: data.acceptBelowCost === "on",
    priceReason: empty(data.priceReason),
    unit: data.unit || "unidad",
    attributes: jsonField(form, "attributes") ?? {},
    options: jsonField(form, "options") ?? [],
    variants: jsonField(form, "variants") ?? [],
  };
}

/** Fotos nuevas del formulario (campo «image», varias permitidas). Ya no se borra nada a partir de datos del formulario. */
async function maybeSaveImages(form: FormData, ctx: Parameters<typeof addProductImage>[0], productId: string) {
  for (const file of form.getAll("image")) {
    if (file instanceof File && file.size > 0) await addProductImage(ctx, productId, file);
  }
}

export async function createProductAction(_: ActionState, form: FormData): Promise<ActionState> {
  const payload = productPayload(form);
  const r = await withContext(async (ctx) => {
    const { productId, variantIds } = await createProductWithVariants(ctx, payload);
    await maybeSaveImages(form, ctx, productId);
    // Cantidad inicial opcional: se registra como ingreso de mercancía en la bodega principal.
    const variants = (payload.variants as { initialStock?: string }[]) ?? [];
    const lines = variants
      .map((v, i) => ({ variantId: variantIds[i]!, quantity: normalizeNumber(v.initialStock ?? "") ?? "0", raw: v }))
      .filter((l) => l.variantId && Number(l.quantity) > 0);
    let stockNote = "";
    if (lines.length) {
      if (!can(ctx, "inventory.write")) stockNote = "&stock=sin-permiso";
      else {
        const product = await getProduct(ctx, productId);
        const loc = (await listLocationOptions(ctx)).find((l) => l.isDefault && l.warehouseIsDefault);
        if (loc) {
          await postManualDocument(ctx, {
            type: "receipt",
            locationId: loc.id,
            reason: "Inventario inicial al crear el producto",
            lines: lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity, unitCost: product.variants.find((v) => v.id === l.variantId)?.costPrice ?? "0" })),
          });
        }
      }
    }
    return { productId, stockNote };
  });
  if (!r.ok) return r.state;
  revalidatePath("/products");
  redirect(`/products/${r.value.productId}?created=1${r.value.stockNote}`);
}

export async function updateProductAction(_: ActionState, form: FormData): Promise<ActionState> {
  const productId = String(form.get("productId") ?? "");
  const r = await withContext(async (ctx) => {
    await updateProduct(ctx, productId, productPayload(form));
    await maybeSaveImages(form, ctx, productId);
  });
  if (!r.ok) return r.state;
  revalidatePath(`/products/${productId}`);
  redirect(`/products/${productId}?saved=1`);
}

export async function setProductStatusAction(_: ActionState, form: FormData): Promise<ActionState> {
  const productId = String(form.get("productId") ?? "");
  const status = form.get("status") === "archived" ? "archived" : "active";
  const r = await withContext((ctx) => setProductStatus(ctx, productId, status));
  if (!r.ok) return r.state;
  revalidatePath(`/products/${productId}`);
  return { ok: true, message: status === "archived" ? "Producto archivado." : "Producto restaurado.", at: Date.now() };
}

/**
 * Un lote de la importación por partes (el navegador lee el archivo y envía lotes de hasta 200 filas).
 * Con dryRun valida contra la base sin guardar; sin dryRun aplica el lote en una transacción.
 */
export async function importChunkAction(input: { rows: Record<string, string>[]; firstLine: number; dryRun: boolean; acceptBelowCost: boolean }): Promise<{ ok: true; result: ImportResult } | { ok: false; error: string }> {
  const r = await withContext((ctx) => importProductRows(ctx, input.rows, { dryRun: input.dryRun, firstLine: input.firstLine, acceptBelowCost: input.acceptBelowCost }));
  if (!r.ok) return { ok: false, error: r.state.error ?? "No se pudo procesar el lote." };
  if (!input.dryRun && r.value.applied) revalidatePath("/products");
  return { ok: true, result: r.value };
}

// ---------- Fotos ----------

function imageAction(fn: (ctx: Parameters<typeof addProductImage>[0], form: FormData) => Promise<unknown>, message: string) {
  return async (_: ActionState, form: FormData): Promise<ActionState> => {
    const r = await withContext((ctx) => fn(ctx, form));
    if (!r.ok) return r.state;
    revalidatePath(`/products/${String(form.get("productId") ?? "")}`);
    return { ok: true, message, at: Date.now() };
  };
}

export const addImagesAction = imageAction(async (ctx, f) => {
  const files = f.getAll("images").filter((x): x is File => x instanceof File && x.size > 0);
  if (!files.length) throw new ValidationError("Selecciona al menos una foto.", { images: ["Selecciona una foto."] });
  for (const file of files) await addProductImage(ctx, String(f.get("productId") ?? ""), file, String(f.get("altText") ?? ""));
}, "Fotos agregadas.");
export const setPrimaryImageAction = imageAction((ctx, f) => setPrimaryImage(ctx, String(f.get("imageId") ?? "")), "Foto principal actualizada.");
export const moveImageAction = imageAction((ctx, f) => moveProductImage(ctx, String(f.get("imageId") ?? ""), f.get("direction") === "up" ? "up" : "down"), "Orden actualizado.");
export const updateImageAltAction = imageAction((ctx, f) => updateImageAlt(ctx, String(f.get("imageId") ?? ""), f.get("altText")), "Descripción guardada.");
export const deleteImageAction = imageAction((ctx, f) => deleteProductImage(ctx, String(f.get("imageId") ?? "")), "Foto eliminada.");

// ---------- Categorías, marcas e impuestos ----------

function simple(fn: (ctx: Parameters<typeof createCategory>[0], form: FormData) => Promise<unknown>, message: string) {
  return async (_: ActionState, form: FormData): Promise<ActionState> => {
    const r = await withContext((ctx) => fn(ctx, form));
    if (!r.ok) return r.state;
    revalidatePath("/settings/catalog");
    return { ok: true, message, at: Date.now() };
  };
}

export const createCategoryAction = simple((ctx, f) => createCategory(ctx, formToObject(f)), "Categoría creada.");
export const deleteCategoryAction = simple((ctx, f) => deleteCategory(ctx, String(f.get("id"))), "Categoría eliminada.");
export const createBrandAction = simple((ctx, f) => createBrand(ctx, formToObject(f)), "Marca creada.");
export const deleteBrandAction = simple((ctx, f) => deleteBrand(ctx, String(f.get("id"))), "Marca eliminada.");
export const createTaxRateAction = simple(
  (ctx, f) => createTaxRate(ctx, { name: f.get("name"), rate: f.get("rate"), isDefault: f.get("isDefault") === "on" }),
  "Impuesto creado.",
);
export const setDefaultTaxRateAction = simple((ctx, f) => setDefaultTaxRate(ctx, String(f.get("id"))), "Impuesto predeterminado actualizado.");
export const deleteTaxRateAction = simple((ctx, f) => deleteTaxRate(ctx, String(f.get("id"))), "Impuesto eliminado.");

// ---------- Fotos en lote ----------

export async function matchImageFilesAction(names: string[]): Promise<{ ok: true; matches: FileMatch[]; at: string } | { ok: false; error: string }> {
  const r = await withContext((ctx) => matchImageFiles(ctx, names));
  if (!r.ok) return { ok: false, error: r.state.error ?? "No se pudieron revisar las fotos." };
  // «at» marca el inicio del lote: con «solo productos sin foto» se omiten los que ya tenían fotos antes de este momento.
  return { ok: true, matches: r.value.matches, at: r.value.at.toISOString() };
}

export async function uploadBatchImageAction(form: FormData): Promise<{ ok: true; status: "added" | "skipped" } | { ok: false; error: string }> {
  const r = await withContext(async (ctx) => {
    const file = form.get("image");
    if (!(file instanceof File) || file.size === 0) throw new ValidationError("Falta la foto.");
    const at = String(form.get("skipIfImagesBefore") ?? "");
    const before = at ? new Date(at) : undefined;
    if (before && Number.isNaN(before.getTime())) throw new ValidationError("Fecha del lote inválida.");
    return addProductImageInBatch(ctx, String(form.get("productId") ?? ""), file, { skipIfImagesBefore: before });
  });
  if (!r.ok) return { ok: false, error: r.state.error ?? "No se pudo subir la foto." };
  return { ok: true, status: r.value ? "added" : "skipped" };
}

export async function finishImageBatchAction() {
  revalidatePath("/products", "layout");
}
