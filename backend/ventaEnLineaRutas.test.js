const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
process.env.DB_PATH = ':memory:';
process.env.SENTRY_ENABLED = 'false';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'venta-web-prueba-desechable';
const app = require('./server');
const { obtenerConexionSqlite } = require('./persistencia');
const { firmarToken } = require('./auth');
const mantenimiento = require('./mantenimiento');
const sqlite = obtenerConexionSqlite();
let servidor, base;
const T = {};

// Cuentas de prueba: Victor (id 801), otro Administrador con TODOS los permisos (802), administradora con precio (803),
// cajera con permisos vecinos del módulo pero sin precio (804), alguien sin ver_venta_en_linea (805).
const TODOS = ['ver_venta_en_linea', 'capturar_precio_web', 'autorizar_venta_en_linea'];
const CUENTAS = [
  [801, 'victor', TODOS], [802, 'gerente', TODOS], [803, 'administradora', ['ver_venta_en_linea', 'capturar_precio_web']],
  [804, 'cajera', ['ver_venta_en_linea', 'autorizar_venta_en_linea']], [805, 'vecino', ['capturar_precio_web', 'ver_sincronizacion_sicar']],
];

before(async () => {
  for (const [id, usuario, permisos] of CUENTAS) {
    app.DB.admin.roles.push({ id, nombre: `Prueba ${usuario}`, permisos, modulos: ['venta_en_linea'] });
    app.DB.admin.usuarios.push({ id, nombre: usuario === 'gerente' ? 'Victor' : usuario, usuario, rol_id: id, sucursal_id: 1, activo: true,
      creado_en: '2026-11-01T00:00:00.000Z' });
    T[usuario] = firmarToken({ id, nombre: 'Victor', rol_id: id, sucursal_id: 1 });
  }
  // La siembra del servidor no trae a "victor": se vincula aquí como lo haría la primera activación real.
  sqlite.prepare("DELETE FROM venta_web_config WHERE clave IN ('cuenta_autorizadora','cuenta_autorizadora_error')").run();
  sqlite.prepare("INSERT INTO venta_web_config VALUES ('cuenta_autorizadora', ?)").run(JSON.stringify({ id: 801, login: 'victor',
    creado_en: '2026-11-01T00:00:00.000Z', cuenta_historica: false }));
  // Victor apuntó a la administradora para capturar precio (opción A, 2026-11-30); al gerente no.
  sqlite.prepare("INSERT OR REPLACE INTO venta_web_config VALUES ('capturistas_precio', ?)").run(JSON.stringify({ version: 1,
    cuentas: [{ id: 803, login: 'administradora', nombre: 'administradora', creado_en: '2026-11-01T00:00:00.000Z' }] }));
  sqlite.exec(`INSERT OR IGNORE INTO sicar_tiendas(sucursal_id, ultima_recepcion) VALUES (1, '2026-11-29T12:00:00Z'), (6, '2026-11-29T12:00:00Z');
    INSERT INTO sicar_articulos VALUES (6,'1','G1','GUITARRA UNO','ELECTRICAS','GUITARRAS','hoy'),
      (6,'2','G2','GUITARRA DOS','ELECTRICAS','GUITARRAS','hoy'), (1,'3','G1','GUITARRA UNO','ELECTRICAS','GUITARRAS','hoy'),
      (6,'4','P/1','PEDAL CON DIAGONAL','PEDALES','BOSS','hoy');
    INSERT INTO sicar_existencias VALUES (6,'1',30000,'2026-11-29T10:00:00Z'), (1,'3',990000,'2026-11-29T10:00:00Z')`);
  require('./ventaEnLinea/observacion').observarFuentes(sqlite);
  await new Promise(resolve => { servidor = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${servidor.address().port}`;
});
after(async () => {
  mantenimiento.desactivar();
  servidor?.closeAllConnections();
  if (servidor) await new Promise(resolve => servidor.close(resolve));
  sqlite.close();
});

async function pedir(ruta, token, body, method = body === undefined ? 'GET' : 'POST') {
  const res = await fetch(base + ruta, { method, headers: { Authorization: `Bearer ${token || ''}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  const texto = await res.text();
  let datos;
  try { datos = JSON.parse(texto); } catch { datos = texto; }
  return { status: res.status, datos };
}
const contar = tabla => sqlite.prepare(`SELECT count(*) n FROM ${tabla}`).get().n;
const rev = async clave => (await pedir(`/api/venta-en-linea/catalogo?q=${encodeURIComponent(clave)}`, T.victor)).datos.filas
  .find(f => f.clave === clave).autorizacion.revision;

test('consultas: 401 sin sesión, 403 con permiso vecino, 200 al lector; CEDIS fijo aunque el query diga otra tienda', async () => {
  assert.equal((await pedir('/api/venta-en-linea/catalogo')).status, 401);
  for (const ruta of ['catalogo', 'grupos', 'nuevos', 'historial']) {
    assert.equal((await pedir(`/api/venta-en-linea/${ruta}`, T.vecino)).status, 403, ruta);
    assert.equal((await pedir(`/api/venta-en-linea/${ruta}`, T.administradora)).status, 200, ruta);
  }
  for (const sucursal of ['1', '5', 'todas']) {
    const r = await pedir(`/api/venta-en-linea/catalogo?sucursal_id=${sucursal}&caja_id=3`, T.administradora);
    const g1 = r.datos.filas.find(f => f.clave === 'G1');
    assert.equal(g1.cedis.saldo_diezmilesimas, '30000', sucursal);
  }
  const r = await pedir('/api/venta-en-linea/catalogo', T.administradora);
  assert.deepEqual(r.datos.capacidades, { puede_capturar_precio: true, puede_autorizar: false, autorizacion_disponible: true,
    motivo_autorizacion: null });
  assert.equal((await pedir('/api/venta-en-linea/catalogo', T.victor)).datos.capacidades.puede_autorizar, true);
  assert.equal((await pedir('/api/venta-en-linea/catalogo?pagina=0', T.victor)).status, 400);
  assert.equal((await pedir('/api/venta-en-linea/catalogo?q[]=x', T.victor)).status, 400);
  const g = await pedir('/api/venta-en-linea/grupos', T.administradora);
  assert.equal(g.datos.arbol.find(d => d.departamento === 'GUITARRAS').productos, 2);
});

test('un GET no escribe nada', async () => {
  const antes = sqlite.serialize();
  for (const ruta of ['catalogo', 'grupos', 'nuevos', 'historial']) await pedir(`/api/venta-en-linea/${ruta}`, T.victor);
  assert.deepEqual(sqlite.serialize(), antes);
});

test('abuso: un Administrador que no es Victor, con todos los permisos, recibe 403 en CADA operación de autorizar', async () => {
  const selector = { tipo: 'departamento', departamento: 'GUITARRAS' };
  const antes = [contar('venta_web_autorizaciones'), contar('venta_web_grupos'), contar('venta_web_exclusiones'), contar('venta_web_bitacora')];
  for (const [ruta, body] of [['grupos/previsualizar', { selector }], ['grupos/autorizar', { selector, hash: 'a'.repeat(64) }],
    ['grupos/1/revocar', { version_esperada: 1 }], ['productos/autorizar', { clave: 'G1', revision_esperada: 1 }],
    ['productos/revocar', { clave: 'G1', revision_esperada: 1 }], ['productos/excluir', { clave: 'G1', revision_esperada: 1 }],
    ['nuevos/aprobar', { productos: [{ clave: 'G1', revision_esperada: 1 }] }]]) {
    const r = await pedir(`/api/venta-en-linea/${ruta}`, T.gerente, body);
    assert.equal(r.status, 403, ruta);
    assert.equal(r.datos.codigo, 'SOLO_CUENTA_AUTORIZADORA', ruta);
    assert.equal((await pedir(`/api/venta-en-linea/${ruta}`, T.cajera, body)).status, 403, `cajera ${ruta}`);
  }
  assert.deepEqual([contar('venta_web_autorizaciones'), contar('venta_web_grupos'), contar('venta_web_exclusiones'),
    contar('venta_web_bitacora')], antes);
});

test('abuso: cajera sin capturar_precio_web no pone precio; precios inválidos dan 400 sin cambios', async () => {
  assert.equal((await pedir('/api/venta-en-linea/precio', T.cajera, { clave: 'G1', precio_centavos: 100, version_esperada: 0 }, 'PUT')).status, 403);
  for (const precio_centavos of [0, -1, 1.5, '100', 'abc', null, true, 100000001]) {
    const r = await pedir('/api/venta-en-linea/precio', T.administradora, { clave: 'G1', precio_centavos, version_esperada: 0 }, 'PUT');
    assert.equal(r.status, 400, String(precio_centavos));
  }
  assert.equal(contar('venta_web_precios'), 0);
  assert.equal((await pedir('/api/venta-en-linea/precio', T.administradora, '{malformado', 'PUT')).status, 400);
});

test('abuso: un Administrador con capturar_precio_web que Victor no apuntó recibe 403 y no se guarda nada', async () => {
  const antes = contar('venta_web_precios');
  const r = await pedir('/api/venta-en-linea/precio', T.gerente, { clave: 'G1', precio_centavos: 100, version_esperada: 0 }, 'PUT');
  assert.equal(r.status, 403);
  assert.equal(r.datos.codigo, 'SOLO_CAPTURISTAS_PRECIO');
  assert.equal(contar('venta_web_precios'), antes);
  const c = await pedir('/api/venta-en-linea/catalogo', T.gerente);
  assert.equal(c.datos.capacidades.puede_capturar_precio, false, 'La pantalla no le ofrece capturar');
});

test('lista de capturistas: solo Victor la ve y la cambia; apuntar y quitar abre y cierra el precio al momento', async () => {
  for (const t of [T.gerente, T.administradora, T.cajera]) {
    assert.equal((await pedir('/api/venta-en-linea/capturistas', t)).status, 403);
    assert.equal((await pedir('/api/venta-en-linea/capturistas/agregar', t, { usuario_id: 802, version_esperada: 1 })).status, 403);
    assert.equal((await pedir('/api/venta-en-linea/capturistas/quitar', t, { usuario_id: 803, version_esperada: 1 })).status, 403);
  }
  const eventos = () => sqlite.prepare("SELECT accion, actor_login, despues_json FROM venta_web_bitacora WHERE accion LIKE '%capturista%'")
    .all().map(b => [b.accion, b.actor_login, JSON.parse(b.despues_json).login]);
  assert.deepEqual(eventos(), [], 'Los intentos rechazados no dejan nada');
  const listaInicial = sqlite.prepare("SELECT valor_json FROM venta_web_config WHERE clave = 'capturistas_precio'").get().valor_json;
  const l = await pedir('/api/venta-en-linea/capturistas', T.victor);
  assert.equal(l.status, 200);
  assert.deepEqual(l.datos.cuentas.map(c => [c.login, c.vigente]), [['administradora', true]]);
  assert.ok(!l.datos.disponibles.some(c => c.login === 'victor' || c.login === 'administradora'));
  const a = await pedir('/api/venta-en-linea/capturistas/agregar', T.victor, { usuario_id: '802', version_esperada: 1 });
  assert.equal(a.status, 200);
  const precio = { clave: 'P/1', precio_centavos: 300, version_esperada: 0 };
  assert.equal((await pedir('/api/venta-en-linea/precio', T.gerente, precio, 'PUT')).status, 200);
  assert.equal((await pedir('/api/venta-en-linea/capturistas/quitar', T.victor, { usuario_id: 802, version_esperada: 1 })).status, 409);
  assert.equal((await pedir('/api/venta-en-linea/capturistas/quitar', T.victor, { usuario_id: 802, version_esperada: 2 })).status, 200);
  assert.equal((await pedir('/api/venta-en-linea/precio', T.gerente, { ...precio, version_esperada: 1 }, 'PUT')).status, 403);
  assert.deepEqual(eventos(), [['agregar_capturista_precio', 'victor', 'gerente'], ['quitar_capturista_precio', 'victor', 'gerente']]);
  const h = await pedir('/api/venta-en-linea/historial', T.victor);
  assert.equal(h.datos.filas.filter(f => /capturista/.test(f.accion)).length, 2, 'El historial muestra el alta y la baja');
  // Deja la base como la encontró para las pruebas siguientes de este archivo: lista, versión, precio y bitácora.
  sqlite.prepare("DELETE FROM venta_web_precios WHERE clave = 'P/1'").run();
  sqlite.prepare("DELETE FROM venta_web_bitacora WHERE clave = 'P/1' OR accion LIKE '%capturista%'").run();
  sqlite.prepare("UPDATE venta_web_config SET valor_json = ? WHERE clave = 'capturistas_precio'").run(listaInicial);
});

test('flujo de Victor: previsualizar, autorizar grupo, precio de la administradora y historial con su autor real', async () => {
  const selector = { tipo: 'departamento', departamento: 'GUITARRAS' };
  const vista = await pedir('/api/venta-en-linea/grupos/previsualizar', T.victor, { selector });
  assert.equal(vista.status, 200);
  assert.deepEqual(vista.datos.miembros.map(m => m.clave), ['G1', 'G2']);
  const r = await pedir('/api/venta-en-linea/grupos/autorizar', T.victor, { selector, hash: vista.datos.hash, actor_id: 802 });
  assert.equal(r.status, 200);
  assert.equal((await pedir('/api/venta-en-linea/grupos/autorizar', T.victor, { selector, hash: vista.datos.hash })).status, 409);
  const p = await pedir('/api/venta-en-linea/precio', T.administradora, { clave: 'G1', precio_centavos: 1250000, version_esperada: 0,
    actor_login: 'victor' }, 'PUT');
  assert.equal(p.status, 200);
  assert.equal((await pedir('/api/venta-en-linea/precio', T.administradora, { clave: 'G1', precio_centavos: 1, version_esperada: 0 }, 'PUT')).status, 409);
  const h = await pedir('/api/venta-en-linea/historial?clave=G1', T.administradora);
  assert.deepEqual(h.datos.filas.map(f => [f.accion, f.actor_login]), [['precio_web', 'administradora']]);
  const g = await pedir('/api/venta-en-linea/historial', T.administradora);
  assert.ok(g.datos.filas.some(f => f.accion === 'autorizar_grupo' && f.actor_login === 'victor'));
  assert.ok(!JSON.stringify(g.datos).includes('password'));
  const cat = await pedir('/api/venta-en-linea/catalogo?q=G1', T.administradora);
  const g1 = cat.datos.filas.find(f => f.clave === 'G1');
  assert.ok(g1.estados.includes('autorizado'));
  assert.equal(g1.precio_centavos, 1250000);
  assert.equal(g1.publicable, false);
});

test('revisión obsoleta, lote mixto y clave con diagonal en el cuerpo: 409 atómico o 200 según corresponda', async () => {
  const antes = contar('venta_web_autorizaciones');
  const lote = await pedir('/api/venta-en-linea/nuevos/aprobar', T.victor, { productos: [{ clave: 'P/1', revision_esperada: 1 },
    { clave: 'G2', revision_esperada: 99 }] });
  assert.equal(lote.status, 409);
  assert.equal(contar('venta_web_autorizaciones'), antes);
  const ok = await pedir('/api/venta-en-linea/productos/autorizar', T.victor, { clave: 'P/1', revision_esperada: await rev('P/1') });
  assert.equal(ok.status, 200);
  assert.equal((await pedir('/api/venta-en-linea/productos/excluir', T.victor, { clave: 'P/1', revision_esperada: 99 })).status, 409);
});

test('permisos retirados con la sesión abierta y cuenta desactivada se respetan', async () => {
  const rol = app.DB.admin.roles.find(r => r.id === 803);
  rol.permisos = ['ver_venta_en_linea'];
  assert.equal((await pedir('/api/venta-en-linea/precio', T.administradora, { clave: 'G2', precio_centavos: 100, version_esperada: 0 }, 'PUT')).status, 403);
  rol.permisos = ['ver_venta_en_linea', 'capturar_precio_web'];
  const v = app.DB.admin.usuarios.find(u => u.id === 801);
  v.activo = false;
  assert.equal((await pedir('/api/venta-en-linea/productos/autorizar', T.victor, { clave: 'G2', revision_esperada: 1 })).status, 401);
  v.activo = true;
});

test('si cambian a la cuenta victor por otra, autorizar responde 503 pero el precio sigue disponible', async () => {
  const v = app.DB.admin.usuarios.find(u => u.id === 801);
  const fecha = v.creado_en;
  v.creado_en = '2026-12-01T00:00:00.000Z';
  const r = await pedir('/api/venta-en-linea/productos/autorizar', T.victor, { clave: 'G2', revision_esperada: 1 });
  assert.deepEqual([r.status, r.datos.codigo], [503, 'CUENTA_AUTORIZADORA_NO_DISPONIBLE']);
  const cat = await pedir('/api/venta-en-linea/catalogo', T.victor);
  assert.equal(cat.datos.capacidades.puede_autorizar, false);
  assert.equal(cat.datos.capacidades.motivo_autorizacion, 'CUENTA_SUSTITUIDA');
  assert.equal((await pedir('/api/venta-en-linea/precio', T.administradora, { clave: 'G2', precio_centavos: 500, version_esperada: 0 }, 'PUT')).status, 200);
  v.creado_en = fecha;
});

test('durante el mantenimiento de una restauración no se escribe nada, pero sí se puede leer', async () => {
  mantenimiento.activar('Restaurando');
  try {
    const r = await pedir('/api/venta-en-linea/precio', T.administradora, { clave: 'G2', precio_centavos: 900, version_esperada: 1 }, 'PUT');
    assert.equal(r.status, 503);
    assert.equal((await pedir('/api/venta-en-linea/catalogo', T.administradora)).status, 200);
  } finally { mantenimiento.desactivar(); }
});

test('un error nunca manda al navegador propiedades ajenas (Sentry pega token, cuerpo y permisos)', () => {
  const { respuestaDeError } = require('./ventaEnLinea/rutas');
  const { ErrorVentaWeb } = require('./ventaEnLinea/autorizaciones');
  const e = new ErrorVentaWeb(409, 'LOTE_RECHAZADO', 'Rechazado', { rechazados: [{ clave: 'A' }] });
  e.__SENTRY_ERROR_LOCAL_VARIABLES__ = [{ vars: { header: 'Bearer secreto' } }];
  e.cualquierOtra = 'interno';
  assert.deepEqual(respuestaDeError(e), { codigo: 'LOTE_RECHAZADO', error: 'Rechazado', rechazados: [{ clave: 'A' }] });
});
