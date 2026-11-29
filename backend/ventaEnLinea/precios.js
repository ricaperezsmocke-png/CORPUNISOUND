const crypto = require('node:crypto');
const { MAX_PRECIO_WEB_CENTAVOS } = require('./constantes');
const { construirCatalogo } = require('./catalogo');
const { normalizarClave } = require('./identidad');
const { ErrorVentaWeb } = require('./autorizaciones');

// Precio web (Entrega 1, Tarea 6): precio final al cliente con IVA incluido, en centavos enteros.
// No se lee ni se copia el precio de SICAR ni el de MercadoLibre. Cambio y bitácora van en una sola transacción.
// Un precio solo vale para la generación de identidad vigente de su clave: si la clave cambió en SICAR, hay que
// volver a capturarlo (la versión esperada de un precio vencido es 0, como si no existiera).
const invalido = mensaje => new ErrorVentaWeb(400, 'PRECIO_INVALIDO', mensaje);

function validarCentavos(valor) {
  if (typeof valor !== 'number' || !Number.isSafeInteger(valor) || valor < 1 || valor > MAX_PRECIO_WEB_CENTAVOS) {
    throw invalido(`El precio debe ser un número entero de centavos entre 1 y ${MAX_PRECIO_WEB_CENTAVOS}.`);
  }
  return valor;
}

function guardarPrecio(sqlite, actor, { clave: claveEntrada, precio_centavos, version_esperada } = {},
  ahora = new Date().toISOString()) {
  if (!actor || !Number.isSafeInteger(actor.id) || actor.id <= 0 || typeof actor.login !== 'string' || !actor.login) {
    throw new ErrorVentaWeb(403, 'ACTOR_INVALIDO', 'La operación requiere una sesión verificada por el servidor.');
  }
  if (typeof claveEntrada !== 'string' || claveEntrada.length > 200 || !normalizarClave(claveEntrada)) {
    throw new ErrorVentaWeb(400, 'ENTRADA_INVALIDA', 'La clave no es válida.');
  }
  const clave = normalizarClave(claveEntrada);
  const centavos = validarCentavos(precio_centavos);
  if (!Number.isSafeInteger(version_esperada) || version_esperada < 0) {
    throw new ErrorVentaWeb(400, 'ENTRADA_INVALIDA', 'version_esperada debe ser un entero mayor o igual a 0.');
  }
  return sqlite.transaction(() => {
    const p = construirCatalogo(sqlite, new Date(ahora)).productos.find(x => x.clave === clave);
    if (!p) throw new ErrorVentaWeb(404, 'PRODUCTO_NO_EXISTE', 'El producto no existe.');
    if (!p.autorizable || !p.autorizacion.identidad_observada) {
      throw new ErrorVentaWeb(409, 'IDENTIDAD_BLOQUEADA', 'La clave no identifica un solo artículo vigente: corrígela en SICAR.');
    }
    const generacion = sqlite.prepare('SELECT generacion_identidad g FROM venta_web_productos WHERE clave = ?').get(clave).g;
    const fila = sqlite.prepare('SELECT * FROM venta_web_precios WHERE clave = ?').get(clave);
    const vigente = fila && fila.generacion_identidad === generacion ? fila : null;
    const versionActual = vigente ? vigente.version : 0;
    if (version_esperada !== versionActual) {
      throw new ErrorVentaWeb(409, 'VERSION_OBSOLETA', 'Alguien más cambió este precio; vuelve a cargar.', { version_actual: versionActual });
    }
    if (vigente && vigente.precio_centavos === centavos) return { cambio: false, clave, precio_centavos: centavos, version: versionActual };
    const version = (fila?.version || 0) + 1;
    sqlite.prepare(`INSERT INTO venta_web_precios(clave, precio_centavos, generacion_identidad, version, actor_id, actor_login, fecha)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(clave) DO UPDATE SET precio_centavos=excluded.precio_centavos, generacion_identidad=excluded.generacion_identidad,
        version=excluded.version, actor_id=excluded.actor_id, actor_login=excluded.actor_login, fecha=excluded.fecha`)
      .run(clave, centavos, generacion, version, actor.id, actor.login, ahora);
    sqlite.prepare(`INSERT INTO venta_web_bitacora(operacion_id, accion, clave, grupo_id, actor_id, actor_login, actor_nombre,
      fecha, antes_json, despues_json, motivo) VALUES (?, 'precio_web', ?, NULL, ?, ?, ?, ?, ?, ?, NULL)`).run(crypto.randomUUID(),
      clave, actor.id, actor.login, typeof actor.nombre === 'string' ? actor.nombre : actor.login, ahora,
      JSON.stringify({ precio_centavos: vigente ? vigente.precio_centavos : null, version: versionActual }),
      JSON.stringify({ precio_centavos: centavos, version }));
    return { cambio: true, clave, precio_centavos: centavos, version };
  }).immediate();
}

module.exports = { guardarPrecio, validarCentavos };
