const crypto = require('node:crypto');
const { construirCatalogo } = require('./catalogo');
const { normalizarClave, normalizarGrupo } = require('./identidad');

// Autorizaciones de venta en línea (Entrega 1, Tarea 5).
// Un grupo autorizado es una FOTO de sus miembros de ese momento, nunca una regla que conceda derechos después.
// Cada comando corre en una transacción inmediata, síncrona, con su bitácora: si la bitácora falla, nada cambia.
// El actor llega del guard del servidor (cuenta de Victor ya verificada), jamás del cuerpo de la petición.
const LOTE_MAX = 500;

class ErrorVentaWeb extends Error {
  constructor(status, codigo, mensaje, extra = {}) {
    super(mensaje);
    this.status = status;
    this.codigo = codigo;
    Object.assign(this, extra);
  }
}
const conflicto = (codigo, mensaje, extra) => new ErrorVentaWeb(409, codigo, mensaje, extra);
const invalido = mensaje => new ErrorVentaWeb(400, 'ENTRADA_INVALIDA', mensaje);

function exigirActor(actor) {
  if (!actor || !Number.isSafeInteger(actor.id) || actor.id <= 0 || typeof actor.login !== 'string' || !actor.login) {
    throw new ErrorVentaWeb(403, 'ACTOR_INVALIDO', 'La operación requiere la cuenta autorizadora verificada por el servidor.');
  }
  return { id: actor.id, login: actor.login, nombre: typeof actor.nombre === 'string' ? actor.nombre : actor.login };
}
function enteroPositivo(valor, nombre) {
  if (!Number.isSafeInteger(valor) || valor < 1) throw invalido(`${nombre} debe ser un entero positivo.`);
  return valor;
}
function claveValida(valor) {
  if (typeof valor !== 'string' || valor.length > 200) throw invalido('La clave no es válida.');
  const clave = normalizarClave(valor);
  if (!clave) throw invalido('La clave no es válida.');
  return clave;
}

function normalizarSelector(selector) {
  if (!selector || typeof selector !== 'object') throw invalido('El grupo no es válido.');
  const tipo = selector.tipo;
  const departamento = typeof selector.departamento === 'string' ? normalizarGrupo(selector.departamento) : null;
  const categoria = typeof selector.categoria === 'string' ? normalizarGrupo(selector.categoria) : null;
  if (!['departamento', 'categoria'].includes(tipo) || !departamento) throw invalido('El grupo no es válido.');
  if (tipo === 'categoria' && !categoria) throw invalido('La línea necesita su departamento y su categoría.');
  return { tipo, departamento, categoria: tipo === 'categoria' ? categoria : null };
}
const selectorJson = s => JSON.stringify([s.tipo, s.departamento, s.categoria]);

