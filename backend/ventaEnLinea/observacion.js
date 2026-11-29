const crypto = require('node:crypto');
const { normalizarClave, normalizarGrupo } = require('./catalogo');

// Observación de cambios SICAR para venta en línea (Entrega 1, Tarea 4).
// `venta_web_fuentes` es la foto de cada (sucursal_id, art_id) que ya vio el módulo. Al comparar la foto con el
// artículo vigente se decide si una clave cambió de identidad o de clasificación. Nunca autoriza nada: solo sube
// revisiones (lo que vence aprobaciones viejas) y deja constancia. Corre dentro de la transacción de quien llama.
const ACTOR_SISTEMA = Object.freeze({ id: null, login: 'sistema', nombre: 'Sistema (cambio en SICAR)' });

const huellaDe = f => JSON.stringify([f.clave, f.departamento, f.categoria]);

function normalizarFuente(a) {
  return { sucursal_id: a.sucursal_id, art_id: String(a.art_id), clave: normalizarClave(a.clave) || null,
    departamento: normalizarGrupo(a.departamento), categoria: normalizarGrupo(a.categoria) };
}

// Estado de identidad de una clave según la foto: clasificaciones distintas y si hay dos artículos en una tienda.
function estadoClave(sqlite, clave) {
  const filas = sqlite.prepare('SELECT sucursal_id, departamento, categoria FROM venta_web_fuentes WHERE clave = ?').all(clave);
  const clasif = [...new Set(filas.map(f => JSON.stringify([f.departamento, f.categoria])))].sort();
  const porTienda = new Map();
  for (const f of filas) porTienda.set(f.sucursal_id, (porTienda.get(f.sucursal_id) || 0) + 1);
  return JSON.stringify({ clasif, duplicada: [...porTienda.values()].some(n => n > 1) });
}

function leerActuales(sqlite, sucursalId, artIds) {
  if (sucursalId == null) return sqlite.prepare('SELECT sucursal_id, art_id, clave, departamento, categoria FROM sicar_articulos').all();
  const una = sqlite.prepare(`SELECT sucursal_id, art_id, clave, departamento, categoria FROM sicar_articulos
    WHERE sucursal_id = ? AND art_id = ?`);
  return artIds.map(id => una.get(sucursalId, String(id))).filter(Boolean);
}

function leerFoto(sqlite, sucursalId, artIds) {
  if (sucursalId == null) return sqlite.prepare('SELECT * FROM venta_web_fuentes').all();
  const una = sqlite.prepare('SELECT * FROM venta_web_fuentes WHERE sucursal_id = ? AND art_id = ?');
  return artIds.map(id => una.get(sucursalId, String(id))).filter(Boolean);
}

/**
 * Compara la foto con los artículos SICAR vigentes y la pone al día.
 * - Sin `sucursalId`: recorrido completo (arranque y restauración). En el primer arranque siembra la foto sin
 *   invalidar nada ni escribir bitácora: no había aprobaciones que vencer.
 * - Con `sucursalId` y `artIds`: solo los artículos del lote recién recibido.
 * Un cambio de clave sube la generación de identidad de la clave anterior y de la nueva (el precio no se hereda);
 * un cambio de clasificación o una clave repetida en una tienda sube la revisión (las aprobaciones viejas vencen).
 */
