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

// ---- Tarea 11 (plan 2026-12-04): matriz agente 1.1.0 contra servidor nuevo, viejo y revertido, por la ruta real ----
const { crearRepositorioInventario } = require('../backend/sicarInventarioRepositorio');
const { resumirInventario, CRITERIO_SICAR4 } = require('../backend/tableroInventario');
// Ruta real del agente con GET de estado y POST de lotes. viejo() = servidor anterior a inventario_costos_v1: su GET no trae
// capacidades y rechaza con 400 PROPIEDAD_NO_DECLARADA lo de 1.1.0, igual que el validador estricto de entonces.
function servidorReal(sucursal = 4) {
  const sqlite = new Database(':memory:');
  const repo = crearRepositorioSicar(sqlite);
  const llave = crearLlaveSicar(repo, sucursal, 961).llave;
  let ruta;
  registrarAgenteSicar({ use: (_, handler) => { ruta = handler; } }, { repo, mantenimiento: { estaActivo: () => false } });
  const modo = { viejo: false };
  const llamar = (url, opciones) => new Promise(resolve => {
    const get = opciones.method === 'GET';
    const req = Readable.from(get ? [] : [Buffer.from(opciones.body, 'utf8')]);
    Object.assign(req, { method: get ? 'GET' : 'POST', path: get ? '/v1/estado' : '/v1/lotes', socket: { remoteAddress: '127.0.0.1' },
      headers: { authorization: opciones.headers.Authorization, ...(get ? {} : { 'content-type': opciones.headers['Content-Type'] }) } });
    const res = new EventEmitter();
    res.destroyed = false;
    res.set = () => res;
    res.status = status => { res.codigo = status; return res; };
    res.json = datos => { res.emit('close'); resolve({ status: res.codigo, json: async () => datos }); };
    ruta(req, res);
  });
  const peticiones = [];
  const fetch = async (url, opciones) => {
    peticiones.push(opciones.method === 'GET' ? 'GET' : JSON.parse(opciones.body));
    if (modo.viejo && opciones.method !== 'GET') {
      const lote = JSON.parse(opciones.body);
      if (lote.inventario_agente !== undefined || (lote.existencias || []).some(e => Object.hasOwn(e, 'costo'))) {
        return { status: 400, json: async () => ({ codigo: 'PROPIEDAD_NO_DECLARADA', error: 'Solicitud SICAR rechazada.' }) };
      }
    }
    const r = await llamar(url, opciones);
    if (modo.viejo && opciones.method === 'GET') {
      const { capacidades, ...resto } = await r.json();
      return { status: r.status, json: async () => resto };
    }
    return r;
  };
  return { sqlite, repo, llave, fetch, modo, peticiones, inventario: crearRepositorioInventario(sqlite) };
}
const IVA16 = { imp_id: '1', tasa: '16.000000', tras: 1, status: 1, tipoFactor: 'Tasa' };
const filaCosto = (n, existencia = '2.0000', prom = '100.000') => ({ art_id: String(n), existencia, preCompraProm: prom,
  precioCompra: '120.000', impuestos: [IVA16] });
