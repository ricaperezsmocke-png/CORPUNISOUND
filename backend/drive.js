/**
 * drive.js — Integración con la Google Drive API v3 para los expedientes
 * de Personal. Sigue el mismo patrón que mercadolibre.js: llamadas REST
 * directas con fetch, sin la librería googleapis.
 *
 * Variables de entorno requeridas:
 *   GOOGLE_CLIENT_ID     — Client ID de tu app en Google Cloud Console
 *   GOOGLE_CLIENT_SECRET — Client Secret de tu app
 *   GOOGLE_REDIRECT_URI  — URL de callback que se pasa a urlAutorizacion().
 *
 * El scope usado (drive.file) solo da acceso a los archivos/carpetas que
 * este sistema crea — nunca a todo el Drive de la cuenta conectada.
 */

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_AUTH_URL  = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_SCOPE     = "https://www.googleapis.com/auth/drive.file";
const DRIVE_API        = "https://www.googleapis.com/drive/v3/files";
const DRIVE_UPLOAD_API = "https://www.googleapis.com/upload/drive/v3/files";

const CARPETA_RAIZ_NOMBRE = "Expedientes de Personal";
const CARPETA_GARANTIAS_NOMBRE = "Comprobantes de Garantías";
const CARPETA_GASTOS_NOMBRE = "Comprobantes de Gastos";
const CARPETA_DEPOSITOS_NOMBRE = "Comprobantes de Depósitos";
const CARPETA_RESPALDOS_NOMBRE = "Respaldos del Sistema";

async function intercambiarCodigo(DB, codigo, redirectUri) {
  const params = new URLSearchParams({
    grant_type:    "authorization_code",
    client_id:     process.env.GOOGLE_CLIENT_ID,
    client_secret: process.env.GOOGLE_CLIENT_SECRET,
    code:          codigo,
    redirect_uri:  redirectUri,
  });
  const r = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params,
  });
  if (!r.ok) throw new Error("Google OAuth error: " + (await r.text()));
  const d = await r.json();
  DB.drive.cuenta = {
    access_token:  d.access_token,
    refresh_token: d.refresh_token,
    expires_at:    Date.now() + d.expires_in * 1000,
    conectado_en:  new Date().toISOString(),
  };
  return DB.drive.cuenta;
}

async function refrescarToken(DB) {
  if (!DB.drive.cuenta?.refresh_token) throw new Error("Sin cuenta de Google Drive conectada");
  const params = new URLSearchParams({
    grant_type:    "refresh_token",
    client_id:     process.env.GOOGLE_CLIENT_ID,
    client_secret: process.env.GOOGLE_CLIENT_SECRET,
    refresh_token: DB.drive.cuenta.refresh_token,
  });
  const r = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params,
  });
  if (!r.ok) throw new Error("Error al refrescar el token de Google Drive — reconéctalo en Roles y Personal");
  const d = await r.json();
  DB.drive.cuenta.access_token = d.access_token;
  DB.drive.cuenta.expires_at   = Date.now() + d.expires_in * 1000;
  if (d.refresh_token) DB.drive.cuenta.refresh_token = d.refresh_token;
  return DB.drive.cuenta.access_token;
}

async function tokenActivo(DB) {
  if (!DB.drive?.cuenta?.access_token) throw new Error("No hay cuenta de Google Drive conectada");
  if (Date.now() > DB.drive.cuenta.expires_at - 120_000) await refrescarToken(DB);
  return DB.drive.cuenta.access_token;
}

/**
 * Estado REAL de la conexión con Google Drive: prueba que el token SIRVA
 * (lo refresca si hace falta), no solo que exista. Nunca lanza — un refresh
 * muerto se reporta como desconectado.
 *
 * Arregla el bug donde /api/drive/estado se declaraba "Conectado" con que
 * existiera un access_token guardado, aunque estuviera vencido y el refresh
 * token muerto: el usuario veía un badge verde y NINGUNA forma de reconectar.
 *
 * Devuelve { conectado, conectado_en, refrescado }. `refrescado` avisa a quien
 * llama que el access_token cambió y conviene persistir la DB.
 */
async function verificarConexion(DB) {
  const c = DB.drive?.cuenta;
  const conectado_en = c?.conectado_en || null;
  // Sin refresh_token no hay forma de sostener la sesión: se trata como
  // desconectado aunque haya un access_token suelto que caducará sin recambio.
  if (!c?.access_token || !c?.refresh_token) return { conectado: false, conectado_en, refrescado: false };
  const tokenAntes = c.access_token;
  try {
    await tokenActivo(DB); // refresca si está por vencer; lanza si el refresh murió
    return { conectado: true, conectado_en, refrescado: c.access_token !== tokenAntes };
  } catch {
    return { conectado: false, conectado_en, refrescado: false };
  }
}

