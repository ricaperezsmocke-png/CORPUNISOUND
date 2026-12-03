const { fechaLocal } = require("./fechas");
const { exigirImporte } = require("./importes");

const TIPOS_MOVIMIENTO = [
  { tipo: "PAGO_PROVEEDOR", direccion: "SALIDA", etiqueta: "Pago a proveedor" },
  { tipo: "COMISION_BANCARIA", direccion: "SALIDA", etiqueta: "Comisión o cargo bancario" },
  { tipo: "RETIRO", direccion: "SALIDA", etiqueta: "Retiro" },
  { tipo: "OTRA_SALIDA", direccion: "SALIDA", etiqueta: "Otra salida" },
  { tipo: "TERMINAL_TARJETA", direccion: "ENTRADA", etiqueta: "Abono de terminal de tarjeta" },
  { tipo: "MERCADOLIBRE_WEB", direccion: "ENTRADA", etiqueta: "MercadoLibre / venta web" },
  { tipo: "TRANSFERENCIA_CLIENTE", direccion: "ENTRADA", etiqueta: "Transferencia de cliente" },
  { tipo: "OTRA_ENTRADA", direccion: "ENTRADA", etiqueta: "Otra entrada" },
  { tipo: "TRASPASO", direccion: "TRASPASO", etiqueta: "Traspaso entre cuentas" },
];

function bitacora(DB, entidad, entidad_id, tipo, descripcion, usuario) {
  const registros = DB.cuenta_comun.bitacora_cuentas;
  registros.push({
    id: registros.reduce((max, r) => Math.max(max, r.id), 0) + 1,
    entidad, entidad_id, fecha: new Date().toISOString(),
    usuario: usuario?.nombre || "—", tipo, descripcion,
  });
}

function textoObligatorio(valor, campo) {
  if (typeof valor !== "string" || !valor.trim()) throw new Error(`El ${campo} es obligatorio`);
  return valor.trim();
}

function validarCatalogo(DB, datos, id) {
  const nombre = textoObligatorio(datos.nombre, "nombre");
  const banco = textoObligatorio(datos.banco, "banco");
  if (DB.cuenta_comun.cuentas.some((c) => c.id !== id && c.nombre.trim().toLowerCase() === nombre.toLowerCase())) {
    throw new Error("Ya existe una cuenta con ese nombre");
  }
  if (typeof datos.ultimos4 !== "string" || !/^\d{4}$/.test(datos.ultimos4)) {
    throw new Error("Los últimos cuatro dígitos deben ser exactamente 4 dígitos");
  }
  if (datos.nota != null && typeof datos.nota !== "string") throw new Error("La nota debe ser texto");
  return { nombre, banco, ultimos4: datos.ultimos4, nota: (datos.nota || "").trim() };
}

function crearCuenta(DB, datos, usuario) {
  const campos = validarCatalogo(DB, datos);
  const comun = DB.cuenta_comun;
  const maxExistente = comun.cuentas.reduce((max, c) => Math.max(max, c.id), 0);
  comun.ultimo_id_cuenta = Math.max(comun.ultimo_id_cuenta || 0, maxExistente) + 1;
  const cuenta = {
    id: comun.ultimo_id_cuenta, ...campos, activa: true,
    saldo_inicial: null, saldo_inicial_fecha: null, drive_folder_id: null,
    creada_por: usuario?.nombre || "—", fecha_hora: new Date().toISOString(),
  };
  comun.cuentas.push(cuenta);
  bitacora(DB, "cuenta", cuenta.id, "creacion", `Cuenta creada: ${JSON.stringify(campos)}`, usuario);
  return cuenta;
}

function buscarCuenta(DB, id) {
  const numero = (typeof id === "number" || (typeof id === "string" && id.trim())) ? Number(id) : NaN;
  if (!Number.isSafeInteger(numero) || numero <= 0) throw new Error("Cuenta no encontrada");
  const cuenta = DB.cuenta_comun.cuentas.find((c) => c.id === numero);
  if (!cuenta) throw new Error("Cuenta no encontrada");
  return cuenta;
}