function fuenteExistencias(filas) {
  const vacia = async () => ({ filas: [], clientes: [], detalles: [] });
  return { tamano: 100, validar: async () => {}, tope: async () => '0', clientes: async () => [], ventas: vacia, historial: async () => [],
    clientesIds: async () => [], porIds: vacia, existenciasDisponibles: true, costosDisponibles: true,
    existencias: async (cursor, limite, opciones) => filas.filter(f => BigInt(f.art_id) > BigInt(cursor)).slice(0, limite)
      .map(f => (opciones?.costos ? f : { art_id: f.art_id, existencia: f.existencia })) };
}
async function estadoTemporal(t, extra = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sicar-costos-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const archivo = path.join(dir, 'estado.json');
  await guardar(archivo, { ...inicial(), fase: 'incremental', ...extra });
  return archivo;
}
function resumen(s, sucursal, ahora) {
  return resumirInventario({ sucursales: [{ id: sucursal, nombre: 'Tienda' }], filas: s.inventario.leerBaseInventario(sucursal),
    agentes: s.inventario.leerAgentes(), ahora: new Date(ahora), criterioConfirmado: CRITERIO_SICAR4 }).tiendas[0];
}
test('agente 1.1.0 → servidor nuevo: costos, version y vuelta completa; la tienda queda valuada y sin pendientes', async t => {
  const s = servidorReal(4);
  t.after(() => s.sqlite.close());
  const filas = Array.from({ length: 620 }, (_, i) => filaCosto(i + 1, i === 0 ? '0.0000' : i === 1 ? '-3.0000' : '2.0000'));
  const archivo = await estadoTemporal(t);
  // En el pasado respecto al reloj real: el servidor ignora una vuelta que «empieza» más de 10 min después de su hora.
  let ahora = Date.parse('2026-11-01T15:00:00Z');
  const deps = { fuente: fuenteExistencias(filas), fetch: s.fetch, esperar: async () => {}, reloj: () => (ahora += 1000), log: () => {} };
  await ejecutar(archivo, { llave: s.llave, existencias: true }, deps);
  const [agente] = s.inventario.leerAgentes();
  assert.equal(agente.version, require('./package.json').version);
  assert.equal(agente.recorrido_articulos, 620);
  assert.ok(agente.recorrido_recibido_en);
  assert.equal(s.sqlite.prepare('SELECT count(*) n FROM sicar_inventario_costos WHERE sucursal_id = 4').get().n, 620);
  assert.deepEqual(s.sqlite.prepare('SELECT pre_compra_prom, precio_compra, impuestos FROM sicar_inventario_costos WHERE art_id = ?').get('9'),
    { pre_compra_prom: '100.000', precio_compra: '120.000', impuestos: '[{"imp_id":"1","tasa":"16.000000","tras":1,"status":1,"tipo_factor":"Tasa"}]' });
  const tienda = resumen(s, 4, ahora);
  assert.equal(tienda.motivos.includes('recorrido_incompleto'), false, JSON.stringify(tienda.motivos));
  assert.equal(tienda.estado, 'valuado', JSON.stringify(tienda.motivos));
  assert.equal(tienda.total_centavos, String(618 * 2 * 11600), '100 sin IVA x 1.16 x 2 piezas; cero y negativo no suman');
  // Un artículo deja de ser vigente: su baja (null) lo saca y la vuelta siguiente sigue completa.
  filas.splice(5, 1);
  ahora += 24 * 3600 * 1000;
  await ejecutar(archivo, { llave: s.llave, existencias: true }, deps);
  assert.equal(s.sqlite.prepare('SELECT count(*) n FROM sicar_existencias WHERE sucursal_id = 4 AND art_id = ?').get('6').n, 0);
  assert.equal(s.inventario.leerAgentes()[0].recorrido_articulos, 619);
  const despues = resumen(s, 4, ahora);
  assert.equal(despues.estado, 'valuado', JSON.stringify(despues.motivos));
  assert.equal((await cargar(archivo)).detenido, null);
});
test('agente 1.1.0 → servidor viejo: manda el sobre de 1.0.0 y el servidor lo acepta', async t => {
  const s = servidorReal(4);
  t.after(() => s.sqlite.close());
  s.modo.viejo = true;
  const archivo = await estadoTemporal(t);
  const deps = { fuente: fuenteExistencias([filaCosto(1), filaCosto(2)]), fetch: s.fetch, esperar: async () => {},
    reloj: () => Date.parse('2026-12-09T15:00:00Z'), log: () => {} };
  await ejecutar(archivo, { llave: s.llave, existencias: true }, deps);
  const lotes = s.peticiones.filter(x => x !== 'GET');
  assert.equal(lotes.length, 1);
  assert.equal(Object.hasOwn(lotes[0], 'inventario_agente'), false);
  assert.ok(lotes[0].existencias.every(e => !Object.hasOwn(e, 'costo')));
  assert.equal(s.repo.listarExistencias().length, 2);
  assert.equal((await cargar(archivo)).detenido, null);
});
test('servidor revertido con lote enriquecido pendiente: baja a formato viejo con batch nuevo y misma secuencia, sin bucles', async t => {
  const s = servidorReal(4);
  t.after(() => s.sqlite.close());
  const archivo = await estadoTemporal(t, { existencias_dia: '2026-12-09' });
  const mensajes = [];
  const deps = { fuente: fuenteExistencias([filaCosto(1), filaCosto(2)]), fetch: s.fetch, esperar: async () => {},
    reloj: () => Date.parse('2026-12-09T15:00:00Z'), log: m => mensajes.push(m), intentos: 1 };
  // Servidor nuevo, pero el lote no llega (red): queda pendiente enriquecido.
  const fetch = s.fetch;
  deps.fetch = async (url, o) => { if (o.method !== 'GET') throw new Error('red'); return fetch(url, o); };
  await ejecutar(archivo, { llave: s.llave, existencias: true }, deps);
  const pendiente = JSON.parse((await cargar(archivo)).pendiente.bytes);
  assert.ok(pendiente.existencias.every(e => e.costo));
  // Se revierte el servidor y la tienda vuelve a correr.
  s.modo.viejo = true;
  deps.fetch = fetch;
  s.peticiones.length = 0;
  await ejecutar(archivo, { llave: s.llave, existencias: true }, { ...deps, intentos: 3 });
  const lotes = s.peticiones.filter(x => x !== 'GET');
  assert.equal(lotes.length, 2, 'el enriquecido (400) y el mismo en formato viejo');
  assert.equal(lotes[1].sequence, pendiente.sequence);
  assert.notEqual(lotes[1].batch_id, pendiente.batch_id);
  assert.equal(Object.hasOwn(lotes[1], 'inventario_agente'), false);
  assert.deepEqual(lotes[1].existencias, pendiente.existencias.map(({ art_id, existencia }) => ({ art_id, existencia })));
  assert.equal(s.peticiones.filter(x => x === 'GET').length, 1, 'una consulta para confirmar, ninguna mas en la corrida');
  assert.ok(mensajes.includes('COSTOS_DEGRADADOS'));
  let estado = await cargar(archivo);
  assert.equal(estado.detenido, null);
  assert.equal(estado.pendiente, null);
  assert.deepEqual(estado.existencias_costos, {}, 'costos sin confirmar');
  assert.deepEqual(estado.existencias, { 1: '2.0000', 2: '2.0000' });
  // Vuelve el servidor nuevo: los costos se mandan porque quedaron sin confirmar.
  s.modo.viejo = false;
  s.peticiones.length = 0;
  await ejecutar(archivo, { llave: s.llave, existencias: true }, deps);
  const otra = s.peticiones.filter(x => x !== 'GET');
  assert.equal(otra.length, 1);
  assert.ok(otra[0].existencias.every(e => e.costo?.estado === 'disponible'));
  estado = await cargar(archivo);
  assert.equal(Object.keys(estado.existencias_costos).length, 2);
});
test('servidor revertido con ACK perdido: el lote ya aceptado se resuelve con 409 y renumeracion, sin detener', async t => {
  const s = servidorReal(4);
  t.after(() => s.sqlite.close());
  const archivo = await estadoTemporal(t, { existencias_dia: '2026-12-09' });
  const deps = { fuente: fuenteExistencias([filaCosto(1)]), esperar: async () => {}, reloj: () => Date.parse('2026-12-09T15:00:00Z'),
    log: () => {}, intentos: 1 };
  deps.fetch = async (url, o) => { const r = await s.fetch(url, o); if (o.method !== 'GET') throw new Error('ACK perdido'); return r; };
  await ejecutar(archivo, { llave: s.llave, existencias: true }, deps);
  const pendiente = JSON.parse((await cargar(archivo)).pendiente.bytes);
  assert.equal(s.repo.estado(4).siguiente_secuencia, String(BigInt(pendiente.sequence) + 1n), 'el servidor si lo acepto');
  s.modo.viejo = true;
  s.peticiones.length = 0;
  await ejecutar(archivo, { llave: s.llave, existencias: true }, { ...deps, fetch: s.fetch, intentos: 3 });
  const estado = await cargar(archivo);
  assert.equal(estado.detenido, null);
  assert.equal(estado.pendiente, null);
  const lotes = s.peticiones.filter(x => x !== 'GET');
  assert.ok(lotes.length >= 3, 'enriquecido 400, legado 409, legado renumerado 200');
  assert.equal(lotes.at(-1).sequence, String(BigInt(pendiente.sequence) + 1n));
  assert.equal(Object.hasOwn(lotes.at(-1), 'inventario_agente'), false);
});
test('400 PROPIEDAD_NO_DECLARADA con la capacidad aun anunciada baja a legado sin detener; 422 y lote mixto se detienen', async t => {
  const { enviarPendiente } = require('./envio');
  const archivo = await estadoTemporal(t);
  const lote = { ...require('./formato').sobre('3', 'incremental', new Date('2026-12-09T15:00:00Z')),
    existencias: [{ art_id: '1', existencia: '1.0000', costo: { estado: 'sin_columnas', pre_compra_prom: null, precio_compra: null, impuestos: null } }],
    inventario_agente: { version: '1.1.0' } };
  const preparar = async extra => {
    const estado = { ...inicial(), fase: 'incremental', siguiente_secuencia: '3',
      pendiente: { bytes: JSON.stringify({ ...lote, ...extra }), cambios: {} } };
    await guardar(archivo, estado);
    return estado;
  };
  const responder = (post, get) => async (url, o) => (o.method === 'GET' ? get : post);
  const anunciada = { status: 200, json: async () => ({ capacidades: ['inventario_costos_v1'] }) };
  const rechazo = { status: 400, json: async () => ({ codigo: 'PROPIEDAD_NO_DECLARADA' }) };
  const mensajes = [];
  let estado = await preparar({});
  const negociacion = { costos: true };
  const posts = [];
  const legado = async (url, o) => {
    if (o.method === 'GET') return anunciada;
    const l = JSON.parse(o.body);
    posts.push(l);
    return l.inventario_agente ? rechazo : { status: 200, json: async () => ({ next_sequence: '4' }) };
  };
  assert.equal(await enviarPendiente(archivo, estado, { llave: 'k' }, { fetch: legado, esperar: async () => {},
    reloj: () => 1, log: m => mensajes.push(m), negociacion }), true);
  assert.equal(posts.length, 2, 'una bajada, sin bucle');
  assert.equal(posts[1].sequence, '3');
  assert.notEqual(posts[1].batch_id, posts[0].batch_id);
  assert.ok(posts[1].existencias.every(e => !Object.hasOwn(e, 'costo')) && !Object.hasOwn(posts[1], 'inventario_agente'));
  assert.equal(negociacion.costos, false, 'sin costos el resto de la corrida');
  assert.equal(estado.detenido, null);
  assert.ok(mensajes.includes('COSTOS_RECHAZADOS'));
  // Un lote legado que aun asi recibe 400 ya no entra a la bajada: se detiene como siempre (sin bucle).
  estado = await preparar({});
  await assert.rejects(enviarPendiente(archivo, estado, { llave: 'k' }, { fetch: responder(rechazo, anunciada), esperar: async () => {},
    reloj: () => 1 }), /HTTP_400/);
  estado = await preparar({});
  await assert.rejects(enviarPendiente(archivo, estado, { llave: 'k' }, { fetch: responder({ status: 422, json: async () => ({}) },
    anunciada), esperar: async () => {}, reloj: () => 1 }), /HTTP_422/);
  const sinCapacidad = { status: 200, json: async () => ({}) };
  estado = await preparar({ ventas: [{ ven_id: '9', estado: 'excluida' }] });
  await assert.rejects(enviarPendiente(archivo, estado, { llave: 'k' }, { fetch: responder(rechazo, sinCapacidad), esperar: async () => {},
    reloj: () => 1 }), /HTTP_400/, 'contenido mixto: no se toca');
});
test('recibo con aviso_inventario o aviso_vida queda en el registro', async t => {
  const { enviarPendiente } = require('./envio');
  const { registrar } = require('./estado');
  const archivo = await estadoTemporal(t);
  for (const [datos, esperado] of [[{ aviso_inventario: 'RELOJ_TIENDA_ADELANTADO' }, ['RELOJ_TIENDA_ADELANTADO']],
    [{ aviso_inventario: 'VUELTA_ANTERIOR_IGNORADA' }, ['VUELTA_ANTERIOR_IGNORADA']],
    [{ aviso_inventario: 'OTRO<script>' }, ['AVISO_INVENTARIO_DESCONOCIDO']],
    [{ aviso_vida: 'RELOJ_ADELANTADO' }, ['AVISO_VIDA_RELOJ_ADELANTADO']], [{}, []]]) {
    const estado = { ...inicial(), siguiente_secuencia: '1',
      pendiente: { bytes: JSON.stringify(require('./formato').sobre('1', 'incremental', new Date())), cambios: {} } };
    await guardar(archivo, estado);
    const lineas = [];
    await enviarPendiente(archivo, estado, { llave: 'k' }, { fetch: async () => ({ status: 200, json: async () => ({ next_sequence: '2', ...datos }) }),
      esperar: async () => {}, reloj: () => 1, log: registrar(x => lineas.push(x)) });
    assert.deepEqual(lineas.filter(x => x !== 'LOTE_CONFIRMADO'), esperado);
  }
});
