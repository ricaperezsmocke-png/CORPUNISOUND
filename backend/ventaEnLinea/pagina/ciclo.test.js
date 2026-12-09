const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('../../sicarRepositorio');
const { crearCliente } = require('../prestashop/cliente');
const { crearPrestaShopFalso } = require('../prestashop/falso');
const { correrCiclo, iniciarCiclo } = require('./ciclo');

// Ciclo de la Parte 2a (E2, Tarea 8): da de alta, lee fotos y APAGA todo lo que esté prendido (en 2a nada se vende;
// G2 de la revisión: interruptor apagado = página apagada, no «no hacer nada»). Solo contra el doble.
async function preparar(t) {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  crearRepositorioSicar(sqlite);
  sqlite.prepare("INSERT INTO venta_web_config VALUES ('ps_id_tax_rules_group', '9')").run();
  const falso = await crearPrestaShopFalso().iniciar();
  t.after(() => falso.cerrar());
  return { sqlite, falso, cliente: crearCliente({ url: falso.url, llave: falso.llave }) };
}
function catalogo(sqlite, claves) {
  for (const clave of claves) sqlite.prepare("INSERT OR IGNORE INTO venta_web_productos VALUES (?, 1, 1, 0, NULL, 'hoy')").run(clave);
  const productos = claves.map(clave => ({ clave, descripcion: `PRODUCTO ${clave}`, departamento: 'JR', categoria: null,
    precio_centavos: 10000, estados: ['autorizado'], autorizacion: { efectiva: true } }));
  return () => ({ productos });
}
const avisos = sqlite => sqlite.prepare('SELECT codigo, clave FROM venta_web_ps_avisos ORDER BY id').all();
const ultimo = sqlite => JSON.parse(sqlite.prepare("SELECT valor_json FROM venta_web_config WHERE clave = 'ultimo_ciclo'").get().valor_json);

test('sin llave no toca la red y deja constancia del ciclo', async t => {
  const { sqlite } = await preparar(t);
  const r = await correrCiclo({ sqlite, cliente: null, leerCatalogo: catalogo(sqlite, ['A1']) });
  assert.equal(r.conexion, 'sin_llave');
  assert.equal(ultimo(sqlite).conexion, 'sin_llave');
  assert.equal(sqlite.prepare('SELECT count(*) n FROM venta_web_ps_productos').get().n, 0);
});

test('da de alta y registra si tiene foto; la pagina queda apagada', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const leerCatalogo = catalogo(sqlite, ['A1', 'A2']);
  const r = await correrCiclo({ sqlite, cliente, leerCatalogo });
  assert.equal(r.conexion, 'ok');
  assert.equal(r.altas.creados, 2);
  falso.datos.products[0].associations.images = [{ id: '7' }];
  await correrCiclo({ sqlite, cliente, leerCatalogo });
  const estados = Object.fromEntries(sqlite.prepare('SELECT clave, ultimo_estado_json FROM venta_web_ps_productos').all()
    .map(f => [f.clave, JSON.parse(f.ultimo_estado_json)]));
  assert.equal(estados.A1.tiene_foto, true);
  assert.equal(estados.A2.tiene_foto, false);
  assert.ok(falso.datos.products.every(p => p.active === '0'));
});

test('un producto nuestro prendido a mano se apaga: primero existencia 0, luego apagado; el nombre se conserva', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const leerCatalogo = catalogo(sqlite, ['A1']);
  await correrCiclo({ sqlite, cliente, leerCatalogo });
  const p = falso.datos.products[0];
  Object.assign(p, { active: '1', name: [{ id: '1', value: 'Nombre de la administradora' }] });
  falso.datos.stock_availables[0].quantity = '5';
  const inicio = falso.peticiones.length;
  await correrCiclo({ sqlite, cliente, leerCatalogo });
  assert.equal(p.active, '0');
  assert.equal(falso.datos.stock_availables[0].quantity, '0');
  assert.equal(p.name[0].value, 'Nombre de la administradora');
  assert.equal(p.reference, 'A1');
  const puts = falso.peticiones.slice(inicio).filter(x => x.metodo === 'PUT').map(x => x.url.split('/')[2]);
  assert.deepEqual(puts, ['stock_availables', 'products']);
  assert.deepEqual(avisos(sqlite).map(a => [a.codigo, a.clave]), [['PRENDIDO_A_MANO', 'A1']]);
  const escrituras = sqlite.prepare("SELECT accion FROM venta_web_ps_escrituras WHERE clave = 'A1' AND accion LIKE 'apagar%'").all();
  assert.deepEqual(escrituras.map(e => e.accion), ['apagar_existencia', 'apagar']);
});

