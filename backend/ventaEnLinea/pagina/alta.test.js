const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('../../sicarRepositorio');
const { crearCliente } = require('../prestashop/cliente');
const { crearPrestaShopFalso } = require('../prestashop/falso');
const { darDeAltaPendientes, clavePublicable } = require('./alta');

// Alta apagada de productos autorizados (E2, Tarea 7). Recibe las filas de construirCatalogo (E1); solo contra el doble.
async function preparar(t, { impuestos = 9, timeoutMs = 15000 } = {}) {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  crearRepositorioSicar(sqlite);
  if (impuestos) sqlite.prepare("INSERT INTO venta_web_config VALUES ('ps_id_tax_rules_group', ?)").run(String(impuestos));
  const falso = await crearPrestaShopFalso().iniciar();
  t.after(() => falso.cerrar());
  return { sqlite, falso, cliente: crearCliente({ url: falso.url, llave: falso.llave, timeoutMs }) };
}
function producto(sqlite, clave, extra = {}) {
  sqlite.prepare("INSERT OR IGNORE INTO venta_web_productos VALUES (?, 1, 1, 0, NULL, 'hoy')").run(clave);
  return { clave, descripcion: 'GUITARRA ACÚSTICA GA321', departamento: 'ROLAND', categoria: 'GUITARRAS', precio_centavos: 99900,
    estados: ['autorizado'], autorizacion: { efectiva: true }, ...extra };
}
// La siguiente creación de producto falla como se pida (la búsqueda y las secciones pasan normales).
function fallarAlCrear(cliente, falso, falla) {
  const post = cliente.post.bind(cliente);
  cliente.post = async (recurso, ...resto) => {
    if (recurso === 'products') { falso.fallarSiguiente(falla); cliente.post = post; }
    return post(recurso, ...resto);
  };
}
const mapeo = sqlite => sqlite.prepare('SELECT clave, id_product, id_stock_available, origen FROM venta_web_ps_productos').all();
const avisos = sqlite => sqlite.prepare('SELECT codigo, clave FROM venta_web_ps_avisos ORDER BY id').all();

test('da de alta apagado, con referencia, seccion, precio sin IVA y existencia 0 sin vender de mas', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const r = await darDeAltaPendientes(cliente, sqlite, [producto(sqlite, 'GA321')], 'c1');
  assert.deepEqual(r, { creados: 1, adoptados: 0, omitidos: 0 });
  const p = falso.datos.products[0];
  assert.equal(p.reference, 'GA321');
  assert.equal(p.active, '0');
  assert.equal(p.price, '861.206897');
  assert.equal(p.id_tax_rules_group, '9');
  assert.deepEqual(p.name, [{ id: '1', value: 'GUITARRA ACÚSTICA GA321' }]);
  assert.equal(p.link_rewrite[0].value, 'guitarra-acustica-ga321');
  const seccion = falso.datos.categories.find(c => c.name[0].value === 'GUITARRAS');
  assert.equal(p.id_category_default, String(seccion.id));
  assert.deepEqual(p.associations.categories, [{ id: String(seccion.id) }]);
  const stock = falso.datos.stock_availables[0];
  assert.deepEqual([stock.quantity, stock.out_of_stock, stock.depends_on_stock], ['0', '0', '0']);
  assert.deepEqual(mapeo(sqlite), [{ clave: 'GA321', id_product: p.id, id_stock_available: stock.id, origen: 'creado' }]);
});

test('un timeout despues de crear: el siguiente ciclo lo adopta y nunca hay dos con la misma clave', async t => {
  const { sqlite, falso, cliente } = await preparar(t, { timeoutMs: 300 });
  const filas = [producto(sqlite, 'GA321')];
  // La búsqueda por referencia pasa; el POST que sigue se aplica en la página y la respuesta nunca llega.
  fallarAlCrear(cliente, falso, { colgar: true, despues: true });
  const r1 = await darDeAltaPendientes(cliente, sqlite, filas, 'c1');
  assert.equal(falso.datos.products.length, 1, 'la página sí lo creó');
  assert.equal(r1.creados, 0);
  assert.deepEqual(mapeo(sqlite), []);
  const r2 = await darDeAltaPendientes(cliente, sqlite, filas, 'c2');
  assert.equal(r2.adoptados, 1);
  assert.equal(falso.datos.products.filter(p => p.reference === 'GA321').length, 1);
  assert.equal(mapeo(sqlite)[0].origen, 'adoptado');
  assert.deepEqual(avisos(sqlite).map(a => a.codigo), ['PRODUCTO_ADOPTADO']);
});

