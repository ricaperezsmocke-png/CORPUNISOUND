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

function bitacora(DB, entidad, entidad_id, tipo, descripcion, usuario, extra = {}) {
  const registros = DB.cuenta_comun.bitacora_cuentas;
  registros.push({
    id: registros.reduce((max, r) => Math.max(max, r.id), 0) + 1,
    entidad, entidad_id, fecha: new Date().toISOString(),
    usuario: usuario?.nombre || "—", tipo, descripcion, ...extra,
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

/** Saldo de banco: importe válido que puede ser 0 o negativo (sobregiro). */
function exigirSaldo(saldo, descripcion) {
  if ((typeof saldo !== "number" && typeof saldo !== "string") || (typeof saldo === "string" && !saldo.trim())) {
    throw new Error("El saldo debe ser un importe válido");
  }
  return exigirImporte(Number(saldo), descripcion);
}

function exigirFechaNoFutura(fecha) {
  const fechaValida = typeof fecha === "string" && /^\d{4}-\d{2}-\d{2}$/.test(fecha);
  const dia = fechaValida ? new Date(`${fecha}T00:00:00Z`) : new Date(NaN);
  if (!Number.isFinite(dia.getTime()) || dia.toISOString().slice(0, 10) !== fecha || fecha > fechaLocal()) {
    throw new Error("La fecha debe ser válida, en formato YYYY-MM-DD y no futura");
  }
  return fecha;
}

function capturarSaldoInicial(DB, id, { saldo, fecha, motivo }, usuario) {
  const cuenta = buscarCuenta(DB, id);
  const importe = exigirSaldo(saldo, "saldo inicial");
  exigirFechaNoFutura(fecha);
  const depositoDelDia = (DB.cuenta_comun.depositos || []).some((d) =>
    d.estatus === "activo" && Number(d.cuenta_id) === cuenta.id && d.fecha === fecha);
  const movimientoDelDia = (DB.cuenta_comun.movimientos_cuenta || []).some((m) =>
    m.estatus === "activo" && m.fecha === fecha
    && (Number(m.cuenta_id) === cuenta.id || Number(m.cuenta_destino_id) === cuenta.id));
  if (depositoDelDia || movimientoDelDia) {
    const diaAnterior = new Date(`${fecha}T00:00:00Z`);
    diaAnterior.setUTCDate(diaAnterior.getUTCDate() - 1);
    const cierreAnterior = diaAnterior.toISOString().slice(0, 10);
    throw new Error(`Ya hay depósitos o movimientos de esta cuenta del ${fecha}. `
      + `Captura la cifra con que cerró el banco el ${cierreAnterior} (día anterior), sacada del estado de cuenta: `
      + "no la de hoy con otra fecha, porque lo de este día se suma solo.");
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
      `${folio} sin usar por ${causa}: ${error.message || String(error)}`, actor,
      { cuenta_id: cuenta.id, ...(destino ? { cuenta_destino_id: destino.id } : {}) });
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

const centavos = (importe) => Math.round(Number(importe) * 100);
const enRango = (fecha, desde, hasta) => (!desde || fecha >= desde) && (!hasta || fecha <= hasta);

/** Efecto en centavos de un movimiento activo sobre la cuenta (0 si no la toca). */
function efectoMovimiento(m, cuentaId) {
  if (m.estatus !== "activo") return 0;
  if (m.direccion === "ENTRADA" && m.cuenta_id === cuentaId) return centavos(m.monto);
  if (m.direccion === "SALIDA" && m.cuenta_id === cuentaId) return -centavos(m.monto);
  if (m.direccion === "TRASPASO") {
    if (m.cuenta_id === cuentaId) return -centavos(m.monto);
    if (m.cuenta_destino_id === cuentaId) return centavos(m.monto);
  }
  return 0;
}

/**
 * Saldo que el sistema espera en la cuenta al cierre de `hastaFecha`. Se calcula al vuelo y nunca
 * se guarda. `null` si falta el saldo inicial o el cierre consultado es anterior a su fecha. Solo cuenta lo
 * fechado DESPUÉS del saldo inicial (que es el saldo al cierre de ese día). Suma en centavos.
 */
function saldoCalculado(DB, cuentaId, hastaFecha = fechaLocal()) {
  const cuenta = buscarCuenta(DB, cuentaId);
  if (cuenta.saldo_inicial == null) return null;
  if (hastaFecha < cuenta.saldo_inicial_fecha) return null;
  const cuentaEnSaldo = (fecha) => fecha > cuenta.saldo_inicial_fecha && fecha <= hastaFecha;
  let total = centavos(cuenta.saldo_inicial);
  for (const d of DB.cuenta_comun.depositos || []) {
    if (d.estatus === "activo" && d.cuenta_id != null && Number(d.cuenta_id) === cuenta.id && cuentaEnSaldo(d.fecha)) {
      total += centavos(d.monto);
    }
  }
  for (const m of DB.cuenta_comun.movimientos_cuenta) {
    if (cuentaEnSaldo(m.fecha)) total += efectoMovimiento(m, cuenta.id);
  }
  return total / 100;
}

/** La captura activa más reciente: mayor fecha; en la misma fecha, la capturada al último. */
function ultimoSaldoReal(DB, cuentaId) {
  let ultimo = null;
  for (const s of DB.cuenta_comun.saldos_banco || []) {
    if (s.cuenta_id !== cuentaId || s.estatus !== "activo") continue;
    const mismaFechaMasNueva = s.fecha === ultimo?.fecha
      && (s.fecha_hora > ultimo.fecha_hora || (s.fecha_hora === ultimo.fecha_hora && s.id > ultimo.id));
    if (!ultimo || s.fecha > ultimo.fecha || mismaFechaMasNueva) ultimo = s;
  }
  return ultimo;
}

/**
 * Saldo real del banco al cierre de `fecha`, capturado por el contador. El comprobante es
 * OPCIONAL: el registro se guarda ANTES de tocar Drive y una falla de Drive no lo bloquea.
 */
async function capturarSaldoBanco(DB, cuentaId, { saldo, fecha, nota, archivo } = {}, usuario, drive) {
  const cuenta = buscarCuenta(DB, cuentaId);
  if (cuenta.saldo_inicial == null) {
    throw new Error("La cuenta no tiene saldo inicial — captúralo antes de capturar el saldo del banco");
  }
  const importe = exigirSaldo(saldo, "saldo del banco");
  exigirFechaNoFutura(fecha);
  if (fecha < cuenta.saldo_inicial_fecha) {
    throw new Error(`La fecha no puede ser anterior a la del saldo inicial (${cuenta.saldo_inicial_fecha})`);
  }
  if (nota != null && typeof nota !== "string") throw new Error("La nota debe ser texto");
  let buffer = null;
  if (archivo && archivo.contenido_base64) {
    if (!["application/pdf", "image/jpeg", "image/png"].includes(archivo.tipo_mime)) {
      throw new Error("Tipo de archivo no permitido — solo PDF, JPG o PNG");
    }
    buffer = Buffer.from(String(archivo.contenido_base64), "base64");
    if (buffer.length > 10 * 1024 * 1024) throw new Error("El archivo no puede pesar más de 10 MB");
    if (!buffer.length) buffer = null;
  }
  const actor = { id: usuario?.id ?? null, nombre: usuario?.nombre || "—" };

  // Id SÍNCRONO + push ANTES de cualquier await.
  const comun = DB.cuenta_comun;
  const maxExistente = comun.saldos_banco.reduce((max, s) => Math.max(max, s.id), 0);
  const id = Math.max(comun.ultimo_id_saldo_banco || 0, maxExistente) + 1;
  comun.ultimo_id_saldo_banco = id;
  const registro = {
    id, cuenta_id: cuenta.id, fecha, saldo: Math.round(importe * 100) / 100, nota: (nota || "").trim(),
    nombre_archivo: null, drive_file_id: null, drive_link: null,
    usuario_id: actor.id, usuario_nombre: actor.nombre, fecha_hora: new Date().toISOString(),
    estatus: "activo", motivo_cancelacion: null,
  };
  comun.saldos_banco.push(registro);
  bitacora(DB, "saldo_banco", id, "creacion", `${cuenta.nombre}: $${registro.saldo.toFixed(2)} al cierre del ${fecha}`, actor);

  if (buffer) {
    const nombre_archivo = typeof archivo.nombre_archivo === "string" ? archivo.nombre_archivo : "estado de cuenta";
    try {
      const carpetaId = await drive.asegurarCarpetaCuentaBanco(DB, cuenta);
      const subido = await drive.subirArchivoADrive(DB, {
        nombre: `Saldo ${fecha} - ${nombre_archivo}`, mimeType: archivo.tipo_mime, contenidoBuffer: buffer, carpetaId,
      });
      if (subido?.id && subido.webViewLink) {
        registro.nombre_archivo = nombre_archivo;
        registro.drive_file_id = subido.id;
        registro.drive_link = subido.webViewLink;
      }
    } catch {
      // Drive caído: el saldo queda registrado sin comprobante. No se bloquea.
    }
  }
  return registro;
}

function cancelarSaldoBanco(DB, id, motivo, usuario) {
  const numero = (typeof id === "number" || (typeof id === "string" && id.trim())) ? Number(id) : NaN;
  const registro = (DB.cuenta_comun.saldos_banco || []).find((s) => s.id === numero);
  if (!registro) throw new Error("Saldo del banco no encontrado");
  if (registro.estatus === "cancelado") throw new Error("Ese saldo del banco ya está cancelado");
  const razon = textoObligatorio(motivo, "motivo de cancelación");
  registro.estatus = "cancelado";
  registro.motivo_cancelacion = razon;
  bitacora(DB, "saldo_banco", registro.id, "cancelacion",
    `Saldo de $${registro.saldo.toFixed(2)} al ${registro.fecha} cancelado: ${razon}`, usuario);
  return registro;
}

/**
 * Por cuenta: saldo calculado a hoy, último saldo real activo y la diferencia real − calculado A LA
 * FECHA del real. La diferencia es una señal para revisar: a propósito no trae ningún campo que
 * nombre a un responsable (spec §2, anti-metas).
 */
function resumenCuentas(DB, hoy = fechaLocal()) {
  return DB.cuenta_comun.cuentas.map((cuenta) => {
    const real = ultimoSaldoReal(DB, cuenta.id);
    const calculado = real ? saldoCalculado(DB, cuenta.id, real.fecha) : null;
    const diferencia = real && calculado != null ? (centavos(real.saldo) - centavos(calculado)) / 100 : null;
    return {
      ...cuenta,
      saldo_calculado: saldoCalculado(DB, cuenta.id, hoy),
      ultimo_saldo_real: real ? { fecha: real.fecha, saldo: real.saldo, capturado_por: real.usuario_nombre } : null,
      calculado_a_esa_fecha: calculado,
      diferencia,
    };
  });
}

/** Renglones de la cuenta (depósitos y movimientos) por `fecha_hora`. Los cancelados salen, no suman. */
function detalleCuenta(DB, cuentaId, { fecha_inicio, fecha_fin } = {}) {
  const cuenta = buscarCuenta(DB, cuentaId);
  const suma = (r) => r.estatus === "activo" && cuenta.saldo_inicial_fecha != null && r.fecha > cuenta.saldo_inicial_fecha;
  const nombreCuenta = (id) => DB.cuenta_comun.cuentas.find((c) => c.id === id)?.nombre ?? null;
  const renglones = [];
  for (const d of DB.cuenta_comun.depositos || []) {
    if (d.cuenta_id == null || Number(d.cuenta_id) !== cuenta.id || !enRango(d.fecha, fecha_inicio, fecha_fin)) continue;
    const sucursal = DB.pos?.sucursales?.find((s) => s.id === d.sucursal_id)?.nombre || "—";
    renglones.push({
      origen: "deposito", id: d.id, folio: d.folio, fecha: d.fecha, fecha_hora: d.fecha_hora,
      tipo: "DEPOSITO", etiqueta: `Depósito de ${sucursal}`, descripcion: d.referencia || d.nota || "",
      signo: "+", monto: d.monto, cuenta_contraria: null, usuario_nombre: d.usuario_nombre,
      estatus: d.estatus, motivo_cancelacion: d.motivo_cancelacion ?? null, drive_link: d.drive_link ?? null,
      suma_al_saldo: suma(d),
    });
  }
  for (const m of DB.cuenta_comun.movimientos_cuenta) {
    const sale = m.cuenta_id === cuenta.id;
    const entra = m.direccion === "TRASPASO" && m.cuenta_destino_id === cuenta.id;
    if ((!sale && !entra) || !enRango(m.fecha, fecha_inicio, fecha_fin)) continue;
    const positivo = m.direccion === "ENTRADA" || entra;
    renglones.push({
      origen: "movimiento", id: m.id, folio: m.folio, fecha: m.fecha, fecha_hora: m.fecha_hora,
      tipo: m.tipo, etiqueta: TIPOS_MOVIMIENTO.find((t) => t.tipo === m.tipo)?.etiqueta || m.tipo,
      descripcion: m.descripcion, signo: positivo ? "+" : "-", monto: m.monto,
      cuenta_contraria: m.direccion === "TRASPASO" ? nombreCuenta(entra ? m.cuenta_id : m.cuenta_destino_id) : null,
      usuario_nombre: m.usuario_nombre, estatus: m.estatus, motivo_cancelacion: m.motivo_cancelacion ?? null,
      drive_link: m.drive_link ?? null, suma_al_saldo: suma(m),
    });
  }
  renglones.sort((a, b) => String(a.fecha_hora).localeCompare(String(b.fecha_hora))
    || a.origen.localeCompare(b.origen) || a.id - b.id);
  return { cuenta, renglones };
}

/** Auditoría completa de la cuenta, independiente del mes y del estatus de sus registros. */
function historialCuenta(DB, cuentaId) {
  const cuenta = buscarCuenta(DB, cuentaId);
  const comun = DB.cuenta_comun;
  const pertenece = (r) => Number(r?.cuenta_id) === cuenta.id || Number(r?.cuenta_destino_id) === cuenta.id;
  const movimientos = new Set((comun.movimientos_cuenta || []).filter(pertenece).map((r) => Number(r.id)));
  const saldos = new Set((comun.saldos_banco || [])
    .filter((r) => Number(r.cuenta_id) === cuenta.id).map((r) => Number(r.id)));
  const depositos = new Set((comun.depositos || [])
    .filter((r) => Number(r.cuenta_id) === cuenta.id).map((r) => Number(r.id)));
  const fila = (r, origen) => ({ fecha: r.fecha, usuario: r.usuario, origen, tipo: r.tipo, descripcion: r.descripcion });
  const filas = (comun.bitacora_cuentas || []).filter((r) => {
    if (r.entidad === "cuenta") return Number(r.entidad_id) === cuenta.id;
    if (r.entidad === "saldo_banco") return saldos.has(Number(r.entidad_id));
    if (r.entidad === "movimiento") {
      return r.tipo === "folio_sin_usar" ? pertenece(r) : movimientos.has(Number(r.entidad_id));
    }
    return false;
  }).map((r) => fila(r, r.entidad));
  for (const r of comun.deposito_movimientos || []) {
    if (r.tipo !== "cuenta" || !depositos.has(Number(r.deposito_id))) continue;
    const registro = fila(r, "deposito");
    const deposito = (comun.depositos || []).find((d) => Number(d.id) === Number(r.deposito_id));
    if (deposito?.folio && deposito.monto != null) {
      registro.descripcion = `${deposito.folio} ($${Number(deposito.monto).toFixed(2)}): ${r.descripcion}`;
    }
    filas.push(registro);
  }
  return filas.sort((a, b) => b.fecha.localeCompare(a.fecha));
}

module.exports = {
  crearCuenta, editarCuenta, capturarSaldoInicial, buscarCuenta, opcionesDeCuenta,
  TIPOS_MOVIMIENTO, bitacora,
  crearMovimientoCuenta, cancelarMovimientoCuenta, listarMovimientosCuenta,
  saldoCalculado, capturarSaldoBanco, cancelarSaldoBanco, resumenCuentas, detalleCuenta, historialCuenta,
};
