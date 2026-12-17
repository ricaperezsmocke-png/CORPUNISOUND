const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('./sicarRepositorio');
const { consultarTraspasosSicar, listarMapaSicar, asignarMapaSicar } = require('./sicarTraspasos');

const HOY = '2026-10-23';
test('aclarado: guarda, lista, audita, repite sin recalcular y permite quitar', t => {
  const sqlite = escenario(t);
  asignarMapaSicar(sqlite, { sicar_sucursal: '3', baja: true }, '77', TODAS, () => true);
  sqlite.exec('DELETE FROM seguimiento_pendientes; DELETE FROM sicar_sucursales_mapa_historial');
  const aclarar = datos => require('./sicarTraspasos').aclararBajaSicar(sqlite, { sicar_sucursal: 3, ...datos }, '88', TODAS);
  aclarar({ aclarado: true, nota: '  la mercancía se ajustó  ' });
  const fila = listarMapaSicar(sqlite).find(m => m.sicar_sucursal === '3');
  assert.equal(fila.aclarado_nota, 'la mercancía se ajustó');
  assert.equal(fila.aclarado_por, '88');
  assert.equal(new Date(fila.aclarado_en).toISOString(), fila.aclarado_en);
  aclarar({ aclarado: true, nota: 'la mercancía se ajustó' });
  const historial = () => sqlite.prepare('SELECT anterior, nuevo, actor, fecha FROM sicar_sucursales_mapa_historial').all();
  assert.deepEqual(historial(), [{ anterior: 'baja', nuevo: 'aclarado', actor: '88', fecha: fila.aclarado_en }]);
  aclarar({ aclarado: true, nota: 'Otra nota' });
  assert.equal(historial().length, 2);
  aclarar({ aclarado: false });
  aclarar({ aclarado: false });
  assert.equal(historial().length, 3);
  assert.deepEqual([historial()[2].anterior, historial()[2].nuevo, historial()[2].actor], ['aclarado', 'baja', '88']);
  const fin = listarMapaSicar(sqlite).find(m => m.sicar_sucursal === '3');
  assert.deepEqual([fin.aclarado_en, fin.aclarado_nota, fin.aclarado_por], [null, null, null]);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM seguimiento_pendientes').get().n, 0);
});

test('aclarado: rechaza datos inválidos, falta de actor y alcance parcial sin escribir', t => {
  const { sqlite } = prepararDB(t);
  sqlite.exec("INSERT INTO sicar_sucursales_mapa(sicar_sucursal, baja) VALUES ('3', 1), ('7', 0)");
  const aclarar = (datos, actor = '77', alcance = TODAS) => require('./sicarTraspasos').aclararBajaSicar(sqlite, datos, actor, alcance);
  const base = { sicar_sucursal: '3', aclarado: true, nota: 'Bien' };
  for (const datos of [null, [], ...[undefined, null, 2, '', 'ab', 'a'.repeat(201)].map(nota => ({ ...base, nota })),
    ...['true', 1, null, undefined].map(aclarado => ({ ...base, aclarado })),
    ...['7', '9', '0', 'x', {}, null].map(sicar_sucursal => ({ ...base, sicar_sucursal }))]) {
    assert.throws(() => aclarar(datos), errorCon(400));
  }
  assert.throws(() => aclarar(base, null), errorCon(401));
  assert.throws(() => aclarar(base, '77', SOLO(1)), { status: 403, message: 'El mapa de sucursales es de toda la empresa.' });
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_sucursales_mapa_historial').get().n, 0);
});

for (const sucursal_id of [3, null]) {
  test(`aclarado: salir de baja a ${sucursal_id} limpia y otra baja empieza sin aclarado`, t => {
    const { sqlite } = prepararDB(t);
    const poner = datos => asignarMapaSicar(sqlite, { sicar_sucursal: '3', ...datos }, '77', TODAS, () => true);
    poner({ baja: true });
    require('./sicarTraspasos').aclararBajaSicar(sqlite, { sicar_sucursal: '3', aclarado: true, nota: 'Ajustado' }, '77', TODAS);
    poner({ sucursal_id });
    let fila = listarMapaSicar(sqlite)[0];
    assert.deepEqual([fila.baja, fila.aclarado_en, fila.aclarado_nota, fila.aclarado_por], [false, null, null, null]);
    poner({ baja: true });
    fila = listarMapaSicar(sqlite)[0];
    assert.deepEqual([fila.baja, fila.aclarado_en, fila.aclarado_nota, fila.aclarado_por], [true, null, null, null]);
  });
}

