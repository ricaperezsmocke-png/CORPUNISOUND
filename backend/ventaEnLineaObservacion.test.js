const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('./sicarRepositorio');

let secuencia = 0;
function preparar(t) {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  const repo = crearRepositorioSicar(sqlite);
  return { sqlite, repo };
}
function art(art_id, clave, categoria = 'ELECTRICAS', departamento = 'GUITARRAS') {
  return { art_id: String(art_id), clave, descripcion: `Artículo ${art_id}`, categoria, departamento };
}
function armarLote(f, sucursalId, articulos, extra = {}) {
  secuencia += 1;
  const sequence = String(secuencia);
  const lote = { schema_version: 1, mapping_version: 'prueba-v1', batch_id: `lote-${sequence}`, sequence,
    clientes: [], ventas: [], articulos, ...extra };
  const estado = f.repo.estado(sucursalId);
  lote.sequence = estado?.siguiente_secuencia ?? sequence;
  lote.batch_id = `lote-${sucursalId}-${lote.sequence}`;
  return { sucursalId, lote, hash: `hash-${sucursalId}-${lote.sequence}` };
}
function recibir(f, sucursalId, articulos, extra) {
  return f.repo.aplicarLote(armarLote(f, sucursalId, articulos, extra));
}
const producto = (f, clave) => f.sqlite.prepare('SELECT * FROM venta_web_productos WHERE clave = ?').get(clave);
const bitacora = f => f.sqlite.prepare("SELECT * FROM venta_web_bitacora WHERE accion = 'invalidar_por_cambio_sicar'").all();
function aprobar(f, clave) {
  const p = producto(f, clave);
  f.sqlite.prepare(`INSERT INTO venta_web_autorizaciones(clave, origen_tipo, origen_id, revision_aprobada, activa, actor_id,
    actor_login, fecha) VALUES (?, 'individual', 0, ?, 1, 1, 'victor', 'hoy')`).run(clave, p.revision_aprobacion);
}
function ponerPrecio(f, clave, centavos) {
  const p = producto(f, clave);
  f.sqlite.prepare(`INSERT INTO venta_web_precios VALUES (?, ?, ?, 1, 2, 'admin', 'hoy')`).run(clave, centavos, p.generacion_identidad);
}

test('recibir un artículo nuevo crea su producto en revisión 1 sin autorizar ni escribir bitácora', t => {
  const f = preparar(t);
  recibir(f, 6, [art(1, 'TG500')]);
  const p = producto(f, 'TG500');
  assert.deepEqual([p.revision_aprobacion, p.generacion_identidad, p.pendiente_revision], [1, 1, 0]);
  assert.equal(f.sqlite.prepare('SELECT count(*) n FROM venta_web_autorizaciones').get().n, 0);
  assert.deepEqual(bitacora(f), []);
});

test('arrancar sobre un catálogo existente siembra la foto una sola vez sin autorizar', t => {
  const f = preparar(t);
  f.sqlite.exec(`INSERT INTO sicar_tiendas(sucursal_id) VALUES (6);
    INSERT INTO sicar_articulos VALUES (6,'1','A','A','ELECTRICAS','GUITARRAS','hoy'), (6,'2','B','B','PEDALES','BOSS','hoy')`);
  crearRepositorioSicar(f.sqlite);
  crearRepositorioSicar(f.sqlite);
  assert.equal(f.sqlite.prepare('SELECT count(*) n FROM venta_web_fuentes').get().n, 2);
  assert.deepEqual([producto(f, 'A').revision_aprobacion, producto(f, 'B').revision_aprobacion], [1, 1]);
  assert.equal(f.sqlite.prepare('SELECT count(*) n FROM venta_web_autorizaciones').get().n, 0);
  assert.deepEqual(bitacora(f), []);
});

