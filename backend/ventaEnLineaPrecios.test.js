const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('./sicarRepositorio');
const { construirCatalogo } = require('./ventaEnLinea/catalogo');
const { guardarPrecio } = require('./ventaEnLinea/precios');
const { MAX_PRECIO_WEB_CENTAVOS } = require('./ventaEnLinea/constantes');

const ADMIN = { id: 2, login: 'admin', nombre: 'Administración' };
function preparar(t) {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  const repo = crearRepositorioSicar(sqlite);
  return { sqlite, repo };
}
function recibir(f, articulos) {
  const sequence = f.repo.estado(6)?.siguiente_secuencia ?? '1';
  const lote = { schema_version: 1, mapping_version: 'prueba-v1', batch_id: `l-${sequence}`, sequence, clientes: [], ventas: [],
    articulos: articulos.map(([art_id, clave, categoria = 'ELECTRICAS']) => ({ art_id: String(art_id), clave,
      descripcion: `Artículo ${clave}`, categoria, departamento: 'GUITARRAS' })) };
  f.repo.aplicarLote({ sucursalId: 6, lote, hash: `h-${sequence}` });
}
const precio = (f, clave) => construirCatalogo(f.sqlite, new Date()).productos.find(p => p.clave === clave);
const historial = f => f.sqlite.prepare("SELECT * FROM venta_web_bitacora WHERE accion='precio_web' ORDER BY id").all();

test('captura de 1 centavo, el tope exacto y cambios sucesivos con historial quién/cuándo/antes/después', t => {
  const f = preparar(t);
  recibir(f, [[1, 'G']]);
  assert.equal(precio(f, 'G').precio_centavos, null);
  assert.ok(precio(f, 'G').estados.includes('sin_precio'));
  let r = guardarPrecio(f.sqlite, ADMIN, { clave: 'G', precio_centavos: 1, version_esperada: 0 }, '2026-11-29T10:00:00Z');
  assert.deepEqual([r.cambio, r.version], [true, 1]);
  r = guardarPrecio(f.sqlite, ADMIN, { clave: 'G', precio_centavos: MAX_PRECIO_WEB_CENTAVOS, version_esperada: 1 }, '2026-11-29T11:00:00Z');
  assert.equal(r.version, 2);
  assert.equal(precio(f, 'G').precio_centavos, MAX_PRECIO_WEB_CENTAVOS);
  assert.equal(precio(f, 'G').precio_version, 2);
  const h = historial(f);
  assert.equal(h.length, 2);
  assert.deepEqual([h[1].actor_id, h[1].actor_login, h[1].fecha], [2, 'admin', '2026-11-29T11:00:00Z']);
  assert.deepEqual(JSON.parse(h[1].antes_json), { precio_centavos: 1, version: 1 });
  assert.deepEqual(JSON.parse(h[1].despues_json), { precio_centavos: MAX_PRECIO_WEB_CENTAVOS, version: 2 });
});

test('precios inválidos se rechazan con 400 sin tocar nada', t => {
  const f = preparar(t);
  recibir(f, [[1, 'G']]);
  for (const valor of [0, -1, 1.5, '100', 'abc', null, true, false, undefined, MAX_PRECIO_WEB_CENTAVOS + 1, NaN, Infinity, 1e20]) {
    assert.throws(() => guardarPrecio(f.sqlite, ADMIN, { clave: 'G', precio_centavos: valor, version_esperada: 0 }),
      e => e.status === 400, String(valor));
  }
  assert.equal(f.sqlite.prepare('SELECT count(*) n FROM venta_web_precios').get().n, 0);
  assert.deepEqual(historial(f), []);
});

test('dos ediciones con la misma versión: solo gana la primera', t => {
  const f = preparar(t);
  recibir(f, [[1, 'G']]);
  guardarPrecio(f.sqlite, ADMIN, { clave: 'G', precio_centavos: 100000, version_esperada: 0 });
  assert.throws(() => guardarPrecio(f.sqlite, ADMIN, { clave: 'G', precio_centavos: 200000, version_esperada: 0 }),
    e => e.status === 409 && e.version_actual === 1);
  assert.equal(precio(f, 'G').precio_centavos, 100000);
});

test('el mismo valor no genera un cambio ficticio', t => {
  const f = preparar(t);
  recibir(f, [[1, 'G']]);
  guardarPrecio(f.sqlite, ADMIN, { clave: 'G', precio_centavos: 100000, version_esperada: 0 });
  const r = guardarPrecio(f.sqlite, ADMIN, { clave: 'G', precio_centavos: 100000, version_esperada: 1 });
  assert.deepEqual([r.cambio, r.version], [false, 1]);
  assert.equal(historial(f).length, 1);
});

test('si la bitácora falla, el precio no cambia', t => {
  const f = preparar(t);
  recibir(f, [[1, 'G']]);
  f.sqlite.exec(`CREATE TRIGGER rechazar BEFORE INSERT ON venta_web_bitacora BEGIN SELECT RAISE(ABORT, 'falla bitácora'); END`);
  assert.throws(() => guardarPrecio(f.sqlite, ADMIN, { clave: 'G', precio_centavos: 100000, version_esperada: 0 }), /falla bitácora/);
  assert.equal(f.sqlite.prepare('SELECT count(*) n FROM venta_web_precios').get().n, 0);
});

test('si la clave cambia en SICAR el precio viejo no se reutiliza; cambiar solo la categoría lo conserva', t => {
  const f = preparar(t);
  recibir(f, [[1, 'G'], [2, 'H']]);
  guardarPrecio(f.sqlite, ADMIN, { clave: 'G', precio_centavos: 100000, version_esperada: 0 });
  guardarPrecio(f.sqlite, ADMIN, { clave: 'H', precio_centavos: 500000, version_esperada: 0 });
  recibir(f, [[2, 'H', 'ACUSTICAS']]);
  assert.equal(precio(f, 'H').precio_centavos, 500000);
  recibir(f, [[1, 'OTRA']]);
  recibir(f, [[1, 'G']]);
  assert.equal(precio(f, 'G').precio_centavos, null, 'Volver a la clave vieja no revive el precio');
  const r = guardarPrecio(f.sqlite, ADMIN, { clave: 'G', precio_centavos: 120000, version_esperada: 0 });
  assert.equal(r.version, 2, 'La versión sigue subiendo aunque el precio viejo haya vencido');
});

test('clave inexistente, vacía o repetida en una tienda no recibe precio; sin sesión verificada tampoco', t => {
  const f = preparar(t);
  recibir(f, [[1, 'D'], [2, 'D']]);
  assert.throws(() => guardarPrecio(f.sqlite, ADMIN, { clave: 'NO', precio_centavos: 100, version_esperada: 0 }), e => e.status === 404);
  assert.throws(() => guardarPrecio(f.sqlite, ADMIN, { clave: '  ', precio_centavos: 100, version_esperada: 0 }), e => e.status === 400);
  assert.throws(() => guardarPrecio(f.sqlite, ADMIN, { clave: 'D', precio_centavos: 100, version_esperada: 0 }), e => e.status === 409);
  assert.throws(() => guardarPrecio(f.sqlite, null, { clave: 'D', precio_centavos: 100, version_esperada: 0 }), e => e.status === 403);
});
