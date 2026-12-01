const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('./sicarRepositorio');
const seg = require('./ventaEnLinea/seguridad');
const cap = require('./ventaEnLinea/capturistas');

// Decisión de Victor (2026-11-30, opción A): el precio web lo capturan SOLO su cuenta y las cuentas que él apunte.
// El permiso de rol no basta porque el rol Administrador recibe solo todos los permisos nuevos.
const VICTOR = { id: 1, nombre: 'Victor', usuario: 'victor', rol_id: 1, activo: true, creado_en: '2026-01-01T00:00:00Z' };
const ADMINISTRADORA = { id: 3, nombre: 'Laura', usuario: 'laura', rol_id: 2, activo: true, creado_en: '2026-02-01T00:00:00Z' };
const GERENTE = { id: 2, nombre: 'Victor', usuario: 'gerente', rol_id: 1, activo: true, creado_en: '2026-03-01T00:00:00Z' };
const AHORA = '2026-11-30T12:00:00.000Z';

function preparar(t, ...usuarios) {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  crearRepositorioSicar(sqlite);
  const DB = { admin: { usuarios: usuarios.map(u => ({ ...u })), roles: [] } };
  assert.equal(seg.activarCuentaAutorizadora(sqlite, DB).vinculada, true);
  return { sqlite, DB };
}
const actorVictor = f => seg.exigirAutorizador(f.sqlite, f.DB, { id: 1 }).actor;
const bitacora = f => f.sqlite.prepare("SELECT accion, actor_login, despues_json FROM venta_web_bitacora WHERE accion LIKE '%capturista%'").all();

test('sin lista solo Victor captura; otro Administrador y la administradora no', t => {
  const f = preparar(t, VICTOR, GERENTE, ADMINISTRADORA);
  assert.deepEqual(cap.capturistaDePrecio(f.sqlite, f.DB, { id: 1 }), { id: 1, login: 'victor', nombre: 'Victor' });
  assert.equal(cap.capturistaDePrecio(f.sqlite, f.DB, { id: 2, nombre: 'Victor' }), null);
  assert.equal(cap.capturistaDePrecio(f.sqlite, f.DB, { id: '3' }), null);
  assert.deepEqual(cap.leerCapturistas(f.sqlite), { version: 0, cuentas: [] });
});

test('Victor apunta a la administradora: captura con id en texto, queda en bitácora y no se duplica', t => {
  const f = preparar(t, VICTOR, GERENTE, ADMINISTRADORA);
  const r = cap.agregarCapturista(f.sqlite, f.DB, actorVictor(f), { usuario_id: '3', version_esperada: 0 }, AHORA);
  assert.equal(r.version, 1);
  assert.deepEqual(cap.capturistaDePrecio(f.sqlite, f.DB, { id: '3' }), { id: 3, login: 'laura', nombre: 'Laura' });
  assert.equal(cap.capturistaDePrecio(f.sqlite, f.DB, { id: 2 }), null, 'Apuntar a una no abre a las demás');
  assert.throws(() => cap.agregarCapturista(f.sqlite, f.DB, actorVictor(f), { usuario_id: 3, version_esperada: 1 }, AHORA),
    e => e.status === 409 && e.codigo === 'YA_EN_LISTA');
  const [b] = bitacora(f);
  assert.equal(b.accion, 'agregar_capturista_precio');
  assert.equal(b.actor_login, 'victor');
  assert.equal(JSON.parse(b.despues_json).login, 'laura');
});

test('versión vieja, cuenta inexistente, inactiva, la propia de Victor o id basura: rechazo sin cambios', t => {
  const f = preparar(t, VICTOR, { ...ADMINISTRADORA, activo: false }, GERENTE);
  const intentar = (cuerpo) => assert.throws(() => cap.agregarCapturista(f.sqlite, f.DB, actorVictor(f), cuerpo, AHORA));
  intentar({ usuario_id: 2, version_esperada: 5 });
  intentar({ usuario_id: 99, version_esperada: 0 });
  intentar({ usuario_id: 3, version_esperada: 0 });
  intentar({ usuario_id: 1, version_esperada: 0 });
  for (const usuario_id of ['2abc', 0, -2, 2.5, null, true, '']) intentar({ usuario_id, version_esperada: 0 });
  assert.deepEqual(cap.leerCapturistas(f.sqlite), { version: 0, cuentas: [] });
  assert.deepEqual(bitacora(f), []);
});

