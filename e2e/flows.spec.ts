import { randomUUID } from "node:crypto";
import pg from "pg";
import { expect, test, type Page } from "@playwright/test";

// Flujo completo desde la interfaz, contra la app compilada y una base de pruebas vacía.
// Las pruebas son secuenciales y comparten la empresa creada en la primera.

const PASSWORD = "ClaveE2E-2026";
const run = randomUUID().slice(0, 6);
const ownerEmail = `e2e-${run}@test.local`;
const SKU = `E2E-${run}`.toUpperCase();
let productUrl = "";

test.describe.configure({ mode: "serial" });

async function register(page: Page, email: string, company: string) {
  await page.goto("/register");
  await page.locator("#organizationName").fill(company);
  await page.locator("#name").fill("Persona E2E");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(PASSWORD);
  await page.locator("#passwordConfirm").fill(PASSWORD);
  await page.getByRole("button", { name: "Crear cuenta" }).click();
  await expect(page).toHaveURL(/\/dashboard/);
}

async function login(page: Page, email: string) {
  await page.goto("/login");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(PASSWORD);
  await page.getByRole("button", { name: "Ingresar" }).click();
  // Los administradores de plataforma empiezan en su panel.
  await expect(page).toHaveURL(/\/(dashboard|platform)/);
}

async function addLine(page: Page, sku: string) {
  const search = page.getByLabel("Buscar producto");
  await search.fill(sku);
  await page.getByRole("button", { name: new RegExp(sku) }).first().click();
}

test("registro de empresa y panel vacío", async ({ page }) => {
  await register(page, ownerEmail, `Tienda E2E ${run}`);
  await expect(page.getByText(/Primeros pasos/)).toBeVisible();
});

test("validaciones del formulario de producto", async ({ page }) => {
  await login(page, ownerEmail);
  await page.goto("/products/new");
  await page.locator("#name").fill("X");
  await page.getByRole("button", { name: "Guardar producto" }).click();
  await expect(page.locator("main [role=alert]")).toBeVisible();
  await expect(page).toHaveURL(/\/products\/new/);
});

test("crear y editar producto", async ({ page }) => {
  await login(page, ownerEmail);
  await page.goto("/products/new");
  await page.locator("#name").fill("Celular de prueba E2E");
  // Precios escritos como en Colombia (punto de miles).
  await page.locator("#salePrice").fill("1.500");
  await page.locator("#costPrice").fill("1.000");
  await page.locator("#lowStock").fill("20");
  await page.locator("#sku").fill(SKU);
  await page.getByRole("button", { name: "Guardar producto" }).click();
  await expect(page).toHaveURL(/\/products\/[0-9a-f-]{36}\?created=1$/);
  await expect(page.getByRole("heading", { name: "Celular de prueba E2E" })).toBeVisible();
  await expect(page.getByText("Producto guardado.")).toBeVisible();
  // Ganas por unidad = precio al cliente con IVA (1.500 × 1,19 = 1.785) − te cuesta (1.000).
  await expect(page.getByText("$ 785", { exact: true })).toBeVisible();
  await expect(page.getByText("Incluye $ 285 de IVA 19%", { exact: false })).toBeVisible();
  productUrl = page.url().split("?")[0]!;

  await page.getByRole("link", { name: "Editar" }).click();
  await page.locator("#name").fill("Celular de prueba E2E editado");
  // Foto (se guarda en PostgreSQL y se sirve solo a la empresa dueña).
  await page.locator("#image").setInputFiles({
    name: "foto.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005fe02fe0dd8e9a20000000049454e44ae426082",
      "hex",
    ),
  });
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.getByRole("heading", { name: "Celular de prueba E2E editado" })).toBeVisible();
  const img = page.getByRole("img", { name: "Celular de prueba E2E editado" });
  await expect(img).toBeVisible();
  // Espera a que el navegador termine de descargar la imagen antes de comprobar que es válida.
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
});

test("entrada de inventario desde la interfaz", async ({ page }) => {
  await login(page, ownerEmail);
  await page.goto("/inventory/new?type=receipt");
  await addLine(page, SKU);
  await page.getByLabel(`Cantidad de ${SKU}`).fill("10");
  await page.getByLabel(`Costo de ${SKU}`).fill("1000");
  await page.getByRole("button", { name: "Ingresar mercancía" }).click();
  await expect(page.getByRole("heading", { name: "Ingreso de mercancía" })).toBeVisible();
  await expect(page.getByText("Listo, quedó registrado.")).toBeVisible();
  await expect(page.getByText("+10")).toBeVisible();
});

