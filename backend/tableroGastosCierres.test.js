const { test } = require('node:test');
const assert = require('node:assert/strict');
const { construirDBPrueba } = require('./testHelpers');
const {
  asegurarCierresGastos, estadoCierre, mesCerrado, cerrarGastosMes, reabrirGastosMes, historialCierres,
} = require('./tableroGastosCierres');

const usuario = { id: 9, nombre: 'Victor', usuario: 'victor.login', sucursal_id: 1 };
const ahora = new Date('2026-12-11T18:00:00.000Z');
const datos = { sucursal_id: '1', mes: '2026-11' };
function prepararDB() {
  const DB = construirDBPrueba();
  DB.gastos.gastos = [
    { id: 1, sucursal_id: 1, fecha: '2026-11-03', monto: 1000, estatus: 'activo' },
    { id: 2, sucursal_id: 1, fecha: '2026-11-30', monto: 250.50, estatus: 'activo' },
    { id: 3, sucursal_id: 1, fecha: '2026-11-10', monto: 999, estatus: 'cancelado' },
    { id: 4, sucursal_id: 1, fecha: '2026-12-01', monto: 500, estatus: 'activo' },
  ];
  return DB;
}

test('asegurar completa una base vieja y es idempotente sin modificar la historia', () => {
  const DB = prepararDB();
  asegurarCierresGastos(DB);
  assert.deepEqual(DB.gastos.cierres, []);
  assert.equal(DB.gastos.ultimo_id_cierre, 0);
  const evento = cerrarGastosMes(DB, datos, usuario, ahora);
  const lista = DB.gastos.cierres;
  asegurarCierresGastos(DB);
  assert.equal(DB.gastos.cierres, lista);
  assert.deepEqual(lista, [evento]);
  assert.equal(DB.gastos.ultimo_id_cierre, 1);
});

test('cierre guarda foto y queda en bitacora', () => {
  const DB = prepararDB();
  assert.deepEqual(estadoCierre(DB, '1', datos.mes), { estado: 'abierto', ultimo: null });
  const evento = cerrarGastosMes(DB, datos, usuario, ahora);
  assert.deepEqual(evento, {
    id: 1, sucursal_id: 1, mes: '2026-11', accion: 'cierre', fecha_hora: ahora.toISOString(),
    usuario_id: 9, usuario: 'Victor', motivo: null, total_centavos: '125050', numero_gastos: 2, gastos_ids: [1, 2],
  });
  assert.deepEqual(estadoCierre(DB, '1', datos.mes), { estado: 'cerrado', ultimo: evento });
  assert.equal(mesCerrado(DB, '1', '2026-11-15'), true);
  assert.equal(mesCerrado(DB, 2, '2026-11-15'), false);
  assert.throws(() => cerrarGastosMes(DB, datos, usuario, ahora), /cerrad/);
  assert.equal(DB.gastos.cierres.length, 1);
});

test('no se cierra el mes en curso ni el futuro, incluido el borde local de noviembre', () => {
  const DB = prepararDB();
  for (const mes of ['2026-12', '2027-01']) {
    assert.throws(() => cerrarGastosMes(DB, { ...datos, mes }, usuario, ahora), /Solo se pueden cerrar meses terminados/);
  }
  assert.throws(
    () => cerrarGastosMes(DB, datos, usuario, new Date('2026-12-01T03:00:00Z')),
    /Solo se pueden cerrar meses terminados/,
  );
  assert.equal(cerrarGastosMes(DB, datos, usuario, new Date('2026-12-01T06:00:00Z')).accion, 'cierre');
});

test('cierre sin gastos exige confirmacion estricta', () => {
  const DB = prepararDB();
  for (const confirmar_sin_gastos of [undefined, false, 'true', 1]) {
    assert.throws(() => cerrarGastosMes(DB, { ...datos, sucursal_id: 2, confirmar_sin_gastos }, usuario, ahora), /Confirma/);
  }
  const evento = cerrarGastosMes(DB, { ...datos, sucursal_id: 2, confirmar_sin_gastos: true }, usuario, ahora);
  assert.equal(evento.total_centavos, '0');
  assert.equal(evento.numero_gastos, 0);
  assert.deepEqual(evento.gastos_ids, []);
});