test('solo la cuenta de Victor puede cambiar la lista', t => {
  const f = preparar(t, VICTOR, GERENTE, ADMINISTRADORA);
  const falso = { id: 2, login: 'gerente', nombre: 'Victor' };
  assert.throws(() => cap.agregarCapturista(f.sqlite, f.DB, falso, { usuario_id: 3, version_esperada: 0 }, AHORA), e => e.status === 403);
  assert.throws(() => cap.agregarCapturista(f.sqlite, f.DB, null, { usuario_id: 3, version_esperada: 0 }, AHORA), e => e.status === 403);
  assert.deepEqual(cap.leerCapturistas(f.sqlite).cuentas, []);
});

test('quitar a alguien le cierra la captura de inmediato y queda en bitácora', t => {
  const f = preparar(t, VICTOR, ADMINISTRADORA);
  cap.agregarCapturista(f.sqlite, f.DB, actorVictor(f), { usuario_id: 3, version_esperada: 0 }, AHORA);
  assert.throws(() => cap.quitarCapturista(f.sqlite, f.DB, actorVictor(f), { usuario_id: 2, version_esperada: 1 }, AHORA),
    e => e.status === 404);
  const r = cap.quitarCapturista(f.sqlite, f.DB, actorVictor(f), { usuario_id: 3, version_esperada: 1 }, AHORA);
  assert.equal(r.version, 2);
  assert.equal(cap.capturistaDePrecio(f.sqlite, f.DB, { id: 3 }), null);
  assert.deepEqual(bitacora(f).map(b => b.accion), ['agregar_capturista_precio', 'quitar_capturista_precio']);
});

test('una cuenta apuntada que se desactiva, se renombra o se recrea con el mismo id deja de capturar', t => {
  for (const cambio of [{ activo: false }, { usuario: 'otra' }, { creado_en: '2026-12-01T00:00:00Z' }]) {
    const f = preparar(t, VICTOR, ADMINISTRADORA);
    cap.agregarCapturista(f.sqlite, f.DB, actorVictor(f), { usuario_id: 3, version_esperada: 0 }, AHORA);
    Object.assign(f.DB.admin.usuarios[1], cambio);
    assert.equal(cap.capturistaDePrecio(f.sqlite, f.DB, { id: 3 }), null, JSON.stringify(cambio));
    assert.equal(cap.leerCapturistas(f.sqlite, f.DB).cuentas[0].vigente, false, 'La pantalla avisa que ya no vale');
  }
});

test('si la cuenta de Victor no está disponible, él no captura pero la lista sigue valiendo', t => {
  const f = preparar(t, VICTOR, ADMINISTRADORA);
  cap.agregarCapturista(f.sqlite, f.DB, actorVictor(f), { usuario_id: 3, version_esperada: 0 }, AHORA);
  f.DB.admin.usuarios[0].activo = false;
  assert.equal(cap.capturistaDePrecio(f.sqlite, f.DB, { id: 1 }), null);
  assert.equal(cap.capturistaDePrecio(f.sqlite, f.DB, { id: 3 })?.login, 'laura');
});

test('cuentas disponibles para apuntar: activas, sin Victor y sin las ya apuntadas', t => {
  const f = preparar(t, VICTOR, GERENTE, ADMINISTRADORA, { id: 4, nombre: 'Baja', usuario: 'baja', activo: false });
  cap.agregarCapturista(f.sqlite, f.DB, actorVictor(f), { usuario_id: 3, version_esperada: 0 }, AHORA);
  assert.deepEqual(cap.cuentasParaApuntar(f.sqlite, f.DB), [{ id: 2, nombre: 'Victor', login: 'gerente' }]);
});
