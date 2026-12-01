const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const backend = createRequire(path.resolve(__dirname, '../backend/package.json'));
const Database = backend('better-sqlite3');
const { crearRepositorioSicar } = require('../backend/sicarRepositorio');
const { crearLlaveSicar } = require('../backend/sicarIngesta');
const { registrarAgenteSicar } = require('../backend/sicarRutas');
const { enviarPendiente } = require('./envio');
const { ejecutar } = require('./corrida');
const { cargar, guardar, inicial } = require('./estado');

test('San Cristóbal recupera ventas excluidas, de mostrador y nunca recibidas con su cliente real', async t => {
  const { sobre, venta } = require('./formato');
  const { validarLoteSicar, hashSicar } = require('../backend/sicarIngesta');
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  const repo = crearRepositorioSicar(sqlite);
  crearLlaveSicar(repo, 3, 961);
  const ahora = new Date('2026-10-15T03:00:00Z');
  const filas = ['7', '8', '9'].map(ven_id => ({ ven_id, cli_id: ven_id === '8' ? '3' : '2',
    fecha: '2015-01-01 10:00:00', status: ven_id === '8' ? -1 : 1, total: '10' }));
  const clientes = ['2', '3'].map(cli_id => ({ cli_id, nombre: 'Cliente real' }));
  const detalles = filas.map(v => ({ ven_id: v.ven_id, art_id: '8', descripcion: 'Cuerda', cantidad: '1',
    precioCon: '10', precioSin: '10', importeCon: '10', descTotal: '0' }));
  function aplicar(lote) {
    validarLoteSicar(lote);
    return repo.aplicarLote({ sucursalId: 3, lote, hash: hashSicar(JSON.stringify(lote)) });
  }
  const anterior = sobre('1', 'historico', ahora);
  anterior.clientes = [{ cli_id: '42', nombre: 'Anterior' }];
  anterior.ventas = [venta(filas[0], anterior.clientes[0], [detalles[0]], false)];
  aplicar(anterior);
  const publico = sobre('2', 'historico', ahora);
  publico.ventas = [{ ven_id: '7', estado: 'excluida' }];
  publico.mostrador = [{ ven_id: '8', fecha_local: '2015-01-01T10:00:00', estado: 'vigente', total: '10.00',
    detalle: [{ art_id: '8', cantidad: '1.0000', importe_con: '10.00', descuento_total: '0.00' }] }];
  aplicar(publico);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sicar-reparacion-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const archivo = path.join(dir, 'estado.json');
  await guardar(archivo, { ...inicial(), siguiente_secuencia: '3', ven_id: '900' });
  await ejecutar(archivo, { publicos: ['1'] }, { reenviarClientes: ['2', '3'], reloj: () => ahora.getTime(),
    esperar: async () => {}, fuente: { tamano: 100, validar: async () => {}, clientesIds: async () => clientes,
      ventasClientes: async (ids, cursor) => cursor === '0' ? { filas, clientes, detalles } : { filas: [], clientes: [], detalles: [] } },
    fetch: async (_, { body }) => ({ status: 200, json: async () => aplicar(JSON.parse(body)) }) });
  assert.deepEqual(sqlite.prepare('SELECT ven_id, cli_id, estado FROM sicar_ventas ORDER BY ven_id').all(), [
    { ven_id: '7', cli_id: '2', estado: 'vigente' }, { ven_id: '8', cli_id: '3', estado: 'cancelada' },
    { ven_id: '9', cli_id: '2', estado: 'vigente' },
  ]);
  assert.equal(repo.listarMostrador().length, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM sicar_detalles').get().n, 3);
  assert.equal((await cargar(archivo)).ven_id, '900');
});

test('agente → ruta real → SQLite en memoria: repetidos, ACK perdido, cancelación y exclusión', async t => {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  const repo = crearRepositorioSicar(sqlite);
  const llave = crearLlaveSicar(repo, 1, 961).llave;
  let ruta;
  registrarAgenteSicar({ use: (prefijo, handler) => {
    assert.equal(prefijo, '/api/integraciones/sicar'); ruta = handler;
  } }, { repo, mantenimiento: { estaActivo: () => false } });
  // Solo el transporte es un doble: autentica, parsea y aplica la ruta REAL sin abrir red.
  function transportar(_, opciones) {
    return new Promise(resolve => {
      const req = Readable.from([Buffer.from(opciones.body, 'utf8')]);
      Object.assign(req, { method: 'POST', path: '/v1/lotes', socket: { remoteAddress: '127.0.0.1' },
        headers: { authorization: opciones.headers.Authorization, 'content-type': opciones.headers['Content-Type'] } });
      const res = new EventEmitter();
      res.set = () => res;
      res.status = status => { res.codigo = status; return res; };
      res.json = datos => { res.emit('close'); resolve({ status: res.codigo, json: async () => datos }); };
      ruta(req, res);
    });
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sicar-integracion-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const archivo = path.join(dir, 'estado.json');
  await guardar(archivo, { ...inicial(), fase: 'incremental' });
  let status = 1, publico = false;
  const pagina = () => ({ filas: [{ ven_id: '88020', cli_id: publico ? '1' : '4501', fecha: '2015-01-01 10:00:00', status, total: '30.00' }],
    clientes: [{ cli_id: publico ? '1' : '4501', nombre: publico ? 'PÚBLICO EN GENERAL' : 'José Peña' }],
    detalles: ['10', '20'].map((importe, i) => ({ ven_id: '88020', art_id: '8', clave: null,
      descripcion: i ? 'Segundo renglón' : 'Primer renglón', cantidad: '1', precioCon: importe,
      precioSin: '0', importeCon: importe, descTotal: '0' })) });
  const fuente = { tamano: 100, validar: async () => {}, tope: async () => '88020',
    ventas: async cursor => cursor === '0' ? pagina() : { filas: [], clientes: [], detalles: [] },
    porIds: async () => pagina(), historial: async () => [], clientesIds: async () => [] };
  const cuerpos = [];
  let perderACK = true;
  const deps = { fuente, esperar: async () => {}, reloj: () => Date.parse('2026-10-15T03:00:00Z'),
    fetch: async (url, opciones) => {
      cuerpos.push(opciones.body);
      const respuesta = await transportar(url, opciones);
      assert.equal(respuesta.status, 200, JSON.stringify(await respuesta.json()));
      if (perderACK) { perderACK = false; throw new Error('ACK perdido'); }
      return respuesta;
    } };
  await ejecutar(archivo, { llave }, deps);
  assert.equal(cuerpos[0], cuerpos[1]);
  assert.equal((await cargar(archivo)).ven_id, '88020');
  assert.equal(sqlite.prepare('SELECT nombre FROM sicar_clientes').get().nombre, 'José Peña');
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_ventas').get().n, 1);
  assert.deepEqual(sqlite.prepare('SELECT renglon, art_id, importe_centavos FROM sicar_detalles ORDER BY renglon').all(), [
    { renglon: 0, art_id: '8', importe_centavos: 1000 }, { renglon: 1, art_id: '8', importe_centavos: 2000 },
  ]);
  status = -1;
  fuente.historial = async cursor => cursor === '0' ? [{ his_id: '1', tabla: 'Venta', movimiento: 2, referencia: '88020' }] : [];
  const config = { llave, historial: { columna_referencia: 'referencia_real' } };
  await ejecutar(archivo, config, deps);
  assert.equal(sqlite.prepare('SELECT estado FROM sicar_ventas').get().estado, 'cancelada');
  publico = true;
  fuente.historial = async cursor => cursor === '1' ? [{ his_id: '2', tabla: 'Venta', movimiento: 2, referencia: '88020' }] : [];
  await ejecutar(archivo, config, deps);
  assert.equal(sqlite.prepare('SELECT estado FROM sicar_ventas').get().estado, 'excluida');
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_detalles').get().n, 0);
  assert.equal(cuerpos.some(c => c.includes('PÚBLICO')), false);
});

test('agente → ruta real: la lista de proveedores entra a sicar_proveedores y un nombre raro se salta', async t => {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  const repo = crearRepositorioSicar(sqlite);
  const llave = crearLlaveSicar(repo, 1, 961).llave;
  let ruta;
  registrarAgenteSicar({ use: (_, handler) => { ruta = handler; } }, { repo, mantenimiento: { estaActivo: () => false } });
  const transportar = (_, opciones) => new Promise(resolve => {
    const req = Readable.from([Buffer.from(opciones.body, 'utf8')]);
    Object.assign(req, { method: 'POST', path: '/v1/lotes', socket: { remoteAddress: '127.0.0.1' },
      headers: { authorization: opciones.headers.Authorization, 'content-type': opciones.headers['Content-Type'] } });
    const res = new EventEmitter();
    res.set = () => res;
    res.status = status => { res.codigo = status; return res; };
    res.json = datos => { res.emit('close'); resolve({ status: res.codigo, json: async () => datos }); };
    ruta(req, res);
  });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sicar-proveedores-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const archivo = path.join(dir, 'estado.json');
  await guardar(archivo, { ...inicial(), fase: 'incremental' });
  const vacia = async () => ({ filas: [], clientes: [], detalles: [] });
  const filas = [{ prv_id: '7', nombre: ' Casa Veerkamp ' }, { prv_id: '8', nombre: '  ' }, { prv_id: '9', nombre: 'Fender México' }];
  const fuente = { tamano: 100, proveedoresDisponibles: true, validar: async () => {}, tope: async () => '0',
    ventas: vacia, porIds: vacia, historial: async () => [], clientesIds: async () => [],
    proveedores: async cursor => filas.filter(p => BigInt(p.prv_id) > BigInt(cursor)) };
  const mensajes = [];
  await ejecutar(archivo, { llave, proveedores: true }, { fuente, esperar: async () => {}, log: m => mensajes.push(m),
    reloj: () => Date.parse('2026-10-15T03:00:00Z'), fetch: async (url, opciones) => {
      const respuesta = await transportar(url, opciones);
      assert.equal(respuesta.status, 200, JSON.stringify(await respuesta.json()));
      return respuesta;
    } });
  assert.ok(mensajes.includes('PROVEEDOR_OMITIDO'));
  assert.deepEqual(sqlite.prepare('SELECT sucursal_id, prv_id, nombre FROM sicar_proveedores ORDER BY prv_id').all(),
    [{ sucursal_id: 1, prv_id: '7', nombre: 'Casa Veerkamp' }, { sucursal_id: 1, prv_id: '9', nombre: 'Fender México' }]);
  assert.equal((await cargar(archivo)).proveedores_dia, '2026-10-14');
});

test('agente → ruta real: un lote de existencias entra a sicar_existencias en diezmilesimas y el null la borra', async t => {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  const repo = crearRepositorioSicar(sqlite);
  const llave = crearLlaveSicar(repo, 1, 961).llave;
  let ruta;
  registrarAgenteSicar({ use: (_, handler) => { ruta = handler; } }, { repo, mantenimiento: { estaActivo: () => false } });
  const transportar = (_, opciones) => new Promise(resolve => {
    const req = Readable.from([Buffer.from(opciones.body, 'utf8')]);
    Object.assign(req, { method: 'POST', path: '/v1/lotes', socket: { remoteAddress: '127.0.0.1' },
      headers: { authorization: opciones.headers.Authorization, 'content-type': opciones.headers['Content-Type'] } });
    const res = new EventEmitter();
    res.set = () => res;
    res.status = status => { res.codigo = status; return res; };
    res.json = datos => { res.emit('close'); resolve({ status: res.codigo, json: async () => datos }); };
    ruta(req, res);
  });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sicar-existencias-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const archivo = path.join(dir, 'estado.json');
  const enviar = async (sequence, existencias) => {
    const bytes = JSON.stringify({ schema_version: 1, mapping_version: 'ocosingo-f0-v1', batch_id: crypto.randomUUID(), sequence,
      captured_at: '2026-10-15T03:00:00Z', mode: 'incremental', window: { from: '2026-10-14T00:00:00-06:00', to: '2026-10-15T00:00:00-06:00' },
      clientes: [], ventas: [], existencias });
    const estado = { ...inicial(), fase: 'incremental', siguiente_secuencia: sequence, pendiente: { bytes, cambios: {} } };
    await guardar(archivo, estado);
    return enviarPendiente(archivo, estado, { llave }, { fetch: transportar, esperar: async () => {}, reloj: () => 1 });
  };
  assert.equal(await enviar('1', [{ art_id: '7', existencia: '-1.5000' }, { art_id: '8', existencia: '12.0000' }]), true);
  assert.deepEqual(repo.listarExistencias().map(f => [f.art_id, f.existencia_diezmilesimas]), [['7', -15000], ['8', 120000]]);
  assert.equal(await enviar('2', [{ art_id: '7', existencia: null }]), true);
  assert.deepEqual(repo.listarExistencias().map(f => f.art_id), ['8']);
});

test('agente → ruta real: un lote de cortes entra a sicar_cortes con sus pagos y cobros en centavos', async t => {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  const repo = crearRepositorioSicar(sqlite);
  const llave = crearLlaveSicar(repo, 1, 961).llave;
  let ruta;
  registrarAgenteSicar({ use: (_, handler) => { ruta = handler; } }, { repo, mantenimiento: { estaActivo: () => false } });
  const transportar = (_, opciones) => new Promise(resolve => {
    const req = Readable.from([Buffer.from(opciones.body, 'utf8')]);
    Object.assign(req, { method: 'POST', path: '/v1/lotes', socket: { remoteAddress: '127.0.0.1' },
      headers: { authorization: opciones.headers.Authorization, 'content-type': opciones.headers['Content-Type'] } });
    const res = new EventEmitter();
    res.set = () => res;
    res.status = status => { res.codigo = status; return res; };
    res.json = datos => { res.emit('close'); resolve({ status: res.codigo, json: async () => datos }); };
    ruta(req, res);
  });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sicar-cortes-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const archivo = path.join(dir, 'estado.json');
  const cortes = [{ cor_id: '5', caj_id: '2', fecha_local: '2026-10-22T20:15:00', usu_id: '3', contado: '100.00', calculado: '100.33',
    diferencia: '-0.33', retiro: '0.00', pagos: [{ tpa_id: '1', contado: '100.00', calculado: '100.33', diferencia: '-0.33', retiro: '0.00' }],
    cobros: [{ usu_id: '3', ventas: 2, total: '100.33', canceladas: 0, total_canceladas: '0.00' }] }];
  const bytes = JSON.stringify({ schema_version: 1, mapping_version: 'ocosingo-f0-v1', batch_id: crypto.randomUUID(), sequence: '1',
    captured_at: '2026-10-15T03:00:00Z', mode: 'incremental', window: { from: '2026-10-14T00:00:00-06:00', to: '2026-10-15T00:00:00-06:00' },
    clientes: [], ventas: [], cortes });
  const estado = { ...inicial(), fase: 'incremental', siguiente_secuencia: '1', pendiente: { bytes, cambios: {} } };
  await guardar(archivo, estado);
  assert.equal(await enviarPendiente(archivo, estado, { llave }, { fetch: transportar, esperar: async () => {}, reloj: () => 1 }), true);
  assert.deepEqual(repo.listarCortes().map(c => [c.cor_id, c.usu_id, c.diferencia_centavos]), [['5', '3', -33]]);
  assert.deepEqual(sqlite.prepare('SELECT tpa_id, calculado_centavos FROM sicar_cortes_pagos').all(), [{ tpa_id: '1', calculado_centavos: 10033 }]);
});

test('agente → ruta real: un lote de mostrador entra a sicar_ventas_mostrador en centavos sin tocar sicar_ventas', async t => {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  const repo = crearRepositorioSicar(sqlite);
  const llave = crearLlaveSicar(repo, 1, 961).llave;
  let ruta;
  registrarAgenteSicar({ use: (_, handler) => { ruta = handler; } }, { repo, mantenimiento: { estaActivo: () => false } });
  const transportar = (_, opciones) => new Promise(resolve => {
    const req = Readable.from([Buffer.from(opciones.body, 'utf8')]);
    Object.assign(req, { method: 'POST', path: '/v1/lotes', socket: { remoteAddress: '127.0.0.1' },
      headers: { authorization: opciones.headers.Authorization, 'content-type': opciones.headers['Content-Type'] } });
    const res = new EventEmitter();
    res.set = () => res;
    res.status = status => { res.codigo = status; return res; };
    res.json = datos => { res.emit('close'); resolve({ status: res.codigo, json: async () => datos }); };
    ruta(req, res);
  });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sicar-mostrador-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const archivo = path.join(dir, 'estado.json');
  const mostrador = [{ ven_id: '31', fecha_local: '2026-10-22T20:15:00', estado: 'vigente', total: '100.33',
    detalle: [{ art_id: '7', cantidad: '2.0000', importe_con: '100.33', descuento_total: '0.00' }] }];
  const bytes = JSON.stringify({ schema_version: 1, mapping_version: 'ocosingo-f0-v1', batch_id: crypto.randomUUID(), sequence: '1',
    captured_at: '2026-10-15T03:00:00Z', mode: 'incremental', window: { from: '2026-10-14T00:00:00-06:00', to: '2026-10-15T00:00:00-06:00' },
    clientes: [], ventas: [], mostrador });
  const estado = { ...inicial(), fase: 'incremental', siguiente_secuencia: '1', pendiente: { bytes, cambios: {} } };
  await guardar(archivo, estado);
  assert.equal(await enviarPendiente(archivo, estado, { llave }, { fetch: transportar, esperar: async () => {}, reloj: () => 1 }), true);
  assert.deepEqual(repo.listarMostrador().map(f => [f.ven_id, f.estado, f.total_centavos]), [['31', 'vigente', 10033]]);
  assert.deepEqual(sqlite.prepare('SELECT art_id, cantidad, importe_centavos FROM sicar_detalles_mostrador').all(),
    [{ art_id: '7', cantidad: '2.0000', importe_centavos: 10033 }]);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM sicar_ventas').get().n, 0);
});

test('agente → ruta real: un lote de traspasos entra a sicar_traspasos con su detalle en centavos', async t => {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  const repo = crearRepositorioSicar(sqlite);
  const llave = crearLlaveSicar(repo, 1, 961).llave;
  let ruta;
  registrarAgenteSicar({ use: (_, handler) => { ruta = handler; } }, { repo, mantenimiento: { estaActivo: () => false } });
  const transportar = (_, opciones) => new Promise(resolve => {
    const req = Readable.from([Buffer.from(opciones.body, 'utf8')]);
    Object.assign(req, { method: 'POST', path: '/v1/lotes', socket: { remoteAddress: '127.0.0.1' },
      headers: { authorization: opciones.headers.Authorization, 'content-type': opciones.headers['Content-Type'] } });
    const res = new EventEmitter();
    res.set = () => res;
    res.status = status => { res.codigo = status; return res; };
    res.json = datos => { res.emit('close'); resolve({ status: res.codigo, json: async () => datos }); };
    ruta(req, res);
  });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sicar-traspasos-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const archivo = path.join(dir, 'estado.json');
  const traspasos = [{ tra_id: '41', folio: 'T-41', suc_origen: '1', suc_destino: '2', fecha: '2026-10-22', estado: 'recibido',
    fecha_aplicado: '2026-10-23T09:30:00', fecha_cancelado: null, total: '100.33',
    detalle: [{ art_id: '7', cantidad: '2.0000', precio_sin: '50.00', precio_con: '58.00' }] }];
  const bytes = JSON.stringify({ schema_version: 1, mapping_version: 'ocosingo-f0-v1', batch_id: crypto.randomUUID(), sequence: '1',
    captured_at: '2026-10-15T03:00:00Z', mode: 'incremental', window: { from: '2026-10-14T00:00:00-06:00', to: '2026-10-15T00:00:00-06:00' },
    clientes: [], ventas: [], traspasos });
  const estado = { ...inicial(), fase: 'incremental', siguiente_secuencia: '1', pendiente: { bytes, cambios: {} } };
  await guardar(archivo, estado);
  assert.equal(await enviarPendiente(archivo, estado, { llave }, { fetch: transportar, esperar: async () => {}, reloj: () => 1 }), true);
  assert.deepEqual(repo.listarTraspasos().map(f => [f.tra_id, f.estado, f.total_centavos]), [['41', 'recibido', 10033]]);
  assert.deepEqual(sqlite.prepare('SELECT art_id, cantidad, precio_con_centavos FROM sicar_traspasos_detalle').all(),
    [{ art_id: '7', cantidad: '2.0000', precio_con_centavos: 5800 }]);
});

test('agente → ruta real: un traspaso de mas de 500 renglones llega como omitido y sale en la consulta de traspasos', async t => {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  const repo = crearRepositorioSicar(sqlite);
  const llave = crearLlaveSicar(repo, 1, 961).llave;
  let ruta;
  registrarAgenteSicar({ use: (_, handler) => { ruta = handler; } }, { repo, mantenimiento: { estaActivo: () => false } });
  const transportar = (_, opciones) => new Promise(resolve => {
    const req = Readable.from([Buffer.from(opciones.body, 'utf8')]);
    Object.assign(req, { method: 'POST', path: '/v1/lotes', socket: { remoteAddress: '127.0.0.1' },
      headers: { authorization: opciones.headers.Authorization, 'content-type': opciones.headers['Content-Type'] } });
    const res = new EventEmitter();
    res.set = () => res;
    res.status = status => { res.codigo = status; return res; };
    res.json = datos => { res.emit('close'); resolve({ status: res.codigo, json: async () => datos }); };
    ruta(req, res);
  });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sicar-omitidos-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const archivo = path.join(dir, 'estado.json');
  await guardar(archivo, { ...inicial(), fase: 'incremental' });
  const fila = n => ({ tra_id: String(n), folio: `T-${n}`, sucOri: '6', sucDes: '2', fecha: '2026-10-10', total: '116.00', status: 2,
    fechaApl: '2026-10-11 09:00:00', fechaCan: null });
  const renglon = (n, art) => ({ tra_id: String(n), art_id: String(art), cantidad: '1.0000', precioSin: '1.00', precioCon: '1.16' });
  const vacia = { filas: [], clientes: [], detalles: [] };
  const fuente = { tamano: 100, validar: async () => {}, tope: async () => '0', ventas: async () => vacia, porIds: async () => vacia,
    historial: async () => [], clientesIds: async () => [], traspasosDisponibles: true,
    traspasos: async cursor => (cursor === '0' ? { traspasos: [fila(1), fila(2)],
      detalles: [renglon(1, 7), ...Array.from({ length: 501 }, (_, i) => renglon(2, i + 1))] } : { traspasos: [], detalles: [] }) };
  const respuestas = [];
  await ejecutar(archivo, { llave, traspasos: true }, { fuente, esperar: async () => {}, reloj: () => Date.parse('2026-10-15T03:00:00Z'),
    log: () => {}, fetch: async (...args) => { const r = await transportar(...args); respuestas.push(r.status); return r; } });
  assert.ok(respuestas.length && respuestas.every(s => s === 200), JSON.stringify(respuestas));
  assert.deepEqual(repo.listarTraspasos().map(f => f.tra_id), ['1']);
  const { consultarTraspasosSicar } = require('../backend/sicarTraspasos');
  const { omitidos } = consultarTraspasosSicar(sqlite, {}, { verTodas: true }, { 1: 'Ocosingo' }, '2026-10-15');
  assert.deepEqual(omitidos.map(o => [o.sucursal_id, o.tienda, o.tra_id, o.codigo]), [[1, 'Ocosingo', '2', 'DETALLE_FUERA_DE_LIMITE']]);
  assert.match(omitidos[0].motivo, /más de 500/);
  assert.equal((await cargar(archivo)).traspasos_cursor, '2');
});

test('compra con comentario mal decodificado viaja omitida TEXTO_INVALIDO y el servidor acepta el lote', t => {
  const { sobre, compraSegura } = require('./formato');
  const { validarLoteSicar, hashSicar } = require('../backend/sicarIngesta');
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  const repo = crearRepositorioSicar(sqlite);
  const renglon = { com_id: '41', art_id: '8', cantidad: '36', precioSin: '14.6916', precioCon: '17.0423', importeCon: '613.52' };
  const fila = { com_id: '41', fecha: '2026-11-03 12:34:56', pro_id: '7', folio: 'F-1', status: 1 };
  const mala = compraSegura({ compra: { ...fila, comentario: 'COMPRA YAJAL�N' }, detalles: [renglon], cancelaciones: [] });
  assert.deepEqual(mala, { compra: null, omitida: { com_id: '41', codigo: 'TEXTO_INVALIDO' } });
  const buena = compraSegura({ compra: { ...fila, com_id: '42', comentario: 'COMPRA YAJALÓN' },
    detalles: [{ ...renglon, com_id: '42' }], cancelaciones: [] });
  const lote = sobre('1', 'incremental', new Date('2026-11-04T03:00:00Z'));
  lote.compras = [buena.compra];
  lote.compras_omitidas = [mala.omitida];
  assert.equal(validarLoteSicar(lote), lote);
  repo.aplicarLote({ sucursalId: 6, lote, hash: hashSicar(JSON.stringify(lote)) });
  assert.deepEqual(sqlite.prepare('SELECT com_id, codigo FROM sicar_compras_omitidas').all(), [{ com_id: '41', codigo: 'TEXTO_INVALIDO' }]);
  assert.deepEqual(sqlite.prepare('SELECT com_id, comentario FROM sicar_compras').all(), [{ com_id: '42', comentario: 'COMPRA YAJALÓN' }]);
});

test('compra con un renglon en cantidad cero o negativa viaja omitida CANTIDAD_INVALIDA y el servidor acepta el lote', t => {
  const { sobre, compraSegura } = require('./formato');
  const { validarLoteSicar, hashSicar } = require('../backend/sicarIngesta');
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  const repo = crearRepositorioSicar(sqlite);
  const fila = { com_id: '41', fecha: '2026-11-03 12:34:56', pro_id: '7', folio: 'F-1', comentario: 'Compra', status: 1 };
  const renglon = { com_id: '41', art_id: '8', cantidad: '1', precioSin: '50.00', precioCon: '58.00', importeCon: '58.00' };
  for (const cantidad of ['0', '0.000000', '-1', '-0.5']) {
    const r = compraSegura({ compra: fila, detalles: [renglon, { ...renglon, art_id: '9', cantidad }], cancelaciones: [] });
    assert.deepEqual(r, { compra: null, omitida: { com_id: '41', codigo: 'CANTIDAD_INVALIDA' } }, cantidad);
  }
  const mala = compraSegura({ compra: fila, detalles: [{ ...renglon, cantidad: '0' }], cancelaciones: [] });
  const lote = sobre('1', 'incremental', new Date('2026-11-04T03:00:00Z'));
  lote.compras_omitidas = [mala.omitida];
  assert.equal(validarLoteSicar(lote), lote);
  repo.aplicarLote({ sucursalId: 6, lote, hash: hashSicar(JSON.stringify(lote)) });
  assert.deepEqual(sqlite.prepare('SELECT com_id, codigo FROM sicar_compras_omitidas').all(), [{ com_id: '41', codigo: 'CANTIDAD_INVALIDA' }]);
});

test('agente → ruta real: una corrida sin cambios con aviso_de_vida deja el aviso de CEDIS en el servidor', async t => {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  const repo = crearRepositorioSicar(sqlite);
  const llave = crearLlaveSicar(repo, 6, 961).llave;
  let ruta;
  registrarAgenteSicar({ use: (_, handler) => { ruta = handler; } }, { repo, mantenimiento: { estaActivo: () => false } });
  const transportar = (_, opciones) => new Promise(resolve => {
    const req = Readable.from([Buffer.from(opciones.body, 'utf8')]);
    Object.assign(req, { method: 'POST', path: '/v1/lotes', socket: { remoteAddress: '127.0.0.1' },
      headers: { authorization: opciones.headers.Authorization, 'content-type': opciones.headers['Content-Type'] } });
    const res = new EventEmitter();
    res.set = () => res;
    res.status = status => { res.codigo = status; return res; };
    res.json = datos => { res.emit('close'); resolve({ status: res.codigo, json: async () => datos }); };
    ruta(req, res);
  });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sicar-aviso-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const archivo = path.join(dir, 'estado.json');
  await guardar(archivo, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-15', existencias: { 1: '3.0000' } });
  const instante = Date.parse('2026-10-15T18:00:00Z');
  const fuente = { tamano: 100, validar: async () => {}, tope: async () => '9', clientes: async () => [],
    ventas: async () => ({ filas: [], clientes: [], detalles: [] }), historial: async () => [],
    clientesIds: async () => [], porIds: async () => ({ filas: [], clientes: [], detalles: [] }),
    existenciasDisponibles: true, existencias: async cursor => cursor === '0' ? [{ art_id: '1', existencia: '3.0000' }] : [] };
  await ejecutar(archivo, { llave, existencias: true, aviso_de_vida: true },
    { fuente, fetch: transportar, esperar: async () => {}, reloj: () => instante, log: () => {} });
  const { leerAvisoVida } = require('../backend/sicarRepositorio');
  assert.equal(leerAvisoVida(sqlite, 6)?.comparadas_en, new Date(instante).toISOString());
});
