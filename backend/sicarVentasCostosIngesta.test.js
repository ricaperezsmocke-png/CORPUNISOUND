const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('./sicarRepositorio');
const { ventaSicarTienda } = require('./sicarVentaReal');

const CAPTURA = '2026-12-10T06:00:00.000Z';
const IVA = [{ imp_id: '1', tasa: '16.000000', tras: 1, status: 1, tipo_factor: 'Tasa' }];
function prepararDB(t) {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  return { sqlite, repo: crearRepositorioSicar(sqlite) };
}
const existencia = (art_id = '7', precio = '100.000', impuestos = IVA) => ({ art_id, existencia: '2.0000',
  costo: { estado: 'disponible', pre_compra_prom: precio, precio_compra: precio, impuestos } });
const detalle = art_id => ({ art_id, descripcion: 'Instrumento', cantidad: '1.0000', precio_con: '200.0000',
  precio_sin: '172.4138', importe_con: '200.00', descuento_total: '0.00' });
const venta = (ven_id = '90', arts = ['7'], extra = {}) => ({ ven_id, cli_id: '99', estado: 'vigente',
  fecha_local: '2026-12-10T00:00:00', total: '200.00', detalle: arts.map(detalle), ...extra });
function lote(sequence, extra = {}) {
  return { schema_version: 1, mapping_version: 'ocosingo-f0-v1', batch_id: `costos-${sequence}`, sequence,
    captured_at: CAPTURA, clientes: [{ cli_id: '99', nombre: 'Cliente real' }], ventas: [], ...extra };
}
const aplicar = (repo, datos, sucursalId = 1) => repo.aplicarLote({ sucursalId, lote: datos, hash: `h-${datos.batch_id}` });
const filas = sqlite => sqlite.prepare('SELECT * FROM sicar_ventas_costos ORDER BY sucursal_id, ven_id, art_id').all();
const fila = (sqlite, venId = '90', artId = '7', suc = 1) => sqlite.prepare(
  'SELECT * FROM sicar_ventas_costos WHERE sucursal_id=? AND ven_id=? AND art_id=?').get(suc, venId, artId);
const mostrador = (venId = '90', arts = ['7'], extra = {}) => {
  const { cli_id, ...m } = venta(venId, arts, extra);
  return m;
};

test('costo del mismo lote gana al anterior y ACK perdido conserva filas y fechas', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, lote('1', { existencias: [existencia('7', '50.000')] }));
  const datos = lote('2', { existencias: [existencia()], ventas: [venta()] });
  const recibo = aplicar(repo, datos);
  assert.equal(fila(sqlite)?.costo_unitario_centavos, '11600');
  const antes = filas(sqlite);
  assert.deepEqual(aplicar(repo, datos), recibo);
  assert.deepEqual(filas(sqlite), antes);
  assert.equal(repo.estado(1).siguiente_secuencia, '3');
});

test('reenvio conserva costo por articulo, repetidos, desaparicion, exclusion y restauracion', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, lote('1', { existencias: [existencia(), existencia('8', '200.000')], ventas: [venta('90', ['7', '8'])] }));
  assert.deepEqual(filas(sqlite).map(f => f.costo_unitario_centavos), ['11600', '23200']);
  const antes = filas(sqlite);
  aplicar(repo, lote('2', { existencias: [existencia('7', '150.000'), existencia('8', '150.000')],
    ventas: [venta('90', ['8', '7', '7'])] }));
  assert.deepEqual(filas(sqlite), antes);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_detalles').get().n, 3);
  aplicar(repo, lote('3', { ventas: [venta('90', ['8'])] }));
  assert.deepEqual(filas(sqlite), antes);
  assert.equal(sqlite.prepare("SELECT count(*) n FROM sicar_detalles WHERE art_id='7'").get().n, 0);
  aplicar(repo, lote('4', { ventas: [{ ven_id: '90', estado: 'excluida' }] }));
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_detalles').get().n, 0);
  assert.deepEqual(filas(sqlite), antes);
  aplicar(repo, lote('5', { ventas: [venta('90', ['7', '8'])] }));
  assert.deepEqual(filas(sqlite), antes);
});

test('mostrador pasa a cliente sin perder costo ni duplicar venta', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, lote('1', { existencias: [existencia()], mostrador: [mostrador()] }));
  assert.equal(fila(sqlite)?.costo_unitario_centavos, '11600');
  const antes = filas(sqlite);
  aplicar(repo, lote('2', { existencias: [existencia('7', '150.000')], ventas: [venta()] }));
  assert.deepEqual(filas(sqlite), antes);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_ventas_mostrador').get().n, 0);
  assert.equal(ventaSicarTienda(sqlite, { sucursal_id: 1, desde: '2026-12-01', hasta: '2027-01-01' }).venta_centavos, 20000);
});

test('cliente prevalece en el mismo lote: solo se evaluan articulos persistidos', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, lote('1', { existencias: [existencia(), existencia('8')],
    mostrador: [mostrador('90', ['8'])], ventas: [venta()] }));
  assert.deepEqual(filas(sqlite).map(f => f.art_id), ['7']);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_detalles_mostrador').get().n, 0);
});

