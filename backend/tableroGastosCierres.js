/** Bitácora de cierres de gastos: los eventos anteriores nunca se modifican ni se eliminan. */
const { gastosDelMes, rangoDelMes, sucursalesDelMes } = require('./tableroGastos');
const { tipoDeTienda } = require('./tableroInventario');
const { fechaLocal } = require('./fechas');

function asegurarCierresGastos(db) {
  // Igual que cuenta_comun en reconciliarTrasRestaurar: sin colección de gastos no se inventa una a medias.
  if (!db.gastos) return;
  if (db.gastos.cierres === undefined) db.gastos.cierres = [];
  if (db.gastos.ultimo_id_cierre === undefined) db.gastos.ultimo_id_cierre = 0;
}

function normalizarSucursal(sucursalId) {
  const id = Number(sucursalId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('La sucursal debe ser un entero positivo');
  return id;
}

function validarSucursal(DB, sucursalId) {
  const id = normalizarSucursal(sucursalId);
  if (!DB.pos.sucursales.some(s => Number(s.id) === id) || tipoDeTienda(id) === 'virtual') {
    throw new Error('La sucursal debe existir y no ser virtual');
  }
  return id;
}

function fotoDelMes(DB, sucursalId, mes) {
  const resumen = gastosDelMes(DB, mes).get(sucursalId);
  return {
    total_centavos: (resumen?.propios ?? 0n).toString(),
    numero_gastos: resumen?.numero ?? 0,
    gastos_ids: [...(resumen?.ids ?? [])].sort((a, b) => a - b),
  };
}

function estadoCierre(DB, sucursalId, mes) {
  const id = normalizarSucursal(sucursalId);
  rangoDelMes(mes);
  const eventos = DB.gastos.cierres ?? [];
  // El orden de anexado determina el estado, incluso con dos eventos en el mismo instante.
  let ultimo = null;
  for (let i = eventos.length - 1; i >= 0; i--) {
    if (Number(eventos[i].sucursal_id) === id && eventos[i].mes === mes) {
      ultimo = eventos[i];
      break;
    }
  }
  if (!ultimo || ultimo.accion === 'reapertura') return { estado: 'abierto', ultimo };
  const foto = fotoDelMes(DB, id, mes);
  const ids = [...ultimo.gastos_ids].sort((a, b) => a - b);
  const coincide = foto.total_centavos === ultimo.total_centavos
    && foto.gastos_ids.length === ids.length && foto.gastos_ids.every((gastoId, i) => gastoId === ids[i]);
  return { estado: coincide ? 'cerrado' : 'desfasado', ultimo };
}

function mesCerrado(DB, sucursalId, fecha) {
  return estadoCierre(DB, sucursalId, fecha.slice(0, 7)).estado !== 'abierto';
}

/**
 * Las virtuales (MercadoLibre) no se cierran (D-C7), pero su gasto entra al total del negocio. Su mes cuenta como
 * cerrado cuando ya terminó y TODAS las sucursales no virtuales que exige el total (las de consultarGastosMes)
 * están cerradas o desfasadas. Reabrir cualquiera lo desbloquea.
 */
function mesCerradoParaVirtual(DB, fecha, ahora = new Date()) {
  const mes = fecha.slice(0, 7);
  if (mes >= fechaLocal(ahora).slice(0, 7)) return false;
  const exigidas = sucursalesDelMes(DB.pos.sucursales, gastosDelMes(DB, mes), mes).filter(id => tipoDeTienda(id) !== 'virtual');
  return exigidas.length > 0 && exigidas.every(id => estadoCierre(DB, id, mes).estado !== 'abierto');
}

function anexarEvento(DB, sucursalId, mes, accion, motivo, usuario, ahora) {
  const foto = fotoDelMes(DB, sucursalId, mes);
  const fechaHora = ahora.toISOString();
  asegurarCierresGastos(DB);
  const evento = {
    id: DB.gastos.ultimo_id_cierre + 1,
    sucursal_id: sucursalId, mes, accion, fecha_hora: fechaHora,
    usuario_id: usuario.id, usuario: usuario.nombre, motivo, ...foto,
  };
  DB.gastos.cierres.push(evento);
  DB.gastos.ultimo_id_cierre = evento.id;
  return evento;
}

function cerrarGastosMes(DB, { sucursal_id, mes, confirmar_sin_gastos }, usuario, ahora = new Date()) {
  rangoDelMes(mes);
  if (!(ahora instanceof Date) || !Number.isFinite(ahora.getTime())) throw new Error('La fecha de cierre no es válida');
  if (mes >= fechaLocal(ahora).slice(0, 7)) throw new Error('Solo se pueden cerrar meses terminados');
  const id = validarSucursal(DB, sucursal_id);
  if (estadoCierre(DB, id, mes).estado !== 'abierto') {
    throw new Error('Los gastos del mes ya están cerrados. Reabre el mes con motivo antes de volver a cerrar.');
  }
  if (fotoDelMes(DB, id, mes).numero_gastos === 0 && confirmar_sin_gastos !== true) {
    throw new Error(`Esta tienda no tiene gastos en ${mes}. Confirma que de verdad no hubo gastos.`);
  }
  return anexarEvento(DB, id, mes, 'cierre', null, usuario, ahora);
}

function reabrirGastosMes(DB, { sucursal_id, mes, motivo }, usuario, ahora = new Date()) {
  rangoDelMes(mes);
  const id = validarSucursal(DB, sucursal_id);
  if (estadoCierre(DB, id, mes).estado === 'abierto') throw new Error('Los gastos del mes no están cerrados');
  const limpio = typeof motivo === 'string' ? motivo.trim() : '';
  if (limpio.replace(/\s/g, '').length < 5) throw new Error('El motivo debe tener al menos 5 caracteres sin espacios');
  return anexarEvento(DB, id, mes, 'reapertura', limpio, usuario, ahora);
}

function historialCierres(DB, { mes, sucursal_id }) {
  rangoDelMes(mes);
  const id = sucursal_id === undefined ? undefined : normalizarSucursal(sucursal_id);
  return (DB.gastos.cierres ?? []).filter(e => e.mes === mes && (id === undefined || Number(e.sucursal_id) === id))
    .sort((a, b) => a.fecha_hora.localeCompare(b.fecha_hora) || a.id - b.id);
}

module.exports = {
  asegurarCierresGastos, estadoCierre, mesCerrado, mesCerradoParaVirtual, cerrarGastosMes, reabrirGastosMes, historialCierres,
};
