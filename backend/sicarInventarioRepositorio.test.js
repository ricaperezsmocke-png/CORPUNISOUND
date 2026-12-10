/**
 * Persistencia del costo y de la confirmación de inventario por tienda (plan 2026-12-04, tarea 2).
 * Todo entra en la misma transacción del lote SICAR: o se escribe completo o no se escribe nada.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { crearRepositorioSicar } = require('./sicarRepositorio');

function prepararDB(t, ruta = ':memory:') {
  const sqlite = new Database(ruta);
  t.after(() => { if (sqlite.open) sqlite.close(); });
  return { sqlite, repo: crearRepositorioSicar(sqlite) };
}

const IVA = { imp_id: '1', tasa: '16.000000', tras: 1, status: 1, tipo_factor: 'Tasa' };
const costo = (extra = {}) => ({ estado: 'disponible', pre_compra_prom: '150.125', precio_compra: '149.900', impuestos: [IVA], ...extra });
function lote(sequence, existencias, extra = {}) {
  return { schema_version: 1, mapping_version: 'ocosingo-f0-v1', batch_id: `inv-${sequence}-${extra.batch ?? ''}`, sequence,
    captured_at: extra.captured_at ?? '2026-12-04T15:00:00.000Z', mode: 'incremental', clientes: [], ventas: [], existencias,
    ...(extra.inventario_agente ? { inventario_agente: extra.inventario_agente } : {}) };
}
const aplicar = (repo, datos, sucursalId = 1) => repo.aplicarLote({ sucursalId, lote: datos, hash: `h-${datos.batch_id}` });
const costos = sqlite => sqlite.prepare(`SELECT sucursal_id, art_id, estado, pre_compra_prom, precio_compra, impuestos, capturado_en
  FROM sicar_inventario_costos ORDER BY sucursal_id, art_id`).all();
const confirmaciones = sqlite => sqlite.prepare(`SELECT sucursal_id, art_id, capturado_en
  FROM sicar_inventario_confirmaciones ORDER BY sucursal_id, art_id`).all();

test('el mismo art_id en dos tiendas guarda costos independientes y el cero se conserva como texto', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, lote('1', [{ art_id: '7', existencia: '2.0000', costo: costo() }]), 1);
  aplicar(repo, lote('1', [{ art_id: '7', existencia: '1.0000', costo: costo({ pre_compra_prom: '0.000', precio_compra: '0' }) }]), 2);
  const filas = costos(sqlite);
  assert.equal(filas.length, 2);
  assert.deepEqual(filas.map(f => [f.sucursal_id, f.pre_compra_prom, f.precio_compra]), [[1, '150.125', '149.900'], [2, '0.000', '0']]);
  assert.deepEqual(JSON.parse(filas[0].impuestos), [IVA]);
});

test('reiniciar SQLite conserva costos y confirmaciones; migrar dos veces no cambia nada', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-repo-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ruta = path.join(dir, 'datos.sqlite');
  const primera = prepararDB(t, ruta);
  aplicar(primera.repo, lote('1', [{ art_id: '7', existencia: '2.0000', costo: costo() }]), 1);
  aplicar(primera.repo, lote('1', [{ art_id: '7', existencia: '3.0000', costo: costo({ pre_compra_prom: '10.5' }) }]), 2);
  const antes = { c: costos(primera.sqlite), f: confirmaciones(primera.sqlite),
    esquema: primera.sqlite.prepare('SELECT count(*) n FROM sicar_esquema').get().n };
  primera.sqlite.close();
  const segunda = prepararDB(t, ruta);
  crearRepositorioSicar(segunda.sqlite);
  assert.deepEqual(costos(segunda.sqlite), antes.c);
  assert.deepEqual(confirmaciones(segunda.sqlite), antes.f);
  assert.equal(segunda.sqlite.prepare('SELECT count(*) n FROM sicar_esquema').get().n, antes.esquema);
  for (const tabla of ['sicar_inventario_costos', 'sicar_inventario_confirmaciones', 'sicar_inventario_agentes',
    'sicar_inventario_fotos', 'sicar_inventario_cierres']) {
    assert.ok(segunda.sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(tabla), tabla);
  }
  segunda.sqlite.close();
});

test('un fallo dentro de la transacción no deja mitad escrita ni avanza la secuencia', t => {
  const { sqlite, repo } = prepararDB(t);
  sqlite.exec(`CREATE TEMP TRIGGER falla_costo BEFORE INSERT ON sicar_inventario_costos
    WHEN NEW.art_id = '9' BEGIN SELECT RAISE(ABORT, 'falla a mitad'); END`);
  assert.throws(() => aplicar(repo, lote('1', [{ art_id: '7', existencia: '2.0000', costo: costo() },
    { art_id: '9', existencia: '1.0000', costo: costo() }])), /falla a mitad/);
  assert.equal(repo.estado(1).siguiente_secuencia, '1');
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_existencias').get().n, 0);
  assert.deepEqual(costos(sqlite), []);
  assert.deepEqual(confirmaciones(sqlite), []);
});

test('el ACK repetido devuelve el recibo sin cambiar fechas ni duplicar filas', t => {
  const { sqlite, repo } = prepararDB(t);
  const datos = lote('1', [{ art_id: '7', existencia: '2.0000', costo: costo() }], { inventario_agente: { version: '1.1.0' } });
  const recibo = aplicar(repo, datos);
  const antes = sqlite.prepare('SELECT * FROM sicar_inventario_costos').all();
  const conf = sqlite.prepare('SELECT * FROM sicar_inventario_confirmaciones').all();
  const agentes = sqlite.prepare('SELECT * FROM sicar_inventario_agentes').all();
  assert.deepEqual(aplicar(repo, datos), recibo);
  assert.deepEqual(sqlite.prepare('SELECT * FROM sicar_inventario_costos').all(), antes);
  assert.deepEqual(sqlite.prepare('SELECT * FROM sicar_inventario_confirmaciones').all(), conf);
  assert.deepEqual(sqlite.prepare('SELECT * FROM sicar_inventario_agentes').all(), agentes);
});

test('la confirmación sale del captured_at del lote, también para agentes viejos sin costo', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, lote('1', [{ art_id: '7', existencia: '2.0000' }], { captured_at: '2026-12-03T23:30:00.000Z' }));
  assert.deepEqual(confirmaciones(sqlite), [{ sucursal_id: 1, art_id: '7', capturado_en: '2026-12-03T23:30:00.000Z' }]);
  assert.deepEqual(costos(sqlite), [], 'agente viejo: sin fila de costo, no un costo cero');
  assert.deepEqual(sqlite.prepare('SELECT * FROM sicar_inventario_agentes').all(), []);
});

test('un lote viejo sin costo conserva el costo anterior sin renovar su fecha', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, lote('1', [{ art_id: '7', existencia: '2.0000', costo: costo() }], { captured_at: '2026-12-01T15:00:00.000Z' }));
  aplicar(repo, lote('2', [{ art_id: '7', existencia: '5.0000' }], { captured_at: '2026-12-04T15:00:00.000Z' }));
  const [c] = costos(sqlite);
  assert.equal(c.pre_compra_prom, '150.125');
  assert.equal(c.capturado_en, '2026-12-01T15:00:00.000Z');
  assert.equal(confirmaciones(sqlite)[0].capturado_en, '2026-12-04T15:00:00.000Z');
});

test('una invalidez explícita retira el importe anterior', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, lote('1', [{ art_id: '7', existencia: '2.0000', costo: costo() }]));
  aplicar(repo, lote('2', [{ art_id: '7', existencia: '2.0000',
    costo: { estado: 'invalido', pre_compra_prom: null, precio_compra: null, impuestos: null } }], { captured_at: '2026-12-04T16:00:00.000Z' }));
  assert.deepEqual(costos(sqlite), [{ sucursal_id: 1, art_id: '7', estado: 'invalido', pre_compra_prom: null, precio_compra: null,
    impuestos: null, capturado_en: '2026-12-04T16:00:00.000Z' }]);
});

test('la baja borra existencia y costo de esa tienda, deja constancia de la baja y no toca la otra', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, lote('1', [{ art_id: '7', existencia: '2.0000', costo: costo() }]), 1);
  aplicar(repo, lote('1', [{ art_id: '7', existencia: '2.0000', costo: costo() }]), 2);
  aplicar(repo, lote('2', [{ art_id: '7', existencia: null }], { captured_at: '2026-12-04T16:00:00.000Z' }), 1);
  assert.deepEqual(costos(sqlite).map(c => c.sucursal_id), [2]);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_existencias WHERE sucursal_id=1').get().n, 0);
  // Re-revisión 2026-12-09: la confirmación ya no se borra; queda como baja con la captura previa (evidencia de la vuelta).
  const bajas = () => sqlite.prepare(`SELECT sucursal_id, art_id, capturado_en, baja, previo_capturado_en
    FROM sicar_inventario_confirmaciones ORDER BY sucursal_id`).all();
  assert.deepEqual(bajas(), [
    { sucursal_id: 1, art_id: '7', capturado_en: '2026-12-04T16:00:00.000Z', baja: 1, previo_capturado_en: '2026-12-04T15:00:00.000Z' },
    { sucursal_id: 2, art_id: '7', capturado_en: '2026-12-04T15:00:00.000Z', baja: 0, previo_capturado_en: null }]);
  // Una baja repetida conserva la captura previa real; una baja de algo que nunca existió no deja nada.
  aplicar(repo, lote('3', [{ art_id: '7', existencia: null }, { art_id: '99', existencia: null }],
    { captured_at: '2026-12-04T17:00:00.000Z' }), 1);
  assert.equal(bajas()[0].previo_capturado_en, '2026-12-04T15:00:00.000Z');
  assert.equal(bajas().length, 2);
  // Re-alta: vuelve a ser confirmación normal.
  aplicar(repo, lote('4', [{ art_id: '7', existencia: '1.0000' }], { captured_at: '2026-12-04T18:00:00.000Z' }), 1);
  assert.deepEqual(bajas()[0], { sucursal_id: 1, art_id: '7', capturado_en: '2026-12-04T18:00:00.000Z', baja: 0, previo_capturado_en: null });
});

test('la versión del agente se registra y un lote sin versión no la borra', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, lote('1', [{ art_id: '7', existencia: '2.0000', costo: costo() }], { inventario_agente: { version: '1.1.0' } }));
  aplicar(repo, lote('2', [{ art_id: '8', existencia: '1.0000' }]));
  const [a] = sqlite.prepare('SELECT * FROM sicar_inventario_agentes').all();
  assert.equal(a.sucursal_id, 1);
  assert.equal(a.version, '1.1.0');
  assert.ok(a.version_recibida_en);
  assert.ok(a.costos_recibidos_en);
});

test('leerBaseInventario une catálogo, costo y confirmación por tienda y artículo, nunca por artículo global', t => {
  const { repo } = prepararDB(t);
  aplicar(repo, { ...lote('1', [{ art_id: '7', existencia: '2.5000', costo: costo() }, { art_id: '8', existencia: '-1.0000' }]),
    articulos: [{ art_id: '7', clave: 'GT-1', descripcion: 'Guitarra', departamento: 'GUITARRAS' }] }, 1);
  aplicar(repo, { ...lote('1', [{ art_id: '8', existencia: '1.0000' }]),
    articulos: [{ art_id: '8', clave: 'CB', descripcion: 'Cable', departamento: 'CABLES' }] }, 2);
  const base = repo.inventario.leerBaseInventario(1);
  assert.equal(base.length, 2);
  const [a7, a8] = base;
  assert.equal(a7.art_id, '7');
  assert.equal(a7.existencia_diezmilesimas, 25000);
  assert.equal(a7.departamento, 'GUITARRAS');
  assert.equal(a7.costo_estado, 'disponible');
  assert.equal(a7.pre_compra_prom, '150.125');
  assert.deepEqual(a7.impuestos, [IVA]);
  assert.equal(a7.confirmado_capturado_en, '2026-12-04T15:00:00.000Z');
  assert.equal(a8.departamento, null, 'el catálogo de otra tienda no se mezcla');
  assert.equal(a8.descripcion, null);
  assert.equal(a8.costo_estado, null);
  assert.equal(repo.inventario.leerBaseInventario().length, 3);
});

// Recorrido completo (revisión 2026-12-09): se guarda por tienda la última vuelta completa declarada por el agente.
const agenteDe = (sqlite, id = 1) => sqlite.prepare(`SELECT version, recorrido_iniciado_en, recorrido_articulos, recorrido_recibido_en
  FROM sicar_inventario_agentes WHERE sucursal_id=?`).get(id);

test('recorrido completo: se guarda por tienda y un lote sin marcador no lo borra ni lo renueva', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, lote('1', [{ art_id: '7', existencia: '2.0000', costo: costo() }], { inventario_agente: { version: '1.1.0' } }));
  assert.equal(agenteDe(sqlite).recorrido_iniciado_en, null, 'sin marcador nunca se atribuye una vuelta completa');
  aplicar(repo, lote('2', [{ art_id: '8', existencia: '1.0000', costo: costo() }], { captured_at: '2026-12-04T15:10:00.000Z',
    inventario_agente: { version: '1.1.0', recorrido_completo: { iniciado_en: '2026-12-04T09:00:00-06:00', articulos: 2 } } }));
  const a = agenteDe(sqlite);
  assert.equal(a.recorrido_iniciado_en, '2026-12-04T15:00:00.000Z', 'se guarda en UTC');
  assert.equal(a.recorrido_articulos, 2);
  assert.ok(a.recorrido_recibido_en);
  aplicar(repo, lote('3', [{ art_id: '8', existencia: '3.0000' }], { captured_at: '2026-12-04T16:00:00.000Z',
    inventario_agente: { version: '1.0.0' } }));
  assert.deepEqual(agenteDe(sqlite), { ...a, version: '1.0.0' });
  assert.equal(agenteDe(sqlite, 2), undefined, 'la otra tienda no hereda la vuelta');
  assert.deepEqual(repo.inventario.leerAgentes().map(x => [x.sucursal_id, x.recorrido_iniciado_en, x.recorrido_articulos]),
    [[1, '2026-12-04T15:00:00.000Z', 2]]);
});

test('recorrido completo: una base de antes de la revisión gana las columnas sin perder filas, y migrar dos veces no cambia nada', t => {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  crearRepositorioSicar(sqlite);
  // Simula la tabla vieja (4 columnas) con un agente ya registrado.
  sqlite.exec(`DROP TABLE sicar_inventario_agentes;
    CREATE TABLE sicar_inventario_agentes (sucursal_id INTEGER PRIMARY KEY NOT NULL, version TEXT, version_recibida_en TEXT,
      costos_recibidos_en TEXT, FOREIGN KEY (sucursal_id) REFERENCES sicar_tiendas(sucursal_id));`);
  sqlite.exec("INSERT INTO sicar_tiendas(sucursal_id) VALUES (1) ON CONFLICT DO NOTHING");
  sqlite.exec("INSERT INTO sicar_inventario_agentes VALUES (1, '1.1.0', '2026-12-04T15:00:00.000Z', '2026-12-04T15:00:00.000Z')");
  crearRepositorioSicar(sqlite);
  const esquema = sqlite.prepare("SELECT sql FROM sqlite_master WHERE name='sicar_inventario_agentes'").get().sql;
  crearRepositorioSicar(sqlite);
  assert.equal(sqlite.prepare("SELECT sql FROM sqlite_master WHERE name='sicar_inventario_agentes'").get().sql, esquema);
  assert.deepEqual(agenteDe(sqlite), { version: '1.1.0', recorrido_iniciado_en: null, recorrido_articulos: null,
    recorrido_recibido_en: null });
});
