const crypto = require('node:crypto');
const { normalizarUsuario } = require('../usuarios');

// Cuenta autorizadora de venta en línea (Entrega 1, Tarea 7).
// Decisión de Victor: SOLO su cuenta autoriza. Un permiso de rol no basta, porque el rol Administrador recibe solo
// todos los permisos nuevos (roles.js, reconciliarRoles). Se vincula una vez —id, login y fecha de alta— y en cada
// petición se compara contra la cuenta VIVA. Nada de nombre mostrado, rol, id del cuerpo ni texto del JWT.
const LOGIN_AUTORIZADOR = 'victor';
const PERMISOS_VENTA_WEB = Object.freeze({ ver: 'ver_venta_en_linea', precio: 'capturar_precio_web',
  autorizar: 'autorizar_venta_en_linea' });

const leerConfig = (sqlite, clave) => {
  const fila = sqlite.prepare('SELECT valor_json FROM venta_web_config WHERE clave = ?').get(clave);
  return fila ? JSON.parse(fila.valor_json) : null;
};

function cuentasVictor(DB) {
  return (DB?.admin?.usuarios || []).filter(u => normalizarUsuario(u.usuario) === LOGIN_AUTORIZADOR);
}

/**
 * Primera activación: consume el marcador `instalacion_inicial` (solo existe si la tabla se creó en esta base) y
 * vincula la única cuenta victor activa. Una restauración vieja no trae el marcador y deja la autorización cerrada.
 * Se llama al arrancar, después de cargar DB; nunca como efecto de una petición.
 */
function activarCuentaAutorizadora(sqlite, DB, ahora = new Date().toISOString()) {
  return sqlite.transaction(() => {
    if (leerConfig(sqlite, 'cuenta_autorizadora')) return { vinculada: true, nueva: false };
    if (!leerConfig(sqlite, 'instalacion_inicial')) return { vinculada: false, motivo: 'SIN_ACTIVACION' };
    sqlite.prepare("DELETE FROM venta_web_config WHERE clave = 'instalacion_inicial'").run();
    const cuentas = cuentasVictor(DB);
    const u = cuentas[0];
    let error = null;
    if (cuentas.length !== 1) error = cuentas.length ? 'CUENTA_DUPLICADA' : 'CUENTA_NO_EXISTE';
    else if (u.activo !== true) error = 'CUENTA_INACTIVA';
    else if (!Number.isSafeInteger(u.id) || u.id <= 0) error = 'CUENTA_INVALIDA';
    if (error) {
      sqlite.prepare("INSERT OR REPLACE INTO venta_web_config(clave, valor_json) VALUES ('cuenta_autorizadora_error', ?)")
        .run(JSON.stringify({ motivo: error, fecha: ahora }));
      return { vinculada: false, motivo: error };
    }
    const vinculo = { id: u.id, login: LOGIN_AUTORIZADOR, creado_en: u.creado_en ?? null, cuenta_historica: !u.creado_en };
    sqlite.prepare("INSERT INTO venta_web_config(clave, valor_json) VALUES ('cuenta_autorizadora', ?)").run(JSON.stringify(vinculo));
    sqlite.prepare(`INSERT INTO venta_web_bitacora(operacion_id, accion, clave, grupo_id, actor_id, actor_login, actor_nombre,
      fecha, antes_json, despues_json, motivo) VALUES (?, 'vincular_cuenta_autorizadora', NULL, NULL, NULL, 'sistema',
      'Sistema (activación)', ?, NULL, ?, NULL)`).run(crypto.randomUUID(), ahora, JSON.stringify(vinculo));
    return { vinculada: true, nueva: true };
  }).immediate();
}

// ¿La cuenta vinculada sigue siendo la misma persona? Falla cerrando ante cualquier diferencia.
function estadoAutorizador(sqlite, DB) {
  const vinculo = leerConfig(sqlite, 'cuenta_autorizadora');
  if (!vinculo) return { disponible: false, motivo: leerConfig(sqlite, 'cuenta_autorizadora_error')?.motivo || 'SIN_ACTIVACION' };
  const cuentas = cuentasVictor(DB);
  if (cuentas.length !== 1) return { disponible: false, motivo: cuentas.length ? 'CUENTA_DUPLICADA' : 'CUENTA_NO_EXISTE' };
  const u = cuentas[0];
  const mismaFecha = vinculo.cuenta_historica ? !u.creado_en : u.creado_en === vinculo.creado_en;
  if (u.id !== vinculo.id || !mismaFecha) return { disponible: false, motivo: 'CUENTA_SUSTITUIDA' };
  if (u.activo !== true) return { disponible: false, motivo: 'CUENTA_INACTIVA' };
  return { disponible: true, cuenta: u };
}

/**
 * Para una petición: 503 si la cuenta autorizadora no está disponible, 403 si quien llama es otra persona.
 * `usuarioToken.id` puede venir como texto ("1"): se normaliza estricto, sin aceptar "1abc" ni 0.
 */
function exigirAutorizador(sqlite, DB, usuarioToken) {
  const estado = estadoAutorizador(sqlite, DB);
  if (!estado.disponible) {
    return { ok: false, status: 503, codigo: 'CUENTA_AUTORIZADORA_NO_DISPONIBLE', motivo: estado.motivo,
      error: 'La autorización de venta en línea está cerrada: la cuenta de Victor no está disponible o cambió.' };
  }
  const texto = usuarioToken?.id;
  const id = typeof texto === 'number' ? texto : typeof texto === 'string' && /^[1-9]\d*$/.test(texto) ? Number(texto) : NaN;
  if (!Number.isSafeInteger(id) || id !== estado.cuenta.id) {
    return { ok: false, status: 403, codigo: 'SOLO_CUENTA_AUTORIZADORA', error: 'Solo la cuenta de Victor puede autorizar venta en línea.' };
  }
  const u = estado.cuenta;
  return { ok: true, actor: { id: u.id, login: LOGIN_AUTORIZADOR, nombre: u.nombre || LOGIN_AUTORIZADOR } };
}

module.exports = { activarCuentaAutorizadora, estadoAutorizador, exigirAutorizador, PERMISOS_VENTA_WEB, LOGIN_AUTORIZADOR };