test("orden de compra con recepción parcial", async ({ page }) => {
  await login(page, ownerEmail);
  await page.goto("/purchasing/suppliers/new");
  await page.locator("#name").fill(`Proveedor E2E ${run}`);
  await page.getByRole("button", { name: "Crear proveedor" }).click();
  await page.getByRole("link", { name: "Nueva orden" }).click();
  await addLine(page, SKU);
  await page.getByLabel(`Cantidad de ${SKU}`).fill("5");
  await page.getByLabel(`Costo de ${SKU}`).fill("1300");
  await page.getByRole("button", { name: "Guardar pedido" }).click();
  await expect(page.getByText("Borrador", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Marcar como pedido" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Sí, marcar como pedido" }).click();
  await expect(page.getByText("Pedido al proveedor", { exact: true })).toBeVisible();

  await page.getByLabel(`Cantidad recibida de ${SKU}`).fill("2");
  await page.getByRole("button", { name: "Guardar lo que llegó" }).click();
  await expect(page.getByText("Llegó una parte", { exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "REC-000001" })).toBeVisible();
});

test("venta, devolución parcial y anulación", async ({ page }) => {
  await login(page, ownerEmail);
  await page.goto("/sales/new");
  await addLine(page, SKU);
  await page.getByLabel(`Cantidad de ${SKU}`).fill("3");
  await page.getByRole("button", { name: "Confirmar venta" }).click();
  await expect(page.getByText("Venta registrada correctamente.")).toBeVisible();

  await page.getByLabel(`Devolver ${SKU}`).fill("1");
  await page.locator("#reason").fill("Cliente insatisfecho");
  await page.getByRole("button", { name: "Registrar devolución" }).click();
  await expect(page.getByText("Con devolución parcial", { exact: true })).toBeVisible();

  // Venta de más unidades de las disponibles: debe mostrar el error y no registrar nada.
  await page.goto("/sales/new");
  await addLine(page, SKU);
  await page.getByLabel(`Cantidad de ${SKU}`).fill("999");
  await page.getByRole("button", { name: "Confirmar venta" }).click();
  await expect(page.locator("main [role=alert]")).toContainText("Stock insuficiente");

  // Nueva venta y anulación.
  await page.getByLabel(`Cantidad de ${SKU}`).fill("1");
  await page.getByRole("button", { name: "Confirmar venta" }).click();
  await expect(page.getByText("Venta registrada correctamente.")).toBeVisible();
  await page.getByRole("button", { name: "Anular venta" }).click();
  await page.getByRole("dialog").getByLabel("Motivo").fill("Error de digitación");
  await page.getByRole("dialog").getByRole("button", { name: "Anular" }).click();
  await expect(page.getByText(/Anulada el/)).toBeVisible();

  // Existencias: 10 + 2 (compra) − 3 + 1 (devolución) − 1 + 1 (anulación) = 10; costo promedio (10·1000 + 2·1300) / 12 = 1050
  await page.goto(productUrl);
  await expect(page.getByText("10 unid.")).toBeVisible();
  await expect(page.getByText("$ 1.050", { exact: true })).toBeVisible();
});

test("verificación de consistencia sin diferencias", async ({ page }) => {
  await login(page, ownerEmail);
  await page.goto("/settings/consistency");
  await page.getByRole("button", { name: "Ejecutar verificación" }).click();
  await expect(page.getByText(/Sin diferencias/)).toBeVisible();
});

test("clave API: consulta de catálogo y disponibilidad", async ({ page, request }) => {
  await login(page, ownerEmail);
  await page.goto("/settings/api-keys");
  await page.locator("#kname").fill("WhatsApp E2E");
  await page.getByRole("button", { name: "Crear clave" }).click();
  const key = (await page.getByTestId("new-api-key").textContent())!.trim();
  expect(key).toMatch(/^ios_/);

  const res = await request.get(`/api/v1/products?q=${SKU}`, { headers: { Authorization: `Bearer ${key}` } });
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(body.data).toHaveLength(1);
  expect(body.data[0]).toMatchObject({ sku: SKU, price: { net: "1500.00" }, availability: { total: "10" } });

  const unauth = await request.get(`/api/v1/products?q=${SKU}`);
  expect(unauth.status()).toBe(401);
});

