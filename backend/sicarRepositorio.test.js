const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function prepararDB(t) {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  const { crearRepositorioSicar } = require('./sicarRepositorio');
  return { sqlite, repo: crearRepositorioSicar(sqlite) };
}

test('salud: columnas nuevas y migración idempotente conservan pendientes antiguos', t => {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(`CREATE TABLE seguimiento_pendientes(clave TEXT PRIMARY KEY NOT NULL, desde TEXT);
    INSERT INTO seguimiento_pendientes(clave, desde) VALUES ('A', 'ayer')`);
  const crear = require('./sicarRepositorio').crearRepositorioSicar;
  crear(sqlite);
  const esperado = { clave: 'A', desde: 'ayer', intentos: 0, ultimo_error: null, ultimo_intento: null,
    reintento_por: null, reintento_en: null };
  assert.deepEqual(sqlite.prepare('SELECT * FROM seguimiento_pendientes').get(), esperado);
  crear(sqlite);
  assert.deepEqual(sqlite.prepare('SELECT * FROM seguimiento_pendientes').get(), esperado);
  sqlite.exec("INSERT INTO seguimiento_pendientes(clave) VALUES ('B')");
  assert.equal(sqlite.prepare("SELECT intentos FROM seguimiento_pendientes WHERE clave='B'").get().intentos, 0);
});

function lote(sequence = '1') {
  return {
    schema_version: 1, mapping_version: 'ocosingo-f0-v1', batch_id: `lote-${sequence}`, sequence,
    clientes: [{ cli_id: '9007199254740993', nombre: 'José Muñoz', telefono: '9191234567',
      celular: null, email: null, rfc: 'XAXX010101000', status: '1', clave: 'JOSÉ' }],
    ventas: [{ ven_id: '9007199254740995', cli_id: '9007199254740993', fecha_local: '2026-10-12T16:30:00',
      timezone: 'America/Mexico_City', moneda: 'MXN', estado: 'vigente', total: '100.00',
      detalle: ['81', '82'].map(art_id => ({ art_id, clave: `C-${art_id}`, descripcion: 'Cable acústico',
        cantidad: '1.0000', precio_con: '50.0000', precio_sin: '43.1034', importe_con: '50.00', descuento_total: '0.00' })) }],
  };
}

function aplicar(repo, datos = lote(), sucursalId = 1, hash = `hash-${datos.sequence}`) {
  return repo.aplicarLote({ sucursalId, lote: datos, hash });
}

test('esquema anterior: borra solo la alerta de esa tienda y conserva otros motivos', t => {
  const { sqlite, repo } = prepararDB(t);
  const base = { ...lote(), clientes: [], ventas: [] };
  const vieja = [{ tra_id: '2', codigo: 'ESTADO_TRASPASO_DESCONOCIDO' }];
  aplicar(repo, { ...base, traspasos_omitidos: vieja });
  aplicar(repo, { ...base, batch_id: 'otra-tienda', traspasos_omitidos: vieja }, 2);
  aplicar(repo, { ...base, batch_id: 'limpieza', sequence: '2', traspasos_omitidos: [
    { tra_id: '2', codigo: 'TRASPASO_ESQUEMA_ANTERIOR' },
    { tra_id: '3', codigo: 'TRASPASO_ESQUEMA_ANTERIOR' },
    { tra_id: '4', codigo: 'FECHA_INVALIDA' }, { tra_id: '5', codigo: 'DESCONOCIDO' },
  ] });
  const filas = sqlite.prepare('SELECT sucursal_id, tra_id, codigo FROM sicar_traspasos_omitidos ORDER BY sucursal_id, tra_id').all();
  assert.deepEqual(filas, [
    { sucursal_id: 1, tra_id: '4', codigo: 'FECHA_INVALIDA' },
    { sucursal_id: 1, tra_id: '5', codigo: 'OTRO' },
    { sucursal_id: 2, tra_id: '2', codigo: 'ESTADO_TRASPASO_DESCONOCIDO' },
  ]);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM sicar_traspasos').get().n, 0);
});

function foto(sqlite) {
  const tablas = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'sicar_%' ORDER BY name").all();
  return Object.fromEntries(tablas.map(({ name }) => [name, sqlite.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]));
}

test('migra detalles antiguos por rowid dentro de cada venta sin perder filas y es idempotente', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo);
  aplicar(repo, lote(), 2);
  const campos = sqlite.pragma('table_info(sicar_detalles)').map(c => c.name).filter(c => c !== 'renglon').join(',');
  sqlite.exec(`CREATE TABLE detalles_viejos AS SELECT ${campos} FROM sicar_detalles ORDER BY sucursal_id, art_id DESC;
    DROP TABLE sicar_detalles; ALTER TABLE detalles_viejos RENAME TO sicar_detalles;`);
  const antes = sqlite.prepare('SELECT * FROM sicar_detalles ORDER BY rowid').all();
  require('./sicarRepositorio').crearRepositorioSicar(sqlite);
  const despues = sqlite.prepare('SELECT * FROM sicar_detalles ORDER BY sucursal_id, ven_id, renglon').all();
  assert.deepEqual(despues.map(({ renglon, ...fila }) => fila), antes);
  assert.deepEqual(despues.map(d => d.renglon), [0, 1, 0, 1]);
  const estado = foto(sqlite);
  require('./sicarRepositorio').crearRepositorioSicar(sqlite);
  assert.deepEqual(foto(sqlite), estado);
  assert.deepEqual(sqlite.pragma('foreign_key_check'), []);
});

test('el esquema indexa las decisiones por identidad y bloqueo de unión', t => {
  const { sqlite } = prepararDB(t);
  const indices = sqlite.pragma('index_list(sicar_decisiones)');
  assert.ok(indices.some(i => {
    const columnas = sqlite.pragma(`index_info(${i.name})`).map(c => c.name);
    return JSON.stringify(columnas) === JSON.stringify(['sucursal_id', 'cli_id', 'bloquear_union']);
  }));
});

test('el esquema indexa ventas con cliente y de mostrador por tienda, estado y fecha (idempotente)', t => {
  const { sqlite } = prepararDB(t);
  require('./sicarRepositorio').crearRepositorioSicar(sqlite); // base ya existente: no truena ni duplica
  for (const tabla of ['sicar_ventas', 'sicar_ventas_mostrador']) {
    const indices = sqlite.pragma(`index_list(${tabla})`).filter(i => {
      const columnas = sqlite.pragma(`index_info(${i.name})`).map(c => c.name);
      return JSON.stringify(columnas) === JSON.stringify(['sucursal_id', 'estado', 'fecha_local']);
    });
    assert.equal(indices.length, 1, tabla);
  }
});