test('mismos ids de tiendas distintas conservan costos independientes', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, lote('1', { existencias: [existencia()], ventas: [venta()] }));
  aplicar(repo, lote('1', { existencias: [existencia('7', '200.000')], ventas: [venta()] }), 2);
  assert.deepEqual(filas(sqlite).map(f => f.costo_unitario_centavos), ['11600', '23200']);
  const antes = filas(sqlite);
  for (const suc of [1, 2]) aplicar(repo, lote('2', { existencias: [existencia('7', '150.000')], ventas: [venta()] }), suc);
  assert.deepEqual(filas(sqlite), antes);
});

test('motivo reintenta por costo sin reenviar venta; noviembre permanece temporal', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, lote('1', { ventas: [venta(), venta('91', ['7'], { fecha_local: '2026-11-10T00:00:00' })] }));
  assert.equal(fila(sqlite)?.motivo, 'sin_costo_agente');
  aplicar(repo, lote('2', { existencias: [existencia('7', '100.000', null)] }));
  assert.equal(fila(sqlite).motivo, 'iva_pendiente');
  // T4: un pendiente de noviembre ya no cabe en ninguna ventana; el reintento no lo recorre y nunca recibe costo de hoy.
  assert.equal(fila(sqlite, '91').motivo, 'sin_costo_agente');
  aplicar(repo, lote('3', { existencias: [existencia()] }));
  assert.equal(fila(sqlite).costo_unitario_centavos, '11600');
  assert.equal(fila(sqlite, '91').motivo, 'sin_costo_agente');
  assert.equal(fila(sqlite, '91').costo_unitario_centavos, null);
});

test('reenvio reintenta motivo con fecha persistida y crea llaves nuevas', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, lote('1', { existencias: [existencia()], ventas: [venta('90', ['7'], { fecha_local: '2026-11-10T00:00:00' })] }));
  assert.equal(fila(sqlite)?.motivo, 'costo_no_es_del_dia');
  aplicar(repo, lote('2', { ventas: [venta('90', ['7', '8'])] }));
  assert.equal(fila(sqlite).costo_unitario_centavos, '11600');
  assert.equal(fila(sqlite, '90', '8').motivo, 'articulo_sin_costo');
});

test('baja y legado no inventan costo ni rejuvenecen captura', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, lote('1', { existencias: [existencia()], ventas: [venta()] }));
  assert.equal(fila(sqlite)?.costo_unitario_centavos, '11600');
  const antes = fila(sqlite);
  const actual = sqlite.prepare('SELECT * FROM sicar_inventario_costos').get();
  aplicar(repo, lote('2', { captured_at: '2026-12-11T06:00:00Z', existencias: [{ art_id: '7', existencia: '3.0000' }] }));
  assert.deepEqual(sqlite.prepare('SELECT * FROM sicar_inventario_costos').get(), actual);
  aplicar(repo, lote('3', { existencias: [{ art_id: '7', existencia: null }], ventas: [venta('91')] }));
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_inventario_costos').get().n, 0);
  assert.equal(fila(sqlite, '91').motivo, 'articulo_sin_costo');
  assert.deepEqual(fila(sqlite), antes);
});

test('JSON invalido queda iva_pendiente sin tumbar el lote y reenvio resuelve', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, lote('1', { existencias: [existencia()] }));
  sqlite.prepare('UPDATE sicar_inventario_costos SET impuestos=?').run('{invalido');
  assert.doesNotThrow(() => aplicar(repo, lote('2', { ventas: [venta()] })));
  assert.equal(fila(sqlite)?.motivo, 'iva_pendiente');
  sqlite.prepare('UPDATE sicar_inventario_costos SET impuestos=?').run(JSON.stringify(IVA));
  aplicar(repo, lote('3', { ventas: [venta()] }));
  assert.equal(fila(sqlite).costo_unitario_centavos, '11600');
});

test('rollback de congelado revierte costo venta recibo y secuencia', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, lote('1'));
  sqlite.exec(`CREATE TEMP TRIGGER falla_despues AFTER INSERT ON sicar_ventas_costos
    BEGIN SELECT RAISE(ABORT, 'fallo despues de congelar'); END`);
  assert.throws(() => aplicar(repo, lote('2', { existencias: [existencia()], ventas: [venta()] })), /fallo despues de congelar/);
  for (const tabla of ['sicar_ventas_costos', 'sicar_ventas', 'sicar_detalles', 'sicar_inventario_costos', 'sicar_existencias']) {
    assert.equal(sqlite.prepare(`SELECT count(*) n FROM ${tabla}`).get().n, 0, tabla);
  }
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_envios').get().n, 1);
  assert.equal(repo.estado(1).siguiente_secuencia, '2');
});

test('cancelacion conserva detalles con costo y publico descartado no crea congelado', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, lote('1', { existencias: [existencia()], ventas: [venta('90', ['7'], { estado: 'cancelada' })] }));
  assert.equal(fila(sqlite)?.costo_unitario_centavos, '11600');
  aplicar(repo, lote('2', { clientes: [{ cli_id: '100', nombre: 'PUBLICO EN GENERAL' }], ventas: [venta('91', ['7'], { cli_id: '100' })] }));
  assert.equal(fila(sqlite, '91'), undefined);
});
