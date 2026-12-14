const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
process.env.DB_PATH = ':memory:';
process.env.JWT_SECRET = 'tablero-gastos-prueba';
process.env.NODE_ENV = 'test';
process.env.SENTRY_ENABLED = 'false';
const express = require('express');
const app = require('./server');
const { obtenerConexionSqlite } = require('./persistencia');
const { firmarToken } = require('./auth');
const { crearRol } = require('./roles');
const { sembrarCuentas, construirDBPrueba } = require('./testHelpers');
const { crearRepositorioSicar } = require('./sicarRepositorio');
const { consultarVentasMes } = require('./tableroVentas');
const { registrarRutasTableroVentas } = require('./tableroVentasRutas');
const RUTA = '/api/tablero-negocio/gastos';
const tokens = {};
let servidor, base;
const sqlite = obtenerConexionSqlite();

before(async () => {
  const ver = 'ver_tablero_negocio', cerrar = 'cerrar_gastos_mes', global = 'ver_todas_las_sucursales';
  for (const [nombre, permisos] of Object.entries({
    autorizado: [ver, cerrar, global], contador: [ver, global], sinVer: [cerrar, global],
    sinGlobal: [ver, cerrar], cajera: ['ver_gastos', 'registrar_gastos', 'realizar_venta'],
  })) {
    const rol = crearRol(app.DB, { nombre: `Gastos ${nombre}`, permisos, modulos: ['tablero_negocio', 'gastos'] });
    const cuenta = { id: 950 + rol.id, nombre: `Persona ${nombre}`, rol_id: rol.id, sucursal_id: 3 };
    sembrarCuentas(app, [cuenta]);
    tokens[nombre] = firmarToken(cuenta);
  }
  app.DB.gastos.gastos.push({ id: 700, sucursal_id: 1, fecha: '2026-11-15', monto: 100, estatus: 'activo' });
  const repo = crearRepositorioSicar(sqlite);
  repo.aplicarLote({ sucursalId: 1, hash: 'gastos-rutas', lote: {
    batch_id: 'gastos-rutas', sequence: repo.estado(1).siguiente_secuencia, mapping_version: 'v1', captured_at: new Date().toISOString(),
    clientes: [{ cli_id: '7', nombre: 'Cliente' }],
    ventas: [{ ven_id: '31', cli_id: '7', estado: 'vigente', fecha_local: '2026-11-15T12:00:00', total: '200.00',
      detalle: [{ art_id: '7', descripcion: 'Guitarra', cantidad: '1.0000', precio_con: '200.0000',
        precio_sin: '172.4138', importe_con: '200.00', descuento_total: '0.00' }] }],
  } });
  await new Promise(resolve => { servidor = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${servidor.address().port}`;
});

after(async () => {
  servidor?.closeAllConnections();
  if (servidor) await new Promise(resolve => servidor.close(resolve));
  sqlite.close();
});

async function pedir(quien, ruta, cuerpo, url = base) {
  const res = await fetch(`${url}${ruta}`, {
    method: cuerpo === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(quien ? { Authorization: `Bearer ${tokens[quien]}` } : {}) },
    ...(cuerpo === undefined ? {} : { body: JSON.stringify(cuerpo) }),
  });
  const texto = await res.text();
  let datos;
  try { datos = JSON.parse(texto); } catch { datos = texto; }
  return { status: res.status, datos, cache: res.headers.get('cache-control') };
}

test('consulta exige ver tablero y alcance global; el selector no concede ni recorta alcance', async () => {
  assert.equal((await pedir(null, RUTA)).status, 401);
  for (const quien of ['sinVer', 'sinGlobal', 'cajera']) {
    for (const filtro of ['', '?sucursal_id=1&caja_id=1']) {
      assert.equal((await pedir(quien, RUTA + filtro)).status, 403);
    }
  }
  const a = await pedir('contador', `${RUTA}?mes=2026-11`);
  const b = await pedir('contador', `${RUTA}?mes=2026-11&sucursal_id=2`);
  assert.equal(a.status, 200);
  assert.equal(a.cache, 'no-store');
  assert.deepEqual(a.datos, b.datos);
  assert.equal(a.datos.tiendas.find(t => t.sucursal_id === 1).propios_centavos, '10000');
});

test('cierre y reapertura exigen los dos permisos y alcance del token, en orden', async () => {
  const antes = structuredClone(app.DB.gastos);
  for (const accion of ['cierres', 'reaperturas']) {
    const ruta = `${RUTA}/${accion}?sucursal_id=1&verTodas=true`;
    const cuerpo = { sucursal_id: 1, mes: '2026-11', motivo: 'Corrección', verTodas: true };
    assert.equal((await pedir(null, ruta, cuerpo)).status, 401);
    for (const [quien, mensaje] of [['contador', /cerrar_gastos_mes/], ['sinVer', /ver_tablero_negocio/],
      ['sinGlobal', /alcance global/], ['cajera', /cerrar_gastos_mes/]]) {
      const r = await pedir(quien, ruta, cuerpo);
      assert.equal(r.status, 403);
      assert.match(r.datos.error, mensaje);
    }
  }
  assert.deepEqual(app.DB.gastos, antes);
});

test('mes invalido o arreglo se rechaza sin modificar gastos', async () => {
  const antes = structuredClone(app.DB.gastos);
  for (const q of ['mes=2026-13', 'mes[]=x', 'mes=2026-11&mes=2026-10', 'mes[a]=2026-11']) {
    assert.equal((await pedir('autorizado', `${RUTA}?${q}`)).status, 400);
  }
  for (const accion of ['cierres', 'reaperturas']) {
    for (const mes of ['2026-13', ['2026-11'], null]) {
      assert.equal((await pedir('autorizado', `${RUTA}/${accion}`, { sucursal_id: 1, mes })).status, 400);
    }
    for (const sucursal_id of [true, [1], 1.5, '1a', null]) {
      const cuerpo = { sucursal_id, mes: '2026-11', confirmar_sin_gastos: true, motivo: 'Motivo suficiente' };
      assert.equal((await pedir('autorizado', `${RUTA}/${accion}`, cuerpo)).status, 400, JSON.stringify(sucursal_id));
    }
  }
  assert.deepEqual(app.DB.gastos, antes);
});

test('cerrar y reabrir por HTTP queda en historial con identidad del token', async () => {
  const cuerpo = { sucursal_id: '1', mes: '2026-11', usuario_id: -1, usuario: { id: -1, nombre: 'Falso' } };
  const cierre = await pedir('autorizado', `${RUTA}/cierres`, cuerpo);
  assert.equal(cierre.status, 200, JSON.stringify(cierre.datos));
  assert.equal(cierre.datos.usuario, 'Persona autorizado');
  assert.notEqual(cierre.datos.usuario_id, -1);
  let consulta = await pedir('contador', `${RUTA}?mes=2026-11`);
  assert.equal(consulta.datos.tiendas.find(t => t.sucursal_id === 1).cierre.estado, 'cerrado');
  assert.equal(consulta.datos.tiendas.find(t => t.sucursal_id === 1).cierre.por, 'Persona autorizado');
  const antes = structuredClone(app.DB.gastos);
  assert.equal((await pedir('autorizado', `${RUTA}/cierres`, cuerpo)).status, 400);
  const fallo = await pedir('autorizado', `${RUTA}/reaperturas`, cuerpo);
  assert.equal(fallo.status, 400);
  assert.match(fallo.datos.error, /motivo/);
  assert.deepEqual(app.DB.gastos, antes);
  assert.equal((await pedir('autorizado', `${RUTA}/reaperturas`, { ...cuerpo, motivo: 'Faltó una factura' })).status, 200);
  consulta = await pedir('contador', `${RUTA}?mes=2026-11`);
  assert.equal(consulta.datos.tiendas.find(t => t.sucursal_id === 1).cierre.estado, 'abierto');
  assert.deepEqual(consulta.datos.historial.map(e => e.accion), ['cierre', 'reapertura']);
  assert.equal(consulta.datos.historial[1].usuario, 'Persona autorizado');
});

test('ventas del servidor trae utilidad neta y gastos del mes', async () => {
  const r = await pedir('contador', '/api/tablero-negocio/ventas?mes=2026-11');
  assert.equal(r.status, 200);
  assert.equal(r.datos.gastos.mes, '2026-11');
  assert.equal(r.datos.tiendas.find(t => t.sucursal_id === 1).neta.estado, 'pendiente_gastos');
  assert.equal(r.datos.total.neta.estado, 'pendiente_gastos');
});

async function escuchar(t, mini) {
  const s = await new Promise(resolve => { const x = mini.listen(0, '127.0.0.1', () => resolve(x)); });
  t.after(() => new Promise(resolve => { s.closeAllConnections(); s.close(resolve); }));
  return `http://127.0.0.1:${s.address().port}`;
}

test('sin SICAR consulta y mutaciones funcionan; guardar solo tras éxito', async t => {
  const { registrarRutasTableroGastos } = require('./tableroGastosRutas');
  const DB = construirDBPrueba();
  const mini = express();
  mini.use(express.json());
  const paso = (req, res, next) => next();
  const guardados = [];
  let enMantenimiento = false;
  registrarRutasTableroGastos(mini, { obtenerDB: () => DB,
    guardar: db => guardados.push(structuredClone(db)),
    requiereLogin: (req, res, next) => { req.usuarioToken = { id: 77, nombre: 'Token' }; next(); },
    permisoVer: paso, permisoCerrar: paso, global: paso, reloj: () => new Date('2026-12-14T18:00:00Z'),
    mantenimiento: { estaActivo: () => enMantenimiento },
  });
  mini.use('/api/tablero-negocio', (req, res) => res.sendStatus(503));
  const url = await escuchar(t, mini);
  const enviar = cuerpo => pedir(null, `${RUTA}/cierres`, cuerpo, url);
  const antes = structuredClone(DB);
  assert.equal((await pedir(null, `${RUTA}?mes=2026-11`, undefined, url)).status, 200);
  for (const cuerpo of [{ sucursal_id: 1, mes: '2026-11' }, { sucursal_id: 5, mes: '2026-11' },
    { sucursal_id: 1, mes: '2026-12' }, { sucursal_id: 1, mes: '2027-01' }]) {
    assert.equal((await enviar(cuerpo)).status, 400);
  }
  assert.deepEqual(DB, antes);
  assert.equal(guardados.length, 0);
  assert.equal((await enviar({ sucursal_id: '1', mes: '2026-11', confirmar_sin_gastos: true })).status, 200);
  assert.equal(guardados.length, 1);
  assert.equal(guardados[0].gastos.cierres[0].usuario_id, 77);
  assert.equal((await pedir(null, `${RUTA}/reaperturas`, { sucursal_id: 1, mes: '2026-11' }, url)).status, 400);
  assert.equal(guardados.length, 1);
  assert.equal((await pedir(null, `${RUTA}/reaperturas`, { sucursal_id: 1, mes: '2026-11', motivo: 'Revisión' }, url)).status, 200);
  assert.equal(guardados.length, 2);
  // Estas rutas se registran antes del bloqueo general de mantenimiento: durante una restauración no escriben.
  enMantenimiento = true;
  const congelada = structuredClone(DB);
  const bloqueada = await pedir(null, `${RUTA}/cierres`, { sucursal_id: 1, mes: '2026-11' }, url);
  assert.equal(bloqueada.status, 503);
  assert.match(bloqueada.datos.error, /mantenimiento/);
  assert.equal((await pedir(null, `${RUTA}/reaperturas`, { sucursal_id: 1, mes: '2026-11', motivo: 'Revisión' }, url)).status, 503);
  assert.deepEqual(DB, congelada);
  assert.equal(guardados.length, 2);
  assert.equal((await pedir(null, `${RUTA}?mes=2026-11`, undefined, url)).status, 200);
});

test('ventas sin obtenerGastosMes conserva la respuesta previa completa', async t => {
  const mini = express();
  const paso = (req, res, next) => next();
  const ahora = new Date('2026-12-14T18:00:00Z');
  const sucursales = [{ id: 1, nombre: 'Ocosingo' }];
  registrarRutasTableroVentas(mini, { obtenerSqlite: () => sqlite, obtenerSucursales: () => sucursales,
    requiereLogin: paso, permiso: paso, global: paso, reloj: () => ahora });
  const url = await escuchar(t, mini);
  const r = await pedir(null, '/api/tablero-negocio/ventas?mes=2026-11', undefined, url);
  assert.equal(r.status, 200);
  assert.deepEqual(r.datos, consultarVentasMes(sqlite, { mes: '2026-11', ahora, sucursales }));
});

test('ventas sigue respondiendo si los gastos no se pueden leer; la neta queda pendiente_gastos', async t => {
  const mini = express();
  const paso = (req, res, next) => next();
  const ahora = new Date('2026-12-14T18:00:00Z');
  const sucursales = [{ id: 1, nombre: 'Ocosingo' }];
  registrarRutasTableroVentas(mini, { obtenerSqlite: () => sqlite, obtenerSucursales: () => sucursales,
    requiereLogin: paso, permiso: paso, global: paso, reloj: () => ahora,
    obtenerGastosMes: () => { throw new Error('Gasto GA-0009 (id 9) con monto 10.005: dos decimales'); } });
  const url = await escuchar(t, mini);
  const r = await pedir(null, '/api/tablero-negocio/ventas?mes=2026-11', undefined, url);
  assert.equal(r.status, 200, JSON.stringify(r.datos));
  const ventas = consultarVentasMes(sqlite, { mes: '2026-11', ahora, sucursales });
  assert.deepEqual(r.datos.tiendas.map(x => x.ventas ?? null), ventas.tiendas.map(x => x.ventas ?? null));
  assert.equal(r.datos.tiendas.find(x => x.sucursal_id === 1).neta.estado, 'pendiente_gastos');
  assert.equal(r.datos.total.neta.estado, 'pendiente_gastos');
  assert.match(r.datos.gastos.error, /GA-0009/);
});

// Revisión 2026-12-14: si un gasto no se puede leer, el 503 dice cuál (folio), igual que /ventas; no un mensaje genérico.
test('consulta con un gasto ilegible responde 503 con el folio culpable y no escribe', async t => {
  const { registrarRutasTableroGastos } = require('./tableroGastosRutas');
  const DB = construirDBPrueba();
  DB.gastos.gastos.push({ id: 9, folio: 'GA-0009', sucursal_id: 1, fecha: '2026-11-15', monto: '10.005', estatus: 'activo' });
  const mini = express();
  mini.use(express.json());
  const paso = (req, res, next) => next();
  const guardados = [];
  registrarRutasTableroGastos(mini, { obtenerDB: () => DB, guardar: db => guardados.push(db),
    requiereLogin: paso, permisoVer: paso, permisoCerrar: paso, global: paso, reloj: () => new Date('2026-12-14T18:00:00Z'),
    mantenimiento: { estaActivo: () => false } });
  const url = await escuchar(t, mini);
  const antes = structuredClone(DB);
  const r = await pedir(null, `${RUTA}?mes=2026-11`, undefined, url);
  assert.equal(r.status, 503, JSON.stringify(r.datos));
  assert.match(r.datos.error, /^No se pudieron leer los gastos del mes: /);
  assert.match(r.datos.error, /GA-0009/);
  assert.equal(r.cache, 'no-store');
  assert.deepEqual(DB, antes);
  assert.equal(guardados.length, 0);
});
