/**
 * Fotos diarias y cierres mensuales del inventario (plan 2026-12-04, tarea 4). La foto del día es provisional y se
 * actualiza; la de un día anterior queda congelada. El cierre por artículo solo se escribe el último día del mes.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('./sicarRepositorio');
const { CRITERIO_SICAR4 } = require('./tableroInventario');
const { capturarFotoInventario, iniciarFotosInventario, crearCapturador, compararConCierre, esUltimoDiaDelMes } =
  require('./tableroInventarioFotos');

const IVA = { imp_id: '1', tasa: '16.000000', tras: 1, status: 1, tipo_factor: 'Tasa' };
const SUCURSALES = [{ id: 1, nombre: 'Ocosingo' }, { id: 2, nombre: 'Yajalón' }, { id: 5, nombre: 'MercadoLibre' },
  { id: 6, nombre: 'CEDIS' }];
function prepararDB(t) {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  const repo = crearRepositorioSicar(sqlite);
  let secuencias = {};
  const mandar = (sucursalId, existencias, captured_at = '2026-12-04T23:30:00.000Z', articulos) => {
    const sequence = String((secuencias[sucursalId] ?? 0) + 1);
    secuencias = { ...secuencias, [sucursalId]: Number(sequence) };
    repo.aplicarLote({ sucursalId, hash: `h${sucursalId}-${sequence}`, lote: { schema_version: 1, mapping_version: 'ocosingo-f0-v1',
      batch_id: `b${sucursalId}-${sequence}`, sequence, captured_at, mode: 'incremental', clientes: [], ventas: [], existencias,
      ...(articulos ? { articulos } : {}) } });
  };
  const capturar = ahora => capturarFotoInventario({ repo: repo.inventario, sucursales: SUCURSALES, ahora: new Date(ahora),
    criterioConfirmado: CRITERIO_SICAR4 });
  return { sqlite, repo, mandar, capturar };
}
const existencia = (art_id, cantidad, prom = '100') => ({ art_id, existencia: cantidad,
  costo: { estado: 'disponible', pre_compra_prom: prom, precio_compra: null, impuestos: [IVA] } });
const fotos = sqlite => sqlite.prepare('SELECT fecha, sucursal_id, estado, total_centavos, subtotal_centavos FROM sicar_inventario_fotos ORDER BY fecha, sucursal_id').all();
const cierres = sqlite => sqlite.prepare('SELECT mes, sucursal_id, art_id, cantidad_diezmilesimas, valor_centavos, estado FROM sicar_inventario_cierres ORDER BY mes, sucursal_id, art_id').all();

test('varias capturas el mismo día dejan una fila por tienda física/CEDIS y la última recepción la actualiza', t => {
  const { sqlite, mandar, capturar } = prepararDB(t);
  mandar(1, [existencia('7', '1.0000')], '2026-12-04T22:00:00.000Z');
  capturar('2026-12-04T22:05:00.000Z');
  capturar('2026-12-04T22:06:00.000Z');
  mandar(1, [existencia('7', '2.0000')], '2026-12-04T22:10:00.000Z');
  capturar('2026-12-04T22:11:00.000Z');
  const filas = fotos(sqlite);
  assert.deepEqual(filas.map(f => [f.fecha, f.sucursal_id]), [['2026-12-04', 1], ['2026-12-04', 2], ['2026-12-04', 6]]);
  assert.equal(filas[0].subtotal_centavos, '23200');
  assert.equal(filas[1].estado, 'sin_datos', 'tienda sin agente: foto sin datos, no cero');
  assert.equal(filas[1].subtotal_centavos, null);
});

test('la fecha cambia a medianoche de Chiapas, no a las 18:00 por UTC; el día anterior queda congelado', t => {
  const { sqlite, mandar, capturar } = prepararDB(t);
  mandar(1, [existencia('7', '1.0000')], '2026-12-04T23:30:00.000Z');
  capturar('2026-12-05T00:30:00.000Z'); // 18:30 en Chiapas: sigue siendo 4 de diciembre
  capturar('2026-12-05T05:59:00.000Z'); // 23:59
  mandar(1, [existencia('7', '5.0000')], '2026-12-05T06:00:30.000Z');
  capturar('2026-12-05T06:01:00.000Z'); // 00:01 del 5
  const filas = fotos(sqlite).filter(f => f.sucursal_id === 1);
  assert.deepEqual(filas.map(f => [f.fecha, f.subtotal_centavos]), [['2026-12-04', '11600'], ['2026-12-05', '58000']]);
});

test('sin agentes la captura deja estado sin datos; el lote de las 17:30 sirve con su fecha original', t => {
  const { sqlite, mandar, capturar } = prepararDB(t);
  capturar('2026-12-03T18:00:00.000Z');
  assert.ok(fotos(sqlite).every(f => f.estado === 'sin_datos'));
  // 17:30 en Chiapas; la PC se apaga a las 18:00 y el servidor captura a las 23:00 con el dato de las 17:30.
  mandar(6, [existencia('7', '1.0000')], '2026-12-03T23:30:00.000Z');
  capturar('2026-12-04T05:00:00.000Z');
  const cedis = sqlite.prepare("SELECT fecha, capturado_hasta, calculado_en FROM sicar_inventario_fotos WHERE sucursal_id=6").get();
  assert.equal(cedis.fecha, '2026-12-03');
  assert.equal(cedis.capturado_hasta, '2026-12-03T23:30:00.000Z');
  assert.equal(cedis.calculado_en, '2026-12-04T05:00:00.000Z');
});

test('un artículo sin catálogo o una tienda SICAR fuera del catálogo del negocio no impiden capturar las demás', t => {
  const { sqlite, mandar, capturar } = prepararDB(t);
  mandar(1, [existencia('7', '1.0000')]);
  mandar(9, [existencia('7', '3.0000')]);
  capturar('2026-12-04T23:40:00.000Z');
  const filas = fotos(sqlite);
  assert.deepEqual(filas.map(f => f.sucursal_id), [1, 2, 6]);
  const departamentos = JSON.parse(sqlite.prepare('SELECT departamentos FROM sicar_inventario_fotos WHERE sucursal_id=1').get().departamentos);
  assert.equal(departamentos[0].departamento, null);
});

test('el último día del mes crea y reemplaza el cierre por artículo; los demás días no lo tocan', t => {
  const { sqlite, mandar, capturar } = prepararDB(t);
  mandar(1, [existencia('7', '1.0000'), existencia('8', '2.0000')], '2026-11-30T20:00:00.000Z');
  capturar('2026-11-29T20:00:00.000Z');
  assert.deepEqual(cierres(sqlite), []);
  capturar('2026-11-30T20:05:00.000Z');
  assert.deepEqual(cierres(sqlite).map(c => [c.mes, c.art_id, c.valor_centavos]), [['2026-11', '7', '11600'], ['2026-11', '8', '23200']]);
  mandar(1, [{ art_id: '8', existencia: null }], '2026-11-30T21:00:00.000Z');
  capturar('2026-11-30T21:05:00.000Z');
  assert.deepEqual(cierres(sqlite).map(c => c.art_id), ['7'], 'el artículo que desapareció de la foto sale del cierre');
  // Pasada la medianoche, el mes cerrado ya no se reescribe aunque cambie la existencia.
  mandar(1, [existencia('7', '9.0000')], '2026-12-01T07:00:00.000Z');
  capturar('2026-12-01T07:05:00.000Z');
  assert.deepEqual(cierres(sqlite).map(c => [c.mes, c.cantidad_diezmilesimas]), [['2026-11', '10000']]);
});

test('último día del mes: enero, diciembre y febrero bisiesto', () => {
  assert.equal(esUltimoDiaDelMes('2026-01-31'), true);
  assert.equal(esUltimoDiaDelMes('2026-12-31'), true);
  assert.equal(esUltimoDiaDelMes('2026-12-30'), false);
  assert.equal(esUltimoDiaDelMes('2028-02-28'), false);
  assert.equal(esUltimoDiaDelMes('2028-02-29'), true);
  assert.equal(esUltimoDiaDelMes('2027-02-28'), true);
});

test('servidor caído todo el último día: no se fabrica un cierre con datos del mes siguiente y los huecos quedan huecos', t => {
  const { sqlite, repo, mandar, capturar } = prepararDB(t);
  mandar(1, [existencia('7', '1.0000')], '2026-11-28T20:00:00.000Z');
  capturar('2026-11-28T20:05:00.000Z');
  capturar('2026-12-01T16:00:00.000Z');
  assert.deepEqual(cierres(sqlite), []);
  assert.deepEqual([...new Set(fotos(sqlite).map(f => f.fecha))], ['2026-11-28', '2026-12-01']);
  const historial = require('./tableroInventarioFotos').leerHistorialConHuecos(repo.inventario, { desde: '2026-11-28', hasta: '2026-12-01' });
  assert.deepEqual(historial.fechas, ['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01']);
  assert.equal(historial.series.find(s => s.sucursal_id === 1).puntos[1], null);
});

test('comparación con el cierre anterior: sin cierre, incompleto, criterio distinto o base cero no inventan porcentaje', () => {
  const actual = { total_centavos: '12000', criterio: 'sicar4-sin-iva-v1' };
  const cierre = (extra = {}) => ({ fecha: '2026-11-30', total_centavos: '10000', criterio: 'sicar4-sin-iva-v1',
    calculado_en: '2026-11-30T23:59:00.000Z', ...extra });
  assert.deepEqual(compararConCierre(actual, cierre()), { disponible: true, fecha: '2026-11-30', calculado_en: '2026-11-30T23:59:00.000Z',
    anterior_centavos: '10000', diferencia_centavos: '2000', porcentaje: '20.0' });
  assert.equal(compararConCierre(actual, null).disponible, false);
  assert.equal(compararConCierre(actual, cierre({ total_centavos: null })).disponible, false);
  assert.equal(compararConCierre({ ...actual, total_centavos: null }, cierre()).disponible, false);
  assert.equal(compararConCierre(actual, cierre({ criterio: 'otro' })).disponible, false);
  const cero = compararConCierre(actual, cierre({ total_centavos: '0' }));
  assert.deepEqual([cero.disponible, cero.diferencia_centavos, cero.porcentaje], [true, '12000', null]);
  assert.equal(compararConCierre({ ...actual, total_centavos: '9999' }, cierre()).porcentaje, '0.0');
  assert.equal(compararConCierre({ ...actual, total_centavos: '8500' }, cierre()).porcentaje, '-15.0');
});

test('el capturador solo recalcula cuando cambió algo o pasó media hora, y usa siempre la conexión vigente', t => {
  const a = prepararDB(t);
  const b = prepararDB(t);
  let actual = a, reloj = new Date('2026-12-04T20:00:00.000Z');
  const llamadas = [];
  const capturador = crearCapturador({ repo: () => actual.repo.inventario, sucursales: () => SUCURSALES,
    criterio: CRITERIO_SICAR4, reloj: () => reloj, capturar: opciones => { llamadas.push(opciones.repo); return capturarFotoInventario(opciones); } });
  capturador();
  capturador();
  assert.equal(llamadas.length, 1);
  a.mandar(1, [existencia('7', '1.0000')]);
  capturador();
  assert.equal(llamadas.length, 2);
  reloj = new Date('2026-12-04T20:31:00.000Z');
  capturador();
  assert.equal(llamadas.length, 3);
  actual = b; // como tras una restauración: la siguiente vuelta lee la base vigente
  capturador();
  assert.equal(llamadas.at(-1), b.repo.inventario);
  assert.equal(fotos(b.sqlite).length, 3);
});

test('el temporizador no se instala dos veces, no se solapa, respeta mantenimiento, sobrevive errores y se cancela', () => {
  const programados = [];
  const programar = (fn, ms) => { const h = { fn, ms, cancelado: false, unref() {} }; programados.push(h); return h; };
  const cancelar = h => { if (h) h.cancelado = true; };
  let enMantenimiento = false, llamadas = 0, fallar = false;
  const errores = [];
  const opciones = { capturar: () => { llamadas++; if (fallar) throw new Error('falla'); }, mantenimiento: { estaActivo: () => enMantenimiento },
    programar, cancelar, avisar: e => errores.push(e) };
  const detener = iniciarFotosInventario(opciones);
  assert.equal(iniciarFotosInventario(opciones), detener, 'segunda instalación devuelve la misma parada');
  assert.equal(programados.length, 1);
  programados.at(-1).fn();
  assert.equal(llamadas, 1);
  assert.equal(programados.length, 2, 'la siguiente vuelta se programa al terminar la anterior: no hay solape');
  assert.equal(programados.at(-1).ms, 60000);
  enMantenimiento = true;
  programados.at(-1).fn();
  assert.equal(llamadas, 1, 'en mantenimiento o restauración no se captura');
  enMantenimiento = false;
  fallar = true;
  programados.at(-1).fn();
  assert.equal(errores.length, 1);
  assert.equal(programados.length, 4, 'un error no detiene el ciclo');
  detener();
  assert.equal(programados.at(-1).cancelado, true);
  const despues = programados.length;
  programados.at(-1).fn();
  assert.equal(programados.length, despues, 'detenido no reprograma');
  const otra = iniciarFotosInventario(opciones);
  assert.notEqual(otra, detener, 'tras detener se puede volver a instalar');
  otra();
});