test('descarta público por nombre, id y tienda incluso en ventas sin cliente en el lote', t => {
  const { sqlite, repo } = prepararDB(t);
  const datos = lote();
  datos.clientes.push({ cli_id: '800', nombre: 'PÚBLICO EN GENERAL MOSTRADOR' });
  datos.ventas.push({ ...datos.ventas[0], ven_id: 'publica', cli_id: '800' });
  const r = aplicar(repo, datos);
  assert.deepEqual(r.descartados, { clientes: 1, ventas: 1, renglones: 2 });
  assert.equal(sqlite.prepare("SELECT count(*) n FROM sicar_clientes WHERE cli_id='800'").get().n, 0);
  const siguiente = { ...lote('2'), clientes: [], ventas: [{ ...datos.ventas[0], cli_id: '2' }] };
  assert.equal(aplicar(repo, siguiente).descartados.ventas, 1);
  const otra = lote();
  otra.clientes[0].cli_id = '2';
  otra.ventas[0].cli_id = '2';
  assert.equal(aplicar(repo, otra, 2).aceptados.ventas, 1, 'id 2 solo es público medido en Ocosingo');
});

test('descarta nuevas compras de público histórico sin borrar filas anteriores', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo);
  sqlite.prepare("UPDATE sicar_clientes SET nombre='PUBLICO EN GENERAL ANTIGUO'").run();
  const antes = sqlite.prepare('SELECT * FROM sicar_ventas').all();
  const datos = lote('2');
  datos.clientes = [];
  datos.ventas[0].ven_id = 'otra';
  assert.equal(aplicar(repo, datos).descartados.ventas, 1);
  assert.deepEqual(sqlite.prepare('SELECT * FROM sicar_ventas').all(), antes);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_clientes').get().n, 1);
});

test('una venta ya recibida que pasa a público se quita de la ficha del cliente anterior', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo);
  const datos = lote('2');
  datos.clientes = [];
  datos.ventas[0].cli_id = '1';
  assert.equal(aplicar(repo, datos).descartados.ventas, 1);
  const venta = sqlite.prepare('SELECT estado, cli_id FROM sicar_ventas WHERE ven_id=?').get('9007199254740995');
  assert.deepEqual({ ...venta }, { estado: 'excluida', cli_id: null });
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_detalles').get().n, 0);
});

// 38 = 33 anteriores (con sicar_avisos_vida) + las cinco del inventario a costo (plan 2026-12-04).
test('la migración es idempotente, activa FK y crea las 38 tablas aisladas (traspasos omitidos, compras, avisos de vida, inventario)', t => {
  const { sqlite } = prepararDB(t);
  const antes = foto(sqlite);
  require('./sicarRepositorio').crearRepositorioSicar(sqlite);
  assert.deepEqual(foto(sqlite), antes);
  assert.equal(Object.keys(antes).length, 38);
  assert.deepEqual(antes.sicar_esquema.map(fila => fila.version), [1, 2]);
  for (const tabla of ['sicar_llaves', 'sicar_vinculos', 'sicar_decisiones']) assert.deepEqual(antes[tabla], []);
  for (const tabla of ['sicar_estados', 'sicar_estados_historial']) assert.deepEqual(antes[tabla], []);
  assert.equal(sqlite.pragma('foreign_keys', { simple: true }), 1);
  assert.deepEqual(sqlite.pragma('table_info(sicar_clientes)').map(c => c.name),
    ['sucursal_id', 'cli_id', 'nombre', 'telefono', 'celular', 'email', 'rfc', 'status', 'clave']);
});

test('la migración fallida no deja tablas ni versión parcialmente creadas', t => {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE sicar_ventas (incompatible TEXT)');
  assert.throws(() => require('./sicarRepositorio').crearRepositorioSicar(sqlite), e => e.code === 'SQLITE_ERROR');
  assert.deepEqual(sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all(), [{ name: 'sicar_ventas' }]);
});

test('los mismos ids grandes en dos tiendas son identidades diferentes y conservan acentos', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo);
  const segunda = lote();
  segunda.clientes[0].nombre = 'María';
  segunda.ventas[0].total = '120.01';
  aplicar(repo, segunda, 2);
  assert.deepEqual(sqlite.prepare('SELECT nombre FROM sicar_clientes ORDER BY sucursal_id').all(),
    [{ nombre: 'José Muñoz' }, { nombre: 'María' }]);
  assert.deepEqual(sqlite.prepare('SELECT ven_id, total_centavos FROM sicar_ventas ORDER BY sucursal_id').all(),
    [{ ven_id: '9007199254740995', total_centavos: 10000 }, { ven_id: '9007199254740995', total_centavos: 12001 }]);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM sicar_detalles').get().n, 4);
});

test('FK impide detalle huérfano y venta con cliente de otra tienda', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo);
  assert.throws(() => sqlite.prepare('UPDATE sicar_detalles SET ven_id = ?').run('999'), /FOREIGN KEY/);
  aplicar(repo, { ...lote(), clientes: [], ventas: [] }, 2);
  assert.throws(() => sqlite.prepare('UPDATE sicar_ventas SET sucursal_id = 2').run(), /FOREIGN KEY/);
});

test('repetir lote devuelve el recibo original sin reescribir una compra ni sus dos líneas', t => {
  const { sqlite, repo } = prepararDB(t);
  const recibo = aplicar(repo);
  const antes = foto(sqlite);
  assert.deepEqual(aplicar(repo), recibo);
  assert.deepEqual(foto(sqlite), antes);
  assert.equal(antes.sicar_ventas.length, 1);
  assert.equal(antes.sicar_detalles.length, 2);
  assert.deepEqual(recibo, { schema_version: 1, batch_id: 'lote-1', sequence: '1',
    aceptados: { clientes: 1, ventas: 1 }, rechazados: 0, next_sequence: '2', received_at: recibo.received_at });
  assert.equal(repo.estado(1).ultima_recepcion, recibo.received_at);
});

test('reemplazar el detalle de dos líneas por una elimina el sobrante', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo);
  const siguiente = lote('2');
  siguiente.ventas[0].detalle.pop();
  siguiente.ventas[0].detalle[0].cantidad = '0.5000';
  aplicar(repo, siguiente);
  const detalles = sqlite.prepare('SELECT art_id, cantidad, precio_sin FROM sicar_detalles').all();
  assert.deepEqual(detalles, [{ art_id: '81', cantidad: '0.5000', precio_sin: '43.1034' }]);
  assert.equal(sqlite.prepare('SELECT revision FROM sicar_ventas').get().revision, '2');
});

test('cancelar conserva la fila y sus importes pero deja cero compras vigentes', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo);
  aplicar(repo, { ...lote('2'), clientes: [], ventas: [{ ven_id: '9007199254740995', estado: 'cancelada' }] });
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM sicar_ventas WHERE estado='vigente'").get().n, 0);
  const venta = sqlite.prepare('SELECT estado, total_centavos FROM sicar_ventas').get();
  assert.deepEqual(venta, { estado: 'cancelada', total_centavos: 10000 });
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM sicar_detalles').get().n, 2);
});

