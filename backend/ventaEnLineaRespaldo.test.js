const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('./sicarRepositorio');
const respaldos = require('./respaldos');
const sicar = require('./sicarRespaldo');
const { construirDBPrueba } = require('./testHelpers');
const LLAVE = Buffer.alloc(32, 7);
const WEB = ['esquema', 'config', 'productos', 'fuentes', 'grupos', 'autorizaciones', 'exclusiones', 'precios', 'bitacora']
  .map(n => `venta_web_${n}`);
const opciones = copiaId => ({ copiaId, llave: LLAVE, clave: 'local', confirmacion: 'RESTAURAR',
  env: { CLAVE_RESTAURACION: 'local' }, usuario: { id: 1 }, permisos: ['ver_todas_las_sucursales'] });

function driveFalso() {
  const archivos = new Map();
  let n = 0;
  return {
    archivos,
    asegurarCarpetaRespaldos: async () => 'carpeta',
    async subirArchivoADrive(_DB, args) {
      const id = `archivo-${++n}`;
      archivos.set(id, Buffer.from(args.contenidoBuffer));
      return { id };
    },
    async descargarArchivoDeDrive(_DB, id) {
      if (!archivos.has(id)) throw new Error('Trozo faltante');
      return archivos.get(id);
    },
    async descargarArchivoDeDriveLimitado(DB, id, limite) {
      const bytes = await this.descargarArchivoDeDrive(DB, id);
      assert.ok(bytes.length <= limite);
      return bytes;
    },
    async eliminarArchivoDeDrive(_DB, id) { archivos.delete(id); },
  };
}

function preparar(t, leads = false) {
  const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'venta-web-respaldo-'));
  const sqlite = new Database(path.join(carpeta, 'prueba.sqlite'));
  sqlite.pragma('journal_mode = WAL');
  sqlite.exec('CREATE TABLE estado (id INTEGER PRIMARY KEY, datos TEXT NOT NULL)');
  const repo = crearRepositorioSicar(sqlite);
  if (leads) require('./centroLeads/persistencia').inicializarPersistenciaCentroLeads(sqlite);
  const DB = construirDBPrueba();
  for (const k of respaldos.COLECCIONES_RESPALDADAS) DB[k] ??= {};
  DB.respaldos = respaldos.nuevoEstadoRespaldos();
  const guardar = db => sqlite.prepare('INSERT OR REPLACE INTO estado VALUES (1, ?)').run(JSON.stringify(db));
  guardar(DB);
  respaldos.configurarSicar(DB, repo, guardar);
  sicar.configurarContexto(repo, { DB, llave: LLAVE });
  t.after(() => {
    if (sqlite.open) sqlite.close();
    fs.rmSync(carpeta, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    require('./mantenimiento').desactivar();
  });
  return { sqlite, repo, DB, guardar, drive: driveFalso() };
}

function sembrar(f) {
  f.sqlite.exec(`DELETE FROM venta_web_config;
    INSERT INTO venta_web_config VALUES ('cuenta_autorizadora','{"id":7,"login":"victor","creado_en":null,"cuenta_historica":true}');
    INSERT INTO venta_web_productos VALUES ('G',2,3,0,NULL,'2026-11-29T12:00:00Z');
    INSERT INTO venta_web_fuentes VALUES (6,'9','G','Cuerdas','Guitarras','huella','2026-11-29T12:00:00Z');
    INSERT INTO venta_web_grupos VALUES (1,'departamento','Cuerdas',NULL,'["departamento","Cuerdas",null]',1,1,7,'victor','hoy');
    INSERT INTO venta_web_autorizaciones VALUES (1,'G','grupo',1,2,1,7,'victor','hoy');
    INSERT INTO venta_web_exclusiones VALUES ('G',1,'exclusion',1,7,'victor','hoy');
    INSERT INTO venta_web_precios VALUES ('G',12345,3,2,8,'admin','hoy');
    INSERT INTO venta_web_bitacora VALUES (1,'op1','autorizar','G',1,7,'victor','Víctor','hoy',NULL,'{"activa":1}',NULL);
    INSERT INTO venta_web_bitacora VALUES (2,'op2','excluir','G',1,7,'victor','Víctor','hoy','{"activa":0}','{"activa":1}','Exclusión');
    INSERT INTO venta_web_bitacora VALUES (3,'op3','precio','G',NULL,8,'admin','Administración','hoy','10000','12345',NULL)`);
}
const filas = (f, tabla) => f.sqlite.prepare(`SELECT * FROM ${tabla} ORDER BY rowid`).all();
const fotoWeb = f => WEB.map(tabla => filas(f, tabla));
async function copia(f) {
  const c = await respaldos.crearRespaldo(f.DB, f.drive, { llave: LLAVE });
  const { foto } = await respaldos.leerRespaldo(f.DB, f.drive, c.id, LLAVE);
  return { c, foto };
}
function trasladar(f, g) {
  g.drive = f.drive;
  g.DB.respaldos = structuredClone(f.DB.respaldos);
}

