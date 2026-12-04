/**
 * depositos.js — Depósitos de cada tienda a la cuenta común (el CEDIS compra y
 * reparte). Mismo patrón que gastos.js: funciones planas, bitácora, guard de
 * alcance DENTRO del módulo, folio SÍNCRONO. El comprobante es OPCIONAL: el
 * depósito se registra ANTES de tocar Drive, así que una falla de Drive no
 * bloquea el registro (el monto es lo importante).
 */

const { dentroDeAlcance } = require("./auth");
const { fechaLocal } = require("./fechas");
const { exigirImporte } = require("./importes");
const { buscarCuenta, opcionesDeCuenta } = require("./cuentasBanco");

const FORMAS_PAGO_DEPOSITO = ["EFECTIVO", "TRANSFERENCIA"];
const MIME_VALIDOS = ["application/pdf", "image/jpeg", "image/png"];
const TAMANO_MAXIMO_BYTES = 10 * 1024 * 1024;

function siguienteId(lista) {
  return lista.length ? Math.max(...lista.map((x) => x.id)) + 1 : 1;
}
function reservarSiguienteId(DB) {
  const maxExistente = DB.cuenta_comun.depositos.reduce((m, d) => Math.max(m, d.id), 0);
  DB.cuenta_comun.ultimo_id = Math.max(DB.cuenta_comun.ultimo_id || 0, maxExistente) + 1;
  return DB.cuenta_comun.ultimo_id;
}
function redondear(n) { return Math.round((Number(n) || 0) * 100) / 100; }

function pushMovimiento(DB, deposito, tipo, descripcion, usuario) {
  DB.cuenta_comun.deposito_movimientos.push({
    id: siguienteId(DB.cuenta_comun.deposito_movimientos),
    deposito_id: deposito.id,
    fecha: new Date().toISOString(),
    usuario: usuario?.nombre || "—",
    tipo, descripcion: descripcion || "",
  });
}

/** Depósitos con una subida de comprobante EN CURSO. Se guarda aparte (WeakSet
 *  sobre el propio objeto) y no como campo del registro, para que no acabe
 *  escrito en SQLite ni viajando al frontend: es estado de un instante, no dato
 *  del depósito. */
const adjuntosEnCurso = new WeakSet();

function buscarConGuardia(DB, id, alcance) {
  const d = DB.cuenta_comun.depositos.find((x) => x.id === Number(id));
  if (!d) throw new Error("Depósito no encontrado");
  if (!dentroDeAlcance(d.sucursal_id, alcance)) throw new Error("Depósito no encontrado");
  return d;
}

function buscarCuentaActiva(DB, id) {
  if (!DB.cuenta_comun.cuentas?.length) throw new Error("Cuenta no encontrada");
  const cuenta = buscarCuenta(DB, id);
  if (cuenta.activa !== true) throw new Error("Elige una cuenta activa");
  return cuenta;
}

