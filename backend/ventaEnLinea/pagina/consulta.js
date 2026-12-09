const crypto = require('node:crypto');
const { frescuraCedis } = require('../frescura');
const { ajusteEntero } = require('./registro');

// Lo que la pantalla «En la página» muestra (Entrega 2, Parte 2a). Solo lee: nunca llama a PrestaShop ni devuelve la llave
// o la dirección de la tienda.
const AJUSTES = Object.freeze({ ps_id_tax_rules_group: null, ps_id_categoria_raiz: 2, ps_id_lang: 1 });
const LIMITE = 200;

const leerJson = (sqlite, clave) => {
  const fila = sqlite.prepare('SELECT valor_json FROM venta_web_config WHERE clave = ?').get(clave);
  try { return fila ? JSON.parse(fila.valor_json) : null; } catch { return null; }
};

function motivoApagado(estado) {
  if (!estado) return 'SIN_REVISAR';
  if (!estado.tiene_foto) return 'SIN_FOTO';
  return 'ESPERA_PARTE_2B';
}

function consultarPagina(sqlite, ahora, conexion) {
  const productos = sqlite.prepare(`SELECT clave, id_product, origen, creado_en, revisado_en, ultimo_estado_json
    FROM venta_web_ps_productos ORDER BY clave`).all().map(f => {
    let estado = null;
    try { estado = f.ultimo_estado_json ? JSON.parse(f.ultimo_estado_json) : null; } catch { estado = null; }
    return { clave: f.clave, id_product: f.id_product, origen: f.origen, creado_en: f.creado_en, revisado_en: f.revisado_en,
      tiene_foto: estado ? estado.tiene_foto === true : null, activo_en_pagina: estado ? estado.activo === true : null,
      motivo_apagado: motivoApagado(estado) };
  });
  const ajustes = Object.fromEntries(Object.entries(AJUSTES).map(([k, defecto]) => [k, ajusteEntero(sqlite, k, defecto)]));
  return { conexion, cedis: frescuraCedis(sqlite, ahora), ultimo_ciclo: leerJson(sqlite, 'ultimo_ciclo'), ajustes,
    resumen: { en_pagina: productos.length, con_foto: productos.filter(p => p.tiene_foto).length,
      avisos_sin_atender: sqlite.prepare('SELECT count(*) n FROM venta_web_ps_avisos WHERE atendido = 0').get().n },
    productos, hora_servidor: ahora.toISOString() };
}

function consultarAvisos(sqlite) {
  return { filas: sqlite.prepare(`SELECT id, codigo, clave, detalle_json, primera_vez, ultima_vez, veces, atendido
    FROM venta_web_ps_avisos ORDER BY ultima_vez DESC, id DESC LIMIT ${LIMITE}`).all()
    .map(({ detalle_json: d, ...f }) => ({ ...f, detalle: d ? JSON.parse(d) : null })) };
}

function consultarEscrituras(sqlite, clave) {
  if (clave !== undefined && (typeof clave !== 'string' || clave.length > 200)) {
    const e = new Error('La clave no es válida.');
    Object.assign(e, { status: 400, codigo: 'FILTRO_INVALIDO' });
    throw e;
  }
  return { filas: sqlite.prepare(`SELECT id, ciclo_id, clave, recurso, id_externo, accion, antes_json, despues_json, resultado, fecha
    FROM venta_web_ps_escrituras WHERE (@clave IS NULL OR clave = @clave) ORDER BY id DESC LIMIT ${LIMITE}`)
    .all({ clave: clave ? clave.normalize('NFC').trim() : null })
    .map(({ antes_json: a, despues_json: d, ...f }) => ({ ...f, antes: a ? JSON.parse(a) : null, despues: d ? JSON.parse(d) : null })) };
}

/** Ajustes de la página (ids de PrestaShop). Solo la cuenta de Victor; enteros positivos; queda en la bitácora. */
function guardarAjustes(sqlite, actor, cuerpo, ahora) {
  const invalido = m => Object.assign(new Error(m), { status: 400, codigo: 'AJUSTE_INVALIDO' });
  const claves = Object.keys(cuerpo || {});
  if (!claves.length || claves.some(k => !Object.hasOwn(AJUSTES, k))) throw invalido('Ajuste desconocido.');
  for (const k of claves) {
    const v = cuerpo[k];
    if (!Number.isSafeInteger(v) || v < 1 || v > 1000000) throw invalido(`El ajuste ${k} debe ser un número entero positivo.`);
  }
  sqlite.transaction(() => {
    const antes = Object.fromEntries(claves.map(k => [k, ajusteEntero(sqlite, k, AJUSTES[k])]));
    for (const k of claves) {
      sqlite.prepare('INSERT OR REPLACE INTO venta_web_config (clave, valor_json) VALUES (?, ?)').run(k, JSON.stringify(cuerpo[k]));
    }
    sqlite.prepare(`INSERT INTO venta_web_bitacora (operacion_id, accion, clave, grupo_id, actor_id, actor_login, actor_nombre, fecha,
      antes_json, despues_json, motivo) VALUES (?, 'ajustes_pagina', NULL, NULL, ?, ?, ?, ?, ?, ?, NULL)`)
      .run(crypto.randomUUID(), actor.id, actor.login, actor.nombre || actor.login, ahora.toISOString(), JSON.stringify(antes),
        JSON.stringify(Object.fromEntries(claves.map(k => [k, cuerpo[k]]))));
  })();
  return { ajustes: Object.fromEntries(Object.entries(AJUSTES).map(([k, d]) => [k, ajusteEntero(sqlite, k, d)])) };
}

module.exports = { consultarPagina, consultarAvisos, consultarEscrituras, guardarAjustes, AJUSTES };
