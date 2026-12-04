/**
 * API del inventario del Tablero del Negocio (plan 2026-12-04, tarea 6), contra el servidor REAL:
 * solo quien tiene ver_tablero_negocio Y alcance global; ningún parámetro de tienda abre acceso; la consulta no escribe.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
process.env.DB_PATH = ':memory:';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'tablero-inventario-prueba';
process.env.NODE_ENV = 'test';
process.env.SENTRY_ENABLED = 'false';
const app = require('./server');
const { obtenerConexionSqlite } = require('./persistencia');
const { firmarToken } = require('./auth');
const { crearRol } = require('./roles');
const { sembrarCuentas } = require('./testHelpers');
const { fechaLocal } = require('./fechas');
const { crearRepositorioSicar } = require('./sicarRepositorio');
const { capturarFotoInventario, sumarDia } = require('./tableroInventarioFotos');
const { CRITERIO_SICAR4 } = require('./tableroInventario');

const sqlite = obtenerConexionSqlite();
const repo = crearRepositorioSicar(sqlite);
const RUTA = '/api/tablero-negocio/inventario';
const VECINOS = ['registrar_movimientos_cuenta', 'cancelar_movimientos_cuenta', 'capturar_saldo_banco', 'administrar_cuentas'];
let servidor, base;
const tokens = {};

before(async () => {
  const roles = {
    autorizado: crearRol(app.DB, { nombre: 'Contador inventario', permisos: ['ver_tablero_negocio', 'ver_todas_las_sucursales'],
      modulos: ['tablero_negocio'] }),
    sinPermiso: crearRol(app.DB, { nombre: 'Vecinos sin ver tablero', permisos: [...VECINOS, 'ver_todas_las_sucursales',
      'ver_existencias_sicar'], modulos: ['tablero_negocio'] }),
    sinGlobal: crearRol(app.DB, { nombre: 'Tablero sin alcance global', permisos: ['ver_tablero_negocio', ...VECINOS],
      modulos: ['tablero_negocio'] }),
    cajera: crearRol(app.DB, { nombre: 'Cajera inventario', permisos: ['ver_existencias_sicar', 'realizar_venta'], modulos: ['pos'] }),
  };
  let id = 700;
  const cuentas = [];
  for (const [clave, r] of Object.entries(roles)) {
    id += 1;
    cuentas.push({ id, rol_id: r.id, sucursal_id: 1 });
    tokens[clave] = firmarToken({ id, rol_id: r.id, sucursal_id: 1 });
  }
  sembrarCuentas(app, cuentas);
  await new Promise(resolve => { servidor = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${servidor.address().port}`;
});
after(async () => {
  servidor?.closeAllConnections();
  if (servidor) await new Promise(resolve => servidor.close(resolve));
  sqlite.close();
});

async function pedir(quien, ruta) {
  const res = await fetch(`${base}${ruta}`, { headers: quien ? { Authorization: `Bearer ${tokens[quien]}` } : {} });
  const crudo = await res.text();
  return { status: res.status, crudo, datos: crudo ? JSON.parse(crudo) : null, cache: res.headers.get('cache-control') };
}

const IVA = { imp_id: '1', tasa: '16.000000', tras: 1, status: 1, tipo_factor: 'Tasa' };
function sembrarOcosingo() {
  const capturado = new Date(Date.now() - 60000).toISOString();
  repo.aplicarLote({ sucursalId: 1, hash: 'rutas-1', lote: { batch_id: 'rutas-1', sequence: repo.estado(1).siguiente_secuencia,
    mapping_version: 'v1', captured_at: capturado, inventario_agente: { version: '1.1.0' }, clientes: [], ventas: [],
    existencias: [{ art_id: '7', existencia: '1.5000',
      costo: { estado: 'disponible', pre_compra_prom: '150.125', precio_compra: null, impuestos: [IVA] } },
    { art_id: '8', existencia: '2.0000', costo: { estado: 'disponible', pre_compra_prom: '0', precio_compra: '0.000', impuestos: [IVA] } }] } });
  repo.guardarLlave({ key_id: '11111111-1111-4111-8111-111111111111', sucursal_id: 1, secreto_hash: 'f'.repeat(64),
    creada: capturado, actor: '1' });
}

test('sin sesión es 401', async () => {
  assert.equal((await pedir(null, RUTA)).status, 401);
  assert.equal((await pedir(null, `${RUTA}/historial`)).status, 401);
});

test('sin ver_tablero_negocio es 403 aunque tenga permisos vecinos y alcance global', async () => {
  for (const ruta of [RUTA, `${RUTA}/historial`]) {
    const r = await pedir('sinPermiso', ruta);
    assert.equal(r.status, 403, ruta);
    assert.match(r.datos.error, /ver_tablero_negocio/);
    assert.equal((await pedir('cajera', ruta)).status, 403, ruta);
  }
});

test('con el permiso pero sin alcance global es 403, y ?sucursal_id no abre acceso', async () => {
  for (const ruta of [RUTA, `${RUTA}?sucursal_id=1`, `${RUTA}/historial?sucursal_id=1`]) {
    const r = await pedir('sinGlobal', ruta);
    assert.equal(r.status, 403, ruta);
    assert.match(r.datos.error, /alcance global/);
  }
});

test('el autorizado ve todas las tiendas, la sin agente incluida, con dinero exacto en texto y sin escribir historia', async () => {
  sembrarOcosingo();
  const fotosAntes = sqlite.prepare('SELECT count(*) n FROM sicar_inventario_fotos').get().n;
  const r = await pedir('autorizado', `${RUTA}?sucursal_id=2`);
  assert.equal(r.status, 200, r.crudo);
  assert.equal(r.cache, 'no-store');
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_inventario_fotos').get().n, fotosAntes, 'consultar no crea fotos');
  const d = r.datos;
  assert.equal(d.fecha, fechaLocal(new Date()));
  assert.equal(d.criterio, 'sicar4-sin-iva-v1');
  assert.deepEqual(d.tiendas.map(t => t.sucursal_id), [1, 2, 3, 4, 6]);
  assert.deepEqual(d.virtuales.map(t => t.sucursal_id), [5]);
  const oco = d.tiendas[0];
  assert.equal(oco.piezas_diezmilesimas, '35000');
  assert.equal(oco.subtotal_centavos, '26122', '150.125 × 1.16 × 1.5 = 261.2175');
  assert.equal(oco.total_centavos, null, 'el costo cero deja la tienda pendiente');
  assert.deepEqual([oco.sin_costo, oco.costo_cero], [1, 1]);
  const yajalon = d.tiendas[1];
  assert.deepEqual([yajalon.estado, yajalon.piezas_diezmilesimas, yajalon.subtotal_centavos], ['sin_datos', null, null]);
  assert.equal(d.total.total_centavos, null);
  assert.equal(d.total.subtotal_centavos, '26122');
  assert.ok(!/secreto|key_id|llave|impuestos|1111111/.test(r.crudo), 'no expone llaves ni impuestos crudos');
  assert.equal(oco.comparacion.disponible, false);
});

test('la comparación usa la foto del último día del mes anterior, con su fecha de cálculo', async () => {
  const hoy = fechaLocal(new Date());
  const cierre = sumarDia(`${hoy.slice(0, 7)}-01`, -1);
  // 23:00 de Chiapas del último día del mes anterior.
  capturarFotoInventario({ repo: repo.inventario, sucursales: app.DB.pos.sucursales, ahora: new Date(`${cierre}T23:00:00-06:00`),
    criterioConfirmado: CRITERIO_SICAR4 });
  const r = await pedir('autorizado', RUTA);
  const oco = r.datos.tiendas[0];
  assert.equal(oco.comparacion.disponible, false, 'la tienda actual está incompleta: no hay porcentaje inventado');
  assert.equal(oco.comparacion.motivo, 'actual_incompleto');
  assert.equal(r.datos.cierre_anterior.fecha, cierre);
  assert.equal(r.datos.total.comparacion.disponible, false);
});

test('historial: serie diaria con huecos, rango validado y orden estable', async () => {
  const hoy = fechaLocal(new Date());
  const desde = sumarDia(hoy, -40);
  const r = await pedir('autorizado', `${RUTA}/historial?desde=${desde}&hasta=${hoy}`);
  assert.equal(r.status, 200, r.crudo);
  assert.equal(r.datos.fechas.length, 41);
  assert.equal(r.datos.fechas[0], desde);
  assert.deepEqual(r.datos.tiendas.map(t => t.sucursal_id), [1, 2, 3, 4, 6]);
  const serie = r.datos.series.find(s => s.sucursal_id === 1);
  assert.equal(serie.puntos[1], null, 'un día sin foto es un hueco, no un cero');
  assert.equal(r.datos.total.puntos.length, 41);
  const sinParametros = await pedir('autorizado', `${RUTA}/historial`);
  assert.equal(sinParametros.status, 200);
  assert.equal(sinParametros.datos.fechas.at(-1), hoy);
  for (const consulta of [`desde=${hoy}`, 'desde=2026-02-30&hasta=2026-03-01', 'desde=2026-03-02&hasta=2026-03-01',
    'desde=2025-01-01&hasta=2026-01-02', 'desde=hoy&hasta=2026-01-01', 'desde=2026-01-01&hasta=2026-01-02&desde=2026-01-01']) {
    assert.equal((await pedir('autorizado', `${RUTA}/historial?${consulta}`)).status, 400, consulta);
  }
  assert.equal((await pedir('autorizado', `${RUTA}/historial?desde=2025-01-02&hasta=2026-01-02`)).status, 200, '366 días sí');
});