test('excluir una venta conocida elimina su referencia personal y su detalle', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo);
  aplicar(repo, { ...lote('2'), clientes: [], ventas: [{ ven_id: '9007199254740995', estado: 'excluida' }] });
  assert.deepEqual(sqlite.prepare('SELECT estado, cli_id FROM sicar_ventas').get(), { estado: 'excluida', cli_id: null });
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM sicar_detalles').get().n, 0);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM sicar_clientes').get().n, 1);
});

test('un tombstone desconocido no crea una venta', t => {
  const { sqlite, repo } = prepararDB(t);
  for (const [i, estado] of ['cancelada', 'excluida'].entries()) {
    aplicar(repo, { ...lote(String(i + 1)), clientes: [], ventas: [{ ven_id: '999', estado }] });
  }
  assert.deepEqual(sqlite.prepare('SELECT * FROM sicar_ventas').all(), []);
});

test('fallar entre cabecera y detalle revierte clientes, venta, detalle, recibo y secuencia', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo);
  const antes = foto(sqlite);
  let cabeceraObservada = false;
  sqlite.function('comprobar_cabecera', total => {
    cabeceraObservada = total === 20000;
    return 1;
  });
  sqlite.exec(`CREATE TEMP TRIGGER fallar_detalle BEFORE INSERT ON sicar_detalles BEGIN
    SELECT comprobar_cabecera(total_centavos) FROM sicar_ventas
      WHERE sucursal_id=NEW.sucursal_id AND ven_id=NEW.ven_id;
    SELECT RAISE(ABORT, 'fallo simulado de detalle'); END`);
  const siguiente = lote('2');
  siguiente.clientes[0].nombre = 'Nombre corregido';
  siguiente.ventas[0].total = '200.00';
  assert.throws(() => aplicar(repo, siguiente), /fallo simulado/);
  assert.equal(cabeceraObservada, true);
  assert.deepEqual(foto(sqlite), antes);
});

test('un fallo al guardar el recibo revierte también la primera tienda', t => {
  const { sqlite, repo } = prepararDB(t);
  const antes = foto(sqlite);
  sqlite.exec(`CREATE TEMP TRIGGER fallar_recibo BEFORE INSERT ON sicar_envios BEGIN
    SELECT RAISE(ABORT, 'fallo simulado de recibo'); END`);
  assert.throws(() => aplicar(repo), /fallo simulado/);
  assert.deepEqual(foto(sqlite), antes);
});

test('secuencia incorrecta y hash distinto producen errores tipados sin mutar', t => {
  const { sqlite, repo } = prepararDB(t);
  const { ErrorSicar } = require('./sicarRepositorio');
  assert.deepEqual(repo.estado(1), { siguiente_secuencia: '1', ultima_recepcion: null });
  aplicar(repo);
  const antes = foto(sqlite);
  for (const sequence of ['1', '3']) {
    const datos = { ...lote(sequence), batch_id: `otro-${sequence}` };
    assert.throws(() => aplicar(repo, datos), e => e instanceof ErrorSicar
      && e.codigo === 'SECUENCIA_INCORRECTA' && e.siguiente_secuencia === '2');
  }
  assert.throws(() => aplicar(repo, lote(), 1, 'otro-hash'),
    e => e instanceof ErrorSicar && e.codigo === 'CONFLICTO_BATCH');
  assert.deepEqual(foto(sqlite), antes);
});