async function crearDeposito(DB, datos, sucursalId, usuario, drive) {
  const monto = Number(datos.monto);
  if (!Number.isFinite(monto) || monto <= 0) throw new Error("El monto debe ser un número mayor que cero");
  const montoRedondeado = redondear(exigirImporte(monto, "el depósito"));
  if (montoRedondeado <= 0) throw new Error("El monto debe ser un número mayor que cero");

  const forma_pago = (datos.forma_pago || "").toUpperCase();
  if (!FORMAS_PAGO_DEPOSITO.includes(forma_pago)) throw new Error("Elige una forma de pago válida");

  const sucursal_id = Number(sucursalId);
  if (!Number.isFinite(sucursal_id) || sucursal_id <= 0) {
    throw new Error("No se pudo determinar tu sucursal — vuelve a iniciar sesión antes de registrar el depósito");
  }
  const sucursal = DB.pos.sucursales.find((s) => s.id === sucursal_id) || { id: sucursal_id };

  // Validación SÍNCRONA del archivo (si viene), ANTES de crear nada: un archivo
  // inválido rechaza todo limpio. La subida (red) sí se deja fallar sin bloquear.
  const archivo = datos.archivo;
  let buffer = null;
  if (archivo && archivo.contenido_base64) {
    if (!MIME_VALIDOS.includes(archivo.tipo_mime)) throw new Error("Tipo de archivo no permitido — solo PDF, JPG o PNG");
    buffer = Buffer.from(archivo.contenido_base64, "base64");
    if (buffer.length > TAMANO_MAXIMO_BYTES) throw new Error("El archivo no puede pesar más de 10 MB");
  }

  let cuenta = null;
  if (DB.cuenta_comun.cuentas?.length && opcionesDeCuenta(DB).length) {
    if (datos.cuenta_id == null || (typeof datos.cuenta_id === "string" && !datos.cuenta_id.trim())) {
      throw new Error("Elige la cuenta a la que entró el depósito");
    }
    cuenta = buscarCuentaActiva(DB, datos.cuenta_id);
  }

  // Folio SÍNCRONO + push ANTES de cualquier await (ver Global Constraints).
  const nuevoId = reservarSiguienteId(DB);
  const folio = `DEP-${String(nuevoId).padStart(4, "0")}`;
  const ahora = new Date().toISOString();
  const deposito = {
    id: nuevoId, folio,
    fecha: fechaLocal(ahora), fecha_hora: ahora,
    sucursal_id, monto: montoRedondeado, forma_pago, cuenta_id: cuenta?.id ?? null,
    referencia: (datos.referencia || "").trim(),
    nota: (datos.nota || "").trim(),
    nombre_archivo: null, drive_file_id: null, drive_link: null,
    usuario_id: usuario?.id ?? null, usuario_nombre: usuario?.nombre || "—",
    estatus: "activo", motivo_cancelacion: null,
  };
  DB.cuenta_comun.depositos.push(deposito);
  const destino = cuenta ? `; Cuenta: ${cuenta.nombre}` : "; Sin cuenta asignada";
  pushMovimiento(DB, deposito, "creacion", `Depósito: $${deposito.monto.toFixed(2)} (${forma_pago})${destino}`, usuario);

  // Comprobante OPCIONAL: si Drive falla, el depósito ya quedó registrado.
  if (buffer) {
    // El depósito YA está en la lista (push de arriba) y todavía sin enlace, así
    // que durante esta subida sale en GET /depositos con drive_link null y la
    // pantalla le pinta el clip de "adjuntar". Sin esta marca, otra persona
    // puede adjuntarle una ficha distinta mientras esta sube, y el registro
    // termina apuntando a una mientras la bitácora nombra la otra. Se marca
    // ANTES del primer await, por la misma razón que el folio es síncrono.
    adjuntosEnCurso.add(deposito);
    try {
      const carpetaId = await drive.asegurarCarpetaDepositosSucursal(DB, sucursal);
      const subido = await drive.subirArchivoADrive(DB, {
        nombre: `${folio} - ${archivo.nombre_archivo}`,
        mimeType: archivo.tipo_mime, contenidoBuffer: buffer, carpetaId,
      });
      if (subido && subido.id && subido.webViewLink) {
        deposito.nombre_archivo = archivo.nombre_archivo;
        deposito.drive_file_id = subido.id;
        deposito.drive_link = subido.webViewLink;
      }
    } catch (_) {
      // Drive caído: se conserva el depósito sin comprobante. No se bloquea.
    } finally {
      adjuntosEnCurso.delete(deposito);
    }
  }
  return deposito;
}

/**
 * Adjunta la ficha a un depósito ACTIVO que todavía NO tiene comprobante.
 *
 * Existe porque el comprobante es opcional al capturar: antes, la cajera que
 * registraba sin ficha tenía que CANCELAR y recapturar para agregarla, y el
 * historial acababa lleno de cancelaciones que no cancelaban nada.
 *
 * A diferencia de crearDeposito, aquí una falla de Drive SÍ revienta la
 * operación: subir el archivo es lo único que se pidió, y decir "listo" sin
 * haberlo subido dejaría a la cajera creyendo que ya hay respaldo.
 */
