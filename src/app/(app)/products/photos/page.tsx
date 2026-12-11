import { BulkImageUpload } from "@/components/bulk-image-upload";
import { Card, PageHeader } from "@/components/ui";
import { requirePagePermission } from "@/server/auth/page";
import { requireContext } from "@/server/auth/session";
import { MAX_BATCH_FILES, MAX_IMAGES_PER_PRODUCT } from "@/server/modules/catalog/bulk-images";

export const metadata = { title: "Subir fotos en lote" };

export default async function BulkPhotosPage() {
  const { ctx } = await requireContext();
  requirePagePermission(ctx, "catalog.write");
  return (
    <>
      <PageHeader title="Subir fotos en lote" back={{ href: "/products", label: "Productos" }} />
      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <Card>
          <BulkImageUpload />
        </Card>
        <Card title="Cómo funciona">
          <ul className="list-disc space-y-2 pl-5 text-sm">
            <li>
              Nombra cada foto con la <strong>referencia (SKU)</strong> o el <strong>código de barras</strong> del producto, por ejemplo <code>DRA-LASH-BOOST-SERUM.jpg</code>. Mayúsculas y minúsculas da igual.
            </li>
            <li>
              Para varias fotos del mismo producto agrega un número: <code>DRA-LASH-BOOST-SERUM_2.jpg</code> o <code>DRA-LASH-BOOST-SERUM (2).jpg</code>. La primera queda como principal si el producto no tenía fotos.
            </li>
            <li>Antes de subir ves a qué producto va cada foto; las que no coinciden no se suben.</li>
            <li>JPG, PNG o WEBP. Las fotos de más de 2 MB se achican solas antes de subirlas.</li>
            <li>
              Hasta {MAX_BATCH_FILES} fotos por lote y {MAX_IMAGES_PER_PRODUCT} por producto.
            </li>
          </ul>
        </Card>
      </div>
    </>
  );
}