for (const leads of [false, true]) {
  test(`copia E1 íntegra sin datos SICAR, con leads=${leads}, restaura otra DB y prepara FK aisladas`, async t => {
    const f = preparar(t, leads), g = preparar(t, leads);
    sembrar(f);
    const esperada = fotoWeb(f);
    const { c, foto } = await copia(f);
    assert.equal(c.sicar_estado, 'completo', 'Las decisiones web deben activar el respaldo relacional');
    assert.equal(Object.keys(foto.sicar.conteos).length, leads ? 88 : 67);
    for (const tabla of WEB) assert.ok(Object.hasOwn(foto.sicar.conteos, tabla), tabla);
    assert.equal(foto.sicar.conteos.sicar_existencias, 0);
    await sicar.verificarSnapshotSicar(f.repo, f.drive, foto.sicar);
    const antes = fotoWeb(g);
    const p = await sicar.prepararRestauracionSicar(g.repo, f.drive, foto.sicar);
    assert.deepEqual(fotoWeb(g), antes, 'Preparar no modifica tablas vivas');
    for (const tabla of WEB) {
      assert.deepEqual(filas(g, `preparacion_${tabla}`), filas(f, tabla));
      for (const fk of g.sqlite.pragma(`foreign_key_list(preparacion_${tabla})`)) {
        assert.ok(fk.table.startsWith('preparacion_venta_web_'));
      }
    }
    p.liberar();
    trasladar(f, g);
    const resultado = await respaldos.restaurar(g.DB, g.drive, opciones(c.id));
    assert.equal(resultado.venta_web_restaurado, true);
    assert.deepEqual(fotoWeb(g), esperada);
    assert.deepEqual(g.sqlite.pragma('foreign_key_check'), []);
    // El control de cuentas no viene tal cual de la foto: es el máximo entre el vivo y el de la foto (ver
    // unirControlCuentas en respaldos.js). El resto de admin sí es exactamente la foto.
    const { control_cuentas: control, ...adminRestaurado } = JSON.parse(filas(g, 'estado')[0].datos).admin;
    const { control_cuentas: _controlFoto, ...adminFoto } = f.DB.admin;
    assert.deepEqual(adminRestaurado, adminFoto);
    assert.ok(Number.isSafeInteger(control.ultimo_id) && Number.isSafeInteger(control.generacion_sesiones));
    assert.equal(g.sqlite.prepare("SELECT count(*) n FROM sqlite_master WHERE name LIKE 'preparacion_%'").get().n, 0);
  });

  test(`generación pre-E1 de 58 tablas con leads=${leads} vacía E1 sin reactivar al reiniciar`, async t => {
    const f = preparar(t, leads), g = preparar(t, leads);
    f.sqlite.exec("INSERT INTO resurtido_ajustes VALUES (3,'A',10000,20000,'Prueba','Victor','hoy')");
    const { c, foto } = await copia(f);
    assert.equal(Object.keys(foto.sicar.conteos).length, leads ? 79 : 58);
    sembrar(g);
    trasladar(f, g);
    const r = await respaldos.restaurar(g.DB, g.drive, opciones(c.id));
    assert.equal(r.sicar_restaurado, true);
    assert.equal(r.venta_web_restaurado, false);
    assert.match(r.aviso_venta_web, /no incluye|no trae/i);
    for (const tabla of WEB) assert.deepEqual(filas(g, tabla), [], tabla);
    crearRepositorioSicar(g.sqlite);
    assert.deepEqual(filas(g, 'venta_web_config'), []);
    assert.deepEqual(filas(g, 'venta_web_autorizaciones'), []);
  });
}