// `state` liga el regreso con quien apretó "Conectar" (ver oauthEstado.js).
function urlAutorizacion(redirectUri, state) {
  if (!process.env.GOOGLE_CLIENT_ID) throw new Error("GOOGLE_CLIENT_ID no configurado en variables de entorno");
  const params = new URLSearchParams({
    response_type: "code",
    client_id:     process.env.GOOGLE_CLIENT_ID,
    redirect_uri:  redirectUri,
    scope:         GOOGLE_SCOPE,
    access_type:   "offline",
    prompt:        "consent",
  });
  if (state) params.set("state", state);
  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

function driveHeaders(token, extra = {}) {
  return { Authorization: `Bearer ${token}`, ...extra };
}

async function buscarCarpeta(DB, nombre, carpetaPadreId) {
  const token = await tokenActivo(DB);
  const nombreEscapado = nombre.replace(/'/g, "\\'");
  let q = `name='${nombreEscapado}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
  if (carpetaPadreId) q += ` and '${carpetaPadreId}' in parents`;
  const r = await fetch(`${DRIVE_API}?q=${encodeURIComponent(q)}&fields=files(id,name)`, {
    headers: driveHeaders(token),
  });
  if (!r.ok) throw new Error("Error al buscar carpeta en Google Drive: " + (await r.text()));
  const data = await r.json();
  return data.files?.[0]?.id || null;
}

async function crearCarpeta(DB, nombre, carpetaPadreId) {
  const token = await tokenActivo(DB);
  const metadata = { name: nombre, mimeType: "application/vnd.google-apps.folder" };
  if (carpetaPadreId) metadata.parents = [carpetaPadreId];
  const r = await fetch(`${DRIVE_API}?fields=id`, {
    method: "POST",
    headers: driveHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify(metadata),
  });
  if (!r.ok) throw new Error("Error al crear carpeta en Google Drive: " + (await r.text()));
  const data = await r.json();
  return data.id;
}

/** ¿La carpeta guardada todavía sirve? Si alguien la mandó a la papelera, subir ahí NO da error: el
 *  comprobante se va a la papelera y Google lo borra a los 30 días. Si Victor reconecta Drive con otra
 *  cuenta, la cuenta nueva no la ve y Drive responde 404. En los dos casos hay que buscarla de nuevo.
 *  Cualquier otra falla se lanza: sin saber si existe no se crea otra, para no duplicar carpetas. */
async function carpetaSigueViva(DB, id) {
  const token = await tokenActivo(DB);
  const r = await fetch(`${DRIVE_API}/${encodeURIComponent(id)}?fields=id,trashed`, { headers: driveHeaders(token) });
  if (r.status === 404) return false;
  if (!r.ok) throw new Error("Error al revisar carpeta en Google Drive: " + (await r.text()));
  const data = await r.json();
  return data.trashed !== true;
}

/** Devuelve la carpeta guardada si sigue viva; si no, la busca por nombre dentro de su padre o la crea,
 *  y guarda el id nuevo. `padre` es una función para revisar la carpeta padre solo cuando hace falta. */
async function asegurarCarpeta(DB, { guardada, nombre, padre = async () => null, guardar }) {
  if (guardada && await carpetaSigueViva(DB, guardada)) return guardada;
  const padreId = await padre();
  let id = await buscarCarpeta(DB, nombre, padreId);
  if (!id) id = await crearCarpeta(DB, nombre, padreId);
  guardar(id);
  return id;
}

async function asegurarCarpetaRaiz(DB) {
  return asegurarCarpeta(DB, {
    guardada: DB.drive.carpeta_raiz_id, nombre: CARPETA_RAIZ_NOMBRE,
    guardar: (id) => { DB.drive.carpeta_raiz_id = id; },
  });
}

async function asegurarCarpetaEmpleado(DB, usuarioObj) {
  return asegurarCarpeta(DB, {
    guardada: usuarioObj.drive_folder_id, nombre: `${usuarioObj.nombre} (${usuarioObj.usuario})`,
    padre: () => asegurarCarpetaRaiz(DB),
    guardar: (id) => { usuarioObj.drive_folder_id = id; },
  });
}

async function asegurarCarpetaGarantiasRaiz(DB) {
  return asegurarCarpeta(DB, {
    guardada: DB.drive.carpeta_garantias_id, nombre: CARPETA_GARANTIAS_NOMBRE,
    guardar: (id) => { DB.drive.carpeta_garantias_id = id; },
  });
}

async function asegurarCarpetaGarantia(DB, garantia) {
  return asegurarCarpeta(DB, {
    guardada: garantia.drive_folder_id, nombre: garantia.folio,
    padre: () => asegurarCarpetaGarantiasRaiz(DB),
    guardar: (id) => { garantia.drive_folder_id = id; },
  });
}

async function asegurarCarpetaGastosRaiz(DB) {
  return asegurarCarpeta(DB, {
    guardada: DB.drive.carpeta_gastos_id, nombre: CARPETA_GASTOS_NOMBRE,
    guardar: (id) => { DB.drive.carpeta_gastos_id = id; },
  });
}

/** Subcarpeta por sucursal dentro de "Comprobantes de Gastos". Se agrupa por
 *  tienda (y no por mes o por gasto) porque es como Victor va a buscar un
 *  comprobante cuando lo necesite. */
async function asegurarCarpetaGastosSucursal(DB, sucursal) {
  return asegurarCarpeta(DB, {
    guardada: sucursal.drive_folder_gastos_id, nombre: sucursal.nombre || `Sucursal ${sucursal.id}`,
    padre: () => asegurarCarpetaGastosRaiz(DB),
    guardar: (id) => { sucursal.drive_folder_gastos_id = id; },
  });
}

async function asegurarCarpetaDepositosRaiz(DB) {
  return asegurarCarpeta(DB, {
    guardada: DB.drive.carpeta_depositos_id, nombre: CARPETA_DEPOSITOS_NOMBRE,
    guardar: (id) => { DB.drive.carpeta_depositos_id = id; },
  });
}

/** Subcarpeta por sucursal dentro de "Comprobantes de Depósitos". Mismo
 *  criterio que asegurarCarpetaGastosSucursal: se agrupa por tienda. */
async function asegurarCarpetaDepositosSucursal(DB, sucursal) {
  return asegurarCarpeta(DB, {
    guardada: sucursal.drive_folder_depositos_id, nombre: sucursal.nombre || `Sucursal ${sucursal.id}`,
    padre: () => asegurarCarpetaDepositosRaiz(DB),
    guardar: (id) => { sucursal.drive_folder_depositos_id = id; },
  });
}

async function asegurarCarpetaCuentasBancoRaiz(DB) {
  return asegurarCarpeta(DB, {
    guardada: DB.drive.carpeta_cuentas_banco_id, nombre: "Comprobantes de Cuentas Bancarias",
    guardar: (id) => { DB.drive.carpeta_cuentas_banco_id = id; },
  });
}

async function asegurarCarpetaCuentaBanco(DB, cuenta) {
  return asegurarCarpeta(DB, {
    guardada: cuenta.drive_folder_id, nombre: cuenta.nombre || `Cuenta ${cuenta.id}`,
    padre: () => asegurarCarpetaCuentasBancoRaiz(DB),
    guardar: (id) => { cuenta.drive_folder_id = id; },
  });
}

async function asegurarCarpetaActividadesRaiz(DB) {
  return asegurarCarpeta(DB, {
    guardada: DB.drive.carpeta_actividades_id, nombre: "Evidencias de Actividades",
    guardar: (id) => { DB.drive.carpeta_actividades_id = id; },
  });
}

// Evidencias de metas del corporativo que no son de ninguna tienda (decisión de Victor 2026-10-22): carpeta propia
// dentro de "Evidencias de Actividades", nunca la carpeta de la persona, que guarda sus documentos de Recursos Humanos.
async function asegurarCarpetaCorporativo(DB) {
  return asegurarCarpeta(DB, {
    guardada: DB.drive.carpeta_corporativo_id, nombre: "Corporativo",
    padre: () => asegurarCarpetaActividadesRaiz(DB),
    guardar: (id) => { DB.drive.carpeta_corporativo_id = id; },
  });
}

async function asegurarCarpetaActividadesSucursal(DB, sucursal) {
  return asegurarCarpeta(DB, {
    guardada: sucursal.drive_folder_actividades_id, nombre: sucursal.nombre || `Sucursal ${sucursal.id}`,
    padre: () => asegurarCarpetaActividadesRaiz(DB),
    guardar: (id) => { sucursal.drive_folder_actividades_id = id; },
  });
}

/** Carpeta raíz de los respaldos automáticos. Aparte de los comprobantes a
 *  propósito: son cosas distintas y Victor las va a mirar por separado. */
async function asegurarCarpetaRespaldos(DB) {
  return asegurarCarpeta(DB, {
    guardada: DB.respaldos?.carpeta_drive_id, nombre: CARPETA_RESPALDOS_NOMBRE,
    guardar: (id) => { if (DB.respaldos) DB.respaldos.carpeta_drive_id = id; },
  });
}

async function subirArchivoADrive(DB, { nombre, mimeType, contenidoBuffer, carpetaId }) {
  const token = await tokenActivo(DB);
  const boundary = `unisound_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const metadata = { name: nombre, parents: [carpetaId] };
  const delimiter = `\r\n--${boundary}\r\n`;
  const closeDelim = `\r\n--${boundary}--`;
  const parteMetadata = delimiter + "Content-Type: application/json; charset=UTF-8\r\n\r\n" + JSON.stringify(metadata);
  const encabezadoMedia = delimiter + `Content-Type: ${mimeType}\r\n\r\n`;
  const body = Buffer.concat([
    Buffer.from(parteMetadata, "utf8"),
    Buffer.from(encabezadoMedia, "utf8"),
    contenidoBuffer,
    Buffer.from(closeDelim, "utf8"),
  ]);

  const r = await fetch(`${DRIVE_UPLOAD_API}?uploadType=multipart&fields=id,webViewLink`, {
    method: "POST",
    headers: driveHeaders(token, { "Content-Type": `multipart/related; boundary=${boundary}` }),
    body,
  });
  if (!r.ok) throw new Error("Error al subir archivo a Google Drive: " + (await r.text()));
  return await r.json();
}

/** Baja el contenido de un archivo de Drive como Buffer. `alt=media` pide el
 *  contenido y no los metadatos. */
async function descargarArchivoDeDrive(DB, fileId) {
  const token = await tokenActivo(DB);
  const r = await fetch(`${DRIVE_API}/${fileId}?alt=media`, { headers: driveHeaders(token) });
  if (!r.ok) throw new Error("Error al descargar archivo de Google Drive: " + (await r.text()));
  return Buffer.from(await r.arrayBuffer());
}

async function eliminarArchivoDeDrive(DB, fileId) {
  const token = await tokenActivo(DB);
  const controlador = new AbortController();
  const temporizador = setTimeout(() => controlador.abort(), 30000);
  try {
    const r = await fetch(`${DRIVE_API}/${fileId}`, {
      method: "DELETE",
      headers: driveHeaders(token), signal: controlador.signal,
    });
    if (!r.ok && r.status !== 404) {
      throw new Error("Error al borrar archivo en Google Drive: " + (await r.text()));
    }
  } finally {
    clearTimeout(temporizador);
  }
}

// Solo los trozos SICAR usan esta descarga: los consumidores existentes conservan su contrato.
async function descargarArchivoDeDriveLimitado(DB, fileId, maxBytes) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new Error("El límite de descarga debe ser un entero positivo.");
  const token = await tokenActivo(DB);
  const controlador = new AbortController();
  const temporizador = setTimeout(() => controlador.abort(), 60000);
  let lector;
  try {
    const r = await fetch(`${DRIVE_API}/${fileId}?alt=media`, {
      headers: driveHeaders(token), signal: controlador.signal,
    });
    if (!r.ok) throw new Error("Error al descargar archivo de Google Drive: " + (await r.text()));
    if (!r.body) throw new Error("Drive devolvió un archivo sin contenido.");
    lector = r.body.getReader();
    const partes = [];
    let total = 0;
    while (true) {
      const { done, value } = await lector.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        const error = new Error("El trozo de respaldo excede el límite de descarga.");
        error.codigo = 'TROZO_EXCESIVO';
        controlador.abort();
        try { await lector.cancel(); } catch { /* Se conserva el error de tamaño. */ }
        throw error;
      }
      partes.push(Buffer.from(value));
    }
    return Buffer.concat(partes, total);
  } finally {
    clearTimeout(temporizador);
    lector?.releaseLock();
  }
}

module.exports = {
  descargarArchivoDeDriveLimitado,
  intercambiarCodigo, urlAutorizacion, tokenActivo, verificarConexion,
  asegurarCarpetaRaiz, asegurarCarpetaEmpleado,
  asegurarCarpetaGarantia,
  asegurarCarpetaGastosRaiz, asegurarCarpetaGastosSucursal,
  asegurarCarpetaDepositosRaiz, asegurarCarpetaDepositosSucursal,
  asegurarCarpetaCuentaBanco,
  asegurarCarpetaActividadesRaiz, asegurarCarpetaActividadesSucursal, asegurarCarpetaCorporativo,
  asegurarCarpetaRespaldos, CARPETA_RESPALDOS_NOMBRE,
  subirArchivoADrive, eliminarArchivoDeDrive, descargarArchivoDeDrive,
  CARPETA_RAIZ_NOMBRE, CARPETA_GARANTIAS_NOMBRE, CARPETA_GASTOS_NOMBRE, CARPETA_DEPOSITOS_NOMBRE,
};
