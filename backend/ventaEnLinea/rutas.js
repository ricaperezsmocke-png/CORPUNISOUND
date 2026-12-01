const { consultarCatalogo, arbolGrupos } = require('./catalogo');
const az = require('./autorizaciones');
const { guardarPrecio } = require('./precios');
const { exigirAutorizador, estadoAutorizador, PERMISOS_VENTA_WEB: P } = require('./seguridad');
const cap = require('./capturistas');
const pagina = require('./pagina/consulta');
const { clienteDesdeEntorno } = require('./prestashop/cliente');

// Rutas de venta en línea (Entrega 1, Tareas 8 y 9). Todo exige sesión y ver_venta_en_linea; el precio, además,
// capturar_precio_web Y ser Victor o una cuenta que él apuntó; autorizar, además, autorizar_venta_en_linea Y ser la cuenta
// de Victor (guard de identidad).
// CEDIS es fijo: sucursal_id/caja_id que agrega apiFetch se ignoran. El actor sale siempre de la cuenta viva.
const HISTORIAL_MAX = 100;

function registrarRutasVentaEnLinea(app, { sqlite, DB, requiereLogin, requierePermiso, resolverPermisos, mantenimiento,
  ahora = () => new Date(), conexionPagina = () => (clienteDesdeEntorno() ? 'ok' : 'sin_llave') }) {
  const permisos = req => resolverPermisos(req.usuarioToken.rol_id) || [];
  const con = (...claves) => [requiereLogin, ...claves.map(c => requierePermiso(c, resolverPermisos))];

  const ejecutar = fn => (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      if (req.method !== 'GET' && mantenimiento.estaActivo()) {
        return res.status(503).json({ codigo: 'MANTENIMIENTO', error: 'El sistema está en mantenimiento. Intenta en un momento.' });
      }
      return res.json(fn(req));
    } catch (e) {
      if (!e.status) {
        console.error('[venta-en-linea]', e.message);
        return res.status(503).json({ codigo: 'NO_DISPONIBLE', error: 'No se pudo completar la operación de venta en línea.' });
      }
      return res.status(e.status).json(respuestaDeError(e));
    }
  };
  const cuerpo = req => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) throw new az.ErrorVentaWeb(400, 'ENTRADA_INVALIDA', 'Falta el cuerpo.');
    return req.body;
  };
  // Guard de identidad para todo lo que autoriza: 503 si la cuenta no está disponible, 403 si es otra persona.
  const victor = req => {
    const r = exigirAutorizador(sqlite, DB(), req.usuarioToken);
    if (!r.ok) throw new az.ErrorVentaWeb(r.status, r.codigo, r.error, r.motivo ? { motivo: r.motivo } : {});
    return r.actor;
  };
  const capacidades = req => {
    const lista = permisos(req);
    const autorizador = estadoAutorizador(sqlite, DB());
    const esVictor = autorizador.disponible && autorizador.cuenta.id === Number(req.usuarioToken.id);
    return {
      puede_capturar_precio: lista.includes(P.precio) && !!cap.capturistaDePrecio(sqlite, DB(), req.usuarioToken),
      puede_autorizar: lista.includes(P.autorizar) && esVictor,
      autorizacion_disponible: autorizador.disponible,
      motivo_autorizacion: autorizador.disponible ? null : autorizador.motivo,
    };
  };
  const filtros = q => ({ q: q.q, departamento: q.departamento, categoria: q.categoria, estado: q.estado, pagina: q.pagina, tamano: q.tamano });

  app.get('/api/venta-en-linea/catalogo', ...con(P.ver), ejecutar(req => ({
    ...consultarCatalogo(sqlite, filtros(req.query), ahora()), capacidades: capacidades(req) })));
  app.get('/api/venta-en-linea/grupos', ...con(P.ver), ejecutar(() => ({
    arbol: arbolGrupos(sqlite, ahora()),
    grupos: sqlite.prepare('SELECT id, tipo, departamento, categoria, activo, version, actor_login, fecha FROM venta_web_grupos ORDER BY id').all(),
  })));
  app.get('/api/venta-en-linea/nuevos', ...con(P.ver), ejecutar(req => ({
    ...consultarCatalogo(sqlite, { ...filtros(req.query), estado: 'nuevo_por_aprobar' }, ahora()), capacidades: capacidades(req) })));
  app.get('/api/venta-en-linea/historial', ...con(P.ver), ejecutar(req => consultarHistorial(sqlite, req.query)));

  app.post('/api/venta-en-linea/grupos/previsualizar', ...con(P.ver, P.autorizar), ejecutar(req => {
    victor(req);
    return az.previsualizarGrupo(sqlite, cuerpo(req).selector, ahora().toISOString());
  }));
  app.post('/api/venta-en-linea/grupos/autorizar', ...con(P.ver, P.autorizar), ejecutar(req =>
    az.autorizarGrupo(sqlite, victor(req), { selector: cuerpo(req).selector, hash: req.body.hash }, ahora().toISOString())));
  app.post('/api/venta-en-linea/grupos/:id/revocar', ...con(P.ver, P.autorizar), ejecutar(req => {
    const actor = victor(req);
    const id = /^[1-9]\d*$/.test(req.params.id) ? Number(req.params.id) : NaN;
    return az.revocarGrupo(sqlite, actor, { grupo_id: id, version_esperada: cuerpo(req).version_esperada }, ahora().toISOString());
  }));
  app.post('/api/venta-en-linea/productos/autorizar', ...con(P.ver, P.autorizar), ejecutar(req => {
    const actor = victor(req);
    const b = cuerpo(req);
    return az.autorizarProducto(sqlite, actor, { clave: b.clave, revision_esperada: b.revision_esperada,
      levantar_exclusion: b.levantar_exclusion ?? false }, ahora().toISOString());
  }));
  for (const [ruta, comando] of [['revocar', az.revocarProducto], ['excluir', az.excluirProducto]]) {
    app.post(`/api/venta-en-linea/productos/${ruta}`, ...con(P.ver, P.autorizar), ejecutar(req => {
      const actor = victor(req);
      const b = cuerpo(req);
      return comando(sqlite, actor, { clave: b.clave, revision_esperada: b.revision_esperada }, ahora().toISOString());
    }));
  }
  app.post('/api/venta-en-linea/nuevos/aprobar', ...con(P.ver, P.autorizar), ejecutar(req =>
    az.aprobarNuevos(sqlite, victor(req), { productos: cuerpo(req).productos }, ahora().toISOString())));

  // Precio: permiso Y estar en la lista de Victor (o ser él). Si la cuenta de Victor no está disponible, la lista sigue valiendo.
  app.put('/api/venta-en-linea/precio', ...con(P.ver, P.precio), ejecutar(req => {
    const actor = cap.capturistaDePrecio(sqlite, DB(), req.usuarioToken);
    if (!actor) throw new az.ErrorVentaWeb(403, 'SOLO_CAPTURISTAS_PRECIO', 'Solo Victor y las cuentas que él apuntó capturan precio web.');
    const b = cuerpo(req);
    return guardarPrecio(sqlite, actor,
      { clave: b.clave, precio_centavos: b.precio_centavos, version_esperada: b.version_esperada }, ahora().toISOString());
  }));

  // La página (Entrega 2): estado de lo dado de alta, avisos y bitácora de escrituras. Nunca llama a PrestaShop aquí.
  app.get('/api/venta-en-linea/pagina', ...con(P.ver), ejecutar(() => pagina.consultarPagina(sqlite, ahora(), conexionPagina())));
  app.get('/api/venta-en-linea/pagina/avisos', ...con(P.ver), ejecutar(() => pagina.consultarAvisos(sqlite)));
  app.get('/api/venta-en-linea/pagina/escrituras', ...con(P.ver), ejecutar(req => pagina.consultarEscrituras(sqlite, req.query.clave)));
  // Ids de PrestaShop (grupo de impuestos, sección raíz, idioma): solo la cuenta de Victor.
  app.put('/api/venta-en-linea/pagina/ajustes', ...con(P.ver, P.autorizar), ejecutar(req =>
    pagina.guardarAjustes(sqlite, victor(req), cuerpo(req), ahora())));

  // Lista de quién captura precio: solo la cuenta de Victor la ve y la cambia.
  app.get('/api/venta-en-linea/capturistas', ...con(P.ver, P.autorizar), ejecutar(req => {
    victor(req);
    return { ...cap.leerCapturistas(sqlite, DB()), disponibles: cap.cuentasParaApuntar(sqlite, DB()) };
  }));
  for (const [ruta, comando] of [['agregar', cap.agregarCapturista], ['quitar', cap.quitarCapturista]]) {
    app.post(`/api/venta-en-linea/capturistas/${ruta}`, ...con(P.ver, P.autorizar), ejecutar(req => {
      const actor = victor(req);
      const b = cuerpo(req);
      return comando(sqlite, DB(), actor, { usuario_id: b.usuario_id, version_esperada: b.version_esperada }, ahora().toISOString());
    }));
  }
}

