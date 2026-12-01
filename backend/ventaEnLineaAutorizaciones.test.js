const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('./sicarRepositorio');
const { construirCatalogo } = require('./ventaEnLinea/catalogo');
const az = require('./ventaEnLinea/autorizaciones');

const VICTOR = { id: 1, login: 'victor', nombre: 'Víctor' };
const DEP = { tipo: 'departamento', departamento: 'GUITARRAS' };
const LINEA = { tipo: 'categoria', departamento: 'GUITARRAS', categoria: 'ELECTRICAS' };

function preparar(t) {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  const repo = crearRepositorioSicar(sqlite);
  return { sqlite, repo, sec: new Map() };
}
function recibir(f, sucursalId, articulos) {
  const sequence = f.repo.estado(sucursalId)?.siguiente_secuencia ?? '1';
  const lote = { schema_version: 1, mapping_version: 'prueba-v1', batch_id: `l-${sucursalId}-${sequence}`, sequence,
    clientes: [], ventas: [], articulos: articulos.map(([art_id, clave, categoria = 'ELECTRICAS', departamento = 'GUITARRAS']) =>
      ({ art_id: String(art_id), clave, descripcion: `Artículo ${clave}`, categoria, departamento })) };
  f.repo.aplicarLote({ sucursalId, lote, hash: `h-${sucursalId}-${sequence}` });
}
const prod = (f, clave) => construirCatalogo(f.sqlite, new Date()).productos.find(p => p.clave === clave);
const efectiva = (f, clave) => prod(f, clave).autorizacion.efectiva;
const rev = (f, clave) => prod(f, clave).autorizacion.revision;
function autorizarGrupo(f, selector) {
  const vista = az.previsualizarGrupo(f.sqlite, selector);
  return az.autorizarGrupo(f.sqlite, VICTOR, { selector, hash: vista.hash });
}
const conCodigo = codigo => e => e.codigo === codigo;

test('autorizar un departamento aprueba solo a sus miembros actuales; el que llega después queda nuevo', t => {
  const f = preparar(t);
  recibir(f, 6, [[1, 'G1'], [2, 'G2', 'ACUSTICAS'], [3, 'P1', 'BOSS', 'PEDALES']]);
  const r = autorizarGrupo(f, DEP);
  assert.deepEqual(r.miembros.map(m => m.clave), ['G1', 'G2']);
  assert.equal(efectiva(f, 'G1'), true);
  assert.equal(efectiva(f, 'P1'), false);
  recibir(f, 6, [[4, 'G3']]);
  assert.equal(efectiva(f, 'G3'), false, 'Un grupo no concede derechos a quien llega después');
  assert.ok(prod(f, 'G3').estados.includes('nuevo_por_aprobar'));
  const b = f.sqlite.prepare("SELECT * FROM venta_web_bitacora WHERE accion='autorizar_grupo'").get();
  assert.equal(b.actor_login, 'victor');
  assert.equal(JSON.parse(b.despues_json).miembros.length, 2);
});

test('producto de un grupo autorizado que cambia de categoría: nuevo por aprobar y no autorizado', t => {
  const f = preparar(t);
  recibir(f, 6, [[1, 'G1']]);
  autorizarGrupo(f, LINEA);
  assert.equal(efectiva(f, 'G1'), true);
  recibir(f, 6, [[1, 'G1', 'ACUSTICAS']]);
  assert.equal(efectiva(f, 'G1'), false);
  assert.ok(prod(f, 'G1').estados.includes('nuevo_por_aprobar'));
});

test('autorizar una línea y luego su departamento no se pisan; revocar uno conserva el otro origen', t => {
  const f = preparar(t);
  recibir(f, 6, [[1, 'G1'], [2, 'G2', 'ACUSTICAS']]);
  const linea = autorizarGrupo(f, LINEA);
  const dep = autorizarGrupo(f, DEP);
  const r = az.revocarGrupo(f.sqlite, VICTOR, { grupo_id: dep.grupo.id, version_esperada: dep.grupo.version });
  assert.deepEqual(r.conservan_otro_origen, ['G1']);
  assert.equal(efectiva(f, 'G1'), true);
  assert.equal(efectiva(f, 'G2'), false);
  assert.ok(linea.grupo.id !== dep.grupo.id);
});