test('reapertura exige motivo y conserva historia', () => {
  const DB = prepararDB();
  assert.throws(() => reabrirGastosMes(DB, { ...datos, motivo: 'Faltó la renta' }, usuario, ahora), /cerrad/);
  const cierre = cerrarGastosMes(DB, datos, usuario, ahora);
  const foto = JSON.stringify(cierre);
  Object.freeze(cierre.gastos_ids);
  Object.freeze(cierre);
  for (const motivo of ['', '   ', 'abcd', ' a b c d ']) {
    assert.throws(() => reabrirGastosMes(DB, { ...datos, motivo }, usuario, ahora), /motivo/i);
  }
  const reapertura = reabrirGastosMes(DB, { ...datos, motivo: ' Faltó la renta ' }, { id: 10, nombre: 'Contador' }, ahora);
  assert.equal(reapertura.motivo, 'Faltó la renta');
  assert.equal(reapertura.usuario_id, 10);
  assert.equal(reapertura.usuario, 'Contador');
  assert.equal(reapertura.accion, 'reapertura');
  assert.equal(typeof reapertura.total_centavos, 'string');
  assert.equal(estadoCierre(DB, 1, datos.mes).estado, 'abierto');
  assert.equal(mesCerrado(DB, 1, '2026-11-30'), false);
  assert.equal(historialCierres(DB, datos).length, 2);
  cerrarGastosMes(DB, datos, usuario, ahora);
  assert.deepEqual(historialCierres(DB, datos).map(e => e.id), [1, 2, 3]);
  assert.equal(JSON.stringify(cierre), foto);
});

test('cierre desfasado vuelve a pendiente por ids o total, y requiere reapertura', () => {
  for (const modificar of [
    DB => DB.gastos.gastos.push({ id: 5, sucursal_id: 1, fecha: '2026-11-10', monto: 1, estatus: 'activo' }),
    DB => { DB.gastos.gastos[0].monto = 1001; },
    DB => { DB.gastos.gastos[0].id = 8; },
    DB => { DB.gastos.gastos[0].estatus = 'cancelado'; },
  ]) {
    const DB = prepararDB();
    cerrarGastosMes(DB, datos, usuario, ahora);
    modificar(DB);
    assert.equal(estadoCierre(DB, 1, datos.mes).estado, 'desfasado');
    assert.equal(mesCerrado(DB, 1, '2026-11-20'), true);
    assert.throws(() => cerrarGastosMes(DB, datos, usuario, ahora), /cerrad/);
    reabrirGastosMes(DB, { ...datos, motivo: 'Revisar diferencias' }, usuario, ahora);
    assert.equal(estadoCierre(DB, 1, datos.mes).estado, 'abierto');
  }
});

test('el orden de los gastos no desfasa el cierre y el historial filtra mes y sucursal', () => {
  const DB = prepararDB();
  cerrarGastosMes(DB, datos, usuario, ahora);
  DB.gastos.gastos.reverse();
  assert.equal(estadoCierre(DB, 1, datos.mes).estado, 'cerrado');
  cerrarGastosMes(DB, { ...datos, sucursal_id: 6, confirmar_sin_gastos: true }, usuario, ahora);
  cerrarGastosMes(DB, { ...datos, mes: '2026-10', confirmar_sin_gastos: true }, usuario, ahora);
  assert.deepEqual(historialCierres(DB, { mes: datos.mes }).map(e => e.id), [1, 2]);
  assert.deepEqual(historialCierres(DB, datos).map(e => e.id), [1]);
});

test('no cierra virtual ni sucursal inexistente o id no entero positivo; valida mes', () => {
  const DB = prepararDB();
  for (const sucursal_id of [5, 99, '5', null, '', 0, -1, 1.5, 'x']) {
    assert.throws(() => cerrarGastosMes(DB, { ...datos, sucursal_id }, usuario, ahora), /sucursal/i);
  }
  for (const mes of ['2026-00', '2026-13', '2026-1', 'ayer', null]) {
    assert.throws(() => cerrarGastosMes(DB, { ...datos, mes }, usuario, ahora), /mes/i);
  }
  for (const id of [0, -1, 1.5, 'x']) {
    assert.throws(() => estadoCierre(DB, id, datos.mes), /sucursal/i);
    assert.throws(() => historialCierres(DB, { ...datos, sucursal_id: id }), /sucursal/i);
    assert.throws(() => reabrirGastosMes(DB, { ...datos, sucursal_id: id, motivo: 'Corregir' }, usuario, ahora), /sucursal/i);
  }
});
