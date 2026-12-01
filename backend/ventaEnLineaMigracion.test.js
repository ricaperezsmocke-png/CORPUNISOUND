const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('./sicarRepositorio');

const TABLAS = ['esquema', 'config', 'productos', 'fuentes', 'grupos', 'autorizaciones', 'exclusiones', 'precios', 'bitacora',
  'ps_categorias', 'ps_productos', 'ps_escrituras', 'ps_avisos'];
function preparar(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  crearRepositorioSicar(db);
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'venta_web_%'")
    .all().map(r => r.name).sort(), TABLAS.map(n => `venta_web_${n}`).sort());
  return db;
}

test('migración crea nueve tablas, versión propia, índices y marcador sin vincular cuenta', t => {
  const db = preparar(t);
  assert.deepEqual(db.prepare('SELECT version FROM venta_web_esquema').all(), [{ version: 1 }, { version: 2 }]);
  assert.deepEqual(db.prepare('SELECT * FROM venta_web_config').all(), [{ clave: 'instalacion_inicial', valor_json: 'true' }]);
  for (const [tabla, columnas] of [
    ['fuentes', ['clave', 'sucursal_id']], ['autorizaciones', ['clave', 'activa']],
    ['autorizaciones', ['origen_tipo', 'origen_id']], ['bitacora', ['clave', 'id']], ['bitacora', ['grupo_id', 'id']],
  ]) {
    const indices = db.pragma(`index_list(venta_web_${tabla})`);
    assert.ok(indices.some(i => JSON.stringify(db.pragma(`index_info(${i.name})`).map(c => c.name)) === JSON.stringify(columnas)));
  }
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1);
  assert.deepEqual(db.prepare('SELECT version FROM sicar_esquema').all(), [{ version: 1 }, { version: 2 }]);
});

test('precio e historial sobreviven dos reinicios y config vacía no recupera marcador', t => {
  const db = preparar(t);
  db.exec(`CREATE TABLE estado (datos TEXT); INSERT INTO estado VALUES ('original');
    INSERT INTO venta_web_productos VALUES ('G',1,1,0,NULL,'hoy');
    INSERT INTO venta_web_precios VALUES ('G',12500,1,1,7,'admin','hoy');
    INSERT INTO venta_web_bitacora VALUES (1,'op','precio','G',NULL,7,'admin','Administración','hoy',NULL,'12500',NULL);
    DELETE FROM venta_web_config`);
  const foto = db.serialize();
  for (let n = 0; n < 2; n++) crearRepositorioSicar(db);
  assert.deepEqual(db.serialize(), foto);
  assert.equal(db.prepare('SELECT count(*) n FROM venta_web_config').get().n, 0);
});

test('SQLite rechaza precio inválido, revisiones, enums, flags, duplicados y referencias huérfanas', t => {
  const db = preparar(t);
  db.exec("INSERT INTO venta_web_productos VALUES ('G',1,1,0,NULL,'hoy')");
  const precio = db.prepare("INSERT INTO venta_web_precios VALUES ('G',?,1,1,7,'admin','hoy')");
  for (const valor of [0, -1, 1.5, 100000001, null, 'abc']) assert.throws(() => precio.run(valor), /constraint/i);
  for (const valor of [1, 100000000]) {
    precio.run(valor);
    db.exec('DELETE FROM venta_web_precios');
  }
  const invalidas = [
    "INSERT INTO venta_web_productos VALUES ('',1,1,0,NULL,'hoy')",
    "INSERT INTO venta_web_productos VALUES ('X',0,1,0,NULL,'hoy')",
    "INSERT INTO venta_web_productos VALUES ('X',1,1.5,0,NULL,'hoy')",
    "INSERT INTO venta_web_productos VALUES ('X',1,1,2,NULL,'hoy')",
    "INSERT INTO venta_web_precios VALUES ('ausente',1,1,1,7,'admin','hoy')",
    "INSERT INTO venta_web_grupos VALUES (1,'otro',NULL,NULL,'{}',1,1,7,'victor','hoy')",
    "INSERT INTO venta_web_autorizaciones VALUES (1,'G','otro',0,1,1,7,'victor','hoy')",
    "INSERT INTO venta_web_exclusiones VALUES ('G',1,'otro',1,7,'victor','hoy')",
  ];
  for (const sql of invalidas) assert.throws(() => db.exec(sql), /constraint/i, sql);
  db.exec("INSERT INTO venta_web_grupos VALUES (1,'departamento',NULL,NULL,'{}',1,1,7,'victor','hoy')");
  assert.throws(() => db.exec("INSERT INTO venta_web_grupos VALUES (2,'departamento',NULL,NULL,'{}',1,1,7,'victor','hoy')"), /UNIQUE/);
});

test('fallo DDL revierte la inicialización completa y preserva datos previos', t => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec("CREATE TABLE estado (datos TEXT); INSERT INTO estado VALUES ('intacto'); CREATE VIEW venta_web_precios AS SELECT 1 AS imposible");
  const antes = db.serialize();
  assert.throws(() => crearRepositorioSicar(db), /venta_web_precios|view/i);
  assert.deepEqual(db.serialize(), antes);
});