test('aclarado: migra las tres columnas con NULL y conserva datos al reiniciar', t => {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(`CREATE TABLE sicar_sucursales_mapa (
    sicar_sucursal TEXT PRIMARY KEY, sucursal_id INTEGER, asignado_por TEXT, asignado_en TEXT, baja INTEGER, nombre TEXT);
    INSERT INTO sicar_sucursales_mapa (sicar_sucursal, sucursal_id, asignado_por, asignado_en, baja, nombre)
      VALUES ('3', NULL, '77', 'ayer', 1, 'Palenque')`);
  crearRepositorioSicar(sqlite);
  assert.deepEqual(sqlite.prepare('SELECT aclarado_en, aclarado_nota, aclarado_por FROM sicar_sucursales_mapa').get(),
    { aclarado_en: null, aclarado_nota: null, aclarado_por: null });
  sqlite.exec("UPDATE sicar_sucursales_mapa SET aclarado_en='2026-11-16T18:00:00.000Z', aclarado_nota='Ajustado', aclarado_por='88'");
  const antes = listarMapaSicar(sqlite);
  crearRepositorioSicar(sqlite);
  assert.deepEqual(listarMapaSicar(sqlite), antes);
});
test('baja: migra mapa anterior sin perder asignación y permite repetir migración', t => {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(`CREATE TABLE sicar_sucursales_mapa (
    sicar_sucursal TEXT PRIMARY KEY, sucursal_id INTEGER, asignado_por TEXT, asignado_en TEXT);
    INSERT INTO sicar_sucursales_mapa (sicar_sucursal, sucursal_id, asignado_por, asignado_en) VALUES ('3', NULL, '77', 'ayer')`);
  crearRepositorioSicar(sqlite);
  crearRepositorioSicar(sqlite);
  assert.deepEqual(sqlite.prepare('SELECT baja, nombre, asignado_por FROM sicar_sucursales_mapa').get(),
    { baja: 0, nombre: null, asignado_por: '77' });
});

test('baja: guarda, audita, es idempotente, excluye del aviso y permite reasignar', t => {
  const sqlite = escenario(t);
  const poner = datos => asignarMapaSicar(sqlite, { sicar_sucursal: '3', ...datos }, '77', TODAS, () => true);
  poner({ baja: true, nombre: '  Tienda cerrada  ' });
  assert.deepEqual(sqlite.prepare("SELECT baja, nombre, sucursal_id FROM sicar_sucursales_mapa WHERE sicar_sucursal='3'").get(),
    { baja: 1, nombre: 'Tienda cerrada', sucursal_id: null });
  const historial = () => sqlite.prepare('SELECT anterior, nuevo, actor, fecha FROM sicar_sucursales_mapa_historial').all();
  assert.equal(historial()[0].nuevo, 'baja');
  assert.equal(historial()[0].actor, '77');
  assert.ok(Number.isFinite(Date.parse(historial()[0].fecha)));
  sqlite.exec('DELETE FROM seguimiento_pendientes');
  poner({ baja: true, nombre: 'Tienda cerrada' });
  assert.equal(historial().length, 1);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM seguimiento_pendientes').get().n, 0);
  assert.equal(listarMapaSicar(sqlite).find(m => m.sicar_sucursal === '3').baja, true);
  assert.equal(require('./sicarTraspasos').listarSinAsignarSicar(sqlite, TODAS).includes('3'), false);
  poner({ sucursal_id: '3' });
  assert.equal(historial()[1].anterior, 'baja');
  assert.equal(historial()[1].nuevo, '3');
  assert.equal(listarMapaSicar(sqlite).find(m => m.sicar_sucursal === '3').baja, false);
  poner({ baja: true, nombre: '' });
  poner({ sucursal_id: null, baja: false });
  assert.equal(historial()[3].anterior, 'baja');
  assert.equal(listarMapaSicar(sqlite).find(m => m.sicar_sucursal === '3').nombre, null);
});

for (const datos of [{ baja: true, sucursal_id: 1 }, ...['true', 1, 0, null, {}].map(baja => ({ baja })),
  ...[61, null, {}, 'a'.repeat(61)].map(nombre => ({ baja: true, nombre }))]) {
  test(`baja: rechaza cuerpo inválido ${JSON.stringify(datos)}`, t => {
    const { sqlite } = prepararDB(t);
    assert.throws(() => asignarMapaSicar(sqlite, { sicar_sucursal: '3', sucursal_id: null, ...datos }, '77', TODAS, () => true), errorCon(400));
  });
}

const TODAS = { verTodas: true, sucursalId: null };
const SOLO = id => ({ verTodas: false, sucursalId: id });
const NOMBRES = { 1: 'CEDIS', 2: 'Ocosingo' };
const errorCon = status => e => e.status === status;

let porTienda = {};
let lotes = 0;
function prepararDB(t) {
  porTienda = {};
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  return { sqlite, repo: crearRepositorioSicar(sqlite) };
}
function sembrar(repo, sucursalId, traspasos, extra = {}) {
  lotes += 1;
  porTienda[sucursalId] = (porTienda[sucursalId] || 0) + 1;
  repo.aplicarLote({ sucursalId, hash: `h${lotes}`, lote: { schema_version: 1, mapping_version: 'v', batch_id: `b${lotes}`,
    sequence: String(porTienda[sucursalId]), clientes: [], ventas: [], ...(traspasos ? { traspasos } : {}), ...extra } });
}
const omitir = (repo, sucursalId, omitidos) => sembrar(repo, sucursalId, null, { traspasos_omitidos: omitidos });
const det = (art_id, cantidad) => ({ art_id, cantidad, precio_sin: '10.00', precio_con: '11.60' });
const tra = (tra_id, folio, extra = {}) => ({ tra_id, folio, suc_origen: '6', suc_destino: '2', fecha: '2026-10-18', estado: 'enviado',
  fecha_aplicado: null, fecha_cancelado: null, total: '100.00', detalle: [det('10', '5.0000'), det('11', '2.0000')], ...extra });
