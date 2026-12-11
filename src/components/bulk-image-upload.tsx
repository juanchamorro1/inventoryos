"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { finishImageBatchAction, matchImageFilesAction, uploadBatchImageAction } from "@/app/actions/catalog";
import type { FileMatch } from "@/server/modules/catalog/bulk-images";
import { Alert, Badge, buttonClass, cx, Table, Td, Th } from "./ui";

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_SIDE = 2000;
const CONCURRENCY = 2;

type RowState = { kind: "pending" } | { kind: "uploading" } | { kind: "added" } | { kind: "skipped" } | { kind: "error"; message: string };
type Row = { file: File; preview: string; match: FileMatch; state: RowState };

const collator = new Intl.Collator("es", { numeric: true, sensitivity: "base" });

/**
 * Reduce una foto pesada en el navegador (máx. 2000 px por lado, WEBP) para que entre en el límite de 2 MB.
 * Si ya pesa menos, se sube tal cual.
 */
async function fitImage(file: File): Promise<File> {
  if (file.size <= MAX_BYTES) return file;
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const quality of [0.88, 0.8, 0.7, 0.6]) {
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/webp", quality));
    if (blob && blob.size <= MAX_BYTES) return new File([blob], file.name.replace(/\.[^.]+$/, ".webp"), { type: "image/webp" });
  }
  return file; // El servidor responderá que pesa más de 2 MB.
}