test('solo versión, marcador e índice de productos/fuentes no activan generación E1', async t => {
  const f = preparar(t);
  f.sqlite.exec(`INSERT INTO venta_web_productos VALUES ('G',1,1,0,NULL,'hoy');
    INSERT INTO venta_web_fuentes VALUES (6,'9','G',NULL,NULL,'huella','hoy')`);
  assert.equal(sicar.tieneDatosSicar(f.repo), false);
  const { foto } = await copia(f);
  assert.equal(foto.sicar, undefined);
  const m = await sicar.crearSnapshotSicar(f.repo, f.drive, { DB: f.DB, llave: LLAVE });
  assert.equal(Object.keys(m.conteos).length, 30);
});

for (const tabla of ['grupos', 'autorizaciones', 'exclusiones', 'precios', 'bitacora', 'config']) {
  test(`una decisión aislada (${tabla}), incluso revocada, activa las nueve tablas`, async t => {
    const f = preparar(t);
    sembrar(f);
    for (const nombre of ['autorizaciones', 'exclusiones', 'precios', 'bitacora', 'grupos', 'config']) {
      if (nombre !== tabla) f.sqlite.exec(`DELETE FROM venta_web_${nombre}`);
    }
    if (tabla === 'autorizaciones') f.sqlite.exec('UPDATE venta_web_autorizaciones SET activa=0');
    assert.equal(sicar.tieneDatosSicar(f.repo), true);
    const { foto } = await copia(f);
    assert.equal(Object.keys(foto.sicar.conteos).length, 67);
  });
}

for (const modo of ['faltante', 'corrupto', 'sin copia', 'previo fallido']) {
  test(`restauración parcial (${modo}) conserva E1, restaura usuarios y avisa cobertura`, async t => {
    const f = preparar(t);
    if (modo !== 'sin copia') sembrar(f);
    const { c, foto } = await copia(f);
    if (modo === 'sin copia') sembrar(f);
    const usuariosFoto = structuredClone(f.DB.admin.usuarios);
    f.DB.admin.usuarios = [];
    f.sqlite.exec('UPDATE venta_web_precios SET precio_centavos=54321');
    const antes = fotoWeb(f);
    if (modo === 'faltante' || modo === 'corrupto') {
      assert.ok(foto.sicar, 'La copia debe contener E1');
      const trozo = foto.sicar.trozos.find(c => c.tabla === 'venta_web_precios');
      if (modo === 'faltante') f.drive.archivos.delete(trozo.drive_file_id);
      else f.drive.archivos.get(trozo.drive_file_id)[0] ^= 1;
      await assert.rejects(sicar.prepararRestauracionSicar(f.repo, f.drive, foto.sicar), /faltante|hash|tamaño/);
      assert.deepEqual(fotoWeb(f), antes);
    }
    if (modo === 'previo fallido') {
      const subir = f.drive.subirArchivoADrive;
      f.drive.subirArchivoADrive = async (db, args) => {
        if (args.nombre.startsWith('sicar-')) throw new Error('Fallo local del previo');
        return subir(db, args);
      };
    }
    const r = await respaldos.restaurar(f.DB, f.drive, opciones(c.id));
    assert.equal(r.venta_web_restaurado, false);
    assert.match(r.aviso_venta_web, /conserv|no se restaur/i);
    assert.match(r.aviso_venta_web, /identidad|cuenta/i);
    assert.deepEqual(fotoWeb(f), antes);
    assert.deepEqual(f.DB.admin.usuarios, usuariosFoto);
    assert.equal(f.sqlite.prepare("SELECT count(*) n FROM sqlite_master WHERE name LIKE 'preparacion_%'").get().n, 0);
  });
}

for (const modo of ['guardarEstado', 'inserción relacional']) {
  test(`fallo de ${modo} revierte tablas E1 y estado JSON persistido y en memoria`, async t => {
    const f = preparar(t), g = preparar(t);
    sembrar(f);
    const { c, foto } = await copia(f);
    assert.ok(foto.sicar, 'La copia debe contener E1');
    sembrar(g);
    g.sqlite.exec('UPDATE venta_web_precios SET precio_centavos=54321');
    g.DB.admin.usuarios = [];
    g.guardar(g.DB);
    const web = fotoWeb(g), estado = filas(g, 'estado'), admin = structuredClone(g.DB.admin);
    trasladar(f, g);
    if (modo === 'guardarEstado') {
      respaldos.configurarSicar(g.DB, g.repo, db => { g.guardar(db); throw new Error('Fallo guardarEstado'); });
    } else {
      g.sqlite.exec(`CREATE TRIGGER rechazar_web BEFORE INSERT ON venta_web_precios
        BEGIN SELECT RAISE(ABORT, 'Fallo inserción relacional'); END`);
    }
    await assert.rejects(respaldos.restaurar(g.DB, g.drive, opciones(c.id)), /Fallo/);
    assert.deepEqual(fotoWeb(g), web);
    assert.deepEqual(filas(g, 'estado'), estado);
    assert.deepEqual(g.DB.admin, admin);
    assert.deepEqual(g.sqlite.pragma('foreign_key_check'), []);
  });
}

