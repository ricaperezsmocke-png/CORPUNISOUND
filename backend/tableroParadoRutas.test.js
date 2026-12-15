/**
 * API de dinero parado del Tablero del Negocio (plan 2026-12-15, tarea 4), contra el servidor REAL:
 * solo quien tiene ver_tablero_negocio Y alcance global; ningún ?sucursal_id ni caja abre acceso; consultar no escribe.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
process.env.DB_PATH = ':memory:';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'tablero-parado-prueba';
process.env.NODE_ENV = 'test';
process.env.SENTRY_ENABLED = 'false';
const app = require('./server');
const { obtenerConexionSqlite } = require('./persistencia');
const { firmarToken } = require('./auth');
const { crearRol } = require('./roles');
const { sembrarCuentas } = require('./testHelpers');
const { fechaLocal } = require('./fechas');
const { crearRepositorioSicar } = require('./sicarRepositorio');
const { sumarDia } = require('./tableroInventarioFotos');

const sqlite = obtenerConexionSqlite();
const repo = crearRepositorioSicar(sqlite);
const RUTA = '/api/tablero-negocio/inventario/parado';
const VECINOS = ['registrar_movimientos_cuenta', 'cancelar_movimientos_cuenta', 'capturar_saldo_banco', 'administrar_cuentas'];
const IVA = { imp_id: '1', tasa: '16.000000', tras: 1, status: 1, tipo_factor: 'Tasa' };
let servidor, base;
const tokens = {};

function sembrarOcosingo() {
  const capturado = new Date(Date.now() - 60000).toISOString();
  repo.aplicarLote({ sucursalId: 1, hash: 'parado-1', lote: { batch_id: 'parado-1', sequence: repo.estado(1).siguiente_secuencia,
    mapping_version: 'v1', captured_at: capturado, inventario_agente: { version: '1.1.0' }, clientes: [], ventas: [],
    existencias: [{ art_id: '7', existencia: '1.5000',
      costo: { estado: 'disponible', pre_compra_prom: '150.125', precio_compra: null, impuestos: [IVA] } }] } });
  // Venta de cliente vieja del artículo 7, a 200 días de hoy (fecha local de la tienda).
  const fecha = `${sumarDia(fechaLocal(new Date()), -200)}T12:00:00`;
  sqlite.prepare('INSERT OR IGNORE INTO sicar_clientes(sucursal_id, cli_id, nombre) VALUES (1, ?, ?)').run('900', 'Cliente 900');
  sqlite.prepare(`INSERT INTO sicar_ventas (sucursal_id, ven_id, cli_id, fecha_local, estado, total_centavos, revision, hash)
    VALUES (1, '9001', '900', ?, 'vigente', 10000, '1', 'h')`).run(fecha);
  sqlite.prepare(`INSERT INTO sicar_detalles (sucursal_id, ven_id, art_id, renglon, descripcion, cantidad, precio_con, precio_sin,
    importe_centavos, descuento_centavos) VALUES (1, '9001', '7', 0, 'Artículo', '1.0000', '0', '0', 10000, 0)`).run();
}

before(async () => {
  const roles = {
    autorizado: crearRol(app.DB, { nombre: 'Contador parado', permisos: ['ver_tablero_negocio', 'ver_todas_las_sucursales'],
      modulos: ['tablero_negocio'] }),
    sinPermiso: crearRol(app.DB, { nombre: 'Vecinos sin ver tablero parado', permisos: [...VECINOS, 'ver_todas_las_sucursales',
      'ver_existencias_sicar'], modulos: ['tablero_negocio'] }),
    sinGlobal: crearRol(app.DB, { nombre: 'Tablero parado sin global', permisos: ['ver_tablero_negocio', ...VECINOS],
      modulos: ['tablero_negocio'] }),
    cajera: crearRol(app.DB, { nombre: 'Cajera parado', permisos: ['ver_existencias_sicar', 'realizar_venta'], modulos: ['pos'] }),
  };
  let id = 800;
  const cuentas = [];
  for (const [clave, r] of Object.entries(roles)) {
    id += 1;
    cuentas.push({ id, rol_id: r.id, sucursal_id: 1 });
    tokens[clave] = firmarToken({ id, rol_id: r.id, sucursal_id: 1 });
  }
  sembrarCuentas(app, cuentas);
  sembrarOcosingo();
  await new Promise(resolve => { servidor = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${servidor.address().port}`;
});
after(async () => {
  servidor?.closeAllConnections();
  if (servidor) await new Promise(resolve => servidor.close(resolve));
  sqlite.close();
});

async function pedir(quien, ruta) {
  const headers = quien ? { Authorization: `Bearer ${tokens[quien]}`, 'x-sucursal-id': '1' } : {};
  const res = await fetch(`${base}${ruta}`, { headers });
  const crudo = await res.text();
  return { status: res.status, crudo, datos: crudo ? JSON.parse(crudo) : null, cache: res.headers.get('cache-control') };
}

const RUTAS = [RUTA, `${RUTA}/1`, `${RUTA}?sucursal_id=1&caja_id=1`, `${RUTA}/1?sucursal_id=1&caja_id=1`];

test('sin sesion 401, cajera vecinos y sin global 403', async () => {
  for (const ruta of RUTAS) {
    assert.equal((await pedir(null, ruta)).status, 401, ruta);
    const vecinos = await pedir('sinPermiso', ruta);
    assert.equal(vecinos.status, 403, ruta);
    assert.match(vecinos.datos.error, /ver_tablero_negocio/);
    assert.equal((await pedir('cajera', ruta)).status, 403, ruta);
    const sinGlobal = await pedir('sinGlobal', ruta);
    assert.equal(sinGlobal.status, 403, ruta);
    assert.match(sinGlobal.datos.error, /alcance global/);
  }
});

test('resumen sin detalle', async () => {
  const r = await pedir('autorizado', `${RUTA}?sucursal_id=2`);
  assert.equal(r.status, 200, r.crudo);
  assert.equal(r.cache, 'no-store');
  const d = r.datos;
  assert.equal(d.fecha, fechaLocal(new Date()));
  assert.deepEqual(d.tiendas.map(t => t.sucursal_id), [1, 2, 3, 4, 6], 'MercadoLibre no aparece');
  for (const t of d.tiendas) assert.ok(!('articulos' in t), `tienda ${t.sucursal_id} sin articulos`);
  const oco = d.tiendas[0];
  assert.equal(oco.grupos['180'].articulos, 1);
  assert.equal(oco.grupos['180'].valor_centavos, '26122', '150.125 × 1.16 × 1.5');
  assert.equal(oco.grupos['90'].articulos, 0);
  assert.equal(d.tiendas[1].estado, 'sin_datos');
  assert.equal(d.tiendas[1].total.valor_centavos, null, 'sin datos nunca es $0');
  assert.ok(!/impuestos|secreto|llave/.test(r.crudo));
});

test('detalle de una tienda', async () => {
  const r = await pedir('autorizado', `${RUTA}/1?sucursal_id=2`);
  assert.equal(r.status, 200, r.crudo);
  assert.equal(r.cache, 'no-store');
  assert.equal(r.datos.sucursal_id, 1);
  assert.equal(r.datos.fecha, fechaLocal(new Date()));
  assert.equal(r.datos.articulos.length, 1);
  assert.equal(r.datos.articulos[0].art_id, '7');
  assert.equal(r.datos.articulos[0].dias_parado, 200);
  assert.equal(r.datos.articulos[0].al_menos, false);
  assert.equal(r.datos.articulos[0].valor_centavos, '26122');
  const abc = await pedir('autorizado', `${RUTA}/abc`);
  assert.equal(abc.status, 400);
  assert.equal(abc.cache, 'no-store');
  for (const ruta of [`${RUTA}/1.5`, `${RUTA}/x1`]) assert.equal((await pedir('autorizado', ruta)).status, 400, ruta);
  for (const ruta of [`${RUTA}/5`, `${RUTA}/99`, `${RUTA}/0`, `${RUTA}/-1`]) assert.equal((await pedir('autorizado', ruta)).status, 404, ruta);
  const cedis = await pedir('autorizado', `${RUTA}/6`);
  assert.equal(cedis.status, 200, 'CEDIS sí entra');
  assert.equal(cedis.datos.sucursal_id, 6);
});

test('consultar no escribe', async () => {
  const antes = sqlite.prepare('SELECT total_changes() n').get().n;
  assert.equal((await pedir('autorizado', RUTA)).status, 200);
  assert.equal((await pedir('autorizado', `${RUTA}/1`)).status, 200);
  assert.equal(sqlite.prepare('SELECT total_changes() n').get().n, antes);
});

test('una excepcion responde 503 sin detalles internos', async () => {
  const express = require('express');
  const { registrarRutasTableroParado } = require('./tableroParadoRutas');
  const mini = express();
  const pasa = (req, res, next) => next();
  registrarRutasTableroParado(mini, { obtenerSqlite: () => sqlite, repo: () => { throw new Error('repo caído'); },
    obtenerSucursales: () => app.DB.pos.sucursales, requiereLogin: pasa, permiso: pasa, global: pasa });
  const srv = await new Promise(resolve => { const s = mini.listen(0, '127.0.0.1', () => resolve(s)); });
  const errorOriginal = console.error;
  const registros = [];
  console.error = (...a) => registros.push(a);
  try {
    for (const ruta of [RUTA, `${RUTA}/1`]) {
      const res = await fetch(`http://127.0.0.1:${srv.address().port}${ruta}`);
      assert.equal(res.status, 503, ruta);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await res.json(), { error: 'No se pudo calcular el dinero parado. Intenta de nuevo.' });
    }
  } finally {
    console.error = errorOriginal;
    srv.closeAllConnections();
    await new Promise(resolve => srv.close(resolve));
  }
  assert.equal(registros.length, 2);
  assert.equal(registros[0][0], 'TABLERO_PARADO_FALLO');
});
