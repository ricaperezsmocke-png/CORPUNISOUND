/**
 * API de ventas y utilidad del Tablero del Negocio (plan 2026-12-10, tarea 8), contra el servidor REAL:
 * solo quien tiene ver_tablero_negocio Y alcance global; ningún parámetro de tienda o caja abre acceso; la consulta no escribe.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
process.env.DB_PATH = ':memory:';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'tablero-ventas-prueba';
process.env.NODE_ENV = 'test';
process.env.SENTRY_ENABLED = 'false';
const express = require('express');
const Database = require('better-sqlite3');
const app = require('./server');
const { obtenerConexionSqlite } = require('./persistencia');
const { firmarToken } = require('./auth');
const { crearRol } = require('./roles');
const { sembrarCuentas } = require('./testHelpers');
const { fechaLocal } = require('./fechas');
const { crearRepositorioSicar } = require('./sicarRepositorio');
const { registrarRutasTableroVentas } = require('./tableroVentasRutas');

const sqlite = obtenerConexionSqlite();
const repo = crearRepositorioSicar(sqlite);
const RUTA = '/api/tablero-negocio/ventas';
const SERIE = `${RUTA}/serie`;
const VECINOS = ['registrar_movimientos_cuenta', 'cancelar_movimientos_cuenta', 'capturar_saldo_banco', 'administrar_cuentas'];
let servidor, base;
const tokens = {};

before(async () => {
  const roles = {
    autorizado: crearRol(app.DB, { nombre: 'Contador ventas', permisos: ['ver_tablero_negocio', 'ver_todas_las_sucursales'],
      modulos: ['tablero_negocio'] }),
    sinPermiso: crearRol(app.DB, { nombre: 'Vecinos sin ver tablero ventas', permisos: [...VECINOS, 'ver_todas_las_sucursales',
      'ver_existencias_sicar'], modulos: ['tablero_negocio'] }),
    sinGlobal: crearRol(app.DB, { nombre: 'Tablero ventas sin alcance global', permisos: ['ver_tablero_negocio', ...VECINOS],
      modulos: ['tablero_negocio'] }),
    cajera: crearRol(app.DB, { nombre: 'Cajera ventas', permisos: ['ver_existencias_sicar', 'realizar_venta'], modulos: ['pos'] }),
  };
  let id = 800;
  const cuentas = [];
  for (const [clave, r] of Object.entries(roles)) {
    id += 1;
    cuentas.push({ id, rol_id: r.id, sucursal_id: 1 });
    tokens[clave] = firmarToken({ id, rol_id: r.id, sucursal_id: 1 });
  }
  sembrarCuentas(app, cuentas);
  sembrarVenta();
  await new Promise(resolve => { servidor = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${servidor.address().port}`;
});
after(async () => {
  servidor?.closeAllConnections();
  if (servidor) await new Promise(resolve => servidor.close(resolve));
  sqlite.close();
});

async function pedir(quien, ruta, url = base) {
  const res = await fetch(`${url}${ruta}`, { headers: quien ? { Authorization: `Bearer ${tokens[quien]}` } : {} });
  const crudo = await res.text();
  return { status: res.status, crudo, datos: crudo ? JSON.parse(crudo) : null, cache: res.headers.get('cache-control') };
}

function hoy() { return fechaLocal(new Date()); }
function sembrarVenta() {
  repo.aplicarLote({ sucursalId: 1, hash: 'ventas-rutas-1', lote: { batch_id: 'ventas-rutas-1', sequence: repo.estado(1).siguiente_secuencia,
    mapping_version: 'v1', captured_at: new Date(Date.now() - 60000).toISOString(), clientes: [{ cli_id: '7', nombre: 'Cliente real' }],
    ventas: [{ ven_id: '31', cli_id: '7', estado: 'vigente', fecha_local: `${hoy()}T00:00:01`, total: '200.00',
      detalle: [{ art_id: '7', descripcion: 'Guitarra', cantidad: '1.0000', precio_con: '200.0000', precio_sin: '172.4138',
        importe_con: '200.00', descuento_total: '0.00' }] }] } });
}

test('permiso y alcance global: sin sesión 401; cajera, vecinos y sin global 403', async () => {
  for (const ruta of [RUTA, SERIE]) {
    assert.equal((await pedir(null, ruta)).status, 401, ruta);
    assert.equal((await pedir('cajera', ruta)).status, 403, ruta);
    const vecinos = await pedir('sinPermiso', ruta);
    assert.equal(vecinos.status, 403, ruta);
    assert.match(vecinos.datos.error, /ver_tablero_negocio/);
    for (const r of [ruta, `${ruta}?sucursal_id=1`, `${ruta}?sucursal_id=1&caja_id=1`]) {
      const sinGlobal = await pedir('sinGlobal', r);
      assert.equal(sinGlobal.status, 403, r);
      assert.match(sinGlobal.datos.error, /alcance global/);
      assert.ok(!/venta_centavos|20000/.test(sinGlobal.crudo), 'tras 403 no se entrega ningún dato');
    }
  }
});

test('el autorizado ve todas las tiendas en las dos rutas; tienda y caja inyectadas no cambian nada', async () => {
  const r = await pedir('autorizado', RUTA);
  assert.equal(r.status, 200, r.crudo);
  assert.equal(r.cache, 'no-store');
  assert.equal(r.datos.mes, hoy().slice(0, 7));
  const oco = r.datos.tiendas.find(t => t.sucursal_id === 1);
  assert.equal(oco.venta_centavos, '20000');
  assert.equal(oco.utilidad.estado, 'sin_costos');
  const filtrada = await pedir('autorizado', `${RUTA}?sucursal_id=2&caja_id=9`);
  const sinHora = d => ({ ...d, consultado_en: null });
  assert.deepEqual(sinHora(filtrada.datos), sinHora(r.datos));
  const serie = await pedir('autorizado', `${SERIE}?sucursal_id=2`);
  assert.equal(serie.status, 200, serie.crudo);
  assert.equal(serie.cache, 'no-store');
  assert.equal(serie.datos.meses.length, 12, 'sin rango: los últimos 12 meses');
  assert.equal(serie.datos.meses[11], hoy().slice(0, 7));
  assert.equal(serie.datos.series.find(s => s.sucursal_id === 1).puntos[11].venta_centavos, '20000');
});

test('validacion cerrada de mes y de rango de serie', async () => {
  const malos = ['2026-13', '2026-1', '', '%202026-12', '2026-12%20', '2026-12%0A', '2026-00', '0999-12', '2026-12-01'];
  for (const mes of malos) assert.equal((await pedir('autorizado', `${RUTA}?mes=${mes}`)).status, 400, mes);
  for (const q of ['mes[]=2026-12', 'mes=2026-12&mes=2026-11', 'mes[a]=2026-12']) {
    assert.equal((await pedir('autorizado', `${RUTA}?${q}`)).status, 400, q);
  }
  const nov = await pedir('autorizado', `${RUTA}?mes=2026-11`);
  assert.equal(nov.status, 200);
  assert.equal(nov.datos.mes, '2026-11');
  for (const q of ['desde=2026-12&hasta=2026-11', 'desde=2026-01', 'hasta=2026-12', 'desde=2024-12&hasta=2026-12',
    'desde=2026-1&hasta=2026-12', 'desde=2026-01&hasta=2026-13', 'desde[]=2026-01&hasta=2026-12']) {
    assert.equal((await pedir('autorizado', `${SERIE}?${q}`)).status, 400, q);
  }
  const veinticuatro = await pedir('autorizado', `${SERIE}?desde=2025-01&hasta=2026-12`);
  assert.equal(veinticuatro.status, 200, veinticuatro.crudo);
  assert.equal(veinticuatro.datos.meses.length, 24);
  const uno = await pedir('autorizado', `${SERIE}?desde=2026-12&hasta=2026-12`);
  assert.deepEqual(uno.datos.meses, ['2026-12']);
});

test('lectura sin mutacion: las consultas no escriben ni evalúan costos', async () => {
  // Llaves sin fila de costo (como tras una restauración): consultar no las evalúa ni fabrica costo.
  sqlite.exec('DELETE FROM sicar_ventas_costos');
  const tablas = ['sicar_ventas_costos', 'sicar_ventas', 'sicar_detalles', 'sicar_tiendas', 'sicar_envios', 'sicar_cortes_pagos'];
  const foto = () => Object.fromEntries(tablas.map(t => [t, sqlite.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]));
  const antes = foto();
  const a = await pedir('autorizado', RUTA);
  const b = await pedir('autorizado', RUTA);
  await pedir('autorizado', SERIE);
  assert.deepEqual(foto(), antes);
  assert.deepEqual({ ...a.datos, consultado_en: null }, { ...b.datos, consultado_en: null });
  const oco = a.datos.tiendas.find(t => t.sucursal_id === 1);
  assert.deepEqual(oco.utilidad.motivos, [{ motivo: 'anterior_a_costos', renglones: 1, vendido_centavos: '20000' }]);
});

// Registro aislado: reloj inyectado y fallo de la base, con middlewares de paso (los reales ya se probaron arriba).
async function appAislada(t, opciones) {
  const mini = express();
  const paso = (req, res, next) => next();
  registrarRutasTableroVentas(mini, { obtenerSucursales: () => [{ id: 1, nombre: 'Ocosingo' }], requiereLogin: paso, permiso: paso,
    global: paso, ...opciones });
  const s = await new Promise(resolve => { const x = mini.listen(0, '127.0.0.1', () => resolve(x)); });
  t.after(() => new Promise(resolve => { s.closeAllConnections(); s.close(resolve); }));
  return `http://127.0.0.1:${s.address().port}`;
}

test('reloj inyectado: dos consultas iguales, centavos en texto o null', async t => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  crearRepositorioSicar(db);
  db.exec("INSERT INTO sicar_tiendas(sucursal_id) VALUES (1); INSERT INTO sicar_clientes(sucursal_id, cli_id, nombre) VALUES (1, '7', 'A')");
  db.exec(`INSERT INTO sicar_ventas (sucursal_id, ven_id, cli_id, fecha_local, estado, total_centavos, revision, hash)
    VALUES (1, '1', '7', '2026-12-03T12:00:00', 'vigente', 12000, '1', 'h')`);
  const url = await appAislada(t, { obtenerSqlite: () => db, reloj: () => new Date('2026-12-10T18:00:00.000Z') });
  const a = await pedir(null, RUTA, url);
  const b = await pedir(null, RUTA, url);
  assert.equal(a.status, 200, a.crudo);
  assert.equal(a.crudo, b.crudo);
  assert.equal(a.cache, 'no-store');
  assert.deepEqual([a.datos.mes, a.datos.parcial, a.datos.dia_corte, a.datos.consultado_en], ['2026-12', true, 10, '2026-12-10T18:00:00.000Z']);
  const oco = a.datos.tiendas[0];
  assert.equal(oco.venta_centavos, '12000');
  assert.equal(oco.comparaciones.anterior.referencia_centavos, null);
  const serie = await pedir(null, SERIE, url);
  assert.deepEqual([serie.datos.meses[0], serie.datos.meses[11]], ['2026-01', '2026-12']);
  // 1 de enero 02:00 UTC sigue siendo diciembre en la tienda.
  const noche = await appAislada(t, { obtenerSqlite: () => db, reloj: () => new Date('2027-01-01T02:00:00.000Z') });
  assert.equal((await pedir(null, RUTA, noche)).datos.mes, '2026-12');
});

test('error de consulta es 503 sin SQL ni importes; validación sigue siendo 400', async t => {
  const db = new Database(':memory:');
  crearRepositorioSicar(db);
  db.exec("INSERT INTO sicar_tiendas(sucursal_id) VALUES (1)");
  db.exec('DROP TABLE sicar_cortes_pagos');
  const errores = [];
  t.mock.method(console, 'error', (...args) => errores.push(args.join(' ')));
  const url = await appAislada(t, { obtenerSqlite: () => db });
  t.after(() => db.close());
  for (const ruta of [RUTA]) {
    const r = await pedir(null, ruta, url);
    assert.equal(r.status, 503, r.crudo);
    assert.equal(r.cache, 'no-store');
    assert.ok(!/SELECT|sqlite|sicar_|no such|centavos/i.test(r.crudo), r.crudo);
  }
  assert.equal((await pedir(null, `${RUTA}?mes=2026-13`, url)).status, 400);
  assert.ok(errores.some(e => e.includes('TABLERO_VENTAS_FALLO')));
  const sinBase = await appAislada(t, { obtenerSqlite: () => null });
  assert.equal((await pedir(null, RUTA, sinBase)).status, 503);
});
