const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('./sicarRepositorio');
const { consultarCatalogo, arbolGrupos, normalizarClave } = require('./ventaEnLinea/catalogo');

const AHORA = new Date('2026-11-29T18:00:00.000Z');
const HACE = horas => new Date(AHORA.getTime() - horas * 3600000).toISOString();

function preparar(t, { contactoCedis = HACE(1) } = {}) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  crearRepositorioSicar(db);
  for (const id of [1, 2, 6]) {
    db.prepare('INSERT INTO sicar_tiendas(sucursal_id, ultima_recepcion) VALUES (?, ?)').run(id, id === 6 ? contactoCedis : HACE(1));
  }
  return db;
}
function articulo(db, suc, art, clave, { dep = 'GUITARRAS', cat = 'ELECTRICAS', desc = `Artículo ${art}` } = {}) {
  db.prepare(`INSERT INTO sicar_articulos(sucursal_id, art_id, clave, descripcion, categoria, departamento, actualizado_en)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(suc, String(art), clave, desc, cat, dep, HACE(2));
}
function existencia(db, suc, art, diezmilesimas, fecha = HACE(20)) {
  db.prepare('INSERT INTO sicar_existencias(sucursal_id, art_id, existencia_diezmilesimas, actualizado_en) VALUES (?, ?, ?, ?)')
    .run(suc, String(art), diezmilesimas, fecha);
}
const todo = (db, filtros = {}) => consultarCatalogo(db, { tamano: 100, ...filtros }, AHORA);
const fila = (db, clave) => todo(db).filas.find(f => f.clave === clave);

test('la misma clave en varias tiendas es un solo producto; la existencia es solo la de CEDIS', t => {
  const db = preparar(t);
  articulo(db, 1, 10, 'TG500');
  articulo(db, 6, 77, 'TG500', { desc: 'GUITARRA TAGIMA TG500' });
  existencia(db, 1, 10, 1000000);
  existencia(db, 6, 77, 30000);
  const r = todo(db);
  assert.equal(r.total, 1);
  const p = r.filas[0];
  assert.equal(p.clave, 'TG500');
  assert.equal(p.descripcion, 'GUITARRA TAGIMA TG500');
  assert.deepEqual(p.fuentes.map(f => [f.sucursal_id, f.art_id]), [[1, '10'], [6, '77']]);
  assert.equal(p.cedis.dato_presente, true);
  assert.equal(p.cedis.saldo_diezmilesimas, '30000');
  assert.equal(p.cedis.saldo_texto, '3.0000');
  assert.equal(p.cedis.ultimo_cambio_recibido_en, HACE(20));
  assert.equal(p.publicable, false);
  assert.ok(p.estados.includes('falta_foto'));
  assert.ok(!('cantidad_publicable' in p));
});

test('identidad de clave: NFC equivalente colisiona, 001 no es 1 y mayúsculas no se fusionan', t => {
  const db = preparar(t);
  articulo(db, 1, 1, 'CAFÉ');
  articulo(db, 2, 2, 'CAFÉ');
  articulo(db, 1, 3, '001');
  articulo(db, 1, 4, '1');
  articulo(db, 1, 5, 'abc');
  articulo(db, 2, 6, 'ABC');
  articulo(db, 2, 7, '  ABC  ');
  assert.equal(normalizarClave('CAFÉ'), 'CAFÉ');
  const claves = todo(db).filas.map(f => f.clave).sort();
  assert.deepEqual(claves, ['001', '1', 'ABC', 'CAFÉ', 'abc']);
  assert.deepEqual(fila(db, 'ABC').fuentes.map(f => f.art_id), ['6', '7'].slice(0, 2));
});

test('clave repetida dentro de una misma tienda bloquea el producto completo y no escoge saldo', t => {
  const db = preparar(t);
  articulo(db, 6, 1, 'X1');
  articulo(db, 6, 2, 'X1');
  existencia(db, 6, 1, 10000);
  existencia(db, 6, 2, 20000);
  const p = fila(db, 'X1');
  assert.ok(p.estados.includes('clave_duplicada'));
  assert.ok(p.estados.includes('cedis_duplicado'));
  assert.equal(p.cedis.saldo_diezmilesimas, null);
  assert.equal(p.autorizable, false);
});

test('clave vacía queda visible por tienda y artículo, nunca autorizable', t => {
  const db = preparar(t);
  articulo(db, 2, 9, null);
  articulo(db, 1, 8, '   ');
  const r = todo(db);
  assert.equal(r.total, 2);
  for (const p of r.filas) {
    assert.equal(p.clave, null);
    assert.ok(p.estados.includes('clave_vacia'));
    assert.equal(p.autorizable, false);
  }
  assert.deepEqual(r.filas.map(p => [p.fuentes[0].sucursal_id, p.fuentes[0].art_id]), [[1, '8'], [2, '9']]);
});

test('clasificación distinta entre tiendas se marca en conflicto; categorías homónimas no se juntan', t => {
  const db = preparar(t);
  articulo(db, 1, 1, 'A', { dep: 'GUITARRAS', cat: 'ACCESORIOS' });
  articulo(db, 6, 2, 'A', { dep: 'AUDIO', cat: 'ACCESORIOS' });
  articulo(db, 1, 3, 'B', { dep: 'GUITARRAS', cat: 'ACCESORIOS' });
  articulo(db, 1, 4, 'C', { dep: 'AUDIO', cat: 'ACCESORIOS' });
  const a = fila(db, 'A');
  assert.ok(a.estados.includes('clasificacion_en_conflicto'));
  assert.equal(a.departamento, null);
  const arbol = arbolGrupos(db);
  const guitarras = arbol.find(d => d.departamento === 'GUITARRAS');
  const audio = arbol.find(d => d.departamento === 'AUDIO');
  assert.deepEqual(guitarras.categorias, [{ categoria: 'ACCESORIOS', productos: 1 }]);
  assert.deepEqual(audio.categorias, [{ categoria: 'ACCESORIOS', productos: 1 }]);
  assert.equal(arbol.reduce((n, d) => n + d.productos, 0), 2);
});

test('saldo CEDIS: sin dato, cero, negativa, decimal y fecha inválida o futura', t => {
  const db = preparar(t);
  for (const [art, clave] of [[1, 'SIN'], [2, 'CERO'], [3, 'NEG'], [4, 'DEC'], [5, 'MAL'], [6, 'FUT'], [7, 'OTRA']]) {
    articulo(db, 6, art, clave);
  }
  existencia(db, 6, 2, 0);
  existencia(db, 6, 3, -10000);
  existencia(db, 6, 4, 15000);
  existencia(db, 6, 5, 10000, 'no es fecha');
  existencia(db, 6, 6, 10000, new Date(AHORA.getTime() + 3600000).toISOString());
  articulo(db, 1, 70, 'SOLO_TIENDA');
  existencia(db, 1, 70, 1000000);
  const sin = fila(db, 'SIN').cedis;
  assert.deepEqual([sin.dato_presente, sin.saldo_diezmilesimas, sin.ultimo_cambio_recibido_en], [false, null, null]);
  assert.ok(fila(db, 'SIN').estados.includes('sin_dato_cedis'));
  assert.ok(fila(db, 'CERO').estados.includes('cero_cedis'));
  assert.equal(fila(db, 'CERO').cedis.saldo_texto, '0.0000');
  assert.ok(fila(db, 'NEG').estados.includes('cedis_negativa'));
  assert.equal(fila(db, 'NEG').cedis.saldo_texto, '-1.0000');
  assert.ok(fila(db, 'DEC').estados.includes('cantidad_con_decimales'));
  assert.ok(fila(db, 'MAL').estados.includes('fecha_lectura_invalida'));
  assert.ok(fila(db, 'FUT').estados.includes('fecha_lectura_invalida'));
  const solo = fila(db, 'SOLO_TIENDA');
  assert.equal(solo.cedis.dato_presente, false, 'Otra tienda con 100 piezas no cuenta para CEDIS');
});

test('un renglón sin cambios de hace 20 horas no se marca vencido; CEDIS callado más de 24 h avisa en general', t => {
  const db = preparar(t, { contactoCedis: HACE(25) });
  articulo(db, 6, 1, 'G');
  existencia(db, 6, 1, 10000, HACE(20));
  const r = todo(db);
  assert.equal(r.cedis.sin_contacto, true);
  assert.equal(r.cedis.ultimo_contacto, HACE(25));
  const p = r.filas[0];
  assert.ok(!p.estados.some(e => /vencid/.test(e)));
  assert.equal(p.cedis.cedis_sin_contacto, true);
  assert.equal(p.cedis.ultimo_cambio_recibido_en, HACE(20), 'El contacto no rejuvenece el renglón');
  const db2 = preparar(t);
  articulo(db2, 6, 1, 'G');
  assert.equal(todo(db2).cedis.sin_contacto, false);
});

test('precio web solo cuenta si es de la generación de identidad actual; sin precio es un estado más', t => {
  const db = preparar(t);
  articulo(db, 6, 1, 'P');
  articulo(db, 6, 2, 'Q');
  db.exec(`INSERT INTO venta_web_productos VALUES ('P',1,2,0,NULL,'hoy'), ('Q',1,2,0,NULL,'hoy');
    INSERT INTO venta_web_precios VALUES ('P',650000,2,1,1,'victor','hoy'), ('Q',990000,1,1,1,'victor','hoy')`);
  assert.equal(fila(db, 'P').precio_centavos, 650000);
  assert.ok(!fila(db, 'P').estados.includes('sin_precio'));
  assert.equal(fila(db, 'Q').precio_centavos, null);
  assert.ok(fila(db, 'Q').estados.includes('sin_precio'));
});

test('búsqueda sin acentos, filtros por grupo y estado, y paginación estable', t => {
  const db = preparar(t);
  articulo(db, 6, 1, 'B2', { desc: 'ACORDEÓN HOHNER', dep: 'HOHNER', cat: 'ACORDEONES' });
  articulo(db, 6, 2, 'A1', { desc: 'GUITARRA', dep: 'TAGIMA', cat: 'GUITARRAS' });
  articulo(db, 6, 3, 'C3', { desc: 'ACORDEON ROJO', dep: 'HOHNER', cat: 'ACORDEONES' });
  articulo(db, 2, 4, null, { desc: 'SIN CLAVE' });
  assert.deepEqual(consultarCatalogo(db, { q: 'acordeon' }, AHORA).filas.map(f => f.clave), ['B2', 'C3']);
  assert.deepEqual(consultarCatalogo(db, { q: 'a1' }, AHORA).filas.map(f => f.clave), ['A1']);
  assert.deepEqual(consultarCatalogo(db, { departamento: 'HOHNER' }, AHORA).filas.map(f => f.clave), ['B2', 'C3']);
  assert.deepEqual(consultarCatalogo(db, { estado: 'clave_vacia' }, AHORA).filas.map(f => f.clave), [null]);
  const p1 = consultarCatalogo(db, { tamano: 2, pagina: 1 }, AHORA);
  const p2 = consultarCatalogo(db, { tamano: 2, pagina: 2 }, AHORA);
  assert.equal(p1.total, 4);
  assert.deepEqual([...p1.filas, ...p2.filas].map(f => f.clave), ['A1', 'B2', 'C3', null]);
});

test('filtros inválidos se rechazan en vez de devolver una lista engañosa', t => {
  const db = preparar(t);
  for (const filtros of [{ pagina: 0 }, { pagina: 1.5 }, { tamano: 101 }, { tamano: 0 }, { q: 'x'.repeat(121) },
    { estado: 'inventado' }, { pagina: 'dos' }]) {
    assert.throws(() => consultarCatalogo(db, filtros, AHORA), e => e.status === 400, JSON.stringify(filtros));
  }
});

test('consultar no escribe nada en la base', t => {
  const db = preparar(t);
  articulo(db, 6, 1, 'G');
  const antes = db.serialize();
  todo(db);
  arbolGrupos(db);
  assert.deepEqual(db.serialize(), antes);
});