test('reiniciar desde archivo temporal conserva recibo, estado y secuencia', () => {
  const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'sicar-repositorio-'));
  let sqlite;
  try {
    const { crearRepositorioSicar } = require('./sicarRepositorio');
    const archivo = path.join(carpeta, 'prueba.sqlite');
    sqlite = new Database(archivo);
    let repo = crearRepositorioSicar(sqlite);
    const recibo = aplicar(repo);
    const estado = repo.estado(1);
    sqlite.close();
    sqlite = new Database(archivo);
    repo = crearRepositorioSicar(sqlite);
    assert.deepEqual(repo.estado(1), estado);
    assert.deepEqual(aplicar(repo), recibo);
    aplicar(repo, lote('2'));
    assert.equal(repo.estado(1).siguiente_secuencia, '3');
  } finally {
    if (sqlite?.open) sqlite.close();
    fs.rmSync(carpeta, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('la conexión explícita conserva cargar/guardar y el JSON durante la ingesta', () => {
  // La integración se ejecuta en otro proceso con DB_PATH desechable antes de importar persistencia.
  const programa = `
    const assert = require('node:assert/strict');
    const p = require('./persistencia');
    assert.equal(typeof p.obtenerConexionSqlite, 'function');
    const sqlite = p.obtenerConexionSqlite();
    assert.equal(p.obtenerConexionSqlite(), sqlite);
    assert.equal(p.cargar(), null);
    const datos = { clientes: [{ nombre: 'José' }], pos: { ventas: [] }, saldo: 12.34 };
    p.guardar(datos);
    const antes = sqlite.prepare('SELECT * FROM estado').get();
    assert.equal(antes.datos, JSON.stringify(datos));
    const repo = require('./sicarRepositorio').crearRepositorioSicar(sqlite);
    repo.aplicarLote({ sucursalId: 1, lote: ${JSON.stringify(lote())}, hash: 'hash-prueba' });
    assert.deepEqual(sqlite.prepare('SELECT * FROM estado').get(), antes);
    assert.deepEqual(p.cargar(), datos);
    datos.pos.ventas.push({ id: 1, total: 25 });
    p.guardar(datos);
    assert.equal(sqlite.prepare('SELECT datos FROM estado').get().datos, JSON.stringify(datos));
    assert.deepEqual(p.cargar(), datos);
    sqlite.close();
  `;
  const r = spawnSync(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', '-e', programa], {
    cwd: __dirname, env: { ...process.env, DB_PATH: ':memory:' }, encoding: 'utf8',
  });
  assert.equal(r.status, 0, `${r.error || ''}\n${r.stdout}\n${r.stderr}`);
});

test('guarda articulos por tienda, recorta texto y los reemplaza sin romper el reenvio', t => {
  const { sqlite, repo } = prepararDB(t);
  const datos = { ...lote(), clientes: [], ventas: [], articulos: [{ art_id: '81', clave: ' CABLE ',
    descripcion: ' Cable acustico ', categoria: ' Cables ', departamento: ' Audio ' }] };
  const recibo = aplicar(repo, datos);
  assert.equal(recibo.aceptados.articulos, 1);
  assert.deepEqual(sqlite.prepare('SELECT sucursal_id, art_id, clave, descripcion, categoria, departamento FROM sicar_articulos').all(), [{
    sucursal_id: 1, art_id: '81', clave: 'CABLE', descripcion: 'Cable acustico', categoria: 'Cables', departamento: 'Audio',
  }]);
  assert.deepEqual(aplicar(repo, datos), recibo);
  const reemplazo = { ...datos, batch_id: 'lote-2', sequence: '2', articulos: [{ ...datos.articulos[0], categoria: 'Bafles' }] };
  aplicar(repo, reemplazo);
  assert.equal(sqlite.prepare("SELECT categoria FROM sicar_articulos WHERE sucursal_id=1 AND art_id='81'").get().categoria, 'Bafles');
  const otraTienda = { ...reemplazo, batch_id: 'lote-1', sequence: '1' };
  aplicar(repo, otraTienda, 2);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM sicar_articulos WHERE art_id='81'").get().n, 2);
});

test('guarda proveedores por tienda, recorta el nombre, los reemplaza y los lista sin romper el reenvio', t => {
  const { sqlite, repo } = prepararDB(t);
  assert.deepEqual(repo.listarProveedores(), []);
  const datos = { ...lote(), clientes: [], ventas: [], proveedores: [{ prv_id: '7', nombre: ' Casa Veerkamp ' }] };
  const recibo = aplicar(repo, datos);
  assert.deepEqual(recibo.aceptados, { clientes: 0, ventas: 0, proveedores: 1 });
  assert.deepEqual(sqlite.prepare('SELECT sucursal_id, prv_id, nombre FROM sicar_proveedores').all(),
    [{ sucursal_id: 1, prv_id: '7', nombre: 'Casa Veerkamp' }]);
  assert.match(sqlite.prepare('SELECT actualizado_en FROM sicar_proveedores').get().actualizado_en, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(aplicar(repo, datos), recibo);
  const reemplazo = { ...datos, batch_id: 'lote-2', sequence: '2', proveedores: [{ prv_id: '7', nombre: 'Casa Veerkamp S.A.' }] };
  aplicar(repo, reemplazo);
  aplicar(repo, { ...reemplazo, batch_id: 'lote-1', sequence: '1', proveedores: [{ prv_id: '3', nombre: 'Yamaha' }] }, 2);
  assert.deepEqual(repo.listarProveedores(), [
    { sucursal_id: 1, prv_id: '7', nombre: 'Casa Veerkamp S.A.' }, { sucursal_id: 2, prv_id: '3', nombre: 'Yamaha' },
  ]);
  const sinProveedores = aplicar(repo, { ...lote('3'), clientes: [], ventas: [] });
  assert.equal(Object.hasOwn(sinProveedores.aceptados, 'proveedores'), false, 'un lote sin la llave no la reporta');
});

test('guarda existencias en diezmilesimas por tienda, las renueva, borra con null y las lista', t => {
  const { sqlite, repo } = prepararDB(t);
  assert.deepEqual(repo.listarExistencias(), []);
  const base = { ...lote(), clientes: [], ventas: [] };
  const recibo = aplicar(repo, { ...base, existencias: [{ art_id: '7', existencia: '-1.0000' }, { art_id: '8', existencia: '0.0001' }] });
  assert.deepEqual(recibo.aceptados, { clientes: 0, ventas: 0, existencias: 2 });
  const fila = () => sqlite.prepare("SELECT existencia_diezmilesimas AS n, actualizado_en FROM sicar_existencias WHERE art_id='7'").get();
  assert.equal(fila().n, -10000);
  sqlite.prepare("UPDATE sicar_existencias SET actualizado_en='2000-01-01T00:00:00.000Z' WHERE art_id='7'").run();
  aplicar(repo, { ...base, batch_id: 'lote-2', sequence: '2', existencias: [{ art_id: '7', existencia: '2.5000' }] });
  assert.equal(fila().n, 25000);
  assert.notEqual(fila().actualizado_en, '2000-01-01T00:00:00.000Z');
  aplicar(repo, { ...base, batch_id: 'lote-3', sequence: '3', existencias: [{ art_id: '7', existencia: null }, { art_id: '99', existencia: null }] });
  assert.equal(fila(), undefined);
  aplicar(repo, { ...base, batch_id: 'lote-4', sequence: '4', existencias: [{ art_id: '5', existencia: '-0.0000' }] });
  assert.equal(sqlite.prepare("SELECT existencia_diezmilesimas AS n FROM sicar_existencias WHERE art_id='5'").get().n, 0);
  assert.equal(sqlite.prepare("SELECT typeof(existencia_diezmilesimas) AS t FROM sicar_existencias WHERE art_id='5'").get().t, 'integer');
  aplicar(repo, { ...base, batch_id: 'lote-5', sequence: '1', existencias: [{ art_id: '8', existencia: '3.0000' }] }, 2);
  assert.deepEqual(repo.listarExistencias().map(({ sucursal_id, art_id, existencia_diezmilesimas }) =>
    ({ sucursal_id, art_id, existencia_diezmilesimas })), [
    { sucursal_id: 1, art_id: '5', existencia_diezmilesimas: 0 }, { sucursal_id: 1, art_id: '8', existencia_diezmilesimas: 1 },
    { sucursal_id: 2, art_id: '8', existencia_diezmilesimas: 30000 }]);
  const sin = aplicar(repo, { ...base, batch_id: 'lote-6', sequence: '5' });
  assert.equal(Object.hasOwn(sin.aceptados, 'existencias'), false, 'un lote sin la llave no la reporta');
});

function corteDe(id, extra = {}) {
  return { cor_id: id, caj_id: '2', fecha_local: '2026-10-22T20:15:00', usu_id: '3',
    contado: '1500.00', calculado: '1500.33', diferencia: '-0.33', retiro: '10.50',
    pagos: [{ tpa_id: '1', contado: '1000.00', calculado: '1000.33', diferencia: '-0.33', retiro: '0.00' },
      { tpa_id: '2', contado: '500.00', calculado: '500.00', diferencia: '-0.00', retiro: '10.50' }],
    cobros: [{ usu_id: '3', ventas: 12, total: '1500.33', canceladas: 1, total_canceladas: '80.00' },
      { usu_id: null, ventas: 2, total: '20.00', canceladas: 0, total_canceladas: '0.00' }], ...extra };
}

test('guarda cortes con centavos con signo, reemplaza pagos y cobros al reenviar y separa tiendas', t => {
  const { sqlite, repo } = prepararDB(t);
  assert.deepEqual(repo.listarCortes(), []);
  const base = { ...lote(), clientes: [], ventas: [] };
  const recibo = aplicar(repo, { ...base, cortes: [corteDe('5')] });
  assert.deepEqual(recibo.aceptados, { clientes: 0, ventas: 0, cortes: 1 });
  const corte = sqlite.prepare('SELECT * FROM sicar_cortes').get();
  assert.deepEqual([corte.contado_centavos, corte.calculado_centavos, corte.diferencia_centavos, corte.retiro_centavos],
    [150000, 150033, -33, 1050]);
  assert.equal(corte.usu_id, '3');
  const pagos = () => sqlite.prepare('SELECT tpa_id, diferencia_centavos AS d, retiro_centavos AS r FROM sicar_cortes_pagos ORDER BY tpa_id').all();
  assert.deepEqual(pagos(), [{ tpa_id: '1', d: -33, r: 0 }, { tpa_id: '2', d: 0, r: 1050 }]);
  assert.equal(sqlite.prepare("SELECT typeof(diferencia_centavos) AS t FROM sicar_cortes_pagos WHERE tpa_id='2'").get().t, 'integer');
  const cobros = () => sqlite.prepare('SELECT usu_id, ventas, total_centavos AS t, canceladas, total_canceladas_centavos AS tc FROM sicar_cortes_cobros ORDER BY usu_id').all();
  assert.deepEqual(cobros(), [{ usu_id: '', ventas: 2, t: 2000, canceladas: 0, tc: 0 },
    { usu_id: '3', ventas: 12, t: 150033, canceladas: 1, tc: 8000 }]);
  aplicar(repo, { ...base, batch_id: 'lote-2', sequence: '2', cortes: [corteDe('5', { diferencia: '-0.00', usu_id: null,
    pagos: [{ tpa_id: '1', contado: '1.00', calculado: '1.00', diferencia: '0.00', retiro: '0.00' }],
    cobros: [{ usu_id: '3', ventas: 1, total: '1.00', canceladas: 0, total_canceladas: '0.00' }] })] });
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM sicar_cortes').get().n, 1);
  assert.equal(sqlite.prepare('SELECT diferencia_centavos AS d, usu_id FROM sicar_cortes').get().d, 0);
  assert.equal(sqlite.prepare('SELECT usu_id FROM sicar_cortes').get().usu_id, null);
  assert.deepEqual(pagos().map(p => p.tpa_id), ['1']);
  assert.deepEqual(cobros(), [{ usu_id: '3', ventas: 1, t: 100, canceladas: 0, tc: 0 }]);
  aplicar(repo, { ...base, batch_id: 'lote-3', sequence: '1', cortes: [corteDe('5')] }, 2);
  assert.deepEqual(repo.listarCortes().map(c => [c.sucursal_id, c.cor_id]), [[1, '5'], [2, '5']]);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM sicar_cortes_pagos').get().n, 3);
  const sin = aplicar(repo, { ...base, batch_id: 'lote-4', sequence: '3' });
  assert.equal(Object.hasOwn(sin.aceptados, 'cortes'), false, 'un lote sin la llave no la reporta');
});

test('mostrador: guarda centavos y renglones sin tocar ventas ni clientes, reenviar reemplaza y la cancelacion corta conserva el total', t => {
  const { sqlite, repo } = prepararDB(t);
  assert.deepEqual(repo.listarMostrador(), []);
  const base = { ...lote(), clientes: [], ventas: [] };
  const renglon = (art_id, importe_con) => ({ art_id, cantidad: '1.5000', importe_con, descuento_total: '0.50' });
  const fila = { ven_id: '70', fecha_local: '2026-10-22T10:00:00', estado: 'vigente', total: '30.25',
    detalle: [renglon('1', '10.25'), renglon('2', '20.00')] };
  const recibo = aplicar(repo, { ...base, mostrador: [fila] });
  assert.deepEqual(recibo.aceptados, { clientes: 0, ventas: 0, mostrador: 1 });
  assert.deepEqual(repo.listarMostrador().map(({ sucursal_id, ven_id, estado, total_centavos }) => ({ sucursal_id, ven_id, estado, total_centavos })),
    [{ sucursal_id: 1, ven_id: '70', estado: 'vigente', total_centavos: 3025 }]);
  const renglones = () => sqlite.prepare('SELECT renglon, art_id, cantidad, importe_centavos, descuento_centavos FROM sicar_detalles_mostrador ORDER BY renglon').all();
  assert.deepEqual(renglones(), [{ renglon: 0, art_id: '1', cantidad: '1.5000', importe_centavos: 1025, descuento_centavos: 50 },
    { renglon: 1, art_id: '2', cantidad: '1.5000', importe_centavos: 2000, descuento_centavos: 50 }]);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM sicar_ventas').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM sicar_clientes').get().n, 0);
  aplicar(repo, { ...base, batch_id: 'lote-2', sequence: '2', mostrador: [{ ...fila, total: '5.00', detalle: [renglon('3', '5.00')] }] });
  assert.deepEqual(renglones().map(r => r.art_id), ['3']);
  assert.equal(repo.listarMostrador()[0].total_centavos, 500);
  aplicar(repo, { ...base, batch_id: 'lote-3', sequence: '3', mostrador: [{ ven_id: '70', estado: 'cancelada' }, { ven_id: '99', estado: 'cancelada' }] });
  assert.deepEqual(repo.listarMostrador().map(f => [f.ven_id, f.estado, f.total_centavos]), [['70', 'cancelada', 500]]);
  assert.equal(renglones().length, 1);
  aplicar(repo, { ...base, batch_id: 'lote-4', sequence: '1', mostrador: [fila] }, 2);
  assert.deepEqual(repo.listarMostrador().map(f => [f.sucursal_id, f.ven_id]), [[1, '70'], [2, '70']]);
  const sin = aplicar(repo, { ...base, batch_id: 'lote-5', sequence: '4' });
  assert.equal(Object.hasOwn(sin.aceptados, 'mostrador'), false, 'un lote sin la llave no la reporta');
  assert.deepEqual(sqlite.pragma('foreign_key_check'), []);
});

