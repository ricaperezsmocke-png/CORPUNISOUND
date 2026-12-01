const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('./sicarRepositorio');
const { migrarVentaEnLinea } = require('./ventaEnLinea/migracion');

// Tablas de la página (Entrega 2, Tarea 5): secciones, productos dados de alta, bitácora de escrituras y avisos.
const E2 = ['ps_categorias', 'ps_productos', 'ps_escrituras', 'ps_avisos'].map(n => `venta_web_${n}`);
function preparar(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  crearRepositorioSicar(db);
  db.exec("INSERT INTO venta_web_productos VALUES ('G',1,1,0,NULL,'hoy')");
  return db;
}

test('la migración 2 crea las cuatro tablas, registra la versión 2 y es idempotente', t => {
  const db = preparar(t);
  for (const tabla of E2) assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(tabla), tabla);
  assert.deepEqual(db.prepare('SELECT version FROM venta_web_esquema ORDER BY version').all(), [{ version: 1 }, { version: 2 }]);
  db.exec("INSERT INTO venta_web_ps_productos VALUES ('G', 10, 11, 'hoy', 'creado', NULL, NULL)");
  migrarVentaEnLinea(db);
  migrarVentaEnLinea(db);
  assert.equal(db.prepare('SELECT count(*) n FROM venta_web_ps_productos').get().n, 1);
  assert.deepEqual(db.prepare('SELECT version FROM venta_web_esquema ORDER BY version').all(), [{ version: 1 }, { version: 2 }]);
});

test('SQLite rechaza origen raro, id de producto repetido, clave sin producto y avisos repetidos', t => {
  const db = preparar(t);
  db.exec("INSERT INTO venta_web_productos VALUES ('H',1,1,0,NULL,'hoy')");
  const alta = db.prepare('INSERT INTO venta_web_ps_productos VALUES (?, ?, NULL, ?, ?, NULL, NULL)');
  assert.throws(() => alta.run('G', 10, 'hoy', 'manual'), /CHECK/);
  alta.run('G', 10, 'hoy', 'creado');
  assert.throws(() => alta.run('H', 10, 'hoy', 'adoptado'), /UNIQUE/);
  assert.throws(() => alta.run('NO-EXISTE', 12, 'hoy', 'creado'), /FOREIGN KEY/);
  assert.throws(() => db.prepare("INSERT INTO venta_web_ps_productos VALUES ('H', 'diez', NULL, 'hoy', 'creado', NULL, NULL)").run(),
    /CHECK/);
  const cat = db.prepare('INSERT INTO venta_web_ps_categorias VALUES (?, ?, ?, ?, ?, ?)');
  cat.run('["Cuerdas",null]', 'Cuerdas', null, 20, 'cu-aaaaaaaaaa', 'hoy');
  assert.throws(() => cat.run('["Cuerdas","Nylon"]', 'Cuerdas', 'Nylon', 20, 'cu-bbbbbbbbbb', 'hoy'), /UNIQUE/);
  const aviso = db.prepare('INSERT INTO venta_web_ps_avisos (codigo, clave, primera_vez, ultima_vez, veces) VALUES (?, ?, ?, ?, 1)');
  aviso.run('PRECIO_REGRESADO', 'G', 'hoy', 'hoy');
  assert.throws(() => aviso.run('PRECIO_REGRESADO', 'G', 'hoy', 'hoy'), /UNIQUE/);
  db.prepare(`INSERT INTO venta_web_ps_escrituras (ciclo_id, clave, recurso, id_externo, accion, resultado, fecha)
    VALUES ('c1', 'G', 'products', 10, 'apagar', 'ok', 'hoy')`).run();
  assert.throws(() => db.prepare(`INSERT INTO venta_web_ps_escrituras (ciclo_id, recurso, accion, resultado, fecha)
    VALUES ('c1', 'products', 'apagar', 'quizas', 'hoy')`).run(), /CHECK/);
});