test('un producto ajeno prendido (no lo creo CORPUNISOUND) se apaga y avisa', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const ajeno = falso.crear('products', { reference: 'demo_1', active: '1', name: [{ id: '1', value: 'Hummingbird' }] });
  await correrCiclo({ sqlite, cliente, leerCatalogo: catalogo(sqlite, []) });
  assert.equal(ajeno.active, '0');
  assert.deepEqual(avisos(sqlite), [{ codigo: 'PRODUCTO_AJENO_PRENDIDO', clave: `ps:${ajeno.id}` }]);
});

test('dos ajenos prendidos dejan un aviso cada uno, no uno que se pisa', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const a = falso.crear('products', { reference: 'demo_1', active: '1' });
  const b = falso.crear('products', { reference: 'demo_2', active: '1' });
  await correrCiclo({ sqlite, cliente, leerCatalogo: catalogo(sqlite, []) });
  assert.deepEqual(avisos(sqlite).map(x => x.clave).sort(), [`ps:${a.id}`, `ps:${b.id}`].sort());
});

test('el mantenimiento a media escritura no deja escrituras de error en la bitacora', async t => {
  const { sqlite, cliente } = await preparar(t);
  const { cambiarProducto, ponerExistencia } = require('./escribir');
  cliente.cambiar = async () => { throw Object.assign(new Error('MANTENIMIENTO'), { codigo: 'MANTENIMIENTO' }); };
  await assert.rejects(cambiarProducto(cliente, sqlite, { clave: 'A1', idProduct: 1 }, { active: '0' }, 'c1', new Date(), 'apagar'));
  await assert.rejects(ponerExistencia(cliente, sqlite, { clave: 'A1', idStock: 1 }, 0, 'c1', new Date()));
  assert.equal(sqlite.prepare('SELECT count(*) n FROM venta_web_ps_escrituras').get().n, 0);
});

test('si PrestaShop no responde, el ciclo no revienta y queda el error en el ultimo ciclo', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  falso.fallarSiguiente({ status: 500 });
  const r = await correrCiclo({ sqlite, cliente, leerCatalogo: catalogo(sqlite, []) });
  assert.equal(r.error, 'PS_HTTP_5XX');
  assert.equal(ultimo(sqlite).error, 'PS_HTTP_5XX');
});

test('iniciarCiclo no corre en mantenimiento ni encima de otro ciclo', async t => {
  const { sqlite } = await preparar(t);
  let mantenimiento = true, llamadas = 0, soltar;
  const ciclo = iniciarCiclo({ sqlite, obtenerCliente: () => null, mantenimiento: { estaActivo: () => mantenimiento },
    intervaloMs: 3600000, primeraMs: 3600000, correr: () => { llamadas++; return new Promise(r => { soltar = r; }); } });
  t.after(() => ciclo.detener());
  assert.equal(await ciclo.correrAhora(), 'MANTENIMIENTO');
  mantenimiento = false;
  const primera = ciclo.correrAhora();
  assert.equal(await ciclo.correrAhora(), 'EN_CURSO');
  soltar({});
  await primera;
  assert.equal(llamadas, 1);
});

// Revisión de Codex 3-dic, hallazgo 1: un error en un producto no puede dejar prendidos a los demás.
test('si falla la existencia de un producto, igual se apaga ese y se siguen apagando los demas y los ajenos', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const leerCatalogo = catalogo(sqlite, ['A1', 'A2']);
  await correrCiclo({ sqlite, cliente, leerCatalogo });
  for (const p of falso.datos.products) p.active = '1';
  const a1 = falso.datos.products.find(p => p.reference === 'A1');
  falso.datos.stock_availables = falso.datos.stock_availables.filter(s => Number(s.id_product) !== Number(a1.id));
  const ajeno = falso.crear('products', { reference: 'demo_1', active: '1' });
  const r = await correrCiclo({ sqlite, cliente, leerCatalogo });
  assert.ok(falso.datos.products.every(p => p.active === '0'), JSON.stringify(falso.datos.products.map(p => [p.reference, p.active])));
  assert.equal(ajeno.active, '0');
  assert.ok(avisos(sqlite).some(a => a.codigo === 'ERROR_AL_APAGAR' && a.clave === 'A1'));
  assert.equal(r.apagados, 3);
});