function observarFuentes(sqlite, { sucursalId = null, artIds = [], ahora = new Date().toISOString() } = {}) {
  const actuales = new Map(leerActuales(sqlite, sucursalId, artIds).map(a => {
    const f = normalizarFuente(a);
    return [`${f.sucursal_id}:${f.art_id}`, f];
  }));
  const foto = new Map(leerFoto(sqlite, sucursalId, artIds).map(f => [`${f.sucursal_id}:${f.art_id}`, f]));
  const cambios = [];
  for (const llave of new Set([...actuales.keys(), ...foto.keys()])) {
    const nuevo = actuales.get(llave) || null, viejo = foto.get(llave) || null;
    if (nuevo && viejo && huellaDe(nuevo) === viejo.fingerprint) continue;
    cambios.push({ nuevo, viejo });
  }
  if (!cambios.length) return { cambios: 0, invalidadas: [] };

  const afectadas = new Set();
  const cambioDeClave = new Set();
  for (const { nuevo, viejo } of cambios) {
    if (viejo?.clave) afectadas.add(viejo.clave);
    if (nuevo?.clave) afectadas.add(nuevo.clave);
    if (viejo && (viejo.clave || null) !== (nuevo?.clave || null)) {
      if (viejo.clave) cambioDeClave.add(viejo.clave);
      if (nuevo?.clave) cambioDeClave.add(nuevo.clave);
    }
  }
  const producto = sqlite.prepare('SELECT * FROM venta_web_productos WHERE clave = ?');
  const antes = new Map([...afectadas].map(c => [c, { estado: estadoClave(sqlite, c), producto: producto.get(c) }]));

  const guardar = sqlite.prepare(`INSERT INTO venta_web_fuentes(sucursal_id, art_id, clave, departamento, categoria,
      fingerprint, observada_en) VALUES (@sucursal_id, @art_id, @clave, @departamento, @categoria, @fingerprint, @observada_en)
    ON CONFLICT(sucursal_id, art_id) DO UPDATE SET clave=excluded.clave, departamento=excluded.departamento,
      categoria=excluded.categoria, fingerprint=excluded.fingerprint, observada_en=excluded.observada_en`);
  const borrar = sqlite.prepare('DELETE FROM venta_web_fuentes WHERE sucursal_id = ? AND art_id = ?');
  for (const { nuevo, viejo } of cambios) {
    if (nuevo) guardar.run({ ...nuevo, fingerprint: huellaDe(nuevo), observada_en: ahora });
    else borrar.run(viejo.sucursal_id, viejo.art_id);
  }

  const crear = sqlite.prepare(`INSERT INTO venta_web_productos(clave, revision_aprobacion, generacion_identidad,
    pendiente_revision, motivo, actualizado_en) VALUES (?, 1, 1, 0, NULL, ?)`);
  const subir = sqlite.prepare(`UPDATE venta_web_productos SET revision_aprobacion = revision_aprobacion + 1,
      generacion_identidad = generacion_identidad + ?, pendiente_revision = CASE WHEN ? THEN 1 ELSE pendiente_revision END,
      motivo = ?, actualizado_en = ? WHERE clave = ?`);
  const autorizada = sqlite.prepare('SELECT 1 FROM venta_web_autorizaciones WHERE clave = ? AND activa = 1 LIMIT 1');
  const conPrecio = sqlite.prepare('SELECT 1 FROM venta_web_precios WHERE clave = ? LIMIT 1');
  const bitacora = sqlite.prepare(`INSERT INTO venta_web_bitacora(operacion_id, accion, clave, grupo_id, actor_id, actor_login,
    actor_nombre, fecha, antes_json, despues_json, motivo) VALUES (?, 'invalidar_por_cambio_sicar', ?, NULL, NULL, ?, ?, ?, ?, ?, ?)`);
  const operacion = crypto.randomUUID();
  const invalidadas = [];
  for (const clave of afectadas) {
    const previo = antes.get(clave);
    if (!previo.producto) { crear.run(clave, ahora); continue; }
    const identidad = cambioDeClave.has(clave);
    const despues = estadoClave(sqlite, clave);
    if (!identidad && despues === previo.estado) continue;
    const habiaAprobacion = !!autorizada.get(clave);
    const motivo = identidad ? 'cambio_de_clave_en_sicar' : 'cambio_de_clasificacion_en_sicar';
    subir.run(identidad ? 1 : 0, habiaAprobacion ? 1 : 0, motivo, ahora, clave);
    if (habiaAprobacion || conPrecio.get(clave)) {
      const p = producto.get(clave);
      bitacora.run(operacion, clave, ACTOR_SISTEMA.login, ACTOR_SISTEMA.nombre, ahora,
        JSON.stringify({ revision: previo.producto.revision_aprobacion, generacion: previo.producto.generacion_identidad,
          identidad: JSON.parse(previo.estado) }),
        JSON.stringify({ revision: p.revision_aprobacion, generacion: p.generacion_identidad, identidad: JSON.parse(despues) }),
        motivo);
    }
    invalidadas.push(clave);
  }
  return { cambios: cambios.length, invalidadas };
}

module.exports = { observarFuentes, estadoClave, ACTOR_SISTEMA };