test('producto aprobado que cambia de categoría en SICAR queda nuevo por aprobar y su aprobación vence', t => {
  const f = preparar(t);
  recibir(f, 6, [art(1, 'G')]);
  aprobar(f, 'G');
  ponerPrecio(f, 'G', 1200000);
  recibir(f, 6, [art(1, 'G', 'ACUSTICAS')]);
  const p = producto(f, 'G');
  assert.equal(p.revision_aprobacion, 2);
  assert.equal(p.generacion_identidad, 1, 'La clave no cambió: el precio se conserva');
  assert.equal(p.pendiente_revision, 1);
  assert.equal(p.motivo, 'cambio_de_clasificacion_en_sicar');
  const a = f.sqlite.prepare('SELECT revision_aprobada FROM venta_web_autorizaciones WHERE clave = ?').get('G');
  assert.ok(a.revision_aprobada < p.revision_aprobacion, 'La aprobación vieja ya no corresponde a la revisión vigente');
  const [b] = bitacora(f);
  assert.equal(b.actor_login, 'sistema');
  assert.equal(JSON.parse(b.antes_json).revision, 1);
  assert.equal(JSON.parse(b.despues_json).revision, 2);
});

test('A -> B -> A no reactiva la aprobación: la revisión solo sube', t => {
  const f = preparar(t);
  recibir(f, 6, [art(1, 'G')]);
  aprobar(f, 'G');
  recibir(f, 6, [art(1, 'G', 'ACUSTICAS')]);
  recibir(f, 6, [art(1, 'G', 'ELECTRICAS')]);
  assert.equal(producto(f, 'G').revision_aprobacion, 3);
  assert.equal(producto(f, 'G').pendiente_revision, 1);
  assert.equal(bitacora(f).length, 2);
});

test('cambiar la clave de un artículo no transfiere precio ni permiso, y vuelve a la clave vieja sin revivirlos', t => {
  const f = preparar(t);
  recibir(f, 6, [art(1, 'VIEJA'), art(2, 'NUEVA')]);
  aprobar(f, 'VIEJA');
  ponerPrecio(f, 'VIEJA', 500000);
  ponerPrecio(f, 'NUEVA', 300000);
  recibir(f, 6, [art(1, 'OTRA')]);
  const vieja = producto(f, 'VIEJA');
  assert.equal(vieja.generacion_identidad, 2);
  assert.equal(vieja.motivo, 'cambio_de_clave_en_sicar');
  assert.ok(producto(f, 'OTRA'), 'La clave nueva nace sin aprobación ni precio');
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM venta_web_autorizaciones WHERE clave='OTRA'").get().n, 0);
  recibir(f, 6, [art(1, 'VIEJA')]);
  assert.equal(producto(f, 'VIEJA').generacion_identidad, 3, 'Volver a la clave vieja no revive su precio');
  recibir(f, 6, [art(2, 'VIEJA')]);
  assert.equal(producto(f, 'NUEVA').generacion_identidad, 2, 'La clave que pierde su artículo también cambia de identidad');
});

test('una tienda nueva con la misma clave y clasificación no invalida; un art_id repetido en la misma tienda sí', t => {
  const f = preparar(t);
  recibir(f, 6, [art(1, 'G')]);
  aprobar(f, 'G');
  recibir(f, 2, [art(50, 'G')]);
  assert.equal(producto(f, 'G').revision_aprobacion, 1);
  assert.equal(producto(f, 'G').pendiente_revision, 0);
  recibir(f, 2, [art(51, 'G')]);
  assert.equal(producto(f, 'G').revision_aprobacion, 2);
  assert.equal(producto(f, 'G').pendiente_revision, 1);
  recibir(f, 2, [art(51, 'X')]);
  assert.equal(producto(f, 'G').revision_aprobacion, 3, 'Resolver el duplicado cambia identidad: no revive');
  assert.equal(producto(f, 'G').generacion_identidad, 2);
});