test('revocar o excluir un producto gana sobre todos sus orígenes y sobrevive a nuevas autorizaciones de grupo', t => {
  const f = preparar(t);
  recibir(f, 6, [[1, 'G1'], [2, 'G2']]);
  const g = autorizarGrupo(f, DEP);
  az.autorizarProducto(f.sqlite, VICTOR, { clave: 'G1', revision_esperada: rev(f, 'G1') });
  az.revocarProducto(f.sqlite, VICTOR, { clave: 'G1', revision_esperada: rev(f, 'G1') });
  az.excluirProducto(f.sqlite, VICTOR, { clave: 'G2', revision_esperada: rev(f, 'G2') });
  assert.equal(efectiva(f, 'G1'), false);
  assert.equal(efectiva(f, 'G2'), false);
  az.revocarGrupo(f.sqlite, VICTOR, { grupo_id: g.grupo.id, version_esperada: g.grupo.version });
  const otra = az.previsualizarGrupo(f.sqlite, DEP);
  assert.deepEqual(otra.miembros, [], 'El veto no se borra al volver a autorizar el grupo');
  assert.deepEqual(otra.bloqueados.map(b => b.motivo).sort(), ['excluido', 'revocado']);
  assert.throws(() => az.autorizarGrupo(f.sqlite, VICTOR, { selector: DEP, hash: otra.hash }), conCodigo('GRUPO_SIN_MIEMBROS'));
});

test('levantar una exclusión exige confirmarlo y deja dos eventos en la misma operación', t => {
  const f = preparar(t);
  recibir(f, 6, [[1, 'G1']]);
  az.excluirProducto(f.sqlite, VICTOR, { clave: 'G1', revision_esperada: 1 });
  assert.throws(() => az.autorizarProducto(f.sqlite, VICTOR, { clave: 'G1', revision_esperada: 1 }), conCodigo('PRODUCTO_EXCLUIDO'));
  az.autorizarProducto(f.sqlite, VICTOR, { clave: 'G1', revision_esperada: 1, levantar_exclusion: true });
  assert.equal(efectiva(f, 'G1'), true);
  const eventos = f.sqlite.prepare("SELECT accion, operacion_id FROM venta_web_bitacora WHERE accion IN ('levantar_exclusion','autorizar_producto')").all();
  assert.deepEqual(eventos.map(e => e.accion), ['levantar_exclusion', 'autorizar_producto']);
  assert.equal(eventos[0].operacion_id, eventos[1].operacion_id);
});

test('previsualización desactualizada: 409 sin aprobar al recién llegado; reautorizar un grupo activo no lo absorbe', t => {
  const f = preparar(t);
  recibir(f, 6, [[1, 'G1']]);
  const vista = az.previsualizarGrupo(f.sqlite, DEP);
  recibir(f, 6, [[2, 'G2']]);
  assert.throws(() => az.autorizarGrupo(f.sqlite, VICTOR, { selector: DEP, hash: vista.hash }),
    e => e.codigo === 'MIEMBROS_CAMBIARON' && e.previsualizacion.miembros.length === 2);
  assert.equal(f.sqlite.prepare('SELECT count(*) n FROM venta_web_autorizaciones').get().n, 0);
  autorizarGrupo(f, DEP);
  recibir(f, 6, [[3, 'G3']]);
  assert.throws(() => autorizarGrupo(f, DEP), conCodigo('GRUPO_YA_ACTIVO'));
  assert.equal(efectiva(f, 'G3'), false);
});

