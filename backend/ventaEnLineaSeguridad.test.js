const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('./sicarRepositorio');
const seg = require('./ventaEnLinea/seguridad');
const { reconciliarRoles } = require('./roles');
const { validarSistemaDePermisos } = require('./validarPermisos');
const { PERMISOS } = require('./permisosCatalogo');

function usuarios(...lista) {
  return { admin: { usuarios: lista, roles: [{ id: 1, nombre: 'Administrador', permisos: [], modulos: [] }] } };
}
const VICTOR_HISTORICO = { id: 1, nombre: 'Victor', usuario: 'victor', rol_id: 1, activo: true };
const OTRO_ADMIN = { id: 2, nombre: 'Victor', usuario: 'gerente', rol_id: 1, activo: true, creado_en: '2026-10-01T00:00:00Z' };
function preparar(t) {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  crearRepositorioSicar(sqlite);
  return sqlite;
}

test('el catálogo trae el módulo y sus tres permisos, y el guard de arranque los acepta', () => {
  for (const clave of ['ver_venta_en_linea', 'capturar_precio_web', 'autorizar_venta_en_linea']) {
    assert.equal(PERMISOS.find(p => p.clave === clave)?.modulo, 'venta_en_linea', clave);
  }
  assert.doesNotThrow(() => validarSistemaDePermisos());
});

test('un Administrador con TODOS los permisos y nombre mostrado Victor, pero otro login, no autoriza', t => {
  const sqlite = preparar(t);
  const DB = usuarios(VICTOR_HISTORICO, OTRO_ADMIN);
  reconciliarRoles(DB);
  assert.ok(DB.admin.roles[0].permisos.includes('autorizar_venta_en_linea'), 'El rol recibe el permiso: por eso no basta');
  assert.equal(seg.activarCuentaAutorizadora(sqlite, DB).vinculada, true);
  const r = seg.exigirAutorizador(sqlite, DB, { id: 2, nombre: 'Victor', rol_id: 1 });
  assert.deepEqual([r.ok, r.status], [false, 403]);
  const v = seg.exigirAutorizador(sqlite, DB, { id: 1 });
  assert.equal(v.ok, true);
  assert.deepEqual(v.actor, { id: 1, login: 'victor', nombre: 'Victor' });
});

test('cuenta histórica sin fecha de alta se vincula con marca histórica, una sola vez y en bitácora', t => {
  const sqlite = preparar(t);
  const DB = usuarios(VICTOR_HISTORICO);
  assert.deepEqual(seg.activarCuentaAutorizadora(sqlite, DB), { vinculada: true, nueva: true });
  assert.deepEqual(seg.activarCuentaAutorizadora(sqlite, DB), { vinculada: true, nueva: false });
  const v = JSON.parse(sqlite.prepare("SELECT valor_json FROM venta_web_config WHERE clave='cuenta_autorizadora'").get().valor_json);
  assert.deepEqual(v, { id: 1, login: 'victor', creado_en: null, cuenta_historica: true });
  assert.equal(sqlite.prepare("SELECT count(*) n FROM venta_web_config WHERE clave='instalacion_inicial'").get().n, 0);
  assert.equal(sqlite.prepare("SELECT count(*) n FROM venta_web_bitacora WHERE accion='vincular_cuenta_autorizadora'").get().n, 1);
});

test('id del token en texto se normaliza estricto; texto raro, cero o ausente fallan', t => {
  const sqlite = preparar(t);
  const DB = usuarios(VICTOR_HISTORICO);
  seg.activarCuentaAutorizadora(sqlite, DB);
  assert.equal(seg.exigirAutorizador(sqlite, DB, { id: '1' }).ok, true);
  for (const id of ['1abc', '01', ' 1', 0, -1, 1.5, null, undefined, '']) {
    assert.equal(seg.exigirAutorizador(sqlite, DB, { id }).status, 403, String(id));
  }
  assert.equal(seg.exigirAutorizador(sqlite, DB, null).status, 403);
});

test('cuenta eliminada, desactivada o duplicada cierra la autorización con 503', t => {
  const sqlite = preparar(t);
  const DB = usuarios({ ...VICTOR_HISTORICO });
  seg.activarCuentaAutorizadora(sqlite, DB);
  DB.admin.usuarios[0].activo = false;
  assert.deepEqual([seg.exigirAutorizador(sqlite, DB, { id: 1 }).status, seg.estadoAutorizador(sqlite, DB).motivo], [503, 'CUENTA_INACTIVA']);
  DB.admin.usuarios[0].activo = true;
  DB.admin.usuarios.push({ id: 9, usuario: ' VICTOR ', activo: true, creado_en: 'hoy' });
  assert.equal(seg.estadoAutorizador(sqlite, DB).motivo, 'CUENTA_DUPLICADA');
  DB.admin.usuarios = [];
  assert.equal(seg.estadoAutorizador(sqlite, DB).motivo, 'CUENTA_NO_EXISTE');
});

test('borrar y recrear victor, aun con el mismo id, no hereda la vinculación', t => {
  const sqlite = preparar(t);
  const DB = usuarios({ ...VICTOR_HISTORICO });
  seg.activarCuentaAutorizadora(sqlite, DB);
  DB.admin.usuarios = [{ ...VICTOR_HISTORICO, creado_en: '2026-12-01T00:00:00Z' }];
  assert.deepEqual([seg.exigirAutorizador(sqlite, DB, { id: 1 }).status, seg.estadoAutorizador(sqlite, DB).motivo],
    [503, 'CUENTA_SUSTITUIDA']);
  const sqlite2 = preparar(t);
  const DB2 = usuarios({ id: 3, usuario: 'victor', activo: true, creado_en: '2026-11-01T00:00:00Z' });
  seg.activarCuentaAutorizadora(sqlite2, DB2);
  DB2.admin.usuarios = [{ id: 3, usuario: 'victor', activo: true, creado_en: '2026-11-02T00:00:00Z' }];
  assert.equal(seg.estadoAutorizador(sqlite2, DB2).motivo, 'CUENTA_SUSTITUIDA');
});

test('sin cuenta victor al activar: el marcador se consume, queda el diagnóstico y no se vincula después', t => {
  const sqlite = preparar(t);
  const DB = usuarios(OTRO_ADMIN);
  assert.deepEqual(seg.activarCuentaAutorizadora(sqlite, DB), { vinculada: false, motivo: 'CUENTA_NO_EXISTE' });
  DB.admin.usuarios.push({ ...VICTOR_HISTORICO, id: 7, creado_en: 'despues' });
  assert.deepEqual(seg.activarCuentaAutorizadora(sqlite, DB), { vinculada: false, motivo: 'SIN_ACTIVACION' });
  assert.equal(seg.exigirAutorizador(sqlite, DB, { id: 7 }).status, 503);
  assert.equal(seg.estadoAutorizador(sqlite, DB).motivo, 'CUENTA_NO_EXISTE');
});

test('una base restaurada sin configuración (tabla ya existente y vacía) nunca se vincula sola, ni tras reiniciar', t => {
  const sqlite = preparar(t);
  sqlite.exec('DELETE FROM venta_web_config');
  crearRepositorioSicar(sqlite);
  const DB = usuarios(VICTOR_HISTORICO);
  assert.equal(seg.activarCuentaAutorizadora(sqlite, DB).vinculada, false);
  assert.equal(seg.exigirAutorizador(sqlite, DB, { id: 1 }).status, 503);
});