function editarCuenta(DB, id, cambios, usuario) {
  const cuenta = buscarCuenta(DB, id);
  const permitidos = ["nombre", "banco", "ultimos4", "nota", "activa"];
  const nuevos = {};
  for (const campo of permitidos) {
    if (Object.prototype.hasOwnProperty.call(cambios, campo)) nuevos[campo] = cambios[campo];
  }
  if (Object.prototype.hasOwnProperty.call(nuevos, "activa") && typeof nuevos.activa !== "boolean") {
    throw new Error("Activa debe ser un booleano");
  }
  const campos = validarCatalogo(DB, { ...cuenta, ...nuevos }, cuenta.id);
  const antes = Object.fromEntries(permitidos.map((campo) => [campo, cuenta[campo]]));
  const despues = { ...campos, activa: nuevos.activa ?? cuenta.activa };
  if (JSON.stringify(antes) === JSON.stringify(despues)) return cuenta;
  Object.assign(cuenta, despues);
  bitacora(DB, "cuenta", cuenta.id, "edicion", `${JSON.stringify(antes)} → ${JSON.stringify(despues)}`, usuario);
  return cuenta;
}

function capturarSaldoInicial(DB, id, { saldo, fecha, motivo }, usuario) {
  const cuenta = buscarCuenta(DB, id);
  if ((typeof saldo !== "number" && typeof saldo !== "string") || (typeof saldo === "string" && !saldo.trim())) {
    throw new Error("El saldo debe ser un importe válido");
  }
  const importe = exigirImporte(Number(saldo), "saldo inicial");
  const fechaValida = typeof fecha === "string" && /^\d{4}-\d{2}-\d{2}$/.test(fecha);
  const dia = fechaValida ? new Date(`${fecha}T00:00:00Z`) : new Date(NaN);
  if (!Number.isFinite(dia.getTime()) || dia.toISOString().slice(0, 10) !== fecha || fecha > fechaLocal()) {
    throw new Error("La fecha debe ser válida, en formato YYYY-MM-DD y no futura");
  }
  const razon = typeof motivo === "string" ? motivo.trim() : "";
  if (cuenta.saldo_inicial != null && !razon) throw new Error("El motivo es obligatorio para corregir el saldo inicial");
  const anterior = cuenta.saldo_inicial == null
    ? "Sin saldo inicial" : `$${cuenta.saldo_inicial.toFixed(2)} al ${cuenta.saldo_inicial_fecha}`;
  const nuevo = Math.round(importe * 100) / 100;
  cuenta.saldo_inicial = nuevo;
  cuenta.saldo_inicial_fecha = fecha;
  const descripcion = `${anterior} → $${nuevo.toFixed(2)} al ${fecha}${razon ? `; Motivo: ${razon}` : ""}`;
  bitacora(DB, "cuenta", cuenta.id, "saldo_inicial", descripcion, usuario);
  return cuenta;
}

function opcionesDeCuenta(DB) {
  return DB.cuenta_comun.cuentas.filter((c) => c.activa === true)
    .map(({ id, nombre, banco, ultimos4 }) => ({ id, nombre, banco, ultimos4 }));
}

function exigirCuentaActiva(DB, id) {
  const cuenta = buscarCuenta(DB, id);
  if (cuenta.activa !== true) throw new Error("La cuenta debe estar activa");
  return cuenta;
}