test('si leer el catalogo o dar de alta falla, igual se apaga lo prendido', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const ajeno = falso.crear('products', { reference: 'demo_1', active: '1' });
  const r = await correrCiclo({ sqlite, cliente, leerCatalogo: () => { throw Object.assign(new Error('x'), { codigo: 'CATALOGO' }); } });
  assert.equal(ajeno.active, '0');
  assert.equal(r.error, 'CATALOGO');
});

// Revisión de Codex 3-dic, hallazgo 4 (G1 en cada ciclo): si alguien permite vender sin existencia o pone piezas a mano,
// la siguiente vuelta lo regresa a 0 / no permitir y avisa, aunque el producto esté apagado.
test('cada ciclo regresa a cero piezas y sin venta fuera de existencia, y avisa', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const leerCatalogo = catalogo(sqlite, ['A1', 'A2', 'A3']);
  await correrCiclo({ sqlite, cliente, leerCatalogo });
  const stockDe = ref => {
    const p = falso.datos.products.find(x => x.reference === ref);
    return falso.datos.stock_availables.find(s => Number(s.id_product) === Number(p.id));
  };
  stockDe('A1').out_of_stock = '1';
  stockDe('A2').quantity = '5';
  const inicio = falso.peticiones.length;
  await correrCiclo({ sqlite, cliente, leerCatalogo });
  for (const ref of ['A1', 'A2', 'A3']) {
    const s = stockDe(ref);
    assert.deepEqual([s.quantity, s.out_of_stock, s.depends_on_stock], ['0', '0', '0'], ref);
  }
  assert.deepEqual(avisos(sqlite).filter(a => a.codigo === 'VENTA_SIN_EXISTENCIA_PERMITIDA').map(a => a.clave), ['A1', 'A2']);
  const puts = falso.peticiones.slice(inicio).filter(x => x.metodo === 'PUT').map(x => x.url.split('?')[0]);
  assert.equal(puts.length, 2, 'A3 ya estaba bien: no se escribe');
});

// Revisión de Codex 3-dic, hallazgo 6: si el mantenimiento (restauración) empieza a media vuelta, la vuelta se corta en su
// siguiente petición y no escribe nada más, ni en la página ni en la base.
test('mantenimiento a media vuelta corta el ciclo sin mas escrituras', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const leerCatalogo = catalogo(sqlite, ['A1', 'A2']);
  let activo = false;
  const ciclo = iniciarCiclo({ sqlite, obtenerCliente: () => cliente, mantenimiento: { estaActivo: () => activo },
    intervaloMs: 3600000, primeraMs: 3600000, leerCatalogo });
  t.after(() => ciclo.detener());
  const original = cliente.lista.bind(cliente);
  cliente.lista = async (...args) => { const r = await original(...args); activo = true; return r; };
  const r = await ciclo.correrAhora();
  assert.equal(r.error, 'MANTENIMIENTO');
  assert.equal(falso.peticiones.filter(p => p.metodo !== 'GET').length, 0, 'ninguna escritura a la pagina');
  assert.equal(sqlite.prepare('SELECT count(*) n FROM venta_web_ps_escrituras').get().n, 0);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM venta_web_ps_productos').get().n, 0);
  assert.equal(sqlite.prepare("SELECT count(*) n FROM venta_web_config WHERE clave = 'ultimo_ciclo'").get().n, 0);
});

test('mantenimiento a media vuelta tampoco deja avisos de error por producto', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const leerCatalogo = catalogo(sqlite, ['A1', 'A2']);
  await correrCiclo({ sqlite, cliente, leerCatalogo });
  for (const p of falso.datos.products) p.active = '1';
  sqlite.exec('DELETE FROM venta_web_ps_avisos');
  let activo = false;
  const ciclo = iniciarCiclo({ sqlite, obtenerCliente: () => cliente, mantenimiento: { estaActivo: () => activo },
    intervaloMs: 3600000, primeraMs: 3600000, leerCatalogo });
  t.after(() => ciclo.detener());
  const original = cliente.cambiar.bind(cliente);
  cliente.cambiar = async (...args) => { activo = true; return original(...args); };
  const r = await ciclo.correrAhora();
  assert.equal(r.error, 'MANTENIMIENTO');
  assert.deepEqual(avisos(sqlite).filter(a => a.codigo === 'ERROR_AL_APAGAR'), []);
});

