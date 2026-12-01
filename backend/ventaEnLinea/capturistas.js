const crypto = require('node:crypto');
const { normalizarUsuario } = require('../usuarios');
const { estadoAutorizador, LOGIN_AUTORIZADOR } = require('./seguridad');
const { ErrorVentaWeb } = require('./autorizaciones');

// Quién captura precio web (decisión de Victor 2026-11-30, opción A): su cuenta y las cuentas que él apunte.
// El permiso capturar_precio_web sigue haciendo falta, pero NO basta: el rol Administrador lo recibe solo.
// Cada cuenta apuntada se ata a id + login + fecha de alta, y en cada petición se compara contra la cuenta VIVA:
// si la desactivan, la renombran o reusan su id, deja de capturar. Falla cerrando.
const CLAVE_CONFIG = 'capturistas_precio';

function leerLista(sqlite) {
  const fila = sqlite.prepare('SELECT valor_json FROM venta_web_config WHERE clave = ?').get(CLAVE_CONFIG);
  const valor = fila ? JSON.parse(fila.valor_json) : null;
  return { version: valor?.version ?? 0, cuentas: Array.isArray(valor?.cuentas) ? valor.cuentas : [] };
}

const usuariosDe = DB => DB?.admin?.usuarios || [];
function idEstricto(valor) {
  if (typeof valor === 'number') return Number.isSafeInteger(valor) && valor > 0 ? valor : null;
  return typeof valor === 'string' && /^[1-9]\d*$/.test(valor) && Number.isSafeInteger(Number(valor)) ? Number(valor) : null;
}
function esLaMismaCuenta(apuntada, u) {
  return !!u && u.activo === true && u.id === apuntada.id && normalizarUsuario(u.usuario) === apuntada.login
    && (u.creado_en ?? null) === apuntada.creado_en;
}

/** Lista para la pantalla de Victor; con DB marca si cada cuenta sigue siendo la misma persona. */
function leerCapturistas(sqlite, DB) {
  const { version, cuentas } = leerLista(sqlite);
  if (!DB) return { version, cuentas };
  return { version, cuentas: cuentas.map(c => ({ ...c, vigente: esLaMismaCuenta(c, usuariosDe(DB).find(u => u.id === c.id)) })) };
}

/** Actor verificado si quien llama puede capturar precio; null si no. Victor solo vale con su cuenta disponible. */
function capturistaDePrecio(sqlite, DB, usuarioToken) {
  const id = idEstricto(usuarioToken?.id);
  if (!id) return null;
  const autorizador = estadoAutorizador(sqlite, DB);
  if (autorizador.disponible && autorizador.cuenta.id === id) {
    return { id, login: LOGIN_AUTORIZADOR, nombre: autorizador.cuenta.nombre || LOGIN_AUTORIZADOR };
  }
  const apuntada = leerLista(sqlite).cuentas.find(c => c.id === id);
  const u = usuariosDe(DB).find(x => x.id === id);
  if (!apuntada || !esLaMismaCuenta(apuntada, u)) return null;
  return { id, login: apuntada.login, nombre: u.nombre || apuntada.login };
}

// Defensa en profundidad: la ruta ya pasó por el guard de Victor, pero el comando lo vuelve a exigir.
function exigirVictor(sqlite, DB, actor) {
  const autorizador = estadoAutorizador(sqlite, DB);
  if (!actor || !autorizador.disponible || actor.id !== autorizador.cuenta.id || actor.login !== LOGIN_AUTORIZADOR) {
    throw new ErrorVentaWeb(403, 'SOLO_CUENTA_AUTORIZADORA', 'Solo la cuenta de Victor puede cambiar quién captura precios.');
  }
}

function cambiarLista(sqlite, DB, actor, { usuario_id, version_esperada } = {}, ahora, accion, cambio) {
  exigirVictor(sqlite, DB, actor);
  const id = idEstricto(usuario_id);
  if (!id) throw new ErrorVentaWeb(400, 'ENTRADA_INVALIDA', 'La cuenta no es válida.');
  if (!Number.isSafeInteger(version_esperada) || version_esperada < 0) {
    throw new ErrorVentaWeb(400, 'ENTRADA_INVALIDA', 'version_esperada debe ser un entero mayor o igual a 0.');
  }
  return sqlite.transaction(() => {
    const lista = leerLista(sqlite);
    if (lista.version !== version_esperada) {
      throw new ErrorVentaWeb(409, 'VERSION_OBSOLETA', 'La lista cambió; vuelve a cargar.', { version_actual: lista.version });
    }
    const { cuentas, afectada } = cambio(lista.cuentas, id);
    const version = lista.version + 1;
    sqlite.prepare('INSERT OR REPLACE INTO venta_web_config(clave, valor_json) VALUES (?, ?)')
      .run(CLAVE_CONFIG, JSON.stringify({ version, cuentas }));
    sqlite.prepare(`INSERT INTO venta_web_bitacora(operacion_id, accion, clave, grupo_id, actor_id, actor_login, actor_nombre,
      fecha, antes_json, despues_json, motivo) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, NULL)`).run(crypto.randomUUID(), accion,
      actor.id, actor.login, actor.nombre || actor.login, ahora, JSON.stringify({ version: lista.version }),
      JSON.stringify({ version, id: afectada.id, login: afectada.login, nombre: afectada.nombre }));
    return { version, cuentas };
  }).immediate();
}

function agregarCapturista(sqlite, DB, actor, datos, ahora = new Date().toISOString()) {
  return cambiarLista(sqlite, DB, actor, datos, ahora, 'agregar_capturista_precio', (cuentas, id) => {
    if (cuentas.some(c => c.id === id)) throw new ErrorVentaWeb(409, 'YA_EN_LISTA', 'Esa cuenta ya captura precios.');
    const u = usuariosDe(DB).find(x => x.id === id);
    if (!u || u.activo !== true) throw new ErrorVentaWeb(404, 'CUENTA_NO_EXISTE', 'La cuenta no existe o está desactivada.');
    const login = normalizarUsuario(u.usuario);
    if (login === LOGIN_AUTORIZADOR) throw new ErrorVentaWeb(400, 'ES_VICTOR', 'La cuenta de Victor ya captura precios.');
    const afectada = { id, login, nombre: u.nombre || login, creado_en: u.creado_en ?? null, agregada_en: ahora };
    return { cuentas: [...cuentas, afectada], afectada };
  });
}

function quitarCapturista(sqlite, DB, actor, datos, ahora = new Date().toISOString()) {
  return cambiarLista(sqlite, DB, actor, datos, ahora, 'quitar_capturista_precio', (cuentas, id) => {
    const afectada = cuentas.find(c => c.id === id);
    if (!afectada) throw new ErrorVentaWeb(404, 'NO_EN_LISTA', 'Esa cuenta no está en la lista.');
    return { cuentas: cuentas.filter(c => c.id !== id), afectada };
  });
}

/** Cuentas activas que Victor puede apuntar: sin la suya y sin las ya apuntadas. */
function cuentasParaApuntar(sqlite, DB) {
  const apuntadas = new Set(leerLista(sqlite).cuentas.map(c => c.id));
  return usuariosDe(DB)
    .filter(u => u.activo === true && Number.isSafeInteger(u.id) && !apuntadas.has(u.id)
      && normalizarUsuario(u.usuario) !== LOGIN_AUTORIZADOR)
    .map(u => ({ id: u.id, nombre: u.nombre || normalizarUsuario(u.usuario), login: normalizarUsuario(u.usuario) }));
}

module.exports = { leerCapturistas, capturistaDePrecio, agregarCapturista, quitarCapturista, cuentasParaApuntar };
