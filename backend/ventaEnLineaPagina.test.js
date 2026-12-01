const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
process.env.DB_PATH = ':memory:';
process.env.SENTRY_ENABLED = 'false';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'venta-web-pagina-prueba-desechable';
delete process.env.PRESTASHOP_URL;
delete process.env.PRESTASHOP_LLAVE;
const app = require('./server');
const { obtenerConexionSqlite } = require('./persistencia');
const { firmarToken } = require('./auth');
const mantenimiento = require('./mantenimiento');
const sqlite = obtenerConexionSqlite();
let servidor, base;
const T = {};

// Rutas de la pantalla «En la página» (E2, Tarea 8). Victor (901), Administrador con todo que no es Victor (902),
// administradora con ver (903), alguien con permisos vecinos pero sin ver_venta_en_linea (904).
const TODOS = ['ver_venta_en_linea', 'capturar_precio_web', 'autorizar_venta_en_linea'];
const CUENTAS = [[901, 'victor', TODOS], [902, 'gerente', TODOS], [903, 'administradora', ['ver_venta_en_linea']],
  [904, 'vecino', ['capturar_precio_web', 'autorizar_venta_en_linea']]];

before(async () => {
  for (const [id, usuario, permisos] of CUENTAS) {
    app.DB.admin.roles.push({ id, nombre: `Prueba ${usuario}`, permisos, modulos: ['venta_en_linea'] });
    app.DB.admin.usuarios.push({ id, nombre: usuario, usuario, rol_id: id, sucursal_id: 1, activo: true,
      creado_en: '2026-11-01T00:00:00.000Z' });
    T[usuario] = firmarToken({ id, nombre: usuario, rol_id: id, sucursal_id: 1 });
  }
  sqlite.prepare("DELETE FROM venta_web_config WHERE clave IN ('cuenta_autorizadora','cuenta_autorizadora_error')").run();
  sqlite.prepare("INSERT INTO venta_web_config VALUES ('cuenta_autorizadora', ?)").run(JSON.stringify({ id: 901, login: 'victor',
    creado_en: '2026-11-01T00:00:00.000Z', cuenta_historica: false }));
  sqlite.exec(`INSERT INTO venta_web_productos VALUES ('G1',1,1,0,NULL,'hoy');
    INSERT INTO venta_web_ps_productos VALUES ('G1',10,11,'hoy','creado','{"activo":false,"tiene_foto":false}','hoy');
    INSERT INTO venta_web_ps_avisos VALUES (1,'PRENDIDO_A_MANO','G1','{"id_product":10}','hoy','hoy',2,0);
    INSERT INTO venta_web_ps_escrituras VALUES (1,'c1','G1','products',10,'apagar','{"active":"1"}','{"active":"0"}','ok','hoy')`);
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
  return { status: res.status, datos, texto, cache: res.headers.get('cache-control') };
}

test('consultas: 401 sin sesion, 403 sin ver_venta_en_linea, 200 a quien ve; sin llave dice sin_llave', async () => {
  for (const ruta of ['pagina', 'pagina/avisos', 'pagina/escrituras']) {
    assert.equal((await pedir(`/api/venta-en-linea/${ruta}`)).status, 401, ruta);
    assert.equal((await pedir(`/api/venta-en-linea/${ruta}`, T.vecino)).status, 403, ruta);
    const r = await pedir(`/api/venta-en-linea/${ruta}`, T.administradora);
    assert.equal(r.status, 200, ruta);
    assert.equal(r.cache, 'no-store');
  }
  const p = (await pedir('/api/venta-en-linea/pagina', T.administradora)).datos;
  assert.equal(p.conexion, 'sin_llave');
  assert.deepEqual(p.productos.map(x => [x.clave, x.id_product, x.tiene_foto, x.motivo_apagado]), [['G1', 10, false, 'SIN_FOTO']]);
  assert.equal(p.cedis.motivo, 'SIN_AVISO');
  assert.equal(p.ajustes.ps_id_tax_rules_group, null);
  assert.equal(p.resumen.avisos_sin_atender, 1);
  const a = (await pedir('/api/venta-en-linea/pagina/avisos', T.administradora)).datos;
  assert.deepEqual(a.filas.map(f => [f.codigo, f.clave, f.veces, f.detalle.id_product]), [['PRENDIDO_A_MANO', 'G1', 2, 10]]);
  const e = (await pedir('/api/venta-en-linea/pagina/escrituras?clave=G1', T.administradora)).datos;
  assert.deepEqual(e.filas.map(f => [f.accion, f.antes.active, f.despues.active]), [['apagar', '1', '0']]);
  assert.equal((await pedir('/api/venta-en-linea/pagina/escrituras?clave[]=x', T.administradora)).status, 400);
});

test('ninguna respuesta trae la llave ni la direccion de la tienda', async () => {
  process.env.PRESTASHOP_URL = 'https://tienda-secreta.example';
  process.env.PRESTASHOP_LLAVE = 'LLAVE-SECRETA-123';
  try {
    for (const ruta of ['pagina', 'pagina/avisos', 'pagina/escrituras']) {
      const r = await pedir(`/api/venta-en-linea/${ruta}`, T.victor);
      assert.ok(!r.texto.includes('LLAVE-SECRETA') && !r.texto.includes('tienda-secreta'), ruta);
    }
    assert.equal((await pedir('/api/venta-en-linea/pagina', T.victor)).datos.conexion, 'ok');
  } finally {
    delete process.env.PRESTASHOP_URL;
    delete process.env.PRESTASHOP_LLAVE;
  }
});

test('ajustes: solo Victor; enteros positivos; queda en la bitacora', async () => {
  const cuerpo = { ps_id_tax_rules_group: 9 };
  for (const t of [T.gerente, T.administradora, T.vecino]) {
    assert.ok([403].includes((await pedir('/api/venta-en-linea/pagina/ajustes', t, cuerpo, 'PUT')).status));
  }
  for (const malo of [{ ps_id_tax_rules_group: '9' }, { ps_id_tax_rules_group: 0 }, { ps_id_tax_rules_group: 1.5 }, { otra: 3 }, {}]) {
    assert.equal((await pedir('/api/venta-en-linea/pagina/ajustes', T.victor, malo, 'PUT')).status, 400, JSON.stringify(malo));
  }
  const r = await pedir('/api/venta-en-linea/pagina/ajustes', T.victor, cuerpo, 'PUT');
  assert.equal(r.status, 200);
  assert.equal(r.datos.ajustes.ps_id_tax_rules_group, 9);
  const b = sqlite.prepare("SELECT actor_login, antes_json, despues_json FROM venta_web_bitacora WHERE accion = 'ajustes_pagina'").all();
  assert.deepEqual(b.map(f => [f.actor_login, JSON.parse(f.antes_json).ps_id_tax_rules_group, JSON.parse(f.despues_json).ps_id_tax_rules_group]),
    [['victor', null, 9]]);
});

test('en mantenimiento los ajustes se rechazan con 503', async () => {
  mantenimiento.activar('prueba');
  try {
    assert.equal((await pedir('/api/venta-en-linea/pagina/ajustes', T.victor, { ps_id_lang: 2 }, 'PUT')).status, 503);
  } finally { mantenimiento.desactivar(); }
});
