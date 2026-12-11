const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('./sicarRepositorio');
const { evaluarVentasExistentes } = require('./sicarVentasCostos');
const { crearRepositorioCostosVentas, migrarCostosVentas } = require('./sicarVentasCostos');

// Plan 2026-12-10, tarea 4: al arrancar solo se evalúan llaves ausentes de ventas de los últimos 3 días locales.
const CAPTURA = '2026-12-10T18:00:00.000Z';
const AHORA = new Date('2026-12-11T00:00:00.000Z'); // 10 de diciembre, 18:00 en la tienda
const IVA = [{ imp_id: '1', tasa: '16.000000', tras: 1, status: 1, tipo_factor: 'Tasa' }];
function prepararDB(t) {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  return { sqlite, repo: crearRepositorioSicar(sqlite) };
}
const reabrir = (sqlite, ahora = AHORA) => crearRepositorioSicar(sqlite, { reloj: () => ahora });
const existencia = (art_id = '7', impuestos = IVA) => ({ art_id, existencia: '2.0000',
  costo: { estado: 'disponible', pre_compra_prom: '100.000', precio_compra: '100.000', impuestos } });
const detalle = art_id => ({ art_id, descripcion: 'Instrumento', cantidad: '1.0000', precio_con: '200.0000',
  precio_sin: '172.4138', importe_con: '200.00', descuento_total: '0.00' });
const venta = (ven_id, fecha_local, arts = ['7']) => ({ ven_id, cli_id: '99', estado: 'vigente', fecha_local,
  total: `${200 * arts.length}.00`, detalle: arts.map(detalle) });
const mostrador = (ven_id, fecha_local, arts = ['7']) => {
  const { cli_id, ...m } = venta(ven_id, fecha_local, arts);
  return m;
};
function lote(sequence, extra = {}) {
  return { schema_version: 1, mapping_version: 'ocosingo-f0-v1', batch_id: `inicio-${sequence}`, sequence,
    captured_at: CAPTURA, clientes: [{ cli_id: '99', nombre: 'Cliente real' }], ventas: [], ...extra };
}
const aplicar = (repo, datos) => repo.aplicarLote({ sucursalId: 1, lote: datos, hash: `h-${datos.batch_id}` });
const filas = sqlite => sqlite.prepare('SELECT * FROM sicar_ventas_costos ORDER BY sucursal_id, ven_id, art_id').all();
const fila = (sqlite, venId, artId = '7') => sqlite.prepare(
  'SELECT * FROM sicar_ventas_costos WHERE sucursal_id=1 AND ven_id=? AND art_id=?').get(venId, artId);
// Base "anterior a la tabla": las ventas ya estaban, pero nadie les había congelado costo.
const comoBaseAnterior = sqlite => sqlite.exec('DELETE FROM sicar_ventas_costos');