test('dos productos con la misma referencia en la pagina: no toca nada y avisa', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  for (let i = 0; i < 2; i++) falso.crear('products', { reference: 'GA321', active: '0' });
  const r = await darDeAltaPendientes(cliente, sqlite, [producto(sqlite, 'GA321')], 'c1');
  assert.equal(r.omitidos, 1);
  assert.deepEqual(avisos(sqlite), [{ codigo: 'REFERENCIA_REPETIDA', clave: 'GA321' }]);
  assert.equal(falso.datos.products.length, 2);
});

test('no se da de alta lo no autorizado, sin precio, sin departamento o con clave rara', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const filas = [
    producto(sqlite, 'A1', { autorizacion: { efectiva: false } }),
    producto(sqlite, 'A2', { autorizacion: null }),
    producto(sqlite, 'A3', { precio_centavos: null }),
    producto(sqlite, 'A4', { departamento: null }),
    producto(sqlite, 'A|5'), producto(sqlite, 'A 6'), producto(sqlite, 'A[7]'), producto(sqlite, 'A%8'), producto(sqlite, 'A,9'),
  ];
  const r = await darDeAltaPendientes(cliente, sqlite, filas, 'c1');
  assert.equal(r.creados, 0);
  assert.equal(falso.datos.products.length, 0);
  assert.deepEqual(avisos(sqlite).map(a => a.codigo).sort(),
    ['CLAVE_NO_PUBLICABLE', 'CLAVE_NO_PUBLICABLE', 'CLAVE_NO_PUBLICABLE', 'CLAVE_NO_PUBLICABLE', 'CLAVE_NO_PUBLICABLE', 'SIN_SECCION']);
  assert.equal(clavePublicable('$103L6'), true);
  assert.equal(clavePublicable('GA-321/B'), true);
});

test('tope de 50 altas por ciclo', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const filas = Array.from({ length: 60 }, (_, i) => producto(sqlite, `P${i + 1}`));
  const r = await darDeAltaPendientes(cliente, sqlite, filas, 'c1');
  assert.equal(r.creados, 50);
  assert.equal(falso.datos.products.length, 50);
});

test('un producto ya dado de alta no se vuelve a tocar aunque su nombre cambie', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const filas = [producto(sqlite, 'GA321')];
  await darDeAltaPendientes(cliente, sqlite, filas, 'c1');
  falso.datos.products[0].name = [{ id: '1', value: 'Guitarra GA321 de la administradora' }];
  const antes = falso.peticiones.length;
  const r = await darDeAltaPendientes(cliente, sqlite, filas, 'c2');
  assert.deepEqual(r, { creados: 0, adoptados: 0, omitidos: 0 });
  assert.equal(falso.peticiones.length, antes, 'ni siquiera consulta');
  assert.equal(falso.datos.products[0].name[0].value, 'Guitarra GA321 de la administradora');
});

test('sin grupo de impuestos configurado no da de alta nada y avisa', async t => {
  const { sqlite, falso, cliente } = await preparar(t, { impuestos: null });
  const r = await darDeAltaPendientes(cliente, sqlite, [producto(sqlite, 'GA321')], 'c1');
  assert.equal(r.creados, 0);
  assert.equal(falso.datos.products.length, 0);
  assert.deepEqual(avisos(sqlite).map(a => a.codigo), ['FALTA_GRUPO_IMPUESTOS']);
  // Navegador 3-dic: ya capturado el grupo, el aviso seguía diciendo «no se da de alta nada» con productos ya creados.
  sqlite.prepare("INSERT INTO venta_web_config VALUES ('ps_id_tax_rules_group', '9')").run();
  const r2 = await darDeAltaPendientes(cliente, sqlite, [producto(sqlite, 'GA321')], 'c2');
  assert.equal(r2.creados, 1);
  assert.deepEqual(sqlite.prepare('SELECT codigo, atendido FROM venta_web_ps_avisos').all()
    .map(a => [a.codigo, a.atendido]), [['FALTA_GRUPO_IMPUESTOS', 1]]);
});