function escenario(t, conMapa = true) {
  const { sqlite, repo } = prepararDB(t);
  for (const id of [1, 2, 3]) sqlite.prepare('INSERT OR IGNORE INTO sicar_tiendas (sucursal_id) VALUES (?)').run(id);
  for (const tienda of [1, 2]) {
    articulo(sqlite, tienda, '10', 'ART-10');
    articulo(sqlite, tienda, '11', 'ART-11');
  }
  sembrar(repo, 1, [
    tra('10', 'F1'),
    tra('11', 'F2', { suc_destino: '3', fecha: '2026-10-22' }),
    tra('12', 'F3', { estado: 'cancelado', fecha_cancelado: '2026-10-19' }),
    tra('13', 'F4', { fecha: '2026-10-10' }),
  ]);
  sembrar(repo, 2, [tra('20', 'F1', { estado: 'recibido', fecha_aplicado: '2026-10-19T09:00:00', detalle: [det('10', '4.0000')] })]);
  sembrar(repo, 3, [tra('30', 'F9', { suc_origen: '7', suc_destino: '3', fecha: '2026-10-01' })]);
  if (conMapa) {
    sqlite.prepare("INSERT INTO sicar_sucursales_mapa (sicar_sucursal, sucursal_id) VALUES ('6', 1), ('2', 2)").run();
  }
  return sqlite;
}
const consulta = (sqlite, filtros = {}, alcance = TODAS) => consultarTraspasosSicar(sqlite, filtros, alcance, NOMBRES, HOY);
const ids = r => r.traspasos.map(x => `${x.sucursal_id}:${x.tra_id}`).sort();

function articulo(sqlite, tienda, id, clave, descripcion = 'Guitarra') {
  sqlite.prepare(`INSERT INTO sicar_articulos (sucursal_id, art_id, clave, descripcion, actualizado_en)
    VALUES (?, ?, ?, ?, ?)`).run(tienda, id, clave, descripcion, HOY);
}

function puntasPorClave(t, recibido = '5.0000') {
  const sqlite = escenario(t);
  sqlite.exec('DELETE FROM sicar_traspasos_detalle');
  const insertar = sqlite.prepare('INSERT INTO sicar_traspasos_detalle VALUES (?, ?, ?, ?, 1000, 1160)');
  insertar.run(1, '10', '12889', '5.0000');
  insertar.run(2, '20', '12904', recibido);
  articulo(sqlite, 1, '12889', ' GUIT-1 ', 'Guitarra origen');
  articulo(sqlite, 2, '12904', 'GUIT-1', 'Guitarra destino');
  return sqlite;
}

const diferenciasF1 = sqlite => consulta(sqlite, {}, SOLO(1)).traspasos.find(x => x.tra_id === '10').diferencias;

test('por clave: mismo producto con ids locales distintos no genera diferencias', t => {
  assert.deepEqual(diferenciasF1(puntasPorClave(t)), []);
});

test('por clave: faltante conserva descripcion de origen y ambos ids locales', t => {
  assert.deepEqual(diferenciasF1(puntasPorClave(t, '3.0000')), [{
    clave: 'GUIT-1', descripcion: 'Guitarra origen', art_id_origen: '12889', art_id_destino: '12904',
    enviado: '5.0000', recibido: '3.0000', diferencia: '-2.0000',
  }]);
});

test('por clave: articulo ausente del catalogo no se oculta ni se empareja por id', t => {
  const sqlite = puntasPorClave(t);
  sqlite.exec("DELETE FROM sicar_articulos WHERE sucursal_id = 2 AND art_id = '12904'");
  assert.deepEqual(diferenciasF1(sqlite), [
    { clave: 'GUIT-1', descripcion: 'Guitarra origen', art_id_origen: '12889', art_id_destino: null,
      enviado: '5.0000', recibido: '0.0000', diferencia: '-5.0000' },
    { clave: null, descripcion: null, art_id_origen: null, art_id_destino: '12904',
      enviado: '0.0000', recibido: '5.0000', diferencia: '5.0000', sin_clave: true, llave: 'sin_clave:2:12904' },
  ]);
  sqlite.exec("DELETE FROM sicar_articulos; UPDATE sicar_traspasos_detalle SET art_id = '12889'");
  const diferencias = diferenciasF1(sqlite);
  assert.equal(diferencias.length, 2);
  assert.ok(diferencias.every(d => d.sin_clave === true && d.clave === null));
  assert.deepEqual(diferencias.map(d => [d.art_id_origen, d.art_id_destino, d.diferencia]), [
    ['12889', null, '-5.0000'], [null, '12889', '5.0000'],
  ]);
});