// Re-revisión de Codex 3-dic (tarde).
const conMant = (t, sqlite, cliente, leerCatalogo, estado) => {
  const ciclo = iniciarCiclo({ sqlite, obtenerCliente: () => cliente, mantenimiento: { estaActivo: () => estado.activo },
    intervaloMs: 3600000, primeraMs: 3600000, leerCatalogo });
  t.after(() => ciclo.detener());
  return ciclo;
};
const errorRed = () => Object.assign(new Error('PS_RED'), { codigo: 'PS_RED' });

test('una peticion que falla mientras empieza el mantenimiento tambien corta la vuelta', async t => {
  const { sqlite, cliente } = await preparar(t);
  const leerCatalogo = catalogo(sqlite, ['A1']);
  const estado = { activo: false };
  const lista = cliente.lista.bind(cliente);
  // La última petición de la vuelta (búsqueda del alta) falla justo cuando empieza la restauración.
  cliente.lista = async (recurso, query = {}) => {
    if (query['filter[reference]']) { estado.activo = true; throw errorRed(); }
    return lista(recurso, query);
  };
  const r = await conMant(t, sqlite, cliente, leerCatalogo, estado).correrAhora();
  assert.equal(r.error, 'MANTENIMIENTO');
  assert.equal(sqlite.prepare("SELECT count(*) n FROM venta_web_config WHERE clave = 'ultimo_ciclo'").get().n, 0);
  assert.deepEqual(avisos(sqlite), []);
});

test('si el mantenimiento empieza entre la lectura y la escritura, no sale el PUT', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const leerCatalogo = catalogo(sqlite, ['A1']);
  await correrCiclo({ sqlite, cliente, leerCatalogo });
  falso.datos.products[0].active = '1';
  const estado = { activo: false };
  const original = cliente.getXml.bind(cliente);
  cliente.getXml = async (...args) => { const r = await original(...args); estado.activo = true; return r; };
  const inicio = falso.peticiones.length;
  const r = await conMant(t, sqlite, cliente, leerCatalogo, estado).correrAhora();
  assert.equal(r.error, 'MANTENIMIENTO');
  assert.deepEqual(falso.peticiones.slice(inicio).filter(p => p.metodo !== 'GET'), []);
});

test('si falla la lectura de los nuestros, el barrido de prendidos igual los apaga', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const leerCatalogo = catalogo(sqlite, ['A1']);
  await correrCiclo({ sqlite, cliente, leerCatalogo });
  const p = falso.datos.products[0];
  p.active = '1';
  sqlite.exec('DELETE FROM venta_web_ps_avisos');
  const lista = cliente.lista.bind(cliente);
  let fallo = false;
  cliente.lista = async (recurso, query = {}) => {
    if (!fallo && recurso === 'products' && query['filter[id]']) { fallo = true; throw errorRed(); }
    return lista(recurso, query);
  };
  await correrCiclo({ sqlite, cliente, leerCatalogo });
  assert.equal(p.active, '0');
  assert.ok(avisos(sqlite).some(a => a.codigo === 'PRENDIDO_A_MANO' && a.clave === 'A1'));
});

test('un ajeno que se apago pero su existencia no se pudo corregir se reintenta en la siguiente vuelta', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const ajeno = falso.crear('products', { reference: 'demo_1', active: '1' });
  const stock = falso.datos.stock_availables.find(s => Number(s.id_product) === Number(ajeno.id));
  Object.assign(stock, { quantity: '5', out_of_stock: '1' });
  const cambiar = cliente.cambiar.bind(cliente);
  let fallo = false;
  cliente.cambiar = async (recurso, ...resto) => {
    if (!fallo && recurso === 'stock_availables') { fallo = true; throw errorRed(); }
    return cambiar(recurso, ...resto);
  };
  await correrCiclo({ sqlite, cliente, leerCatalogo: catalogo(sqlite, []) });
  assert.equal(ajeno.active, '0');
  await correrCiclo({ sqlite, cliente, leerCatalogo: catalogo(sqlite, []) });
  assert.deepEqual([stock.quantity, stock.out_of_stock], ['0', '0']);
  assert.equal(sqlite.prepare("SELECT atendido FROM venta_web_ps_avisos WHERE codigo = 'ERROR_AL_APAGAR'").get().atendido, 1);
});

