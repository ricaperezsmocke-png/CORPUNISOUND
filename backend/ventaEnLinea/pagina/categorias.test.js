const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('../../sicarRepositorio');
const { crearCliente } = require('../prestashop/cliente');
const { crearPrestaShopFalso } = require('../prestashop/falso');
const { asegurarCategoria, linkDe } = require('./categorias');

// Secciones de la página desde SICAR (E2, Tarea 6, decisión 2 de Victor). Solo contra el doble.
async function preparar(t) {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  crearRepositorioSicar(sqlite);
  const falso = await crearPrestaShopFalso().iniciar();
  t.after(() => falso.cerrar());
  return { sqlite, falso, cliente: crearCliente({ url: falso.url, llave: falso.llave }) };
}
const posts = falso => falso.peticiones.filter(p => p.metodo === 'POST').length;
const tabla = (sqlite, nombre) => sqlite.prepare(`SELECT * FROM ${nombre} ORDER BY rowid`).all();

test('crea departamento y categoria la primera vez, colgando de la raiz y del departamento', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const id = await asegurarCategoria(cliente, sqlite, { departamento: 'ROLAND', categoria: 'TECLADOS' }, 'c1');
  assert.equal(posts(falso), 2);
  const [dep, cat] = falso.datos.categories;
  assert.equal(dep.id_parent, '2', 'raíz por omisión: Inicio de PrestaShop');
  assert.equal(cat.id_parent, String(dep.id));
  assert.equal(id, cat.id);
  assert.deepEqual(cat.name, [{ id: '1', value: 'TECLADOS' }]);
  assert.equal(cat.active, '1');
  assert.deepEqual(tabla(sqlite, 'venta_web_ps_categorias').map(f => [f.selector, f.id_category]),
    [['["ROLAND",null]', dep.id], ['["ROLAND","TECLADOS"]', cat.id]]);
  assert.deepEqual(tabla(sqlite, 'venta_web_ps_escrituras').map(f => [f.recurso, f.accion, f.resultado]),
    [['categories', 'alta', 'ok'], ['categories', 'alta', 'ok']]);
});

test('la segunda vez no crea nada y un departamento compartido se crea una sola vez', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  await asegurarCategoria(cliente, sqlite, { departamento: 'ROLAND', categoria: 'TECLADOS' }, 'c1');
  await asegurarCategoria(cliente, sqlite, { departamento: 'ROLAND', categoria: 'TECLADOS' }, 'c2');
  await asegurarCategoria(cliente, sqlite, { departamento: 'ROLAND', categoria: 'BATERIAS' }, 'c2');
  assert.equal(posts(falso), 3);
});

test('sin categoria SICAR el producto va al departamento', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const id = await asegurarCategoria(cliente, sqlite, { departamento: 'JR', categoria: null }, 'c1');
  assert.equal(falso.datos.categories.length, 1);
  assert.equal(id, falso.datos.categories[0].id);
});

test('con la tabla perdida (restauracion) adopta la seccion que ya existe en la pagina', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  await asegurarCategoria(cliente, sqlite, { departamento: 'ROLAND', categoria: 'TECLADOS' }, 'c1');
  sqlite.exec('DELETE FROM venta_web_ps_categorias');
  const antes = posts(falso);
  const id = await asegurarCategoria(cliente, sqlite, { departamento: 'ROLAND', categoria: 'TECLADOS' }, 'c2');
  assert.equal(posts(falso), antes);
  assert.equal(id, falso.datos.categories[1].id);
  assert.equal(tabla(sqlite, 'venta_web_ps_categorias').length, 2);
  assert.ok(tabla(sqlite, 'venta_web_ps_escrituras').some(f => f.accion === 'adopcion'));
});

test('dos secciones con el mismo enlace: no toca nada y deja aviso CATEGORIA_AMBIGUA', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  for (let i = 0; i < 2; i++) {
    falso.crear('categories', { id_parent: '2', link_rewrite: [{ id: '1', value: linkDe('["ROLAND",null]') }] });
  }
  await assert.rejects(asegurarCategoria(cliente, sqlite, { departamento: 'ROLAND', categoria: null }, 'c1'),
    e => e.codigo === 'CATEGORIA_AMBIGUA');
  assert.equal(posts(falso), 0);
  assert.deepEqual(tabla(sqlite, 'venta_web_ps_avisos').map(f => f.codigo), ['CATEGORIA_AMBIGUA']);
});

test('signos que PrestaShop no acepta en el nombre se cambian por espacios; el enlace es determinista', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  await asegurarCategoria(cliente, sqlite, { departamento: 'AUDIO <PRO>; #1', categoria: null }, 'c1');
  assert.equal(falso.datos.categories[0].name[0].value, 'AUDIO PRO 1');
  assert.match(linkDe('["AUDIO <PRO>; #1",null]'), /^cu-[0-9a-f]{10}$/);
  assert.equal(linkDe('["A",null]'), linkDe('["A",null]'));
  assert.notEqual(linkDe('["A",null]'), linkDe('["A","B"]'));
});

test('sin departamento no hay seccion (SIN_SECCION)', async t => {
  const { sqlite, cliente } = await preparar(t);
  await assert.rejects(asegurarCategoria(cliente, sqlite, { departamento: null, categoria: 'X' }, 'c1'), e => e.codigo === 'SIN_SECCION');
});

test('si PrestaShop falla al crear, queda escritura con error y no se guarda mapeo', async t => {
  // Revisión de Codex 3-dic, hallazgo 8: antes la falla caía en la búsqueda previa, no en el POST.
  const { sqlite, falso, cliente } = await preparar(t);
  const original = cliente.post.bind(cliente);
  cliente.post = async (...args) => { falso.fallarSiguiente({ status: 500 }); return original(...args); };
  await assert.rejects(asegurarCategoria(cliente, sqlite, { departamento: 'JR', categoria: null }, 'c1'), e => e.codigo === 'PS_HTTP_5XX');
  assert.equal(falso.peticiones.at(-1).metodo, 'POST', 'la falla fue en el POST');
  assert.deepEqual(tabla(sqlite, 'venta_web_ps_categorias'), []);
  assert.deepEqual(tabla(sqlite, 'venta_web_ps_escrituras').map(e => [e.recurso, e.accion, e.resultado]), [['categories', 'alta', 'error']]);
});

test('el mantenimiento a media alta de seccion no deja una escritura de error', async t => {
  const { sqlite, cliente } = await preparar(t);
  cliente.post = async () => { throw Object.assign(new Error('MANTENIMIENTO'), { codigo: 'MANTENIMIENTO' }); };
  await assert.rejects(asegurarCategoria(cliente, sqlite, { departamento: 'ROLAND', categoria: 'TECLADOS' }, 'c1'),
    e => e.codigo === 'MANTENIMIENTO');
  assert.deepEqual(tabla(sqlite, 'venta_web_ps_escrituras'), []);
});