test('por clave: suma dos ids de destino y conserva ambos en el faltante', t => {
  const sqlite = puntasPorClave(t, '1.0000');
  articulo(sqlite, 2, '12905', 'GUIT-1');
  sqlite.exec("INSERT INTO sicar_traspasos_detalle VALUES (2, '20', '12905', '2.0000', 1000, 1160)");
  assert.deepEqual(diferenciasF1(sqlite), [{
    clave: 'GUIT-1', descripcion: 'Guitarra origen', art_id_origen: '12889', art_id_destino: '12904,12905',
    enviado: '5.0000', recibido: '3.0000', diferencia: '-2.0000',
  }]);
  sqlite.exec("UPDATE sicar_traspasos_detalle SET cantidad = '3.0000' WHERE art_id = '12904'");
  assert.deepEqual(diferenciasF1(sqlite), []);
});

test('por clave: clave vacia falla cerrando aunque coincida el id en ambas tiendas', t => {
  const sqlite = puntasPorClave(t);
  sqlite.exec("UPDATE sicar_articulos SET clave = '  '; UPDATE sicar_traspasos_detalle SET art_id = '12889' WHERE sucursal_id = 2");
  articulo(sqlite, 2, '12889', null);
  const diferencias = diferenciasF1(sqlite);
  assert.equal(diferencias.length, 2);
  assert.ok(diferencias.every(d => d.sin_clave && d.clave === null));
});

test('por clave: la comparacion es exacta y usa el catalogo de cada tienda', t => {
  const sqlite = puntasPorClave(t);
  sqlite.exec("UPDATE sicar_articulos SET clave = 'guit-1' WHERE sucursal_id = 2");
  articulo(sqlite, 1, '12904', 'GUIT-1');
  const diferencias = diferenciasF1(sqlite);
  assert.deepEqual(diferencias.map(d => d.clave), ['GUIT-1', 'guit-1']);
  assert.equal(diferencias[1].descripcion, 'Guitarra destino');
});

test('alcance: sin ver todas solo la tienda del token, y el filtro de tienda no existe', t => {
  const sqlite = escenario(t);
  assert.deepEqual(ids(consulta(sqlite, {}, SOLO(1))), ['1:10', '1:11', '1:12', '1:13']);
  assert.deepEqual(ids(consulta(sqlite, {}, SOLO(2))), ['2:20']);
  assert.deepEqual(ids(consulta(sqlite, { sucursal_id: 3 }, SOLO(2))), ['2:20'], 'un filtro ajeno no amplia el alcance');
  assert.deepEqual(ids(consulta(sqlite)), ['1:10', '1:11', '1:12', '1:13', '2:20', '3:30']);
  for (const malo of [null, { verTodas: false, sucursalId: null }, { verTodas: false, sucursalId: 0 }]) {
    assert.throws(() => consulta(sqlite, {}, malo), errorCon(403));
  }
});

test('nombres de tienda por el mapa y "SICAR N" si no esta', t => {
  const sqlite = escenario(t);
  const r = consulta(sqlite);
  const f1 = r.traspasos.find(x => x.tra_id === '10');
  assert.deepEqual([f1.origen, f1.destino], ['CEDIS', 'Ocosingo']);
  const f9 = r.traspasos.find(x => x.tra_id === '30');
  assert.deepEqual([f9.origen, f9.destino], ['SICAR 7', 'SICAR 3']);
  const sinMapa = consulta(escenario(t, false)).traspasos.find(x => x.tra_id === '10');
  assert.deepEqual([sinMapa.origen, sinMapa.destino], ['SICAR 6', 'SICAR 2']);
});

test('alertas: sin recibir mas de 3 dias, cancelado, y dias en transito', t => {
  const r = consulta(escenario(t), {}, SOLO(1));
  const por = id => r.traspasos.find(x => x.tra_id === id);
  assert.equal(por('13').dias_en_transito, 13);
  assert.equal(por('13').alertas.sin_recibir_3_dias, true);
  assert.equal(por('11').dias_en_transito, 1);
  assert.equal(por('11').alertas.sin_recibir_3_dias, false);
  assert.equal(por('12').alertas.cancelado, true);
  assert.equal(por('12').alertas.sin_recibir_3_dias, false);
  assert.equal(por('12').dias_en_transito, null);
  assert.equal(por('10').alertas.sin_recibir_3_dias, false, 'la otra punta ya lo recibio');
  const recibido = consulta(escenario(t), {}, SOLO(2)).traspasos[0];
  assert.equal(recibido.dias_en_transito, 1);
  assert.equal(recibido.total, '100.00');
});