test('un ajeno pendiente que ya se borro de la pagina cierra su aviso y no se reintenta mas', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const { registrarAviso } = require('./registro');
  registrarAviso(sqlite, 'ERROR_AL_APAGAR', 'ps:77', { id_product: 77, codigo: 'PS_RED' });
  await correrCiclo({ sqlite, cliente, leerCatalogo: catalogo(sqlite, []) });
  assert.equal(sqlite.prepare("SELECT atendido FROM venta_web_ps_avisos WHERE clave = 'ps:77'").get().atendido, 1);
  const inicio = falso.peticiones.length;
  await correrCiclo({ sqlite, cliente, leerCatalogo: catalogo(sqlite, []) });
  assert.ok(!falso.peticiones.slice(inicio).some(p => /77/.test(p.url)), 'ya no se consulta');
});

test('una clave de aviso no canonica (ps:01) no se toma como producto', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const p = falso.crear('products', { reference: 'demo_1', active: '0' });
  const { registrarAviso } = require('./registro');
  registrarAviso(sqlite, 'ERROR_AL_APAGAR', `ps:0${p.id}`, null);
  const inicio = falso.peticiones.length;
  await correrCiclo({ sqlite, cliente, leerCatalogo: catalogo(sqlite, []) });
  assert.deepEqual(falso.peticiones.slice(inicio).filter(x => x.metodo === 'PUT'), []);
});

test('muchos ajenos pendientes se consultan en lotes acotados', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const { registrarAviso } = require('./registro');
  for (let i = 1; i <= 120; i++) registrarAviso(sqlite, 'ERROR_AL_APAGAR', `ps:${1000 + i}`, null);
  const pendientes = () => sqlite.prepare("SELECT count(*) n FROM venta_web_ps_avisos WHERE atendido = 0").get().n;
  for (let vuelta = 0; vuelta < 3; vuelta++) await correrCiclo({ sqlite, cliente, leerCatalogo: catalogo(sqlite, []) });
  const consultas = falso.peticiones.filter(p => p.url.includes('filter%5Bid%5D') || p.url.includes('filter[id]'));
  for (const p of consultas) assert.ok(decodeURIComponent(p.url).split('|').length <= 50, 'lote de 50 como maximo');
  assert.equal(pendientes(), 0, 'en tres vueltas se cierran los 120 borrados');
});

test('si la lista de pendientes viene incompleta, el que falta no se da por borrado', async t => {
  const { sqlite, falso, cliente } = await preparar(t);
  const { registrarAviso } = require('./registro');
  const a = falso.crear('products', { reference: 'demo_a', active: '0' });
  const b = falso.crear('products', { reference: 'demo_b', active: '0' });
  const stockB = falso.datos.stock_availables.find(s => Number(s.id_product) === Number(b.id));
  Object.assign(stockB, { quantity: '5', out_of_stock: '1' });
  registrarAviso(sqlite, 'ERROR_AL_APAGAR', `ps:${a.id}`, null);
  registrarAviso(sqlite, 'ERROR_AL_APAGAR', `ps:${b.id}`, null);
  const lista = cliente.lista.bind(cliente);
  cliente.lista = async (recurso, query = {}) => {
    const r = await lista(recurso, query);
    return query['filter[id]'] ? r.filter(p => Number(p.id) !== Number(b.id)) : r;
  };
  await correrCiclo({ sqlite, cliente, leerCatalogo: catalogo(sqlite, []) });
  assert.deepEqual([stockB.quantity, stockB.out_of_stock], ['0', '0'], 'el que faltaba igual se corrigio');
});

test('avisos que no se reintentan (clave rara o producto nuestro) no tapan la cola de pendientes', async t => {
  const { sqlite, cliente } = await preparar(t);
  const { registrarAviso } = require('./registro');
  const viejo = new Date('2026-01-01T00:00:00.000Z');
  for (let i = 1; i <= 60; i++) registrarAviso(sqlite, 'ERROR_AL_APAGAR', `ps:0${i}`, null, viejo);
  registrarAviso(sqlite, 'ERROR_AL_APAGAR', 'ps:9999', null);
  await correrCiclo({ sqlite, cliente, leerCatalogo: catalogo(sqlite, []) });
  assert.equal(sqlite.prepare("SELECT atendido FROM venta_web_ps_avisos WHERE clave = 'ps:9999'").get().atendido, 1);
});
