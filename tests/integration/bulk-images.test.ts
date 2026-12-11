import { describe, expect, it } from "vitest";
import { fileStem, matchImageFiles, matchKeys } from "@/server/modules/catalog/bulk-images";
import { addProductImage, addProductImageInBatch, listProductImages } from "@/server/modules/catalog/images";
import { createProduct } from "@/server/modules/catalog/service";
import type { TenantContext } from "@/server/platform/context";
import { createOrg, expectReject, memberCtx } from "./helpers";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005fe02fe0dd8e9a20000000049454e44ae426082", "hex");
const file = (name = "foto.png") => new File([new Uint8Array(PNG)], name, { type: "image/png" });
const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();

async function product(ctx: TenantContext, sku: string, barcode?: string) {
  return (await createProduct(ctx, { name: `Producto ${sku}`, variants: [{ sku, barcode, costPrice: "1", salePrice: "2", lowStockThreshold: "0" }] }))!;
}

describe("nombres de archivo", () => {
  it("quita carpeta y extensión, y prueba también sin el número de copia", () => {
    expect(fileStem("fotos/Barriera/DRA-LASH-BOOST-SERUM.jpg")).toBe("DRA-LASH-BOOST-SERUM");
    expect(matchKeys("DRA-LASH-BOOST-SERUM.jpg")).toEqual(["dra-lash-boost-serum"]);
    expect(matchKeys("DRA-LASH-BOOST-SERUM_2.jpg")).toEqual(["dra-lash-boost-serum_2", "dra-lash-boost-serum"]);
    expect(matchKeys("DRA-LASH-BOOST-SERUM (3).webp")).toEqual(["dra-lash-boost-serum (3)", "dra-lash-boost-serum"]);
    // Un número largo es parte de la referencia, no una copia.
    expect(matchKeys("DRA-PDRN-REJU-5000.jpg")).toEqual(["dra-pdrn-reju-5000"]);
  });
});

describe("fotos en lote", () => {
  it("empareja por referencia (sin importar mayúsculas), por copia numerada y por código de barras", async () => {
    const org = await createOrg("Fotos en lote");
    const sku = `SERUM-${uniq()}`;
    const barcode = `770${Date.now()}`;
    const a = await product(org.owner, sku);
    const b = await product(org.owner, `CREMA-${uniq()}`, barcode);
    await addProductImage(org.owner, b, file());
    const { matches: r } = await matchImageFiles(org.owner, [`${sku.toLowerCase()}.jpg`, `${sku}_2.png`, `${sku} (3).webp`, `${barcode}.jpg`, "NO-EXISTE.jpg", "notas.txt"]);
    expect(r.map((m) => [m.status, m.status === "match" ? m.productId : null])).toEqual([
      ["match", a],
      ["match", a],
      ["match", a],
      ["match", b],
      ["no_match", null],
      ["not_image", null],
    ]);
    expect(r[0]).toMatchObject({ sku, existingImages: 0, by: "sku" });
    expect(r[3]).toMatchObject({ existingImages: 1, by: "barcode" });
  });

  it("no ve productos de otra empresa", async () => {
    const mine = await createOrg("Lote propia");
    const other = await createOrg("Lote ajena");
    const sku = `AJENO-${uniq()}`;
    await product(other.owner, sku);
    expect((await matchImageFiles(mine.owner, [`${sku}.jpg`])).matches).toEqual([{ name: `${sku}.jpg`, status: "no_match" }]);
  });

  it("exige permiso para editar el catálogo y valida el tamaño del lote", async () => {
    const org = await createOrg("Lote permisos");
    const viewer = await memberCtx(org, "viewer");
    await expectReject(matchImageFiles(viewer, ["X.jpg"]), /Forbidden/);
    await expectReject(matchImageFiles(org.owner, []), /Validation/);
    await expectReject(matchImageFiles(org.owner, Array.from({ length: 501 }, (_, i) => `${i}.jpg`)), /Validation/);
    const id = await product(org.owner, `P-${uniq()}`);
    await expectReject(addProductImageInBatch(viewer, id, file()), /Forbidden/);
  });

  it("«solo sin foto» respeta las fotos previas y deja pasar varias fotos del mismo lote", async () => {
    const org = await createOrg("Lote saltar");
    const withPhoto = await product(org.owner, `CON-${uniq()}`);
    const without = await product(org.owner, `SIN-${uniq()}`);
    const previous = await addProductImage(org.owner, withPhoto, file());
    const { at: batchAt } = await matchImageFiles(org.owner, ["x.png"]);

    expect(await addProductImageInBatch(org.owner, withPhoto, file(), { skipIfImagesBefore: batchAt })).toBeNull();
    const first = await addProductImageInBatch(org.owner, without, file("a.png"), { skipIfImagesBefore: batchAt });
    const second = await addProductImageInBatch(org.owner, without, file("a_2.png"), { skipIfImagesBefore: batchAt });
    expect(first && second).toBeTruthy();

    expect((await listProductImages(org.owner, withPhoto)).map((i) => i.id)).toEqual([previous]);
    expect((await listProductImages(org.owner, without)).map((i) => [i.id, i.isPrimary])).toEqual([
      [first, true],
      [second, false],
    ]);
    // Sin la opción, se agrega aunque ya tenga fotos.
    expect(await addProductImageInBatch(org.owner, withPhoto, file())).toBeTruthy();
    expect(await listProductImages(org.owner, withPhoto)).toHaveLength(2);
  });
});