test('diferencias por articulo entre enviado y recibido, exactas y solo con mapa y dos puntas', t => {
  const sqlite = escenario(t);
  const esperadas = [
    { clave: 'ART-10', descripcion: 'Guitarra', art_id_origen: '10', art_id_destino: '10',
      enviado: '5.0000', recibido: '4.0000', diferencia: '-1.0000' },
    { clave: 'ART-11', descripcion: 'Guitarra', art_id_origen: '11', art_id_destino: null,
      enviado: '2.0000', recibido: '0.0000', diferencia: '-2.0000' },
  ];
  for (const [alcance, id] of [[SOLO(1), '10'], [SOLO(2), '20']]) {
    const f = consulta(sqlite, {}, alcance).traspasos.find(x => x.tra_id === id);
    assert.equal(f.conciliacion, 'dos_puntas');
    assert.deepEqual(f.diferencias, esperadas);
    assert.equal(f.alertas.con_diferencias, true);
  }
  const una = consulta(sqlite, {}, SOLO(1)).traspasos.find(x => x.tra_id === '13');
  assert.deepEqual([una.conciliacion, una.diferencias], ['una_punta', []]);
  const sinMapa = consulta(escenario(t, false), {}, SOLO(1)).traspasos.find(x => x.tra_id === '10');
  assert.deepEqual([sinMapa.conciliacion, sinMapa.diferencias], ['sin_mapa', []]);
  sqlite.prepare("UPDATE sicar_traspasos_detalle SET cantidad = '5.0000' WHERE sucursal_id = 2").run();
  sqlite.prepare("INSERT INTO sicar_traspasos_detalle VALUES (2, '20', '11', '2.0000', 1000, 1160)").run();
  assert.deepEqual(consulta(sqlite, {}, SOLO(1)).traspasos.find(x => x.tra_id === '10').diferencias, []);
});

test('filtros: estado, fechas y tope de 366 dias', t => {
  const sqlite = escenario(t);
  assert.deepEqual(ids(consulta(sqlite, { estado: 'cancelado' })), ['1:12']);
  assert.deepEqual(ids(consulta(sqlite, { desde: '2026-10-20', hasta: '2026-10-23' })), ['1:11', '1:13', '3:30'], 'el envio viejo sin recibir entra siempre');
  assert.throws(() => consulta(sqlite, { estado: 'raro' }), errorCon(400));
  assert.throws(() => consulta(sqlite, { desde: 'basura' }), errorCon(400));
  assert.throws(() => consulta(sqlite, { desde: ['2026-10-01'] }), errorCon(400));
  assert.throws(() => consulta(sqlite, { desde: '2020-01-01', hasta: '2026-01-01' }), /366 d/);
});

test('mapa: solo con alcance total, valida, guarda historial y no repite cambios', t => {
  const { sqlite } = prepararDB(t);
  const existe = id => id === 1 || id === 2;
  const poner = (datos, alcance = TODAS, actor = '77') => asignarMapaSicar(sqlite, datos, actor, alcance, existe);
  assert.throws(() => poner({ sicar_sucursal: '6', sucursal_id: 1 }, SOLO(1)), errorCon(403));
  for (const malo of [null, [], { sicar_sucursal: 'x', sucursal_id: 1 }, { sicar_sucursal: '0', sucursal_id: 1 },
    { sicar_sucursal: '6', sucursal_id: 'abc' }, { sicar_sucursal: '6', sucursal_id: 0 }, { sicar_sucursal: '6', sucursal_id: true },
    { sicar_sucursal: '6', sucursal_id: 99 }, { sicar_sucursal: '6' }]) {
    assert.throws(() => poner(malo), errorCon(400));
  }
  assert.throws(() => poner({ sicar_sucursal: '6', sucursal_id: 1 }, TODAS, ''), errorCon(401));
  assert.equal(poner({ sicar_sucursal: 6, sucursal_id: 1 }).asignado_por, '77');
  poner({ sicar_sucursal: '6', sucursal_id: 1 }, TODAS, '88');
  poner({ sicar_sucursal: '6', sucursal_id: 2 }, TODAS, '88');
  poner({ sicar_sucursal: '6', sucursal_id: null }, TODAS, '99');
  const hist = sqlite.prepare('SELECT sicar_sucursal, anterior, nuevo, actor FROM sicar_sucursales_mapa_historial ORDER BY id').all();
  assert.deepEqual(hist, [{ sicar_sucursal: '6', anterior: null, nuevo: '1', actor: '77' },
    { sicar_sucursal: '6', anterior: '1', nuevo: '2', actor: '88' }, { sicar_sucursal: '6', anterior: '2', nuevo: null, actor: '99' }]);
  poner({ sicar_sucursal: '2', sucursal_id: 2 });
  const lista = listarMapaSicar(sqlite, NOMBRES);
  assert.deepEqual(lista.map(m => [m.sicar_sucursal, m.sucursal_id, m.tienda]), [['2', 2, 'Ocosingo'], ['6', null, null]]);
});

