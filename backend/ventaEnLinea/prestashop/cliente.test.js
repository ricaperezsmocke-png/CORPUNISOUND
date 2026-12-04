const test = require('node:test');
const assert = require('node:assert/strict');
const { crearCliente, clienteDesdeEntorno } = require('./cliente');
const { crearPrestaShopFalso } = require('./falso');
const { desdeXml, aXml } = require('./xml');

// Cliente del webservice (E2, Tarea 4). Siempre contra el doble: nunca contra la tienda real.
async function preparar(t, opciones = {}) {
  const falso = await crearPrestaShopFalso().iniciar();
  t.after(() => falso.cerrar());
  return { falso, cliente: crearCliente({ url: falso.url, llave: falso.llave, ...opciones }) };
}
const producto = (extra = {}) => ({ reference: 'GA321', name: [{ id: '1', value: 'Guitarra & "acústica" <roja>' }],
  price: '861.206897', active: '0', associations: { categories: [{ id: '2' }] }, ...extra });

test('get manda Authorization Basic y nunca ws_key en la URL', async t => {
  const { falso, cliente } = await preparar(t);
  await cliente.lista('products', { display: 'full' });
  const p = falso.peticiones.at(-1);
  assert.equal(p.autorizacion, `Basic ${Buffer.from(`${falso.llave}:`).toString('base64')}`);
  assert.ok(!p.url.includes('ws_key') && !p.url.includes(falso.llave));
  assert.ok(p.url.includes('output_format=JSON'));
});

test('post de producto devuelve el id creado y crea su stock_available', async t => {
  const { falso, cliente } = await preparar(t);
  const creado = await cliente.post('products', 'product', producto());
  assert.ok(Number(creado.id) > 0);
  assert.equal(falso.datos.products[0].reference, 'GA321');
  assert.deepEqual(falso.datos.products[0].name, [{ id: '1', value: 'Guitarra & "acústica" <roja>' }], 'acentos y signos intactos');
  assert.equal(falso.datos.stock_availables[0].id_product, Number(creado.id));
});

test('lista vacia da arreglo vacio y los filtros se aplican exactos', async t => {
  const { cliente } = await preparar(t);
  assert.deepEqual(await cliente.lista('products', { 'filter[reference]': '[GA321]' }), []);
  await cliente.post('products', 'product', producto());
  await cliente.post('products', 'product', producto({ reference: 'GA3210' }));
  const filas = await cliente.lista('products', { 'filter[reference]': '[GA321]', display: '[id,reference]' });
  assert.deepEqual(filas.map(f => f.reference), ['GA321']);
});

test('cambiar devuelve el mismo documento con el cambio y conserva el nombre', async t => {
  const { falso, cliente } = await preparar(t);
  const { id } = await cliente.post('products', 'product', producto());
  falso.datos.products[0].name = [{ id: '1', value: 'Nombre de la administradora' }];
  const { recurso } = await cliente.getXml(`products/${id}`);
  assert.equal(recurso, 'product');
  const antes = await cliente.cambiar('products', id, { price: '900.000000' });
  assert.equal(antes.price, '861.206897');
  await assert.rejects(cliente.cambiar('products', id, { inventado: '1' }), e => e.codigo === 'PS_CAMBIO');
  assert.equal(falso.datos.products[0].price, '900.000000');
  assert.deepEqual(falso.datos.products[0].name, [{ id: '1', value: 'Nombre de la administradora' }]);
  assert.deepEqual(falso.datos.products[0].associations.categories, [{ id: '2' }]);
});

test('errores: timeout, 401, 5xx, 4xx y respuesta rota dan solo su codigo', async t => {
  const { falso, cliente } = await preparar(t, { timeoutMs: 200 });
  const casos = [[{ colgar: true }, 'PS_TIEMPO'], [{ status: 500 }, 'PS_HTTP_5XX'], [{ status: 404 }, 'PS_HTTP_4XX']];
  for (const [falla, codigo] of casos) {
    falso.fallarSiguiente(falla);
    await assert.rejects(cliente.lista('products'), e => e.codigo === codigo, codigo);
  }
  const ajeno = crearCliente({ url: falso.url, llave: 'otra-llave' });
  await assert.rejects(ajeno.lista('products'), e => e.codigo === 'PS_HTTP_401');
  const roto = crearCliente({ url: 'https://x', llave: 'k', fetchImpl: async () => ({ status: 200, text: async () => 'no json' }) });
  await assert.rejects(roto.get('products'), e => e.codigo === 'PS_RESPUESTA');
});

test('el error nunca contiene la llave, la URL ni el cuerpo', async t => {
  const { falso, cliente } = await preparar(t, { timeoutMs: 200 });
  for (const falla of [{ colgar: true }, { status: 500 }]) {
    falso.fallarSiguiente(falla);
    const error = await cliente.post('products', 'product', producto()).catch(e => e);
    const texto = `${String(error)} ${error.stack} ${JSON.stringify(error)}`;
    for (const secreto of [falso.llave, falso.url, '127.0.0.1', 'GA321', Buffer.from(`${falso.llave}:`).toString('base64')]) {
      assert.ok(!texto.includes(secreto), `filtra ${secreto}`);
    }
  }
  const red = crearCliente({ url: 'https://x', llave: 'k', fetchImpl: async () => { throw new Error('connect http://x/api?ws_key=k'); } });
  const e = await red.get('products').catch(x => x);
  assert.equal(e.codigo, 'PS_RED');
  assert.ok(!`${e.message} ${e.stack}`.includes('ws_key'));
});