// Entrega 2 (Tarea 5): las tablas de la página viajan en una generación nueva; la de E1 (67) sigue restaurando.
const E2 = ['ps_categorias', 'ps_productos', 'ps_escrituras', 'ps_avisos'].map(n => `venta_web_${n}`);
function sembrarE2(f) {
  f.sqlite.exec(`INSERT INTO venta_web_ps_categorias VALUES ('["Cuerdas",null]','Cuerdas',NULL,20,'cu-aaaaaaaaaa','hoy');
    INSERT INTO venta_web_ps_productos VALUES ('G',10,11,'hoy','creado','{"activo":false}','hoy');
    INSERT INTO venta_web_ps_escrituras VALUES (1,'c1','G','products',10,'alta',NULL,'{"active":"0"}','ok','hoy');
    INSERT INTO venta_web_ps_avisos VALUES (1,'PRODUCTO_ADOPTADO','G',NULL,'hoy','hoy',1,0)`);
}
for (const leads of [false, true]) {
  test(`copia E2 con leads=${leads} trae y devuelve las tablas de la página`, async t => {
    const f = preparar(t, leads), g = preparar(t, leads);
    sembrar(f);
    sembrarE2(f);
    const esperada = E2.map(tabla => filas(f, tabla));
    const { c, foto } = await copia(f);
    assert.equal(Object.keys(foto.sicar.conteos).length, leads ? 92 : 71);
    trasladar(f, g);
    const r = await respaldos.restaurar(g.DB, g.drive, opciones(c.id));
    assert.equal(r.venta_web_restaurado, true);
    assert.deepEqual(E2.map(tabla => filas(g, tabla)), esperada);
    assert.deepEqual(g.sqlite.pragma('foreign_key_check'), []);
  });

  test(`copia E1 de 67 tablas con leads=${leads} sigue restaurando y deja vacías las de la página`, async t => {
    const f = preparar(t, leads), g = preparar(t, leads);
    sembrar(f);
    const { c, foto } = await copia(f);
    assert.equal(Object.keys(foto.sicar.conteos).length, leads ? 88 : 67);
    sembrar(g);
    sembrarE2(g);
    trasladar(f, g);
    const r = await respaldos.restaurar(g.DB, g.drive, opciones(c.id));
    assert.equal(r.venta_web_restaurado, true);
    for (const tabla of E2) assert.deepEqual(filas(g, tabla), [], tabla);
  });
}

test('solo un aviso de la página también activa la copia relacional completa', async t => {
  const f = preparar(t);
  f.sqlite.exec("INSERT INTO venta_web_ps_avisos VALUES (1,'PRODUCTO_AJENO_PRENDIDO',NULL,NULL,'hoy','hoy',1,0)");
  assert.equal(sicar.tieneDatosSicar(f.repo), true);
  const { foto } = await copia(f);
  assert.equal(Object.keys(foto.sicar.conteos).length, 71);
});

// Revisión de Codex 3-dic, hallazgo 2: tras restaurar existencias viejas, un aviso de vida reciente no puede dejar a CEDIS
// «al día». Restaurar borra los avisos: CEDIS queda sin aviso (no fresca) hasta la siguiente comparación real del agente.
test('restaurar borra los avisos de vida: CEDIS queda sin aviso hasta el siguiente', async t => {
  const f = preparar(t), g = preparar(t);
  sembrar(f);
  const { c } = await copia(f);
  const ahora = new Date().toISOString();
  g.sqlite.prepare('INSERT INTO sicar_avisos_vida (sucursal_id, comparadas_en, recibido_en) VALUES (6, ?, ?)').run(ahora, ahora);
  trasladar(f, g);
  const r = await respaldos.restaurar(g.DB, g.drive, opciones(c.id));
  assert.equal(r.sicar_restaurado, true);
  assert.deepEqual(filas(g, 'sicar_avisos_vida'), []);
});