test('rutas: permisos exactos con roles vecinos y alcance del token', async t => {
  process.env.DB_PATH = ':memory:';
  process.env.SENTRY_ENABLED = 'false';
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'sicar-traspasos-desechable';
  const app = require('./server');
  const { obtenerConexionSqlite } = require('./persistencia');
  const { firmarToken } = require('./auth');
  const sqlite = obtenerConexionSqlite();
  t.after(() => sqlite.close());
  porTienda = {};
  const repo = crearRepositorioSicar(sqlite);
  const hoy = require('./fechas').fechaLocal();
  sembrar(repo, 1, [tra('10', 'F1', { fecha: hoy })]);
  sembrar(repo, 2, [tra('20', 'F2', { fecha: hoy })]);
  const vecinos = ['ver_existencias_sicar', 'realizar_traspasos', 'ver_cortes_sicar', 'ver_facturas_por_llegar', 'recibir_compra'];
  const roles = {
    971: [...vecinos, 'ver_traspasos_sicar'],
    972: vecinos,
    973: [...vecinos, 'ver_traspasos_sicar', 'administrar_sucursales', 'ver_todas_las_sucursales'],
    974: [...vecinos, 'ver_traspasos_sicar', 'administrar_sucursales'],
    975: [...vecinos, 'administrar_sucursales'],
  };
  for (const [id, permisos] of Object.entries(roles)) {
    app.DB.admin.roles.push({ id: Number(id), nombre: `Traspasos ${id}`, permisos, modulos: ['sicar', 'inventario', 'admin'] });
    app.DB.admin.usuarios.push({ id: Number(id), nombre: `Prueba ${id}`, usuario: `tra${id}`, rol_id: Number(id), sucursal_id: 1, activo: true });
  }
  const servidor = app.listen(0, '127.0.0.1');
  await new Promise(resolve => servidor.once('listening', resolve));
  t.after(async () => { servidor.closeAllConnections(); await new Promise(resolve => servidor.close(resolve)); });
  const base = `http://127.0.0.1:${servidor.address().port}`;
  const pedir = (ruta, id, opciones = {}) => fetch(base + ruta, { ...opciones,
    headers: { Authorization: `Bearer ${firmarToken({ id, rol_id: id, sucursal_id: 1 })}`, 'Content-Type': 'application/json' } })
    .then(async r => ({ status: r.status, datos: await r.json() }));
  const poner = (id, body) => pedir('/api/sicar/sucursales-mapa', id, { method: 'PUT', body: JSON.stringify(body) });

  for (const id of [972, 975]) {
    assert.equal((await pedir('/api/sicar/traspasos', id)).status, 403, `vecino ${id}`);
    assert.equal((await pedir('/api/sicar/sucursales-mapa', id)).status, 403, `vecino ${id}`);
  }
  assert.equal((await pedir('/api/sicar/traspasos', 971)).status, 200);
  const propia = await pedir('/api/sicar/traspasos?sucursal_id=2', 971);
  assert.deepEqual(propia.datos.traspasos.map(x => x.sucursal_id), [1]);
  assert.equal((await pedir('/api/sicar/traspasos', 973)).datos.traspasos.length, 2);
  omitir(repo, 1, [{ tra_id: '15', codigo: 'DETALLE_FUERA_DE_LIMITE' }]);
  omitir(repo, 2, [{ tra_id: '25', codigo: 'FECHA_INVALIDA' }]);
  assert.deepEqual((await pedir('/api/sicar/traspasos?sucursal_id=2', 971)).datos.omitidos.map(o => [o.sucursal_id, o.tra_id]), [[1, '15']],
    'el gerente de una tienda no ve los omitidos de otra');
  assert.deepEqual((await pedir('/api/sicar/traspasos', 973)).datos.omitidos.map(o => [o.sucursal_id, o.tra_id]).sort(), [[1, '15'], [2, '25']]);
  assert.equal((await pedir('/api/sicar/traspasos?estado=raro', 973)).status, 400);
  assert.equal((await pedir('/api/sicar/traspasos?desde=2020-01-01&hasta=2026-01-01', 973)).status, 400);

  assert.equal((await poner(971, { sicar_sucursal: '6', sucursal_id: 1 })).status, 403, 'ver no da para cambiar');
  assert.equal((await poner(972, { sicar_sucursal: '6', sucursal_id: 1 })).status, 403);
  assert.equal((await poner(974, { sicar_sucursal: '6', sucursal_id: 1 })).status, 403, 'sin alcance total no se cambia el mapa global');
  assert.equal((await poner(973, { sicar_sucursal: '6', sucursal_id: 9999 })).status, 400);
  const ok = await poner(973, { sicar_sucursal: '6', sucursal_id: 1 });
  assert.equal(ok.status, 200);
  assert.equal(ok.datos.asignado_por, '973');
  const mapa = await pedir('/api/sicar/sucursales-mapa', 971);
  assert.deepEqual(mapa.datos.mapa.map(m => [m.sicar_sucursal, m.sucursal_id]), [['6', 1]]);
  assert.deepEqual(mapa.datos.sin_asignar, ['2'], 'el numero 2 aparece en traspasos y no tiene mapa');
  assert.ok(mapa.datos.mapa[0].tienda);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM sicar_sucursales_mapa_historial').get().n, 1);
  assert.equal((await pedir('/api/sicar/traspasos', 'basura')).status, 401);
});