test('mostrador: una venta con cliente (vigente o cancelada) con el mismo ven_id borra la fila de mostrador y sus renglones', t => {
  const { sqlite, repo } = prepararDB(t);
  const renglon = { art_id: '1', cantidad: '1.0000', importe_con: '100.00', descuento_total: '0.00' };
  const fila = ven_id => ({ ven_id, fecha_local: '2026-10-12T16:30:00', estado: 'vigente', total: '100.00', detalle: [renglon] });
  const venta = lote().ventas[0];
  aplicar(repo, { ...lote(), clientes: [], ventas: [], mostrador: [fila(venta.ven_id), fila('71'), fila('72')] });
  assert.equal(repo.listarMostrador().length, 3);
  aplicar(repo, { ...lote('2'), ventas: [venta, { ...venta, ven_id: '71', estado: 'cancelada' }] });
  assert.deepEqual(repo.listarMostrador().map(f => f.ven_id), ['72']);
  assert.deepEqual(sqlite.prepare('SELECT ven_id FROM sicar_detalles_mostrador').all(), [{ ven_id: '72' }]);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM sicar_ventas').get().n, 2);
  // En el mismo lote gana la venta con cliente: no queda fila de mostrador.
  aplicar(repo, { ...lote('3'), ventas: [{ ...venta, ven_id: '73' }], mostrador: [fila('73')] });
  assert.deepEqual(repo.listarMostrador().map(f => f.ven_id), ['72']);
  // La misma venta en otra tienda no se toca.
  aplicar(repo, { ...lote('1'), clientes: [], ventas: [], mostrador: [fila('74')] }, 2);
  aplicar(repo, { ...lote('4'), ventas: [{ ...venta, ven_id: '74' }] });
  assert.deepEqual(repo.listarMostrador().map(f => [f.sucursal_id, f.ven_id]), [[1, '72'], [2, '74']]);
});