test("precios en USD: TRM manual, precio automático, cambio de tasa con aprobación e importación por lotes", async ({ page }) => {
  await login(page, ownerEmail);
  await page.goto("/pricing");
  await page.getByText("Opciones avanzadas").click();
  await page.locator("#rate").fill("4000");
  await page.locator("#reason").fill("TRM de prueba E2E");
  await page.getByRole("button", { name: "Registrar tasa" }).click();
  await expect(page.getByText(/TRM manual registrada/)).toBeVisible();
  await expect(page.getByTestId("rate-indicator")).toContainText("4.100");

  // Producto con costo en USD y precio vacío = automático: 100 × (4000 + 100) / (1 − 30 %) = 585.714,29 → 585.800
  await page.goto("/products/new");
  await page.locator("#name").fill(`Importado USD ${run}`);
  await page.locator("#costPrice").fill("100");
  await page.locator("#costCurrency").selectOption("USD");
  await page.getByRole("button", { name: "Guardar producto" }).click();
  await expect(page).toHaveURL(/\/products\/[0-9a-f-]{36}\?created=1/);
  const usdUrl = page.url().split("?")[0]!;
  await expect(page.getByText("$ 585.800").first()).toBeVisible();

  // Nueva TRM: con la política predeterminada (aprobación) el precio publicado no cambia hasta aprobar.
  await page.goto("/pricing");
  await page.getByText("Opciones avanzadas").click();
  await page.locator("#rate").fill("4400");
  await page.locator("#reason").fill("Sube la TRM");
  await page.getByRole("button", { name: "Registrar tasa" }).click();
  await expect(page.getByText(/cambios pendientes de aprobación/)).toBeVisible();
  await page.goto(usdUrl);
  await expect(page.getByText("$ 585.800").first()).toBeVisible();
  await page.goto("/pricing/changes");
  await expect(page.getByRole("link", { name: `Importado USD ${run}` })).toBeVisible();
  await page.getByRole("button", { name: /Aprobar todos/ }).click();
  await expect(page.getByText(/Se publicaron/)).toBeVisible();
  await page.goto(usdUrl);
  // 100 × 4500 / 0,7 = 642.857,14 → 642.900
  await expect(page.getByText("$ 642.900").first()).toBeVisible();

  // Importación por lotes: primero valida, luego importa.
  await page.goto("/products/import");
  const csv = ["producto,sku,moneda_costo,costo,precio", `Lote E2E ${run},LOTE-A-${run},USD,10,`, `Lote E2E ${run},LOTE-B-${run},COP,20000,35000`].join("\n");
  await page.locator("#csv-file").setInputFiles({ name: "lote.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByRole("button", { name: "Validar" }).click();
  await expect(page.getByText(/Validación correcta: 2 filas/)).toBeVisible();
  await page.getByRole("button", { name: "Importar 2 filas" }).click();
  await expect(page.getByText(/Importación terminada: 2 productos nuevos/)).toBeVisible();
  await page.goto(`/products?q=LOTE-B-${run}`);
  await expect(page.getByText("$ 35.000")).toBeVisible();
});

test("fotos en lote: cada foto va al producto de su referencia y se saltan los que ya tienen", async ({ page }) => {
  await login(page, ownerEmail);
  await page.goto("/products");
  await page.getByRole("link", { name: "Subir fotos en lote" }).click();
  const png = Buffer.from(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005fe02fe0dd8e9a20000000049454e44ae426082",
    "hex",
  );
  const photo = (name: string) => ({ name, mimeType: "image/png", buffer: png });
  await page.getByTestId("bulk-files").setInputFiles([photo(`lote-a-${run}.png`), photo(`LOTE-A-${run}_2.png`), photo(`${SKU}.png`), photo("NO-EXISTE.png")]);
  await expect(page.getByText("3 con producto")).toBeVisible();
  await expect(page.getByText("1 sin producto")).toBeVisible();
  // El celular de la primera prueba ya tiene foto: se omite.
  await expect(page.getByRole("row", { name: new RegExp(`${SKU}\\.png`) })).toContainText("Se omitirá");
  await page.getByRole("button", { name: "Subir 2 fotos" }).click();
  await expect(page.getByText(/Listo: 2 subidas/)).toBeVisible();

  await page.goto(`/products?q=LOTE-A-${run}`);
  await page.getByRole("link", { name: new RegExp(`Lote E2E ${run}`) }).first().click();
  await expect(page.getByRole("list", { name: "Fotos del producto" }).getByRole("listitem")).toHaveCount(2);
});

test("sistemas de precios: apagar el mayorista y los automáticos desde Configuración", async ({ page }) => {
  await login(page, ownerEmail);
  await page.goto("/settings");
  await page.getByRole("link", { name: /Sistemas de precios/ }).click();
  const wholesale = page.getByRole("switch", { name: "Precio mayorista" });
  const auto = page.getByRole("switch", { name: "Precios automáticos" });
  await expect(wholesale).toBeChecked();
  await page.getByText("Precio mayorista", { exact: true }).click();
  await page.getByText("Precios automáticos", { exact: true }).click();
  await page.getByRole("button", { name: "Guardar" }).click();
  await expect(page.getByText(/Cambios guardados/)).toBeVisible();
  await page.reload();
  await expect(wholesale).not.toBeChecked();
  await expect(auto).not.toBeChecked();

  // En el formulario ya no aparece el mayorista y el precio de venta es obligatorio.
  await page.goto("/products/new");
  await expect(page.locator("#wholesalePrice")).toHaveCount(0);
  await expect(page.getByText("¿A cuánto lo vendes? (sin IVA)")).toBeVisible();
  await page.goto("/pricing");
  await expect(page.getByText("Cómo cambiar tus precios")).toBeVisible();
  await expect(page.getByRole("link", { name: /Cambiar precios con Excel/ })).toBeVisible();

  // Se vuelven a encender.
  await page.goto("/settings/pricing-modes");
  await page.getByText("Precio mayorista", { exact: true }).click();
  await page.getByText("Precios automáticos", { exact: true }).click();
  await page.getByRole("button", { name: "Guardar" }).click();
  await expect(page.getByText(/Cambios guardados/)).toBeVisible();
  await page.goto("/products/new");
  await expect(page.locator("#wholesalePrice")).toHaveCount(1);
});

test("redondeo del precio al cliente y mayorista con valor agregado", async ({ page }) => {
  await login(page, ownerEmail);
  await page.goto("/settings/pricing-modes");
  await page.getByText("Redondear el precio que paga el cliente", { exact: true }).click();
  await page.locator("#clientPriceStep").selectOption("100");
  await page.getByRole("button", { name: "Guardar" }).click();
  await expect(page.getByText(/Cambios guardados/)).toBeVisible();

  await page.goto("/products/new");
  await page.locator("#name").fill("Limpiador redondeado E2E");
  await page.locator("#salePrice").fill("67.320");
  await page.locator("#costPrice").fill("10.000");
  await page.locator("#lowStock").fill("0");
  await page.locator("#sku").fill(`${SKU}-RND`);
  // 67.320 + IVA 19 % = 80.110,80 → el cliente paga 80.200.
  const preview = page.getByTestId("price-preview");
  await expect(preview).toContainText("$ 80.200");
  await expect(preview).toContainText("Redondeado desde");
  // Mayorista = lo que te cuesta + 19 % = 11.900 (sin IVA).
  await page.locator("#wmarkup").fill("19");
  await expect(page.locator("#wholesalePrice")).toHaveValue("11900");
  await page.getByRole("button", { name: "Guardar producto" }).click();
  await expect(page).toHaveURL(/\/products\/[0-9a-f-]{36}\?created=1$/);

  await page.getByRole("link", { name: "Editar" }).click();
  await expect(page.locator("#wmarkup")).toHaveValue("19");
  await expect(page.locator("#wholesalePrice")).toHaveValue("11900");
  // El precio guardado ya está redondeado: no sube otro escalón.
  await expect(page.getByTestId("price-preview")).toContainText("$ 80.200");
  await expect(page.getByTestId("price-preview")).not.toContainText("Redondeado desde");

  // Se apaga otra vez para no afectar las demás pruebas.
  await page.goto("/settings/pricing-modes");
  await page.getByText("Redondear el precio que paga el cliente", { exact: true }).click();
  await page.getByRole("button", { name: "Guardar" }).click();
  await expect(page.getByText(/Cambios guardados/)).toBeVisible();
});

test("invitación: la persona crea su propia contraseña y el enlace es de un solo uso", async ({ page, browser }) => {
  await login(page, ownerEmail);
  await page.goto("/settings/members");
  const invitee = `e2e-inv-${run}@test.local`;
  await page.locator("#iemail").fill(invitee);
  await page.locator("#irole").selectOption("staff");
  await page.getByRole("button", { name: "Crear invitación" }).click();
  const link = (await page.getByTestId("invite-link").textContent())!.trim();
  const path = new URL(link).pathname;
  expect(path).toMatch(/^\/invite\/[A-Za-z0-9_-]{43}$/);
  await page.reload();
  await expect(page.getByRole("cell", { name: new RegExp(invitee) })).toBeVisible();

  const context = await browser.newContext();
  const guest = await context.newPage();
  await guest.goto(path);
  await expect(guest.getByText(`Te invitaron a Tienda E2E ${run}`)).toBeVisible();
  await guest.locator("#name").fill("Persona Invitada");
  await guest.locator("#password").fill(PASSWORD);
  await guest.locator("#passwordConfirm").fill(PASSWORD);
  await guest.getByRole("button", { name: "Crear cuenta y unirme" }).click();
  await expect(guest).toHaveURL(/\/dashboard/);

  // Reutilizar el enlace ya no sirve.
  await guest.getByRole("button", { name: "Salir" }).click();
  await guest.goto(path);
  await expect(guest.getByText(/ya fue usada/)).toBeVisible();
  await context.close();
});

test("otra empresa no puede ver los datos de la primera", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await register(page, `e2e-b-${run}@test.local`, `Otra empresa ${run}`);
  await page.goto(productUrl);
  await expect(page.getByText("No encontramos lo que buscas")).toBeVisible();
  await page.goto("/products");
  await expect(page.getByText(SKU)).toHaveCount(0);
  await context.close();
});

test("recuperar contraseña responde igual exista o no la cuenta", async ({ page }) => {
  const messages: string[] = [];
  for (const email of [ownerEmail, `nadie-${run}@test.local`]) {
    await page.goto("/forgot-password");
    await page.locator("#email").fill(email);
    await page.getByRole("button", { name: "Enviar enlace" }).click();
    const alert = page.locator("main [role=status], main [role=alert]").filter({ hasText: /Si el correo/ });
    await expect(alert).toBeVisible();
    messages.push((await alert.textContent())!.trim());
  }
  expect(messages[0]).toBe(messages[1]);
});

test("cerrar sesión en todos los dispositivos", async ({ page, browser }) => {
  await login(page, ownerEmail);
  const other = await browser.newContext();
  const second = await other.newPage();
  await login(second, ownerEmail);

  await page.goto("/account");
  await page.getByRole("button", { name: "Cerrar sesión en todos los dispositivos" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Cerrar todas" }).click();
  await expect(page).toHaveURL(/\/login\?sessions=closed/);
  // La otra sesión (otro navegador) también quedó cerrada.
  await second.goto("/dashboard");
  await expect(second).toHaveURL(/\/login/);
  await other.close();
});

test("plataforma: solo administradores; enlace de recuperación y bloqueo de una cuenta", async ({ page, browser }) => {
  const invitee = `e2e-inv-${run}@test.local`;
  // Sin el rol, /platform no existe para la persona.
  await login(page, ownerEmail);
  const denied = await page.goto("/platform");
  expect(denied?.status()).toBe(404);

  // El rol se otorga solo con el rol dueño de la base (como `npm run platform:admin`).
  const db = new pg.Client({ connectionString: process.env.TEST_DATABASE_OWNER_URL });
  await db.connect();
  await db.query("insert into platform_admins (user_id) select id from users where lower(email) = $1 on conflict do nothing", [ownerEmail]);
  await db.end();

  await page.goto(`/platform?email=${encodeURIComponent(invitee)}`);
  await expect(page.getByText("Persona Invitada")).toBeVisible();
  await page.getByRole("button", { name: "Generar enlace para restablecer la contraseña" }).click();
  const link = (await page.getByTestId("reset-link").textContent())!.trim();

  const context = await browser.newContext();
  const guest = await context.newPage();
  await guest.goto(new URL(link).pathname);
  await guest.locator("#password").fill("NuevaClaveE2E-2027");
  await guest.locator("#passwordConfirm").fill("NuevaClaveE2E-2027");
  await guest.getByRole("button", { name: "Guardar contraseña" }).click();
  await expect(guest).toHaveURL(/\/login\?reset=1/);
  await guest.locator("#email").fill(invitee);
  await guest.locator("#password").fill("NuevaClaveE2E-2027");
  await guest.getByRole("button", { name: "Ingresar" }).click();
  await expect(guest).toHaveURL(/\/dashboard/);

  // Bloqueo: la sesión abierta de la persona deja de funcionar al instante.
  await page.reload();
  await page.getByRole("button", { name: "Bloquear cuenta" }).click();
  await page.getByRole("dialog").getByLabel("Motivo").fill("Prueba de bloqueo E2E");
  await page.getByRole("dialog").getByRole("button", { name: "Bloquear" }).click();
  await expect(page.getByTestId("account-status")).toContainText("Bloqueada");
  await guest.goto("/dashboard");
  await expect(guest).toHaveURL(/\/login/);
  await guest.locator("#email").fill(invitee);
  await guest.locator("#password").fill("NuevaClaveE2E-2027");
  await guest.getByRole("button", { name: "Ingresar" }).click();
  await expect(guest.getByText("Correo o contraseña incorrectos.")).toBeVisible();
  await context.close();
});

test("plataforma: crear una empresa de cosmética y que su dueño la administre", async ({ page, browser }) => {
  // ownerEmail ya es administrador de plataforma (prueba anterior).
  await login(page, ownerEmail);
  await page.goto("/platform");
  const owner = `e2e-cosmetica-${run}@test.local`;
  await page.locator("#company-name").fill(`Cosmética ${run}`);
  await page.getByText("Cosmética y belleza", { exact: true }).click();
  await page.locator("#owner-email").fill(owner);
  await page.getByRole("button", { name: "Crear empresa" }).click();
  const link = (await page.getByTestId("owner-link").textContent())!.trim();
  await page.reload();
  await expect(page.getByText("Esperando al dueño")).toBeVisible();

  const context = await browser.newContext();
  const guest = await context.newPage();
  await guest.goto(new URL(link).pathname);
  await expect(guest.getByText(`Te invitaron a Cosmética ${run}`)).toBeVisible();
  await guest.locator("#name").fill("Dueña Cosmética");
  await guest.locator("#password").fill(PASSWORD);
  await guest.locator("#passwordConfirm").fill(PASSWORD);
  await guest.getByRole("button", { name: "Crear cuenta y unirme" }).click();
  await expect(guest).toHaveURL(/\/dashboard/);

  // La configuración se adapta al tipo de negocio.
  await guest.goto("/products/new");
  await expect(guest.getByLabel("Tamaño", { exact: true })).toBeVisible();
  await expect(guest.locator("#wholesalePrice")).toHaveCount(0);
  // Cosmética: el precio se escribe con IVA incluido (lo que paga el cliente).
  await expect(guest.getByText("¿A cuánto lo vendes? (con IVA)")).toBeVisible();
  await guest.locator("#name").fill("Light Cleansing Oil");
  await guest.getByLabel("Tamaño", { exact: true }).fill("200 ml");
  await guest.locator("#costPrice").fill("67.320");
  await guest.locator("#salePrice").fill("80.200");
  await expect(guest.getByTestId("price-preview")).toContainText("Ganas $ 12.880 por unidad");
  await guest.getByRole("button", { name: "Guardar producto" }).click();
  await expect(guest).toHaveURL(/\/products\/[0-9a-f-]{36}\?created=1/);
  await expect(guest.getByText("$ 80.200").first()).toBeVisible();
  await expect(guest.getByText("$ 12.880", { exact: true })).toBeVisible();
  // Cambio rápido de precio desde la ficha, también con IVA incluido.
  await guest.getByLabel(/Nuevo precio/).fill("81.000");
  await guest.getByRole("button", { name: "Guardar precio" }).click();
  await expect(guest.getByText("Precio actualizado.")).toBeVisible();
  await expect(guest.getByText("$ 81.000").first()).toBeVisible();
  await guest.goto("/pricing");
  await expect(guest.getByText("Cómo cambiar tus precios")).toBeVisible();
  await guest.goto("/settings/company");
  await expect(guest.getByRole("radio", { name: /Cosmética y belleza/ })).toBeChecked();
  await context.close();

  await page.reload();
  await expect(page.getByRole("row", { name: new RegExp(`Cosmética ${run}`) }).getByText(/Activa · 1 usuarios/)).toBeVisible();
});

test("cierre de sesión", async ({ page }) => {
  await login(page, ownerEmail);
  await page.getByRole("button", { name: "Salir" }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login/);
});

test("plataforma: ver una empresa en modo soporte, solo lectura y solo para administradores", async ({ page, browser }) => {
  // ownerEmail es administrador de plataforma y no es miembro de la empresa de cosmética (pruebas anteriores).
  await login(page, ownerEmail);
  await page.goto("/platform");
  await page.getByRole("cell").getByRole("link", { name: `Cosmética ${run}` }).click();
  await expect(page).toHaveURL(/\/platform\/companies\//);
  await expect(page.getByText("Modo soporte, solo lectura")).toBeVisible();
  await expect(page.getByRole("cell", { name: /Light Cleansing Oil/ })).toBeVisible();
  await page.getByRole("link", { name: "Inventario" }).click();
  await expect(page.getByRole("cell", { name: /Light Cleansing Oil/ })).toBeVisible();
  await page.getByRole("link", { name: "Ventas" }).click();
  await expect(page.getByText("Sin ventas")).toBeVisible();
  // La apertura queda registrada y no hay ninguna acción para modificar datos.
  await expect(page.getByText("Últimas consultas de soporte")).toBeVisible();
  await expect(page.getByRole("button", { name: /Guardar|Eliminar|Crear|Editar/ })).toHaveCount(0);
  const companyUrl = new URL(page.url()).pathname;

  // La dueña de la empresa no es administradora de plataforma: esta vista no existe para ella.
  const context = await browser.newContext();
  const other = await context.newPage();
  await login(other, `e2e-cosmetica-${run}@test.local`);
  const denied = await other.goto(companyUrl);
  expect(denied?.status()).toBe(404);
  await context.close();
});

test("plataforma: el administrador entra a su panel con el resumen y puede cambiar un plan", async ({ page }) => {
  await login(page, ownerEmail);
  await expect(page).toHaveURL(/\/platform$/);
  await expect(page.getByRole("heading", { name: "Tu negocio" })).toBeVisible();
  const paying = page.getByText("De pago", { exact: true }).locator("..");
  const before = Number(await paying.locator("p").nth(1).textContent());
  await page.getByLabel(`Plan de Cosmética ${run}`).selectOption("pro");
  await expect(paying.locator("p").nth(1)).toHaveText(String(before + 1));
  await expect(page.getByText("Cobrado este mes", { exact: true }).locator("..")).toContainText(/Esperado al mes: .*35\.000/);
  await page.getByRole("link", { name: "Ir a mi empresa" }).click();
  await expect(page).toHaveURL(/\/dashboard/);
});

test("plataforma: registrar el pago de una empresa, verla al día y anular el pago", async ({ page }) => {
  const company = `Cosmética ${run}`;
  await login(page, ownerEmail);
  const row = page.getByRole("row", { name: new RegExp(company) });
  await expect(row.getByText(/Vence el/)).toBeVisible();
  await row.getByRole("button", { name: "Registrar pago" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Valor")).toHaveValue("35000");
  // Un error no borra lo escrito.
  await dialog.getByLabel("Valor").fill("abc");
  await dialog.getByLabel(/Referencia/).fill("TRX-E2E");
  await dialog.getByRole("button", { name: "Guardar pago" }).click();
  await expect(dialog.getByText(/debe ser un número/)).toBeVisible();
  await expect(dialog.getByLabel(/Referencia/)).toHaveValue("TRX-E2E");
  await dialog.getByLabel("Valor").fill("35.000");
  await dialog.getByRole("button", { name: "Guardar pago" }).click();
  await expect(row.getByText("Al día")).toBeVisible();

  await row.getByRole("link", { name: "Ver pagos" }).click();
  await expect(page.getByRole("heading", { name: `Pagos de ${company}` })).toBeVisible();
  const payment = page.getByRole("row", { name: /TRX-E2E/ });
  await expect(payment).toContainText("35.000");
  await payment.getByRole("button", { name: "Anular" }).click();
  const confirm = page.getByRole("dialog");
  await confirm.getByLabel("Motivo").fill("Prueba E2E");
  await confirm.getByRole("button", { name: "Anular pago" }).click();
  await expect(payment.getByText(/Anulado por .*Prueba E2E/)).toBeVisible();
  await expect(page.getByText(/Vence el/)).toBeVisible();
});

test("plataforma: eliminar una empresa con usuarios exige su nombre y se puede restaurar", async ({ page, browser }) => {
  const company = `Cosmética ${run}`;
  await login(page, ownerEmail);
  const row = page.getByRole("row", { name: new RegExp(company) });
  await row.getByRole("button", { name: "Eliminar" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Motivo").fill("Prueba E2E");
  await dialog.getByLabel(`Escribe «${company}» para confirmar`).fill("nombre equivocado");
  await dialog.getByRole("button", { name: "Eliminar empresa" }).click();
  await expect(dialog.getByText(/escribe su nombre exacto/)).toBeVisible();
  // Tras un error el formulario queda vacío: se vuelve a escribir todo.
  await dialog.getByLabel("Motivo").fill("Prueba E2E");
  await dialog.getByLabel(`Escribe «${company}» para confirmar`).fill(company);
  await dialog.getByRole("button", { name: "Eliminar empresa" }).click();
  await expect(page.getByText(/Empresas eliminadas \(1\)/)).toBeVisible();
  await expect(row).toHaveCount(0);

  // Su dueña ya no puede entrar a esa empresa.
  const context = await browser.newContext();
  const owner = await context.newPage();
  await owner.goto("/login");
  await owner.locator("#email").fill(`e2e-cosmetica-${run}@test.local`);
  await owner.locator("#password").fill(PASSWORD);
  await owner.getByRole("button", { name: "Ingresar" }).click();
  await expect(owner).toHaveURL(/\/organizations/);
  await expect(owner.getByText(company)).toHaveCount(0);

  await page.getByRole("button", { name: "Restaurar" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Restaurar" }).click();
  await expect(row).toBeVisible();
  await owner.reload();
  await expect(owner.getByText(company)).toBeVisible();
  await context.close();
});

test("plataforma: entrar a ayudar a una empresa, editar y salir; el cliente lo ve", async ({ page, browser }) => {
  const company = `Cosmética ${run}`;
  await login(page, ownerEmail);
  const row = page.getByRole("row", { name: new RegExp(company) });
  await row.getByRole("button", { name: "Entrar a ayudar" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Motivo").fill("Montar la cuenta");
  await dialog.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByTestId("support-banner")).toContainText(company);

  // Puede editar: entra a crear un producto.
  await page.goto("/products/new");
  await expect(page.locator("#name")).toBeVisible();

  // El cliente lo ve marcado en sus usuarios.
  const context = await browser.newContext();
  const owner = await context.newPage();
  await owner.goto("/login");
  await owner.locator("#email").fill(`e2e-cosmetica-${run}@test.local`);
  await owner.locator("#password").fill(PASSWORD);
  await owner.getByRole("button", { name: "Ingresar" }).click();
  await expect(owner).toHaveURL(/\/dashboard/);
  await owner.goto("/settings/members");
  await expect(owner.getByText("Soporte de InventoryOS")).toBeVisible();
  await expect(owner.getByTestId("support-banner")).toHaveCount(0);

  await page.getByTestId("support-banner").getByRole("button", { name: "Salir de esta empresa" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Salir", exact: true }).click();
  await expect(page).toHaveURL(/\/platform/);
  await owner.reload();
  await expect(owner.getByText("Soporte de InventoryOS")).toHaveCount(0);
  await context.close();
});

test("plataforma: cambiar el dueño por enlace; la persona queda como única dueña al aceptar", async ({ page, browser }) => {
  const company = `Cosmética ${run}`;
  const newOwner = `e2e-nuevo-dueno-${run}@test.local`;
  await login(page, ownerEmail);
  const row = page.getByRole("row", { name: new RegExp(company) });
  await row.getByRole("button", { name: "Cambiar dueño" }).click();
  const dialog = row.getByRole("dialog");
  await dialog.getByLabel("Correo del nuevo dueño").fill(newOwner);
  await dialog.getByLabel("Motivo").fill("Prueba E2E");
  await dialog.getByLabel(`Escribe «${company}» para confirmar`).fill(company);
  await dialog.getByRole("button", { name: "Cambiar dueño" }).click();
  const link = (await dialog.getByTestId("owner-link").textContent())!.trim();
  await dialog.getByRole("button", { name: "Cerrar" }).click();
  await page.reload();
  await expect(row.getByText(`Cambio pendiente: ${newOwner}`)).toBeVisible();

  const context = await browser.newContext();
  const guest = await context.newPage();
  await guest.goto(new URL(link).pathname);
  await guest.locator("#name").fill("Nueva dueña");
  await guest.locator("#password").fill(PASSWORD);
  await guest.locator("#passwordConfirm").fill(PASSWORD);
  await guest.getByRole("button", { name: "Crear cuenta y unirme" }).click();
  await expect(guest).toHaveURL(/\/dashboard/);
  await expect(guest.getByText("Propietario")).toBeVisible();
  await context.close();

  await page.reload();
  await expect(row.locator("td").nth(1)).toContainText(newOwner);
  await expect(row.getByText("Cambio pendiente")).toHaveCount(0);
});