async function crearMovimientoCuenta(DB, datos, usuario, drive) {
  const tipo = TIPOS_MOVIMIENTO.find((opcion) => opcion.tipo === datos.tipo);
  if (!tipo) throw new Error("Elige un tipo de movimiento válido");
  const cuenta = exigirCuentaActiva(DB, datos.cuenta_id);
  const destino = tipo.tipo === "TRASPASO" ? exigirCuentaActiva(DB, datos.cuenta_destino_id) : null;
  if (destino?.id === cuenta.id) throw new Error("La cuenta destino debe ser distinta de la cuenta origen");
  if ((typeof datos.monto !== "number" && typeof datos.monto !== "string") || !String(datos.monto).trim()) {
    throw new Error("El monto debe ser un importe válido");
  }
  const importe = exigirImporte(Number(datos.monto), "el movimiento de cuenta");
  const monto = Math.round(importe * 100) / 100;
  if (importe <= 0 || monto <= 0) throw new Error("El monto debe ser mayor que cero");
  const descripcion = textoObligatorio(datos.descripcion, "campo descripción");
  const referencia = typeof datos.referencia === "string" ? datos.referencia.trim() : "";
  const archivo = datos.archivo;
  if (!archivo || typeof archivo.contenido_base64 !== "string" || !archivo.contenido_base64) {
    throw new Error("El comprobante es obligatorio");
  }
  if (!["application/pdf", "image/jpeg", "image/png"].includes(archivo.tipo_mime)) {
    throw new Error("Tipo de archivo no permitido — solo PDF, JPG o PNG");
  }
  const buffer = Buffer.from(archivo.contenido_base64, "base64");
  if (!buffer.length) throw new Error("El comprobante está vacío o no es válido");
  if (buffer.length > 10 * 1024 * 1024) throw new Error("El archivo no puede pesar más de 10 MB");
  const nombre_archivo = typeof archivo.nombre_archivo === "string" ? archivo.nombre_archivo : "comprobante";
  const mimeType = archivo.tipo_mime;
  const actor = { id: usuario?.id ?? null, nombre: usuario?.nombre || "—" };

  // Reserva síncrona: las subidas concurrentes y las fallidas consumen folios distintos.
  const comun = DB.cuenta_comun;
  const maxExistente = comun.movimientos_cuenta.reduce((max, m) => Math.max(max, m.id), 0);
  const id = Math.max(comun.ultimo_id_movimiento_cuenta || 0, maxExistente) + 1;
  comun.ultimo_id_movimiento_cuenta = id;
  const folio = `MCB-${String(id).padStart(4, "0")}`;
  let subido;
  let causa = "Drive";
  try {
    const carpetaId = await drive.asegurarCarpetaCuentaBanco(DB, cuenta);
    subido = await drive.subirArchivoADrive(DB, {
      nombre: `${folio} - ${descripcion} - ${nombre_archivo}`,
      mimeType, contenidoBuffer: buffer, carpetaId,
    });
    if (!subido?.id || !subido.webViewLink) {
      throw new Error("Drive no confirmó la subida del comprobante — inténtalo de nuevo");
    }
    causa = "cuenta desactivada";
    exigirCuentaActiva(DB, cuenta.id);
    if (destino) exigirCuentaActiva(DB, destino.id);
  } catch (error) {
    bitacora(DB, "movimiento", id, "folio_sin_usar",
      `${folio} sin usar por ${causa}: ${error.message || String(error)}`, actor);
    throw error;
  }
  const ahora = new Date().toISOString();
  const movimiento = {
    id, folio, fecha: fechaLocal(ahora), fecha_hora: ahora,
    tipo: tipo.tipo, direccion: tipo.direccion, cuenta_id: cuenta.id, cuenta_destino_id: destino?.id ?? null,
    monto, descripcion, referencia, nombre_archivo, drive_file_id: subido.id, drive_link: subido.webViewLink,
    usuario_id: actor.id, usuario_nombre: actor.nombre, estatus: "activo", motivo_cancelacion: null,
  };
  comun.movimientos_cuenta.push(movimiento);
  bitacora(DB, "movimiento", id, "creacion",
    `${folio}: ${tipo.etiqueta} — $${monto.toFixed(2)} — ${cuenta.nombre}${destino ? ` → ${destino.nombre}` : ""}`, actor);
  return movimiento;
}

function cancelarMovimientoCuenta(DB, id, motivo, usuario) {
  const numero = (typeof id === "number" || (typeof id === "string" && id.trim())) ? Number(id) : NaN;
  const movimiento = DB.cuenta_comun.movimientos_cuenta.find((m) => m.id === numero);
  if (!movimiento) throw new Error("Movimiento no encontrado");
  if (movimiento.estatus === "cancelado") throw new Error("Ese movimiento ya está cancelado");
  const razon = textoObligatorio(motivo, "motivo de cancelación");
  movimiento.estatus = "cancelado";
  movimiento.motivo_cancelacion = razon;
  bitacora(DB, "movimiento", movimiento.id, "cancelacion", `${movimiento.folio} cancelado: ${razon}`, usuario);
  return movimiento;
}

function listarMovimientosCuenta(DB, { cuenta_id, fecha_inicio, fecha_fin, estatus } = {}) {
  return DB.cuenta_comun.movimientos_cuenta.filter((m) => {
    if (cuenta_id != null && m.cuenta_id !== Number(cuenta_id) && m.cuenta_destino_id !== Number(cuenta_id)) return false;
    if (fecha_inicio && m.fecha < fecha_inicio) return false;
    if (fecha_fin && m.fecha > fecha_fin) return false;
    if (estatus && m.estatus !== estatus) return false;
    return true;
  });
}

module.exports = {
  crearCuenta, editarCuenta, capturarSaldoInicial, buscarCuenta, opcionesDeCuenta,
  TIPOS_MOVIMIENTO, bitacora,
  crearMovimientoCuenta, cancelarMovimientoCuenta, listarMovimientosCuenta,
};