async function adjuntarComprobante(DB, id, archivo, usuario, alcance, drive) {
  // Guard de alcance DENTRO del módulo, igual que cancelarDeposito: la capa de
  // rutas nunca decide qué depósito es visible para quién.
  const d = buscarConGuardia(DB, id, alcance);
  if (d.estatus === "cancelado") {
    throw new Error("Ese depósito está cancelado — no se le puede adjuntar comprobante");
  }
  // Reemplazar sería borrar evidencia: la ficha anterior quedaría huérfana en
  // Drive y el registro apuntaría a otra cosa. Si la ficha está equivocada, el
  // camino correcto sigue siendo cancelar el depósito y recapturarlo.
  if (d.drive_file_id) {
    throw new Error("Ese depósito ya tiene comprobante — no se puede reemplazar");
  }

  // Validación SÍNCRONA del archivo ANTES de mutar o subir nada (mismas reglas
  // que al capturar): un archivo inválido rechaza todo limpio.
  if (!archivo || !archivo.contenido_base64) {
    throw new Error("Adjunta la ficha del depósito — PDF, JPG o PNG");
  }
  if (!MIME_VALIDOS.includes(archivo.tipo_mime)) {
    throw new Error("Tipo de archivo no permitido — solo PDF, JPG o PNG");
  }
  const buffer = Buffer.from(archivo.contenido_base64, "base64");
  if (buffer.length > TAMANO_MAXIMO_BYTES) throw new Error("El archivo no puede pesar más de 10 MB");

  // Marca SÍNCRONA de "subida en curso", antes del primer await: dos clics
  // seguidos (o dos usuarios) pasarían los dos el chequeo de "ya tiene
  // comprobante" mientras el primero espera a Drive, y el segundo pisaría el
  // enlace del primero al volver — justo el reemplazo que se prohíbe arriba.
  if (adjuntosEnCurso.has(d)) throw new Error("Ya se está subiendo un comprobante para ese depósito");
  adjuntosEnCurso.add(d);
  try {
    const sucursal = DB.pos.sucursales.find((s) => s.id === d.sucursal_id) || { id: d.sucursal_id };
    const carpetaId = await drive.asegurarCarpetaDepositosSucursal(DB, sucursal);
    const subido = await drive.subirArchivoADrive(DB, {
      nombre: `${d.folio} - ${archivo.nombre_archivo}`,
      mimeType: archivo.tipo_mime, contenidoBuffer: buffer, carpetaId,
    });
    if (!subido || !subido.id || !subido.webViewLink) {
      throw new Error("Drive no confirmó la subida del comprobante — inténtalo de nuevo");
    }
    // Se revalida DESPUÉS de los await: los chequeos de arriba miraron el
    // estado de hace varios segundos, y en ese rato el depósito pudo recibir
    // comprobante por otra vía o quedar cancelado. Asignar a ciegas dejaría al
    // registro apuntando a una ficha y a la bitácora nombrando otra. El archivo
    // ya subido queda huérfano en Drive: es el lado seguro del error.
    if (d.drive_file_id) {
      throw new Error("Ese depósito ya tiene comprobante — no se puede reemplazar");
    }
    if (d.estatus === "cancelado") {
      throw new Error("Ese depósito está cancelado — no se le puede adjuntar comprobante");
    }
    d.nombre_archivo = archivo.nombre_archivo;
    d.drive_file_id = subido.id;
    d.drive_link = subido.webViewLink;
  } finally {
    adjuntosEnCurso.delete(d);
  }

  pushMovimiento(DB, d, "comprobante", `Comprobante adjuntado: ${d.nombre_archivo}`, usuario);
  return d;
}

/** Cancela SIN borrar. Se conserva el comprobante en Drive a propósito: la
 *  cancelación nunca debe fallar por que Drive esté caído, y el comprobante es
 *  evidencia de lo que se canceló. (Deliberadamente distinto de la nota del
 *  spec: robustez sobre limpieza.) */
function cancelarDeposito(DB, id, motivo, usuario, alcance) {
  const d = buscarConGuardia(DB, id, alcance);
  if (d.estatus === "cancelado") throw new Error("Ese depósito ya está cancelado");
  const limpio = (motivo || "").trim();
  if (!limpio) throw new Error("Escribe el motivo de la cancelación");
  d.estatus = "cancelado";
  d.motivo_cancelacion = limpio;
  pushMovimiento(DB, d, "cancelacion", `Cancelado: ${limpio}`, usuario);
  return d;
}

/** Operación global: la ruta exige administrar_cuentas y alcance global. */
function asignarCuentaDeposito(DB, id, cuentaId, usuario) {
  const deposito = buscarConGuardia(DB, id, { verTodas: true, sucursalId: null });
  if (deposito.estatus !== "activo") throw new Error("El depósito debe estar activo para asignarle cuenta");
  if (deposito.cuenta_id != null) throw new Error("Ese depósito ya tiene cuenta — no se puede cambiar");
  const cuenta = buscarCuentaActiva(DB, cuentaId);
  deposito.cuenta_id = cuenta.id;
  pushMovimiento(DB, deposito, "cuenta", `Cuenta asignada: ${cuenta.nombre}`, usuario);
  return deposito;
}

function enRango(fecha, desde, hasta) {
  if (desde && fecha < desde) return false;
  if (hasta && fecha > hasta) return false;
  return true;
}

function listarDepositos(DB, filtros, alcance) {
  const { fecha_inicio, fecha_fin, estatus } = filtros || {};
  const nombreSucursal = (id) => (DB.pos.sucursales.find((s) => s.id === id) || {}).nombre || "—";
  let lista = DB.cuenta_comun.depositos.filter((d) => dentroDeAlcance(d.sucursal_id, alcance));
  lista = lista.filter((d) => enRango(d.fecha, fecha_inicio, fecha_fin));
  if (estatus) lista = lista.filter((d) => d.estatus === estatus);
  return lista
    .map((d) => ({
      ...d, sucursal_nombre: nombreSucursal(d.sucursal_id),
      cuenta_nombre: DB.cuenta_comun.cuentas?.find((c) => c.id === d.cuenta_id)?.nombre ?? null,
    }))
    .sort((a, b) => b.fecha_hora.localeCompare(a.fecha_hora));
}

module.exports = {
  crearDeposito, cancelarDeposito, adjuntarComprobante, listarDepositos, buscarConGuardia,
  asignarCuentaDeposito,
  FORMAS_PAGO_DEPOSITO, MIME_VALIDOS, TAMANO_MAXIMO_BYTES,
};