test('envios viejos sin recibir siguen apareciendo, una sola vez y con el alcance de la tienda', t => {
  const sqlite = escenario(t);
  const repo = crearRepositorioSicar(sqlite);
  sembrar(repo, 1, [tra('14', 'F5', { fecha: '2026-08-24' }), tra('15', 'F6', { fecha: '2026-08-25', estado: 'cancelado', fecha_cancelado: '2026-08-26' })]);
  sembrar(repo, 3, [tra('31', 'F7', { fecha: '2026-08-24', suc_origen: '7', suc_destino: '3' })]);
  const viejo = consulta(sqlite, {}, SOLO(1)).traspasos.find(x => x.tra_id === '14');
  assert.ok(viejo, 'el envio de hace 60 dias aparece sin desde');
  assert.equal(viejo.alertas.sin_recibir_3_dias, true);
  assert.equal(viejo.dias_en_transito, 60);
  assert.equal(consulta(sqlite, {}, SOLO(1)).traspasos.find(x => x.tra_id === '15'), undefined, 'un cancelado viejo no se cuela');
  assert.equal(consulta(sqlite, {}, SOLO(2)).traspasos.some(x => x.tra_id === '31' || x.tra_id === '14'), false);
  assert.equal(consulta(sqlite, { desde: '2026-10-20', hasta: '2026-10-23' }, SOLO(1)).traspasos.some(x => x.tra_id === '14'), true);
  const ancho = consulta(sqlite, { desde: '2026-08-01' }, SOLO(1)).traspasos.filter(x => x.tra_id === '14');
  assert.equal(ancho.length, 1, 'una sola vez aunque entre por las dos consultas');
  assert.equal(consulta(sqlite, { estado: 'recibido' }, SOLO(1)).traspasos.some(x => x.tra_id === '14'), false);
  assert.equal(ids(consulta(sqlite)).includes('3:31'), true);
});

test('la otra punta se busca por el mapa: una tercera tienda no apaga la alerta y dos candidatos son ambiguos', t => {
  const sqlite = escenario(t);
  const repo = crearRepositorioSicar(sqlite);
  sembrar(repo, 3, [tra('32', 'F4', { estado: 'recibido', fecha: '2026-10-10', fecha_aplicado: '2026-10-11' })]);
  const f4 = consulta(sqlite, {}, SOLO(1)).traspasos.find(x => x.tra_id === '13');
  assert.equal(f4.alertas.sin_recibir_3_dias, true, 'un recibido de otra tienda no la apaga');
  assert.equal(f4.conciliacion, 'una_punta');
  const ajena = consulta(sqlite, {}, SOLO(3)).traspasos.find(x => x.tra_id === '32');
  assert.deepEqual([ajena.conciliacion, ajena.alertas.sin_conciliar], ['mapa_no_coincide', true]);
  sembrar(repo, 2, [tra('21', 'F1', { estado: 'recibido', fecha_aplicado: '2026-10-19T10:00:00', detalle: [det('10', '5.0000')] })]);
  const amb = consulta(sqlite, {}, SOLO(1)).traspasos.find(x => x.tra_id === '10');
  assert.equal(amb.alertas.puntas_ambiguas, true);
  assert.deepEqual(amb.diferencias, []);
  assert.equal(amb.alertas.sin_recibir_3_dias, true, 'con candidatos ambiguos no se da por recibido');
  assert.equal(consulta(sqlite, {}, SOLO(1)).traspasos.find(x => x.tra_id === '13').alertas.puntas_ambiguas, false);
});

test('sin conciliar: falta el mapa o no coincide con las tiendas, y se dice cual', t => {
  const sin = consulta(escenario(t, false), {}, SOLO(1)).traspasos.find(x => x.tra_id === '10');
  assert.deepEqual([sin.conciliacion, sin.alertas.sin_conciliar], ['sin_mapa', true]);
  assert.equal(sin.alertas.sin_recibir_3_dias, true, 'sin mapa no se asume que ya llego');
  const sqlite = escenario(t);
  sqlite.prepare("UPDATE sicar_sucursales_mapa SET sucursal_id = 3 WHERE sicar_sucursal = '6'").run();
  const no = consulta(sqlite, {}, SOLO(1)).traspasos.find(x => x.tra_id === '10');
  assert.deepEqual([no.conciliacion, no.alertas.sin_conciliar, no.diferencias], ['mapa_no_coincide', true, []]);
  const bien = consulta(escenario(t), {}, SOLO(1)).traspasos.find(x => x.tra_id === '10');
  assert.equal(bien.alertas.sin_conciliar, false);
});

test('sin_asignar: numeros SICAR de traspasos sin mapa, con el alcance de la tienda', t => {
  const { listarSinAsignarSicar } = require('./sicarTraspasos');
  const sqlite = escenario(t, false);
  assert.deepEqual(listarSinAsignarSicar(sqlite, TODAS), ['2', '3', '6', '7']);
  assert.deepEqual(listarSinAsignarSicar(sqlite, SOLO(2)), ['2', '6']);
  assert.deepEqual(listarSinAsignarSicar(sqlite, SOLO(3)), ['3', '7']);
  sqlite.prepare("INSERT INTO sicar_sucursales_mapa (sicar_sucursal, sucursal_id) VALUES ('6', 1), ('2', NULL)").run();
  assert.deepEqual(listarSinAsignarSicar(sqlite, TODAS), ['2', '3', '7']);
  assert.throws(() => listarSinAsignarSicar(sqlite, { verTodas: false, sucursalId: null }), errorCon(403));
});