export function BulkImageUpload() {
  const [rows, setRows] = useState<Row[]>([]);
  const [batchAt, setBatchAt] = useState<string | null>(null);
  const [skipWithPhotos, setSkipWithPhotos] = useState(true);
  const [checking, setChecking] = useState(false);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const folderRef = useRef<HTMLInputElement>(null);

  // El selector de carpeta no es un atributo estándar de React: se activa en el elemento.
  useEffect(() => {
    folderRef.current?.setAttribute("webkitdirectory", "");
  }, []);
  // Vistas previas del lote: se liberan al elegir otras fotos o al salir de la página.
  const previews = useRef<string[]>([]);
  const releasePreviews = () => {
    previews.current.forEach((u) => URL.revokeObjectURL(u));
    previews.current = [];
  };
  useEffect(() => releasePreviews, []);

  async function choose(list: FileList | File[] | null) {
    const files = [...(list ?? [])].filter((f) => !f.name.startsWith(".")).sort((a, b) => collator.compare(a.name, b.name));
    if (!files.length) return;
    setError(null);
    setDone(false);
    setChecking(true);
    const res = await matchImageFilesAction(files.map((f) => f.name));
    setChecking(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setBatchAt(res.at);
    releasePreviews();
    previews.current = files.map((f) => URL.createObjectURL(f));
    setRows(files.map((file, i) => ({ file, preview: previews.current[i]!, match: res.matches[i]!, state: { kind: "pending" } })));
  }

  const willSkip = (r: Row) => r.match.status === "match" && skipWithPhotos && r.match.existingImages > 0;
  const toUpload = rows.filter((r) => r.match.status === "match" && !willSkip(r));
  const finished = rows.filter((r) => r.state.kind !== "pending" && r.state.kind !== "uploading").length;
  const count = (k: RowState["kind"]) => rows.filter((r) => r.state.kind === k).length;

  async function upload() {
    setRunning(true);
    const update = (file: File, state: RowState) => setRows((all) => all.map((r) => (r.file === file ? { ...r, state } : r)));
    const queue = [...toUpload];
    async function worker() {
      for (let row = queue.shift(); row; row = queue.shift()) {
        if (row.match.status !== "match") continue;
        update(row.file, { kind: "uploading" });
        try {
          const form = new FormData();
          form.set("productId", row.match.productId);
          form.set("image", await fitImage(row.file));
          if (skipWithPhotos && batchAt) form.set("skipIfImagesBefore", batchAt);
          const res = await uploadBatchImageAction(form);
          update(row.file, res.ok ? { kind: res.status } : { kind: "error", message: res.error });
        } catch {
          update(row.file, { kind: "error", message: "Se cortó la conexión. Vuelve a intentarlo." });
        }
      }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    await finishImageBatchAction();
    setRunning(false);
    setDone(true);
  }

  const reset = () => {
    releasePreviews();
    setRows([]);
    setDone(false);
    setBatchAt(null);
  };

  return (
    <div className="space-y-4">
      {rows.length === 0 && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void choose(e.dataTransfer.files);
          }}
          className={cx("rounded-xl border-2 border-dashed p-8 text-center", dragging ? "border-primary bg-primary-soft" : "border-border")}
        >
          <p className="font-medium">Arrastra aquí las fotos</p>
          <p className="mt-1 text-sm text-muted">Cada foto debe llamarse como la referencia (SKU) o el código de barras del producto.</p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <label className={cx(buttonClass("primary"), "cursor-pointer")}>
              Elegir fotos
              <input type="file" multiple accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => void choose(e.target.files)} data-testid="bulk-files" />
            </label>
            <label className={cx(buttonClass("secondary"), "cursor-pointer")}>
              Elegir una carpeta
              <input ref={folderRef} type="file" multiple className="sr-only" onChange={(e) => void choose(e.target.files)} />
            </label>
          </div>
          {checking && <p className="mt-3 text-sm text-muted" role="status">Buscando los productos…</p>}
        </div>
      )}
      {error && <Alert>{error}</Alert>}

      {rows.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge tone="success">{rows.filter((r) => r.match.status === "match").length} con producto</Badge>
            {rows.some((r) => r.match.status === "no_match") && <Badge tone="warning">{rows.filter((r) => r.match.status === "no_match").length} sin producto</Badge>}
            {rows.some((r) => r.match.status === "not_image") && <Badge>{rows.filter((r) => r.match.status === "not_image").length} no son fotos</Badge>}
            {rows.some((r) => r.match.status === "match" && r.match.existingImages > 0) && (
              <Badge tone="primary">{new Set(rows.flatMap((r) => (r.match.status === "match" && r.match.existingImages > 0 ? [r.match.productId] : []))).size} productos ya tienen fotos</Badge>
            )}
          </div>

          {!running && !done && (
            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={skipWithPhotos} onChange={(e) => setSkipWithPhotos(e.target.checked)} />
                Saltar los productos que ya tienen fotos
              </label>
              <button type="button" className={buttonClass("primary")} disabled={toUpload.length === 0} onClick={() => void upload()}>
                Subir {toUpload.length} {toUpload.length === 1 ? "foto" : "fotos"}
              </button>
              <button type="button" className={buttonClass("secondary")} onClick={reset}>
                Elegir otras
              </button>
            </div>
          )}

          {(running || done) && (
            <div className="space-y-2" role="status">
              <div className="h-2 overflow-hidden rounded-full bg-border">
                <div className="h-full bg-primary transition-all" style={{ width: `${toUpload.length ? Math.round((finished / toUpload.length) * 100) : 100}%` }} />
              </div>
              <p className="text-sm">
                {done ? "Listo: " : `Subiendo ${finished} de ${toUpload.length}… `}
                {count("added")} subidas{count("skipped") ? `, ${count("skipped")} omitidas` : ""}
                {count("error") ? `, ${count("error")} con error` : ""}.
              </p>
              {done && (
                <div className="flex flex-wrap gap-2">
                  <Link href="/products?view=grid" className={buttonClass("primary")}>
                    Ver los productos
                  </Link>
                  <button type="button" className={buttonClass("secondary")} onClick={reset}>
                    Subir más fotos
                  </button>
                </div>
              )}
            </div>
          )}

          <Table>
            <thead>
              <tr>
                <Th>Foto</Th>
                <Th>Archivo</Th>
                <Th>Producto</Th>
                <Th>Estado</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.preview}>
                  <Td>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {r.match.status !== "not_image" && <img src={r.preview} alt="" className="h-12 w-12 rounded object-cover" />}
                  </Td>
                  <Td className="text-sm">{r.file.name}</Td>
                  <Td>
                    {r.match.status === "match" ? (
                      <>
                        <Link href={`/products/${r.match.productId}`} className="font-medium text-primary hover:underline">
                          {r.match.productName}
                        </Link>
                        <span className="block text-xs text-muted">
                          {r.match.by === "barcode" ? "Código de barras" : "Referencia"} {r.match.sku}
                          {r.match.existingImages > 0 && ` · ya tiene ${r.match.existingImages} ${r.match.existingImages === 1 ? "foto" : "fotos"}`}
                        </span>
                      </>
                    ) : (
                      <span className="text-sm text-muted">{r.match.status === "not_image" ? "No es JPG, PNG ni WEBP" : "Ninguna referencia coincide con el nombre"}</span>
                    )}
                  </Td>
                  <Td>
                    <RowBadge row={r} willSkip={willSkip(r)} />
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>
      )}
    </div>
  );
}

function RowBadge({ row, willSkip }: { row: Row; willSkip: boolean }) {
  const s = row.state;
  if (s.kind === "uploading") return <Badge tone="primary">Subiendo…</Badge>;
  if (s.kind === "added") return <Badge tone="success">Subida</Badge>;
  if (s.kind === "skipped") return <Badge>Omitida: ya tenía fotos</Badge>;
  if (s.kind === "error") return <Badge tone="danger">{s.message}</Badge>;
  if (row.match.status !== "match") return <Badge tone="warning">No se subirá</Badge>;
  return willSkip ? <Badge>Se omitirá</Badge> : <Badge>Lista</Badge>;
}