test('mostrador: una venta con cliente publico en general no borra la fila de mostrador, y mostrador no entra si ya hay venta con cliente', t => {
  const { sqlite, repo } = prepararDB(t);
  const renglon = { art_id: '1', cantidad: '1.0000', importe_con: '100.00', descuento_total: '0.00' };
  const fila = ven_id => ({ ven_id, fecha_local: '2026-10-12T16:30:00', estado: 'vigente', total: '100.00', detalle: [renglon] });
  const venta = lote().ventas[0];
  const publico = { cli_id: '1', nombre: 'PUBLICO EN GENERAL', telefono: null, celular: null, email: null, rfc: null };
  aplicar(repo, { ...lote(), clientes: [], ventas: [], mostrador: [fila('80')] });
  const recibo = aplicar(repo, { ...lote('2'), clientes: [publico], ventas: [{ ...venta, ven_id: '80', cli_id: '1' }] });
  assert.equal(recibo.descartados.ventas, 1, 'la venta con cliente publico se descarta');
  assert.deepEqual(repo.listarMostrador().map(f => f.ven_id), ['80']);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM sicar_detalles_mostrador').get().n, 1);
  // Venta con cliente ya guardada: mostrador con el mismo ven_id no entra, pero el recibo lo cuenta.
  aplicar(repo, lote('3'));
  const r = aplicar(repo, { ...lote('4'), clientes: [], ventas: [], mostrador: [fila(venta.ven_id), fila('81')] });
  assert.equal(r.aceptados.mostrador, 2);
  assert.deepEqual(repo.listarMostrador().map(f => f.ven_id), ['80', '81']);
  // Una venta excluida (sin cliente) no bloquea mostrador.
  aplicar(repo, { ...lote('5'), clientes: [], ventas: [{ ven_id: '82', estado: 'excluida' }], mostrador: [fila('82')] });
  assert.deepEqual(repo.listarMostrador().map(f => f.ven_id), ['80', '81', '82']);
});

test('mostrador: si el mismo lote marca excluida la venta con cliente, la fila de mostrador entra', t => {
  const { sqlite, repo } = prepararDB(t);
  const venta = lote().ventas[0];
  aplicar(repo, lote());
  const fila = { ven_id: venta.ven_id, fecha_local: '2026-10-12T16:30:00', estado: 'vigente', total: '100.00',
    detalle: [{ art_id: '1', cantidad: '1.0000', importe_con: '100.00', descuento_total: '0.00' }] };
  aplicar(repo, { ...lote('2'), clientes: [], ventas: [{ ven_id: venta.ven_id, estado: 'excluida' }], mostrador: [fila] });
  assert.equal(sqlite.prepare('SELECT estado FROM sicar_ventas WHERE ven_id=?').get(venta.ven_id).estado, 'excluida');
  assert.deepEqual(repo.listarMostrador().map(f => [f.ven_id, f.total_centavos]), [[venta.ven_id, 10000]]);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM sicar_detalles_mostrador').get().n, 1);
});

function traspasoDe(id, extra = {}) {
  return { tra_id: id, folio: 'T-0001', suc_origen: '1', suc_destino: '2', fecha: '2026-10-22', estado: 'enviado',
    fecha_aplicado: null, fecha_cancelado: null, total: '1500.50',
    detalle: [{ art_id: '10', cantidad: '3.0000', precio_sin: '100.00', precio_con: '116.00' },
      { art_id: '11', cantidad: '1.5000', precio_sin: '50.00', precio_con: '58.00' }], ...extra };
}