function bitacora(sqlite, operacion, actor, ahora, { accion, clave = null, grupo_id = null, antes = null, despues = null, motivo = null }) {
  sqlite.prepare(`INSERT INTO venta_web_bitacora(operacion_id, accion, clave, grupo_id, actor_id, actor_login, actor_nombre,
    fecha, antes_json, despues_json, motivo) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(operacion, accion, clave, grupo_id,
    actor.id, actor.login, actor.nombre, ahora, antes == null ? null : JSON.stringify(antes),
    despues == null ? null : JSON.stringify(despues), motivo);
}

function productosPorClave(sqlite, ahora) {
  return new Map(construirCatalogo(sqlite, new Date(ahora)).productos.filter(p => p.clave).map(p => [p.clave, p]));
}

// Miembros actuales: clave válida, identidad observada, clasificación única y del grupo. Excluidos y bloqueados se listan.
function previsualizarGrupo(sqlite, selectorEntrada, ahora = new Date().toISOString()) {
  const selector = normalizarSelector(selectorEntrada);
  const miembros = [], bloqueados = [];
  for (const p of productosPorClave(sqlite, ahora).values()) {
    const fuentesDelGrupo = p.fuentes.some(f => normalizarGrupo(f.departamento) === selector.departamento
      && (selector.tipo === 'departamento' || normalizarGrupo(f.categoria) === selector.categoria));
    if (!fuentesDelGrupo) continue;
    const enGrupo = p.departamento === selector.departamento
      && (selector.tipo === 'departamento' || p.categoria === selector.categoria);
    let motivo = null;
    if (!p.autorizable) motivo = p.estados.find(e => e === 'clave_duplicada' || e === 'clave_vacia');
    else if (!enGrupo) motivo = 'clasificacion_en_conflicto';
    else if (!p.autorizacion.identidad_observada) motivo = 'identidad_sin_observar';
    else if (p.autorizacion.exclusion) motivo = p.autorizacion.exclusion.motivo === 'revocacion' ? 'revocado' : 'excluido';
    if (motivo) bloqueados.push({ clave: p.clave, motivo });
    else miembros.push({ clave: p.clave, revision: p.autorizacion.revision });
  }
  const hash = crypto.createHash('sha256').update(JSON.stringify([selectorJson(selector), miembros, bloqueados])).digest('hex');
  return { selector, miembros, bloqueados, total: miembros.length, hash };
}

function upsertAutorizacion(sqlite, actor, ahora, clave, origenTipo, origenId, revision) {
  sqlite.prepare(`INSERT INTO venta_web_autorizaciones(clave, origen_tipo, origen_id, revision_aprobada, activa, actor_id,
      actor_login, fecha) VALUES (?, ?, ?, ?, 1, ?, ?, ?)
    ON CONFLICT(clave, origen_tipo, origen_id) DO UPDATE SET revision_aprobada=excluded.revision_aprobada, activa=1,
      actor_id=excluded.actor_id, actor_login=excluded.actor_login, fecha=excluded.fecha`)
    .run(clave, origenTipo, origenId, revision, actor.id, actor.login, ahora);
  sqlite.prepare('UPDATE venta_web_productos SET pendiente_revision = 0, motivo = NULL, actualizado_en = ? WHERE clave = ?')
    .run(ahora, clave);
}

function autorizarGrupo(sqlite, actorEntrada, { selector: selectorEntrada, hash } = {}, ahora = new Date().toISOString()) {
  const actor = exigirActor(actorEntrada);
  if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw invalido('Falta la previsualización del grupo.');
  return sqlite.transaction(() => {
    const vista = previsualizarGrupo(sqlite, selectorEntrada, ahora);
    if (vista.hash !== hash) throw conflicto('MIEMBROS_CAMBIARON', 'El grupo cambió desde la previsualización.', { previsualizacion: vista });
    if (!vista.miembros.length) throw conflicto('GRUPO_SIN_MIEMBROS', 'El grupo no tiene productos que se puedan autorizar.');
    const json = selectorJson(vista.selector);
    const previo = sqlite.prepare('SELECT * FROM venta_web_grupos WHERE selector_json = ?').get(json);
    if (previo?.activo === 1) {
      throw conflicto('GRUPO_YA_ACTIVO', 'El grupo ya está autorizado: los productos nuevos se aprueban en «Nuevos por aprobar».');
    }
    let id;
    if (previo) {
      sqlite.prepare('UPDATE venta_web_grupos SET activo=1, version=version+1, actor_id=?, actor_login=?, fecha=? WHERE id=?')
        .run(actor.id, actor.login, ahora, previo.id);
      id = previo.id;
    } else {
      id = Number(sqlite.prepare(`INSERT INTO venta_web_grupos(tipo, departamento, categoria, selector_json, activo, version,
        actor_id, actor_login, fecha) VALUES (?, ?, ?, ?, 1, 1, ?, ?, ?)`).run(vista.selector.tipo, vista.selector.departamento,
        vista.selector.categoria, json, actor.id, actor.login, ahora).lastInsertRowid);
    }
    for (const m of vista.miembros) upsertAutorizacion(sqlite, actor, ahora, m.clave, 'grupo', id, m.revision);
    const grupo = sqlite.prepare('SELECT * FROM venta_web_grupos WHERE id = ?').get(id);
    bitacora(sqlite, crypto.randomUUID(), actor, ahora, { accion: 'autorizar_grupo', grupo_id: id,
      antes: previo ? { activo: previo.activo, version: previo.version } : null,
      despues: { selector: vista.selector, version: grupo.version, miembros: vista.miembros, bloqueados: vista.bloqueados } });
    return { grupo, miembros: vista.miembros, bloqueados: vista.bloqueados };
  }).immediate();
}

function revocarGrupo(sqlite, actorEntrada, { grupo_id, version_esperada } = {}, ahora = new Date().toISOString()) {
  const actor = exigirActor(actorEntrada);
  enteroPositivo(grupo_id, 'grupo_id');
  enteroPositivo(version_esperada, 'version_esperada');
  return sqlite.transaction(() => {
    const g = sqlite.prepare('SELECT * FROM venta_web_grupos WHERE id = ?').get(grupo_id);
    if (!g) throw new ErrorVentaWeb(404, 'GRUPO_NO_EXISTE', 'El grupo no existe.');
    if (g.activo !== 1 || g.version !== version_esperada) throw conflicto('VERSION_OBSOLETA', 'El grupo cambió; vuelve a cargar.');
    const miembros = sqlite.prepare(`SELECT clave FROM venta_web_autorizaciones WHERE origen_tipo='grupo' AND origen_id=? AND activa=1`)
      .all(grupo_id).map(r => r.clave);
    sqlite.prepare('UPDATE venta_web_grupos SET activo=0, version=version+1, actor_id=?, actor_login=?, fecha=? WHERE id=?')
      .run(actor.id, actor.login, ahora, grupo_id);
    sqlite.prepare(`UPDATE venta_web_autorizaciones SET activa=0, actor_id=?, actor_login=?, fecha=?
      WHERE origen_tipo='grupo' AND origen_id=? AND activa=1`).run(actor.id, actor.login, ahora, grupo_id);
    bitacora(sqlite, crypto.randomUUID(), actor, ahora, { accion: 'revocar_grupo', grupo_id,
      antes: { activo: 1, version: g.version, miembros }, despues: { activo: 0, version: g.version + 1 } });
    const otros = sqlite.prepare(`SELECT DISTINCT clave FROM venta_web_autorizaciones WHERE activa=1 AND clave IN
      (SELECT value FROM json_each(?))`).all(JSON.stringify(miembros)).map(r => r.clave);
    return { grupo: sqlite.prepare('SELECT * FROM venta_web_grupos WHERE id = ?').get(grupo_id), conservan_otro_origen: otros };
  }).immediate();
}

function productoVigente(sqlite, clave, revisionEsperada, ahora) {
  const p = productosPorClave(sqlite, ahora).get(clave);
  if (!p) throw new ErrorVentaWeb(404, 'PRODUCTO_NO_EXISTE', 'El producto no existe.');
  if (!p.autorizable) throw conflicto('IDENTIDAD_BLOQUEADA', 'La clave no identifica un solo artículo: corrígela en SICAR.');
  if (!p.autorizacion.identidad_observada) throw conflicto('IDENTIDAD_SIN_OBSERVAR', 'La clave cambió en SICAR; vuelve a cargar.');
  if (p.autorizacion.revision !== revisionEsperada) throw conflicto('REVISION_OBSOLETA', 'El producto cambió; vuelve a cargar.');
  return p;
}

function autorizarProducto(sqlite, actorEntrada, { clave: claveEntrada, revision_esperada, levantar_exclusion = false } = {},
  ahora = new Date().toISOString()) {
  const actor = exigirActor(actorEntrada);
  const clave = claveValida(claveEntrada);
  enteroPositivo(revision_esperada, 'revision_esperada');
  if (typeof levantar_exclusion !== 'boolean') throw invalido('levantar_exclusion debe ser verdadero o falso.');
  return sqlite.transaction(() => {
    const p = productoVigente(sqlite, clave, revision_esperada, ahora);
    const operacion = crypto.randomUUID();
    const exclusion = p.autorizacion.exclusion;
    if (exclusion && !levantar_exclusion) {
      throw conflicto('PRODUCTO_EXCLUIDO', 'El producto está excluido: confirma expresamente que se levanta la exclusión.');
    }
    if (exclusion) {
      sqlite.prepare('UPDATE venta_web_exclusiones SET activa=0, version=version+1, actor_id=?, actor_login=?, fecha=? WHERE clave=?')
        .run(actor.id, actor.login, ahora, clave);
      bitacora(sqlite, operacion, actor, ahora, { accion: 'levantar_exclusion', clave,
        antes: { activa: 1, motivo: exclusion.motivo, version: exclusion.version }, despues: { activa: 0, version: exclusion.version + 1 } });
    }
    upsertAutorizacion(sqlite, actor, ahora, clave, 'individual', 0, p.autorizacion.revision);
    bitacora(sqlite, operacion, actor, ahora, { accion: 'autorizar_producto', clave,
      antes: { efectiva: p.autorizacion.efectiva }, despues: { efectiva: true, revision: p.autorizacion.revision } });
    return productosPorClave(sqlite, ahora).get(clave);
  }).immediate();
}

function vetar(sqlite, actorEntrada, motivo, { clave: claveEntrada, revision_esperada } = {}, ahora = new Date().toISOString()) {
  const actor = exigirActor(actorEntrada);
  const clave = claveValida(claveEntrada);
  enteroPositivo(revision_esperada, 'revision_esperada');
  return sqlite.transaction(() => {
    const p = productoVigente(sqlite, clave, revision_esperada, ahora);
    const previa = sqlite.prepare('SELECT * FROM venta_web_exclusiones WHERE clave = ?').get(clave);
    if (previa?.activa === 1 && previa.motivo === motivo) throw conflicto('YA_APLICADO', 'El producto ya tiene ese veto.');
    sqlite.prepare(`INSERT INTO venta_web_exclusiones(clave, activa, motivo, version, actor_id, actor_login, fecha)
        VALUES (?, 1, ?, 1, ?, ?, ?)
      ON CONFLICT(clave) DO UPDATE SET activa=1, motivo=excluded.motivo, version=venta_web_exclusiones.version+1,
        actor_id=excluded.actor_id, actor_login=excluded.actor_login, fecha=excluded.fecha`).run(clave, motivo, actor.id, actor.login, ahora);
    if (motivo === 'revocacion') {
      sqlite.prepare(`UPDATE venta_web_autorizaciones SET activa=0, actor_id=?, actor_login=?, fecha=?
        WHERE clave=? AND origen_tipo='individual' AND activa=1`).run(actor.id, actor.login, ahora, clave);
    }
    bitacora(sqlite, crypto.randomUUID(), actor, ahora, { accion: motivo === 'revocacion' ? 'revocar_producto' : 'excluir_producto',
      clave, antes: { efectiva: p.autorizacion.efectiva, veto: previa?.activa === 1 ? previa.motivo : null },
      despues: { efectiva: false, veto: motivo }, motivo });
    return productosPorClave(sqlite, ahora).get(clave);
  }).immediate();
}
const excluirProducto = (sqlite, actor, datos, ahora) => vetar(sqlite, actor, 'exclusion', datos, ahora);
const revocarProducto = (sqlite, actor, datos, ahora) => vetar(sqlite, actor, 'revocacion', datos, ahora);

// Lote explícito y atómico: un solo producto inválido, excluido u obsoleto rechaza todo, sin éxito parcial.
function aprobarNuevos(sqlite, actorEntrada, { productos } = {}, ahora = new Date().toISOString()) {
  const actor = exigirActor(actorEntrada);
  if (!Array.isArray(productos) || productos.length < 1 || productos.length > LOTE_MAX) {
    throw invalido(`Selecciona de 1 a ${LOTE_MAX} productos.`);
  }
  const pedidos = productos.map(p => ({ clave: claveValida(p?.clave), revision: enteroPositivo(p?.revision_esperada, 'revision_esperada') }));
  if (new Set(pedidos.map(p => p.clave)).size !== pedidos.length) throw invalido('Hay productos repetidos en la selección.');
  return sqlite.transaction(() => {
    const catalogo = productosPorClave(sqlite, ahora);
    const rechazados = [];
    for (const { clave, revision } of pedidos) {
      const p = catalogo.get(clave);
      if (!p) rechazados.push({ clave, motivo: 'no_existe' });
      else if (p.autorizacion.exclusion) rechazados.push({ clave, motivo: 'excluido' });
      else if (!p.autorizacion.nuevo) rechazados.push({ clave, motivo: 'no_es_nuevo' });
      else if (p.autorizacion.revision !== revision) rechazados.push({ clave, motivo: 'revision_obsoleta' });
    }
    if (rechazados.length) throw conflicto('LOTE_RECHAZADO', 'Ningún producto se aprobó: revisa la selección.', { rechazados });
    const operacion = crypto.randomUUID();
    for (const { clave, revision } of pedidos) {
      const p = catalogo.get(clave);
      // Si el producto cae en un grupo activo, entra a la foto de ese grupo: revocar el grupo también lo quita.
      const grupo = p.autorizacion.grupos_coincidentes[0];
      upsertAutorizacion(sqlite, actor, ahora, clave, grupo ? 'grupo' : 'individual', grupo || 0, revision);
      bitacora(sqlite, operacion, actor, ahora, { accion: 'aprobar_nuevo', clave, grupo_id: grupo || null,
        antes: { efectiva: false }, despues: { efectiva: true, revision } });
    }
    return { aprobados: pedidos.length, operacion_id: operacion };
  }).immediate();
}

module.exports = { previsualizarGrupo, autorizarGrupo, revocarGrupo, autorizarProducto, excluirProducto, revocarProducto,
  aprobarNuevos, normalizarSelector, ErrorVentaWeb, LOTE_MAX };