test('un timeout despues de aplicar deja el producto creado (para la Tarea 7)', async t => {
  const { falso, cliente } = await preparar(t, { timeoutMs: 200 });
  falso.fallarSiguiente({ colgar: true, despues: true });
  await assert.rejects(cliente.post('products', 'product', producto()), e => e.codigo === 'PS_TIEMPO');
  assert.equal(falso.datos.products.length, 1);
});

test('recursos raros y config incompleta se rechazan; sin variables no hay cliente', async t => {
  const { cliente } = await preparar(t);
  for (const recurso of ['../admin', 'products?x=1', 'products/0', 'PRODUCTS']) {
    await assert.rejects(cliente.get(recurso), e => e.codigo === 'PS_RECURSO', recurso);
  }
  assert.throws(() => crearCliente({ url: 'ftp://x', llave: 'k' }), e => e.codigo === 'PS_CONFIGURACION');
  assert.equal(clienteDesdeEntorno({}), null);
  assert.equal(clienteDesdeEntorno({ PRESTASHOP_URL: 'https://x' }), null);
  assert.ok(clienteDesdeEntorno({ PRESTASHOP_URL: 'https://x', PRESTASHOP_LLAVE: 'k' }));
});

test('xml: ida y vuelta conserva idiomas, asociaciones y texto con signos', () => {
  const datos = producto({ associations: { categories: [{ id: '2' }, { id: '5' }], images: [{ id: '9' }] } });
  const { recurso, datos: vuelta } = desdeXml(aXml('product', datos));
  assert.equal(recurso, 'product');
  assert.deepEqual(vuelta, datos);
});

// Revisión de Codex 3-dic, hallazgo 7: una respuesta 200 con otra forma no es «lista vacía» (dejaría duplicar altas).
test('lista: solo [] o {recurso: [...]} son validos; un 200 con errores u otra forma es PS_RESPUESTA', async () => {
  const con = cuerpo => crearCliente({ url: 'http://127.0.0.1:1', llave: 'x'.repeat(32),
    fetchImpl: async () => ({ status: 200, text: async () => cuerpo }) });
  assert.deepEqual(await con('[]').lista('products'), []);
  assert.deepEqual(await con('{"products":[{"id":1}]}').lista('products'), [{ id: 1 }]);
  for (const raro of ['{"errors":[{"code":1,"message":"x"}]}', '{}', '{"categories":[]}']) {
    await assert.rejects(con(raro).lista('products'), e => e.codigo === 'PS_RESPUESTA', raro);
  }
});

// Auditoría 3-dic: la llave viaja en cada petición; sin https iría en claro. http solo para la página falsa local.
test('exige https salvo en la maquina local y no sigue redirecciones', async () => {
  for (const url of ['http://unisoundimusa.com', 'http://10.0.0.5']) {
    assert.throws(() => crearCliente({ url, llave: 'k' }), e => e.codigo === 'PS_CONFIGURACION', url);
  }
  for (const url of ['https://unisoundimusa.com', 'http://127.0.0.1:4500', 'http://localhost:4500']) crearCliente({ url, llave: 'k' });
  let opciones;
  const c = crearCliente({ url: 'https://x', llave: 'k', fetchImpl: async (_, o) => { opciones = o; return { status: 200, text: async () => '{}' }; } });
  await c.get('products');
  assert.equal(opciones.redirect, 'error');
});

test('un PUT que responde 200 con errores en el cuerpo no cuenta como hecho', async () => {
  const doc = '<prestashop><product><id><![CDATA[1]]></id><active><![CDATA[1]]></active></product></prestashop>';
  const c = crearCliente({ url: 'https://x', llave: 'k', fetchImpl: async (_, o) => ({ status: 200,
    text: async () => (o.method === 'PUT' ? '<prestashop><errors><error><message>no</message></error></errors></prestashop>' : doc) }) });
  await assert.rejects(c.cambiar('products', 1, { active: '0' }), e => e.codigo === 'PS_RESPUESTA');
});

test('un PUT con respuesta truncada o con errores junto al producto no cuenta como hecho', async () => {
  const doc = '<prestashop><product><id><![CDATA[1]]></id><active><![CDATA[1]]></active></product></prestashop>';
  for (const malo of ['<prestashop><product><id>1</id>',
    '<prestashop><product><id>1</id></product><errors><error><message>no</message></error></errors></prestashop>']) {
    const c = crearCliente({ url: 'https://x', llave: 'k', fetchImpl: async (_, o) => ({ status: 200,
      text: async () => (o.method === 'PUT' ? malo : doc) }) });
    await assert.rejects(c.cambiar('products', 1, { active: '0' }), e => e.codigo === 'PS_RESPUESTA', malo);
  }
});

test('un PUT con dos raices (producto y errores afuera) no cuenta como hecho', async () => {
  const doc = '<prestashop><product><id><![CDATA[1]]></id><active><![CDATA[1]]></active></product></prestashop>';
  const malo = '<prestashop><product><id>1</id><active>0</active></product></prestashop><errors/>';
  const c = crearCliente({ url: 'https://x', llave: 'k', fetchImpl: async (_, o) => ({ status: 200,
    text: async () => (o.method === 'PUT' ? malo : doc) }) });
  await assert.rejects(c.cambiar('products', 1, { active: '0' }), e => e.codigo === 'PS_RESPUESTA');
});