test('mapa: dos numeros SICAR no pueden quedar en la misma tienda', t => {
  const { sqlite } = prepararDB(t);
  const poner = datos => asignarMapaSicar(sqlite, datos, '77', TODAS, id => id === 1 || id === 2);
  poner({ sicar_sucursal: '6', sucursal_id: 1 });
  assert.throws(() => poner({ sicar_sucursal: '7', sucursal_id: 1 }), errorCon(400));
  poner({ sicar_sucursal: '6', sucursal_id: 1 });
  poner({ sicar_sucursal: '7', sucursal_id: 2 });
  poner({ sicar_sucursal: '8', sucursal_id: null });
  poner({ sicar_sucursal: '9', sucursal_id: null });
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM sicar_sucursales_mapa_historial').get().n, 4);
});

test('indice para buscar la otra punta por folio', t => {
  const { sqlite } = prepararDB(t);
  const i = sqlite.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='sicar_traspasos' AND sql LIKE '%folio%'").get();
  assert.match(i.sql, /folio, suc_origen, suc_destino/);
});

test('permiso nuevo en el catalogo, modulo inventario', () => {
  const p = require('./permisosCatalogo').PERMISOS.find(x => x.clave === 'ver_traspasos_sicar');
  assert.ok(p);
  assert.equal(p.modulo, 'inventario');
  assert.equal(p.implementado, true);
});

test('omitidos: salen con tienda y motivo claro, sin filtro de fechas ni de estado, con el alcance del token', t => {
  const sqlite = escenario(t);
  const repo = crearRepositorioSicar(sqlite);
  omitir(repo, 1, [{ tra_id: '50', codigo: 'DETALLE_FUERA_DE_LIMITE' }, { tra_id: '51', codigo: 'ESTADO_TRASPASO_DESCONOCIDO' },
    { tra_id: '52', codigo: 'FECHA_INVALIDA' }, { tra_id: '53', codigo: 'TEXTO_VACIO' }, { tra_id: '54', codigo: 'ID_INVALIDO' },
    { tra_id: '55', codigo: 'NADIE_LO_CONOCE' }]);
  omitir(repo, 2, [{ tra_id: '60', codigo: 'FECHA_INVALIDA' }]);
  sqlite.prepare("UPDATE sicar_traspasos_omitidos SET primera_vez='2025-01-01T00:00:00.000Z', ultima_vez='2025-01-02T00:00:00.000Z'").run();
  const r = consulta(sqlite, { desde: '2026-10-20', hasta: '2026-10-23', estado: 'recibido' });
  const porId = Object.fromEntries(r.omitidos.map(o => [`${o.sucursal_id}:${o.tra_id}`, o]));
  assert.deepEqual(Object.keys(porId).sort(), ['1:50', '1:51', '1:52', '1:53', '1:54', '1:55', '2:60'], 'sin filtro de fechas ni estado');
  assert.deepEqual(porId['1:50'], { sucursal_id: 1, tienda: 'CEDIS', tra_id: '50', codigo: 'DETALLE_FUERA_DE_LIMITE',
    motivo: 'No tiene artículos o tiene más de 500 artículos distintos; el sistema no lo acepta',
    primera_vez: '2025-01-01T00:00:00.000Z', ultima_vez: '2025-01-02T00:00:00.000Z' });
  assert.equal(porId['1:51'].motivo, 'Estado desconocido en SICAR');
  assert.equal(porId['1:52'].motivo, 'Fecha imposible');
  assert.equal(porId['1:53'].motivo, 'Folio vacío');
  assert.match(porId['1:54'].motivo, /^Artículo repetido/);
  assert.deepEqual([porId['1:55'].codigo, porId['1:55'].motivo], ['OTRO', 'Dato que el sistema no sabe leer']);
  assert.equal(porId['2:60'].tienda, 'Ocosingo');
  assert.deepEqual(consulta(sqlite, {}, SOLO(2)).omitidos.map(o => o.tra_id), ['60']);
  assert.equal(consulta(sqlite, {}, SOLO(1)).omitidos.length, 6);
  assert.deepEqual(consulta(sqlite, {}, SOLO(3)).omitidos, []);
  omitir(repo, 1, [{ tra_id: '56', codigo: 'OTRO' }]);
  assert.equal(consulta(sqlite, {}, SOLO(1)).omitidos.find(o => o.tra_id === '56').tienda, 'CEDIS');
  sembrar(repo, 1, [tra('50', 'F50')]);
  assert.equal(consulta(sqlite, {}, SOLO(1)).omitidos.some(o => o.tra_id === '50'), false, 'corregido en SICAR: deja de salir');
});