test('el aviso de grupo de impuestos se limpia aunque ya no quede nada por dar de alta', async t => {
  const { sqlite, cliente } = await preparar(t, { impuestos: null });
  await darDeAltaPendientes(cliente, sqlite, [producto(sqlite, 'GA321')], 'c1');
  sqlite.prepare("INSERT INTO venta_web_config VALUES ('ps_id_tax_rules_group', '9')").run();
  await darDeAltaPendientes(cliente, sqlite, [], 'c2');
  assert.equal(sqlite.prepare("SELECT atendido FROM venta_web_ps_avisos WHERE codigo = 'FALTA_GRUPO_IMPUESTOS'").get().atendido, 1);
});

test('un error de PrestaShop en un producto no frena a los demas', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  fallarAlCrear(cliente, falso, { status: 500 });
  const r = await darDeAltaPendientes(cliente, sqlite, [producto(sqlite, 'A1'), producto(sqlite, 'A2')], 'c1');
  assert.equal(r.creados, 1);
  assert.equal(r.omitidos, 1);
  assert.ok(sqlite.prepare("SELECT 1 FROM venta_web_ps_escrituras WHERE resultado = 'error'").get());
});

// Auditoría de seguridad 3-dic: PrestaShop rechaza nombres con <>;=#{} y claves con <>;={}.
test('el nombre del producto va sin los signos que PrestaShop rechaza', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  await darDeAltaPendientes(cliente, sqlite, [producto(sqlite, 'BQ5A', { descripcion: 'BAQUETA #5A <MADERA>; X=Y {Z}' })], 'c1');
  assert.equal(falso.datos.products[0].name[0].value, 'BAQUETA 5A MADERA X Y Z');
  for (const clave of ['A<1', 'A>1', 'A;1', 'A=1', 'A{1', 'A}1']) assert.equal(clavePublicable(clave), false, clave);
});

test('un alta que la pagina rechaza avisa y no se reintenta cada vuelta, salvo que cambie la descripcion', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  fallarAlCrear(cliente, falso, { status: 400 });
  const r1 = await darDeAltaPendientes(cliente, sqlite, [producto(sqlite, 'A1')], 'c1');
  assert.equal(r1.creados, 0);
  assert.deepEqual(avisos(sqlite), [{ codigo: 'ALTA_RECHAZADA', clave: 'A1' }]);
  const antes = falso.peticiones.length;
  const r2 = await darDeAltaPendientes(cliente, sqlite, [producto(sqlite, 'A1')], 'c2');
  assert.equal(falso.peticiones.length, antes, 'no vuelve a intentar en la siguiente vuelta');
  assert.equal(r2.omitidos, 1);
  assert.equal(sqlite.prepare("SELECT count(*) n FROM venta_web_ps_escrituras WHERE resultado = 'error'").get().n, 1);
  const r3 = await darDeAltaPendientes(cliente, sqlite, [producto(sqlite, 'A1', { descripcion: 'GUITARRA GA321 corregida' })], 'c3');
  assert.equal(r3.creados, 1);
  assert.equal(sqlite.prepare("SELECT atendido FROM venta_web_ps_avisos WHERE codigo = 'ALTA_RECHAZADA'").get().atendido, 1);
});

test('un alta rechazada se reintenta pasadas 24 horas', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  fallarAlCrear(cliente, falso, { status: 400 });
  const hoy = new Date('2026-12-03T12:00:00.000Z');
  await darDeAltaPendientes(cliente, sqlite, [producto(sqlite, 'A1')], 'c1', hoy);
  const r = await darDeAltaPendientes(cliente, sqlite, [producto(sqlite, 'A1')], 'c2', new Date(hoy.getTime() + 24 * 3600000 + 1));
  assert.equal(r.creados, 1);
});

test('el mantenimiento a media alta no deja una escritura de error en la bitacora', async t => {
  const { sqlite, cliente } = await preparar(t);
  const post = cliente.post.bind(cliente);
  cliente.post = async (recurso, ...resto) => {
    if (recurso === 'products') throw Object.assign(new Error('MANTENIMIENTO'), { codigo: 'MANTENIMIENTO' });
    return post(recurso, ...resto);
  };
  await assert.rejects(darDeAltaPendientes(cliente, sqlite, [producto(sqlite, 'A1')], 'c1'), e => e.codigo === 'MANTENIMIENTO');
  assert.equal(sqlite.prepare("SELECT count(*) n FROM venta_web_ps_escrituras WHERE resultado = 'error'").get().n, 0);
});
