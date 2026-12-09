// Bitácora de escrituras a la página, avisos y ajustes de la Entrega 2. Nada de aquí guarda la llave, la URL ni un
// cuerpo de respuesta de PrestaShop: solo los campos que CORPUNISOUND tocó.
class ErrorPagina extends Error {
  constructor(codigo, detalle = null) {
    super(codigo);
    this.name = 'ErrorPagina';
    this.codigo = codigo;
    this.detalle = detalle;
  }
}

const json = valor => (valor === undefined || valor === null ? null : JSON.stringify(valor));

function registrarEscritura(sqlite, { cicloId, clave = null, recurso, idExterno = null, accion, antes = null, despues = null,
  resultado = 'ok' }, ahora = new Date()) {
  sqlite.prepare(`INSERT INTO venta_web_ps_escrituras
      (ciclo_id, clave, recurso, id_externo, accion, antes_json, despues_json, resultado, fecha) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(String(cicloId), clave, recurso, idExterno === null ? null : Number(idExterno), accion, json(antes), json(despues), resultado,
      ahora.toISOString());
}

/** Un aviso por (código, clave): si se repite, sube `veces` y `ultima_vez`, y vuelve a quedar sin atender. */
function registrarAviso(sqlite, codigo, clave = null, detalle = null, ahora = new Date()) {
  const fecha = ahora.toISOString();
  const existente = sqlite.prepare('SELECT id FROM venta_web_ps_avisos WHERE codigo = ? AND clave IS ?').get(codigo, clave);
  if (existente) {
    sqlite.prepare(`UPDATE venta_web_ps_avisos SET veces = veces + 1, ultima_vez = ?, detalle_json = ?, atendido = 0
      WHERE id = ?`).run(fecha, json(detalle), existente.id);
    return;
  }
  sqlite.prepare(`INSERT INTO venta_web_ps_avisos (codigo, clave, detalle_json, primera_vez, ultima_vez, veces)
    VALUES (?, ?, ?, ?, ?, 1)`).run(codigo, clave, json(detalle), fecha, fecha);
}

/** Marca atendido un aviso cuya causa ya se corrigió (p. ej. el grupo de impuestos ya se capturó). */
function resolverAviso(sqlite, codigo, clave = null) {
  sqlite.prepare('UPDATE venta_web_ps_avisos SET atendido = 1 WHERE codigo = ? AND clave IS ? AND atendido = 0').run(codigo, clave);
}

/** Ajuste entero positivo de venta_web_config (ids de PrestaShop); el defecto si falta; null si está ilegible. */
function ajusteEntero(sqlite, clave, defecto) {
  const fila = sqlite.prepare('SELECT valor_json FROM venta_web_config WHERE clave = ?').get(clave);
  if (!fila) return defecto;
  try {
    const n = JSON.parse(fila.valor_json);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  } catch { return null; }
}

module.exports = { ErrorPagina, registrarEscritura, registrarAviso, resolverAviso, ajusteEntero };