test('guarda traspasos en centavos, reemplaza el detalle al reenviar, separa tiendas y crea las tablas de mapa vacias', t => {
  const { sqlite, repo } = prepararDB(t);
  assert.deepEqual(repo.listarTraspasos(), []);
  for (const tabla of ['sicar_sucursales_mapa', 'sicar_sucursales_mapa_historial']) {
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS n FROM ${tabla}`).get().n, 0);
  }
  assert.deepEqual(sqlite.pragma('table_info(sicar_sucursales_mapa)').map(c => c.name), 
    ['sicar_sucursal', 'sucursal_id', 'asignado_por', 'asignado_en', 'baja', 'nombre', 'aclarado_en', 'aclarado_nota', 'aclarado_por']);
  assert.deepEqual(sqlite.pragma('table_info(sicar_sucursales_mapa_historial)').map(c => c.name),
    ['id', 'sicar_sucursal', 'anterior', 'nuevo', 'actor', 'fecha']);
  const base = { ...lote(), clientes: [], ventas: [] };
  const recibo = aplicar(repo, { ...base, traspasos: [traspasoDe('7')] });
  assert.deepEqual(recibo.aceptados, { clientes: 0, ventas: 0, traspasos: 1 });
  const fila = sqlite.prepare('SELECT * FROM sicar_traspasos').get();
  assert.deepEqual([fila.tra_id, fila.folio, fila.suc_origen, fila.suc_destino, fila.fecha, fila.estado, fila.total_centavos],
    ['7', 'T-0001', '1', '2', '2026-10-22', 'enviado', 150050]);
  assert.deepEqual([fila.fecha_aplicado, fila.fecha_cancelado], [null, null]);
  const detalle = () => sqlite.prepare(`SELECT art_id, cantidad, precio_sin_centavos AS s, precio_con_centavos AS c
    FROM sicar_traspasos_detalle ORDER BY art_id`).all();
  assert.deepEqual(detalle(), [{ art_id: '10', cantidad: '3.0000', s: 10000, c: 11600 }, { art_id: '11', cantidad: '1.5000', s: 5000, c: 5800 }]);
  assert.equal(sqlite.prepare("SELECT typeof(precio_con_centavos) AS t FROM sicar_traspasos_detalle WHERE art_id='10'").get().t, 'integer');
  aplicar(repo, { ...base, batch_id: 'lote-2', sequence: '2', traspasos: [traspasoDe('7', { estado: 'recibido', fecha_aplicado: '2026-10-23T09:30:00',
    total: '10.00', detalle: [{ art_id: '10', cantidad: '1.0000', precio_sin: '10.00', precio_con: '11.60' }] })] });
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM sicar_traspasos').get().n, 1);
  const nueva = sqlite.prepare('SELECT estado, fecha_aplicado, total_centavos FROM sicar_traspasos').get();
  assert.deepEqual({ ...nueva }, { estado: 'recibido', fecha_aplicado: '2026-10-23T09:30:00', total_centavos: 1000 });
  assert.deepEqual(detalle(), [{ art_id: '10', cantidad: '1.0000', s: 1000, c: 1160 }]);
  aplicar(repo, { ...base, batch_id: 'lote-3', sequence: '1', traspasos: [traspasoDe('7')] }, 2);
  assert.deepEqual(repo.listarTraspasos().map(f => [f.sucursal_id, f.tra_id]), [[1, '7'], [2, '7']]);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM sicar_traspasos_detalle').get().n, 3);
  const sin = aplicar(repo, { ...base, batch_id: 'lote-4', sequence: '3' });
  assert.equal(Object.hasOwn(sin.aceptados, 'traspasos'), false, 'un lote sin la llave no la reporta');
});

test('traspasos omitidos: upsert que conserva primera_vez, codigo raro como OTRO y se borran al llegar validos', t => {
  const { sqlite, repo } = prepararDB(t);
  const base = { ...lote(), clientes: [], ventas: [] };
  const omitidos = () => sqlite.prepare('SELECT sucursal_id, tra_id, codigo, primera_vez, ultima_vez FROM sicar_traspasos_omitidos ORDER BY tra_id').all();
  const recibo = aplicar(repo, { ...base, traspasos_omitidos: [{ tra_id: '7', codigo: 'DETALLE_FUERA_DE_LIMITE' },
    { tra_id: '8', codigo: 'NADIE_LO_CONOCE' }, { tra_id: '9', codigo: 7 }] });
  assert.deepEqual(recibo.aceptados, { clientes: 0, ventas: 0, traspasos_omitidos: 3 });
  assert.deepEqual(omitidos().map(o => [o.sucursal_id, o.tra_id, o.codigo]),
    [[1, '7', 'DETALLE_FUERA_DE_LIMITE'], [1, '8', 'OTRO'], [1, '9', 'OTRO']]);
  sqlite.prepare("UPDATE sicar_traspasos_omitidos SET primera_vez='2026-01-01T00:00:00.000Z', ultima_vez='2026-01-01T00:00:00.000Z'").run();
  aplicar(repo, { ...base, batch_id: 'lote-2', sequence: '2', traspasos_omitidos: [{ tra_id: '7', codigo: 'FECHA_INVALIDA' }] });
  const siete = omitidos().find(o => o.tra_id === '7');
  assert.equal(siete.primera_vez, '2026-01-01T00:00:00.000Z', 'conserva la primera vez');
  assert.notEqual(siete.ultima_vez, '2026-01-01T00:00:00.000Z');
  assert.equal(siete.codigo, 'FECHA_INVALIDA');
  assert.equal(omitidos().length, 3, 'sin duplicados');
  // Otra tienda con el mismo tra_id: no se mezcla, y el traspaso valido de la tienda 1 solo borra el suyo.
  aplicar(repo, { ...base, batch_id: 'lote-3', sequence: '1', traspasos_omitidos: [{ tra_id: '7', codigo: 'OTRO' }] }, 2);
  aplicar(repo, { ...base, batch_id: 'lote-4', sequence: '3', traspasos: [traspasoDe('7')] });
  assert.deepEqual(omitidos().map(o => [o.sucursal_id, o.tra_id]), [[2, '7'], [1, '8'], [1, '9']]);
  // Mismo lote con el omitido y el valido: gana el valido.
  aplicar(repo, { ...base, batch_id: 'lote-5', sequence: '4', traspasos: [traspasoDe('8')], traspasos_omitidos: [{ tra_id: '8', codigo: 'OTRO' }] });
  assert.deepEqual(omitidos().map(o => [o.sucursal_id, o.tra_id]), [[2, '7'], [1, '9']]);
  const sin = aplicar(repo, { ...base, batch_id: 'lote-6', sequence: '5' });
  assert.equal(Object.hasOwn(sin.aceptados, 'traspasos_omitidos'), false, 'un lote sin la llave no la reporta');
  assert.equal(omitidos().length, 2);
});

function compraTask3() {
  return { com_id: '9007199254740993', fecha: '2026-11-03T10:30:00', pro_id: '7', folio: '', comentario: '',
    estado: 'vigente', cancelada_en: null, total_con: '340.00', detalle: [
      { art_id: '81', cantidad: '1.0000', precio_sin: '86.21', precio_con: '100.00', importe_con: '100.00' },
      { art_id: '81', cantidad: '2.0000', precio_sin: '103.45', precio_con: '120.00', importe_con: '240.00' },
    ] };
}
test('Task 3: guarda centavos y renglones repetidos intactos, reenvia y cancela conservando primera_vez', t => {
  const { sqlite, repo } = prepararDB(t);
  const c = compraTask3();
  const datos = { ...lote(), clientes: [], ventas: [], compras: [c] };
  aplicar(repo, datos);
  const primera = sqlite.prepare('SELECT * FROM sicar_compras').get();
  assert.equal(primera.total_centavos, 34000);
  assert.ok(Number.isFinite(Date.parse(primera.primera_vez)));
  const filas = () => sqlite.prepare(`SELECT renglon, art_id, cantidad, precio_sin_centavos, precio_con_centavos,
    importe_con_centavos FROM sicar_compras_detalle ORDER BY renglon`).all();
  const esperado = [
    { renglon: 0, art_id: '81', cantidad: '1.0000', precio_sin_centavos: 8621, precio_con_centavos: 10000, importe_con_centavos: 10000 },
    { renglon: 1, art_id: '81', cantidad: '2.0000', precio_sin_centavos: 10345, precio_con_centavos: 12000, importe_con_centavos: 24000 },
  ];
  assert.deepEqual(filas(), esperado);
  aplicar(repo, datos);
  aplicar(repo, { ...datos, batch_id: 'nuevo', sequence: '2' });
  assert.deepEqual(filas(), esperado);
  sqlite.prepare('UPDATE sicar_compras SET primera_vez=?').run('2026-11-01T00:00:00.000Z');
  aplicar(repo, { ...datos, batch_id: 'cancelacion', sequence: '3',
    compras: [{ ...c, estado: 'cancelada', cancelada_en: '2026-11-03T11:00:00', detalle: [c.detalle[1]] }] });
  const cancelada = sqlite.prepare('SELECT * FROM sicar_compras').get();
  assert.equal(cancelada.estado, 'cancelada');
  assert.equal(cancelada.cancelada_en, '2026-11-03T11:00:00');
  assert.equal(cancelada.primera_vez, '2026-11-01T00:00:00.000Z');
  assert.deepEqual(filas(), [{ ...esperado[1], renglon: 0 }]);
  aplicar(repo, datos, 2);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_compras').get().n, 2);
  assert.deepEqual(sqlite.pragma('foreign_key_check'), []);
  assert.ok(sqlite.pragma('index_list(sicar_compras_detalle)').some(i =>
    JSON.stringify(sqlite.pragma(`index_info(${i.name})`).map(c => c.name)) === '["sucursal_id","art_id"]'));
});
test('Task 3: RFC ausente conserva, null borra y migracion vieja no pierde proveedores', t => {
  const { sqlite, repo } = prepararDB(t);
  const enviar = (sequence, proveedor) => aplicar(repo, { ...lote(sequence), clientes: [], ventas: [], proveedores: [proveedor] });
  enviar('1', { prv_id: '7', nombre: 'Proveedor', rfc: 'XAXX010101000' });
  enviar('2', { prv_id: '7', nombre: 'Otro nombre' });
  assert.equal(sqlite.prepare('SELECT rfc FROM sicar_proveedores').get().rfc, 'XAXX010101000');
  enviar('3', { prv_id: '7', nombre: 'Otro nombre', rfc: null });
  assert.equal(sqlite.prepare('SELECT rfc FROM sicar_proveedores').get().rfc, null);
  sqlite.exec('ALTER TABLE sicar_proveedores DROP COLUMN rfc');
  require('./sicarRepositorio').crearRepositorioSicar(sqlite);
  require('./sicarRepositorio').crearRepositorioSicar(sqlite);
  assert.deepEqual(sqlite.prepare('SELECT prv_id, nombre, rfc FROM sicar_proveedores').all(),
    [{ prv_id: '7', nombre: 'Otro nombre', rfc: null }]);
});
test('Task 3: hook recibe ids despues del guardado y no se dispara en rechazo o repeticion del batch', t => {
  const { sqlite } = prepararDB(t);
  const llamadas = [];
  const repo = require('./sicarRepositorio').crearRepositorioSicar(sqlite, { alGuardarCompras(sucursalId, ids) {
    assert.equal(sqlite.inTransaction, false);
    assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_compras').get().n, 1);
    llamadas.push([sucursalId, ids]);
  } });
  const datos = { ...lote(), clientes: [], ventas: [], compras: [compraTask3()] };
  aplicar(repo, datos);
  aplicar(repo, datos);
  assert.throws(() => aplicar(repo, { ...datos, batch_id: 'mal', sequence: '8' }));
  aplicar(repo, { ...lote('2'), clientes: [], ventas: [] });
  assert.deepEqual(llamadas, [[1, ['9007199254740993']]]);
});
test('Task 3: omitidas se actualizan sin duplicar y compra valida elimina su alerta', t => {
  const { sqlite, repo } = prepararDB(t);
  const c = compraTask3();
  const datos = { ...lote(), clientes: [], ventas: [], compras_omitidas: [{ com_id: c.com_id, codigo: 'SIN_DETALLE' }] };
  aplicar(repo, datos);
  const primera = sqlite.prepare('SELECT primera_vez FROM sicar_compras_omitidas').get().primera_vez;
  aplicar(repo, { ...datos, batch_id: 'dos', sequence: '2' });
  assert.deepEqual(sqlite.prepare('SELECT com_id, codigo, primera_vez FROM sicar_compras_omitidas').all(),
    [{ com_id: c.com_id, codigo: 'SIN_DETALLE', primera_vez: primera }]);
  aplicar(repo, { ...datos, batch_id: 'tres', sequence: '3', compras: [c] });
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_compras_omitidas').get().n, 0);
});

test('Task 3: fallo al insertar detalle revierte compra, RFC, alertas y secuencia sin ejecutar hook', t => {
  const { sqlite } = prepararDB(t);
  let llamadas = 0;
  const repo = require('./sicarRepositorio').crearRepositorioSicar(sqlite, { alGuardarCompras() { llamadas++; } });
  const datos = { ...lote(), clientes: [], ventas: [], compras: [compraTask3()],
    proveedores: [{ prv_id: '7', nombre: 'Proveedor', rfc: 'XAXX010101000' }],
    compras_omitidas: [{ com_id: '9', codigo: 'SIN_DETALLE' }] };
  sqlite.exec(`CREATE TEMP TRIGGER fallar_compra BEFORE INSERT ON sicar_compras_detalle
    WHEN NEW.renglon=1 BEGIN SELECT RAISE(ABORT, 'fallo de prueba'); END`);
  assert.throws(() => aplicar(repo, datos), /fallo de prueba/);
  for (const tabla of ['sicar_compras', 'sicar_compras_detalle', 'sicar_compras_omitidas', 'sicar_proveedores', 'sicar_envios']) {
    assert.equal(sqlite.prepare(`SELECT count(*) n FROM ${tabla}`).get().n, 0);
  }
  assert.equal(repo.estado(1).siguiente_secuencia, '1');
  assert.equal(llamadas, 0);
  sqlite.exec('DROP TRIGGER fallar_compra');
  const recibo = aplicar(repo, datos);
  assert.equal(recibo.aceptados.compras, 1);
  assert.equal(recibo.aceptados.compras_omitidas, 1);
  assert.equal(llamadas, 1);
});

test('Ronda 1: hook fallido conserva recibo y compras y registra solo HOOK_COMPRAS_FALLO', t => {
  const { sqlite } = prepararDB(t);
  const errores = [];
  t.mock.method(console, 'error', (...args) => errores.push(args));
  const repo = require('./sicarRepositorio').crearRepositorioSicar(sqlite, { alGuardarCompras() {
    throw new Error('Datos privados de la compra');
  } });
  const datos = { ...lote(), clientes: [], ventas: [], compras: [compraTask3()] };
  let recibo;
  assert.doesNotThrow(() => { recibo = aplicar(repo, datos); });
  assert.equal(recibo.aceptados.compras, 1);
  assert.equal(sqlite.prepare('SELECT total_centavos FROM sicar_compras').get().total_centavos, 34000);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_compras_detalle').get().n, 2);
  assert.equal(repo.estado(1).siguiente_secuencia, '2');
  assert.deepEqual(errores, [['HOOK_COMPRAS_FALLO']]);
  assert.deepEqual(aplicar(repo, datos), recibo);
  assert.equal(errores.length, 1);
});

test('Ronda 1: codigo desconocido se guarda como OTRO y conserva las ventas del lote', t => {
  const { sqlite, repo } = prepararDB(t);
  const datos = { ...lote(), compras_omitidas: [{ com_id: '8', codigo: 'NUEVO_CODIGO' }] };
  const recibo = aplicar(repo, datos);
  assert.equal(recibo.aceptados.ventas, 1);
  assert.equal(recibo.aceptados.compras_omitidas, 1);
  assert.deepEqual(sqlite.prepare('SELECT com_id, codigo FROM sicar_compras_omitidas').all(), [{ com_id: '8', codigo: 'OTRO' }]);
  assert.equal(sqlite.prepare('SELECT total_centavos FROM sicar_ventas').get().total_centavos, 10000);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_detalles').get().n, 2);
});