test('aprobar nuevos: lote explícito y atómico; uno excluido u obsoleto rechaza todo', t => {
  const f = preparar(t);
  recibir(f, 6, [[1, 'G1']]);
  const g = autorizarGrupo(f, DEP);
  recibir(f, 6, [[2, 'G2'], [3, 'G3'], [4, 'G4']]);
  az.excluirProducto(f.sqlite, VICTOR, { clave: 'G4', revision_esperada: rev(f, 'G4') });
  assert.throws(() => az.aprobarNuevos(f.sqlite, VICTOR, { productos: [{ clave: 'G2', revision_esperada: 1 },
    { clave: 'G4', revision_esperada: rev(f, 'G4') }] }), e => e.codigo === 'LOTE_RECHAZADO' && e.rechazados[0].motivo === 'excluido');
  assert.throws(() => az.aprobarNuevos(f.sqlite, VICTOR, { productos: [{ clave: 'G2', revision_esperada: 1 },
    { clave: 'G3', revision_esperada: 9 }] }), conCodigo('LOTE_RECHAZADO'));
  assert.equal(efectiva(f, 'G2'), false, 'Sin éxito parcial');
  az.aprobarNuevos(f.sqlite, VICTOR, { productos: [{ clave: 'G2', revision_esperada: 1 }, { clave: 'G3', revision_esperada: 1 }] });
  assert.equal(efectiva(f, 'G2'), true);
  az.revocarGrupo(f.sqlite, VICTOR, { grupo_id: g.grupo.id, version_esperada: g.grupo.version });
  assert.equal(efectiva(f, 'G2'), false, 'El nuevo entró a la foto del grupo: revocar el grupo también lo quita');
  for (const productos of [[], 'G2', [{ clave: 'G2', revision_esperada: 1 }, { clave: 'G2', revision_esperada: 1 }],
    Array.from({ length: 501 }, (_, i) => ({ clave: `X${i}`, revision_esperada: 1 }))]) {
    assert.throws(() => az.aprobarNuevos(f.sqlite, VICTOR, { productos }), e => e.status === 400);
  }
});

test('revisión esperada obsoleta, clave repetida en una tienda y clave inexistente se rechazan sin cambios', t => {
  const f = preparar(t);
  recibir(f, 6, [[1, 'G1'], [2, 'D'], [3, 'D']]);
  assert.throws(() => az.autorizarProducto(f.sqlite, VICTOR, { clave: 'G1', revision_esperada: 2 }), conCodigo('REVISION_OBSOLETA'));
  assert.throws(() => az.autorizarProducto(f.sqlite, VICTOR, { clave: 'D', revision_esperada: rev(f, 'D') }), conCodigo('IDENTIDAD_BLOQUEADA'));
  assert.throws(() => az.autorizarProducto(f.sqlite, VICTOR, { clave: 'NO', revision_esperada: 1 }), e => e.status === 404);
  assert.equal(f.sqlite.prepare('SELECT count(*) n FROM venta_web_autorizaciones').get().n, 0);
});

test('sin actor verificado no hay cambios; el actor nunca sale de los datos de la petición', t => {
  const f = preparar(t);
  recibir(f, 6, [[1, 'G1']]);
  for (const actor of [null, {}, { id: '1', login: 'victor' }, { id: 0, login: 'victor' }, { id: 1, login: '' }]) {
    assert.throws(() => az.autorizarProducto(f.sqlite, actor, { clave: 'G1', revision_esperada: 1 }), e => e.status === 403);
  }
  az.autorizarProducto(f.sqlite, VICTOR, { clave: 'G1', revision_esperada: 1, actor_id: 99, actor_login: 'intruso' });
  const a = f.sqlite.prepare('SELECT actor_id, actor_login FROM venta_web_autorizaciones').get();
  assert.deepEqual(a, { actor_id: 1, actor_login: 'victor' });
});

test('si la bitácora falla, la decisión se revierte completa', t => {
  const f = preparar(t);
  recibir(f, 6, [[1, 'G1'], [2, 'G2']]);
  f.sqlite.exec(`CREATE TRIGGER rechazar BEFORE INSERT ON venta_web_bitacora BEGIN SELECT RAISE(ABORT, 'falla bitácora'); END`);
  assert.throws(() => autorizarGrupo(f, DEP), /falla bitácora/);
  assert.throws(() => az.excluirProducto(f.sqlite, VICTOR, { clave: 'G1', revision_esperada: 1 }), /falla bitácora/);
  for (const t2 of ['grupos', 'autorizaciones', 'exclusiones']) {
    assert.equal(f.sqlite.prepare(`SELECT count(*) n FROM venta_web_${t2}`).get().n, 0, t2);
  }
});

test('una identidad no observada (foto distinta de SICAR) falla cerrando aunque haya aprobación vigente', t => {
  const f = preparar(t);
  recibir(f, 6, [[1, 'G1']]);
  az.autorizarProducto(f.sqlite, VICTOR, { clave: 'G1', revision_esperada: 1 });
  assert.equal(efectiva(f, 'G1'), true);
  f.sqlite.exec("UPDATE sicar_articulos SET categoria='OTRA' WHERE art_id='1'");
  assert.equal(efectiva(f, 'G1'), false);
  assert.ok(prod(f, 'G1').estados.includes('identidad_sin_observar'));
});