test('auditoria: reintento busca fechas recientes antes de pendientes historicos', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, lote('1', { ventas: [venta('90', '2026-12-10T12:00:00')],
    mostrador: [mostrador('91', '2026-12-10T12:00:00')] }));
  sqlite.exec(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<2000)
    INSERT INTO sicar_ventas(sucursal_id, ven_id, cli_id, fecha_local, estado, total_centavos, revision, hash)
    SELECT 1, 'vieja-'||x, '99', '2025-01-01T12:00:00', 'vigente', 100, '1', 'h' FROM n;
    INSERT INTO sicar_ventas_costos(sucursal_id, ven_id, art_id, motivo)
    SELECT sucursal_id, ven_id, '7', 'sin_costo_agente' FROM sicar_ventas WHERE ven_id LIKE 'vieja-%';
    INSERT INTO sicar_ventas_mostrador(sucursal_id, ven_id, fecha_local, estado, total_centavos, actualizado_en)
    SELECT sucursal_id, 'm-'||ven_id, fecha_local, estado, total_centavos, 'x' FROM sicar_ventas WHERE ven_id LIKE 'vieja-%';
    INSERT INTO sicar_ventas_costos(sucursal_id, ven_id, art_id, motivo)
    SELECT sucursal_id, ven_id, '7', 'sin_costo_agente' FROM sicar_ventas_mostrador WHERE ven_id LIKE 'm-%';`);
  // Base existente anterior a estos índices: migrar dos veces no altera sus filas.
  sqlite.exec('DROP INDEX IF EXISTS sicar_ventas_fecha_costos; DROP INDEX IF EXISTS sicar_mostrador_fecha_costos');
  const anteriores = filas(sqlite);
  migrarCostosVentas(sqlite);
  migrarCostosVentas(sqlite);
  assert.deepEqual(filas(sqlite), anteriores);
  const planes = [];
  const observado = { prepare(sql) {
    const stmt = sqlite.prepare(sql);
    if (!sql.includes('@limite')) return stmt;
    return { all(params) {
      planes.push(...sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(params).map(p => p.detail));
      return stmt.all(params);
    } };
  } };
  crearRepositorioCostosVentas(observado).reintentarArticulos({ sucursalId: 1, artIds: ['7'], ahora: AHORA });
  t.diagnostic(planes.join('\n'));
  assert.equal(planes.filter(p => /SEARCH [vm] USING .*fecha_local>\?/.test(p)).length, 2);
  assert.ok(planes.findIndex(p => /SEARCH [vm] /.test(p)) < planes.findIndex(p => /SEARCH c /.test(p)));
  const antes = filas(sqlite);
  migrarCostosVentas(sqlite);
  migrarCostosVentas(sqlite);
  assert.deepEqual(filas(sqlite), antes, 'migracion idempotente conserva pendientes');
});

function sembrarHistoria(repo) {
  aplicar(repo, lote('1', { existencias: [existencia('7'), existencia('8')],
    ventas: [venta('90', '2026-12-10T12:00:00', ['7', '7']), venta('91', '2026-11-10T12:00:00'),
      venta('93', '2026-12-08T12:00:00'), venta('94', '2026-12-06T12:00:00'), venta('95', '2026-12-09T12:00:00')],
    mostrador: [mostrador('92', '2026-12-10T12:00:00', ['8'])] }));
}

test('arranque no rellena historia: noviembre sin fila, diciembre congela con costo del dia', t => {
  const { sqlite, repo } = prepararDB(t);
  sembrarHistoria(repo);
  comoBaseAnterior(sqlite);
  reabrir(sqlite);
  assert.equal(fila(sqlite, '90')?.costo_unitario_centavos, '11600');
  assert.equal(fila(sqlite, '90').congelado_en, AHORA.toISOString());
  assert.equal(sqlite.prepare("SELECT count(*) n FROM sicar_ventas_costos WHERE ven_id='90'").get().n, 1, 'una fila por llave');
  assert.equal(fila(sqlite, '92', '8')?.costo_unitario_centavos, '11600', 'mostrador también se evalúa');
  assert.equal(fila(sqlite, '93')?.motivo, 'costo_no_es_del_dia', 'dentro de 3 días pero fuera de la ventana');
  assert.equal(fila(sqlite, '91'), undefined, 'noviembre no recibe fila ni costo de hoy');
});

test('arranque solo mira 3 dias: hace 4 dias queda sin fila, ayer se evalua', t => {
  const { sqlite, repo } = prepararDB(t);
  sembrarHistoria(repo);
  comoBaseAnterior(sqlite);
  const resultado = evaluarVentasExistentes(sqlite, { ahora: AHORA });
  assert.equal(fila(sqlite, '94'), undefined);
  assert.equal(fila(sqlite, '95')?.costo_unitario_centavos, '11600');
  assert.deepEqual(resultado, { evaluadas: 4, congeladas: 3, pendientes: 1 });
  assert.deepEqual(evaluarVentasExistentes(sqlite, { ahora: AHORA }), { evaluadas: 0, congeladas: 0, pendientes: 0 });
});

test('segunda apertura no reevalua motivos ni toca congelados', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, lote('1', { existencias: [existencia('7', null), existencia('8')],
    ventas: [venta('90', '2026-12-10T12:00:00', ['7', '8']), venta('96', '2026-12-10T12:00:00', ['8'])] }));
  assert.equal(fila(sqlite, '90')?.motivo, 'iva_pendiente');
  const antes = filas(sqlite);
  assert.equal(fila(sqlite, '96', '8').costo_unitario_centavos, '11600');
  sqlite.prepare("UPDATE sicar_inventario_costos SET impuestos=? WHERE art_id='7'").run(JSON.stringify(IVA));
  // La venta 90 queda con una llave ausente: la reapertura la evalúa a ella sola, no al motivo de su vecina.
  sqlite.exec("DELETE FROM sicar_ventas_costos WHERE ven_id='90' AND art_id='8'");
  reabrir(sqlite);
  assert.equal(fila(sqlite, '90', '8').costo_unitario_centavos, '11600');
  assert.equal(fila(sqlite, '90', '8').congelado_en, AHORA.toISOString());
  const reabierto = filas(sqlite);
  reabrir(sqlite, new Date('2026-12-11T01:00:00.000Z'));
  assert.deepEqual(filas(sqlite), reabierto);
  assert.deepEqual(reabierto.filter(f => f.art_id === '7' || f.ven_id === '96'), antes.filter(f => f.art_id === '7' || f.ven_id === '96'));
  // Solo un lote posterior con costo del artículo lo resuelve (T3).
  aplicar(repo, lote('2', { existencias: [existencia('7')] }));
  assert.equal(fila(sqlite, '90').costo_unitario_centavos, '11600');
});

test('fallo inducido revierte todo el barrido sin tumbar el arranque; la siguiente apertura lo completa', t => {
  const { sqlite, repo } = prepararDB(t);
  sembrarHistoria(repo);
  comoBaseAnterior(sqlite);
  sqlite.exec(`CREATE TEMP TRIGGER falla_barrido AFTER INSERT ON sicar_ventas_costos WHEN NEW.ven_id='93'
    BEGIN SELECT RAISE(ABORT, 'fallo del barrido'); END`);
  assert.throws(() => evaluarVentasExistentes(sqlite, { ahora: AHORA }), /fallo del barrido/);
  assert.deepEqual(filas(sqlite), []);
  const errores = [];
  t.mock.method(console, 'error', (...args) => errores.push(args.join(' ')));
  assert.doesNotThrow(() => reabrir(sqlite));
  assert.deepEqual(filas(sqlite), []);
  assert.ok(errores.some(e => e.includes('SICAR_COSTOS_ARRANQUE_FALLO')));
  sqlite.exec('DROP TRIGGER falla_barrido');
  reabrir(sqlite);
  assert.equal(filas(sqlite).length, 4);
});

test('reintento ignora pendientes viejos', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, lote('1', { captured_at: '2026-12-10T06:00:00.000Z',
    ventas: [venta('90', '2026-12-07T12:00:00'), venta('91', '2026-12-10T10:00:00')] }));
  assert.equal(fila(sqlite, '90')?.motivo, 'sin_costo_agente');
  assert.equal(fila(sqlite, '91')?.motivo, 'sin_costo_agente');
  const viejo = fila(sqlite, '90');
  aplicar(repo, lote('2', { existencias: [existencia('7')] }));
  assert.deepEqual(fila(sqlite, '90'), viejo, 'el pendiente de hace 3 días ya no puede resolverse y no se reescribe');
  assert.equal(fila(sqlite, '91').costo_unitario_centavos, '11600');
});
