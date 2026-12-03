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

module.exports = {
  crearCuenta, editarCuenta, capturarSaldoInicial, buscarCuenta, opcionesDeCuenta,
  TIPOS_MOVIMIENTO, bitacora,
};