test('cambios de descripción o de existencias no invalidan, y repetir el lote no duplica historial', t => {
  const f = preparar(t);
  const saldo = () => f.sqlite.prepare("SELECT existencia_diezmilesimas e FROM sicar_existencias WHERE sucursal_id=6 AND art_id='1'").get()?.e;
  recibir(f, 6, [art(1, 'G')], { existencias: [{ art_id: '1', existencia: '3.0000' }] });
  assert.equal(saldo(), 30000, 'La existencia inicial se guardó');
  aprobar(f, 'G');
  recibir(f, 6, [{ ...art(1, 'G'), descripcion: 'NUEVA DESCRIPCIÓN' }]);
  recibir(f, 6, [art(1, 'G')], { existencias: [{ art_id: '1', existencia: '7.0000' }] });
  assert.equal(saldo(), 70000, 'El cambio de existencia se guardó');
  recibir(f, 6, [], { existencias: [{ art_id: '1', existencia: null }] });
  assert.equal(saldo(), undefined, 'La existencia en blanco se borró');
  assert.equal(producto(f, 'G').revision_aprobacion, 1, 'Existencias y descripción no vencen la aprobación');
  assert.deepEqual(bitacora(f), []);
  const cambio = armarLote(f, 6, [art(1, 'G', 'ACUSTICAS')], { existencias: [{ art_id: '1', existencia: '2.0000' }] });
  f.repo.aplicarLote(cambio);
  f.repo.aplicarLote(cambio);
  assert.equal(producto(f, 'G').revision_aprobacion, 2, 'El mismo lote reenviado no vuelve a subir la revisión');
  assert.equal(bitacora(f).length, 1);
});

test('un cambio de clasificación en una tienda invalida aunque el conjunto de clasificaciones no cambie', t => {
  const f = preparar(t);
  recibir(f, 6, [art(1, 'G', 'A')]);
  recibir(f, 2, [art(50, 'G', 'B')]);
  recibir(f, 3, [art(70, 'G', 'A')]);
  aprobar(f, 'G');
  const antes = producto(f, 'G').revision_aprobacion;
  recibir(f, 6, [art(1, 'G', 'B')]);
  const p = producto(f, 'G');
  assert.equal(p.revision_aprobacion, antes + 1, 'CEDIS pasó de A a B: la aprobación vence');
  assert.equal(p.pendiente_revision, 1);
  assert.equal(p.motivo, 'cambio_de_clasificacion_en_sicar');
  assert.equal(bitacora(f).length, 1);
});

test('la clave nueva de un producto aprobado queda pendiente de revisión, sin heredar precio ni permiso', t => {
  const f = preparar(t);
  recibir(f, 6, [art(1, 'A'), art(2, 'C')]);
  recibir(f, 2, [art(9, 'D')]);
  aprobar(f, 'A');
  aprobar(f, 'C');
  ponerPrecio(f, 'A', 500000);
  recibir(f, 6, [art(1, 'B'), art(2, 'D')]);
  for (const clave of ['B', 'D']) {
    const p = producto(f, clave);
    assert.equal(p.pendiente_revision, 1, `${clave} debe aparecer en «Nuevos por aprobar»`);
    assert.equal(p.motivo, 'cambio_de_clave_en_sicar');
    const n = f.sqlite.prepare('SELECT count(*) n FROM venta_web_autorizaciones WHERE clave = ?').get(clave).n;
    assert.equal(n, 0, `${clave} no hereda la autorización`);
  }
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM venta_web_precios WHERE clave='B'").get().n, 0);
  const claves = bitacora(f).map(b => b.clave).sort();
  assert.deepEqual(claves, ['A', 'B', 'C', 'D'], 'Queda constancia de la clave vieja y de la nueva');
});

test('renombrar la clave de un producto nunca aprobado no lo manda a revisión', t => {
  const f = preparar(t);
  recibir(f, 6, [art(1, 'A')]);
  recibir(f, 6, [art(1, 'B')]);
  assert.equal(producto(f, 'B').pendiente_revision, 0);
  assert.deepEqual(bitacora(f), []);
});

test('si la observación falla, el lote SICAR completo se revierte', t => {
  const f = preparar(t);
  recibir(f, 6, [art(1, 'G')]);
  f.sqlite.exec(`CREATE TRIGGER rechazar BEFORE UPDATE ON venta_web_fuentes BEGIN SELECT RAISE(ABORT, 'falla observación'); END`);
  assert.throws(() => recibir(f, 6, [art(1, 'G', 'ACUSTICAS')]), /falla observación/);
  const a = f.sqlite.prepare("SELECT categoria FROM sicar_articulos WHERE art_id='1'").get();
  assert.equal(a.categoria, 'ELECTRICAS');
});