// Solo campos de una lista permitida. Sentry pega a los errores propiedades enumerables con variables locales
// (token de sesión, cuerpo, permisos): copiar el error completo las mandaba al navegador (encontrado en la prueba real).
const CAMPOS_DE_ERROR = Object.freeze(['previsualizacion', 'rechazados', 'version_actual', 'motivo']);
function respuestaDeError(e) {
  const salida = { codigo: e.codigo, error: e.message };
  for (const campo of CAMPOS_DE_ERROR) if (Object.hasOwn(e, campo)) salida[campo] = e[campo];
  return salida;
}

// Historial descendente con cursor por id. Nunca devuelve credenciales: la bitácora no las guarda.
function consultarHistorial(sqlite, q = {}) {
  const invalido = m => new az.ErrorVentaWeb(400, 'FILTRO_INVALIDO', m);
  const entero = (v, nombre) => {
    if (v === undefined || v === '') return null;
    if (typeof v !== 'string' || !/^[1-9]\d*$/.test(v) || !Number.isSafeInteger(Number(v))) throw invalido(`El filtro ${nombre} no es válido.`);
    return Number(v);
  };
  if (q.clave !== undefined && (typeof q.clave !== 'string' || q.clave.length > 200)) throw invalido('La clave no es válida.');
  const grupo = entero(q.grupo_id, 'grupo_id'), cursor = entero(q.cursor, 'cursor');
  const limite = entero(q.limite, 'limite') ?? 50;
  if (limite > HISTORIAL_MAX) throw invalido(`El historial se pide de máximo ${HISTORIAL_MAX} en ${HISTORIAL_MAX}.`);
  const filas = sqlite.prepare(`SELECT id, operacion_id, accion, clave, grupo_id, actor_login, actor_nombre, fecha, antes_json, despues_json, motivo
    FROM venta_web_bitacora WHERE (@clave IS NULL OR clave = @clave) AND (@grupo IS NULL OR grupo_id = @grupo)
      AND (@cursor IS NULL OR id < @cursor) ORDER BY id DESC LIMIT @limite`)
    .all({ clave: q.clave ? q.clave.normalize('NFC').trim() : null, grupo, cursor, limite });
  return { filas: filas.map(f => ({ ...f, antes: f.antes_json && JSON.parse(f.antes_json), despues: f.despues_json && JSON.parse(f.despues_json),
    antes_json: undefined, despues_json: undefined })), siguiente_cursor: filas.length === limite ? filas[filas.length - 1].id : null };
}

module.exports = { registrarRutasVentaEnLinea, consultarHistorial, respuestaDeError };
