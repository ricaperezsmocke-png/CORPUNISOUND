const Database = require('better-sqlite3');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { empaquetar, desempaquetar } = require('./respaldoCifrado');
const { TABLAS_INVENTARIO } = require('./sicarInventarioRepositorio');
const { TABLAS_COSTOS_VENTAS } = require('./sicarVentasCostos');

// Orden de dependencias: permite validar también las claves foráneas en preparación.
const TABLAS_76 = Object.freeze(['sicar_esquema', 'sicar_tiendas', 'sicar_llaves', 'sicar_clientes',
  'sicar_vinculos', 'sicar_decisiones', 'sicar_ventas', 'sicar_detalles', 'sicar_envios', 'sicar_intentos',
  'sicar_estados', 'sicar_estados_historial', 'sicar_internas', 'sicar_internas_historial', 'sicar_articulos',
  'sicar_proveedores', 'sicar_existencias', 'sicar_cortes', 'sicar_cortes_pagos', 'sicar_cortes_cobros',
  'sicar_cajeros', 'sicar_cajeros_historial', 'sicar_ventas_mostrador', 'sicar_detalles_mostrador',
  'sicar_traspasos', 'sicar_traspasos_detalle', 'sicar_sucursales_mapa', 'sicar_sucursales_mapa_historial',
  'facturas_por_llegar', 'facturas_por_llegar_historial',
  'sicar_compras', 'sicar_compras_detalle', 'sicar_compras_omitidas', 'facturas_compras',
  'compras_cerradas', 'seguimiento_config', 'seguimiento_config_historial', 'seguimiento_tiendas',
  'seguimiento_foto', 'seguimiento_foto_problemas', 'seguimiento_pendientes', 'seguimiento_resultado',
  'seguimiento_avisos', 'seguimiento_avisos_historial',
  'resurtido_config', 'resurtido_config_historial', 'resurtido_existencia_diaria',
  'resurtido_minmax', 'resurtido_ajustes', 'resurtido_ajustes_historial',
  'resurtido_pedidos', 'resurtido_pedido_renglones', 'resurtido_pedido_historial', 'resurtido_empaques',
  'resurtido_empaques_historial', 'resurtido_avisos', 'resurtido_reservas', 'resurtido_avisos_historial',
  // Catálogo de venta en línea (Entrega 1, 2026-11-29): autorizaciones, precios web y su bitácora.
  'venta_web_esquema', 'venta_web_config', 'venta_web_productos', 'venta_web_fuentes', 'venta_web_grupos',
  'venta_web_autorizaciones', 'venta_web_exclusiones', 'venta_web_precios', 'venta_web_bitacora',
  // La página (Entrega 2, 2026-12-01): secciones y productos que CORPUNISOUND creó, bitácora de escrituras y avisos.
  'venta_web_ps_categorias', 'venta_web_ps_productos', 'venta_web_ps_escrituras', 'venta_web_ps_avisos',
  // Inventario a costo del Tablero del Negocio (plan 2026-12-04): costos, confirmaciones, versiones, fotos y cierres.
  ...TABLAS_INVENTARIO]);
// Conserva intacta la generación de inventario; los congelados no dependen de detalles ni del costo actual.
const TABLAS = Object.freeze([...TABLAS_76, ...TABLAS_COSTOS_VENTAS]);
// Bandeja de clientes (spec 2026-10-18 §4.7): sus tablas viajan en la misma copia y se restauran en la misma transacción
// que los datos del negocio, porque sus cliente_id apuntan a clientes del JSON. Solo si la base ya las tiene.
const TABLAS_LEADS = Object.freeze(['centro_leads_schema_version', 'lead_fuentes', 'lead_contenidos', 'lead_eventos_externos',
  'lead_identidades_externas', 'lead_conversaciones', 'leads', 'lead_interacciones', 'lead_atribuciones', 'lead_asignaciones',
  'lead_historial', 'lead_posibles_duplicados', 'lead_fusiones', 'lead_seguimientos', 'lead_zonas', 'lead_reglas_zona',
  'lead_reglas_asignacion', 'lead_sla_configuracion', 'lead_relaciones_cotizaciones', 'lead_relaciones_ventas',
  'lead_enlaces_rastreados']);
const TODAS = Object.freeze([...TABLAS, ...TABLAS_LEADS]);
// Cada forma de copia que ya existe en Drive se queda escrita tal cual; las nuevas van al final. Una copia vieja deja
// vacías las tablas que todavía no existían cuando se tomó (por ejemplo, los proveedores del Radar y las existencias, 2026-10-23, y los cortes de caja).
const TABLAS_15 = Object.freeze(TABLAS.slice(0, 15));
const TABLAS_16 = Object.freeze(TABLAS.slice(0, 16));
const TABLAS_17 = Object.freeze(TABLAS.slice(0, 17));
// Generación de los cortes de caja (2026-10-23), antes de los nombres del personal SICAR.
const TABLAS_20 = Object.freeze(TABLAS.slice(0, 20));
// Generación de los nombres del personal (2026-10-24), antes de las ventas de mostrador.
const TABLAS_22 = Object.freeze(TABLAS.slice(0, 22));
// Generación de las ventas de mostrador (2026-10-24), antes de traspasos, mapa de sucursales y facturas por llegar.
const TABLAS_24 = Object.freeze(TABLAS.slice(0, 24));
const TABLAS_30 = Object.freeze(TABLAS.slice(0, 30));
// Generación de compras, anterior a las uniones factura-compra (con y sin bandeja).
const TABLAS_33 = Object.freeze(TABLAS.slice(0, 33));
// Generación de las uniones factura-compra (2026-11-04), anterior a las compras cerradas con motivo.
const TABLAS_34 = Object.freeze(TABLAS.slice(0, 34));
// Generación de compras cerradas, anterior al seguimiento por factura.
const TABLAS_35 = Object.freeze(TABLAS.slice(0, 35));
// Generación de seguimiento por factura, anterior a resurtido (con y sin bandeja).
const TABLAS_44 = Object.freeze(TABLAS.slice(0, 44));
// Generación de mínimos y máximos (2026-11-18), anterior a pedidos, empaques y avisos (con y sin bandeja).
const TABLAS_50 = Object.freeze(TABLAS.slice(0, 50));
// Generación de resurtido completo (2026-11-19), anterior al catálogo de venta en línea (con y sin bandeja).
const TABLAS_58 = Object.freeze(TABLAS.slice(0, 58));
// Generación del catálogo de venta en línea E1 (2026-12-01, en producción), anterior a la página (con y sin bandeja).
const TABLAS_67 = Object.freeze(TABLAS.slice(0, 67));
// Generación de la página E2 (2026-12-04, en producción), anterior al inventario a costo (con y sin bandeja).
const TABLAS_71 = Object.freeze(TABLAS.slice(0, 71));
const GENERACIONES = Object.freeze([Object.freeze(TABLAS.slice(0, 10)), Object.freeze(TABLAS.slice(0, 12)),
  Object.freeze(TABLAS.slice(0, 14)), TABLAS_15,
  Object.freeze([...TABLAS_15, ...TABLAS_LEADS]), TABLAS_16, Object.freeze([...TABLAS_16, ...TABLAS_LEADS]),
  TABLAS_17, Object.freeze([...TABLAS_17, ...TABLAS_LEADS]), TABLAS_20, Object.freeze([...TABLAS_20, ...TABLAS_LEADS]),
  TABLAS_22, Object.freeze([...TABLAS_22, ...TABLAS_LEADS]), TABLAS_24, Object.freeze([...TABLAS_24, ...TABLAS_LEADS]),
  TABLAS_30, Object.freeze([...TABLAS_30, ...TABLAS_LEADS]),
  TABLAS_33, Object.freeze([...TABLAS_33, ...TABLAS_LEADS]),
  TABLAS_34, Object.freeze([...TABLAS_34, ...TABLAS_LEADS]),
  TABLAS_35, Object.freeze([...TABLAS_35, ...TABLAS_LEADS]),
  TABLAS_44, Object.freeze([...TABLAS_44, ...TABLAS_LEADS]),
  TABLAS_50, Object.freeze([...TABLAS_50, ...TABLAS_LEADS]),
  TABLAS_58, Object.freeze([...TABLAS_58, ...TABLAS_LEADS]),
  TABLAS_67, Object.freeze([...TABLAS_67, ...TABLAS_LEADS]),
  TABLAS_71, Object.freeze([...TABLAS_71, ...TABLAS_LEADS]),
  TABLAS_76, Object.freeze([...TABLAS_76, ...TABLAS_LEADS]), TABLAS, TODAS]);
const CON_BANDEJA = new Set(GENERACIONES.filter(tablas => tablas.includes(TABLAS_LEADS[0])));
const MAX_TROZO = 2 * 1024 * 1024;
// Margen para cabecera, gzip y cifrado, incluso con datos que no comprimen.
const MAX_FILAS_BYTES = MAX_TROZO - 65536;
const MAX_TROZOS = 4096;
const PREFIJO = 'preparacion_';
const contextos = new WeakMap();
const preparando = new WeakSet();
const fotografiando = new WeakSet();
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function configurarContexto(repo, contexto) { contextos.set(repo, contexto); }

const existe = (sqlite, tabla) => !!sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(tabla);
const conLeads = sqlite => TABLAS_LEADS.every(tabla => existe(sqlite, tabla));
const versionLeads = sqlite => sqlite.prepare('SELECT version FROM centro_leads_schema_version WHERE id = 1').get()?.version ?? null;

// Una decisión de venta en línea (aun revocada) o la cuenta autorizadora vinculada obliga a respaldar las nueve tablas.
// La versión, el marcador, el diagnóstico de activación y el índice de productos/fuentes no conceden nada: no cuentan.
const DECISIONES_WEB = Object.freeze(['venta_web_grupos', 'venta_web_autorizaciones', 'venta_web_exclusiones',
  'venta_web_precios', 'venta_web_bitacora']);
function hayDatosVentaWeb(sqlite) {
  const hay = tabla => !!sqlite.prepare(`SELECT 1 FROM ${tabla} LIMIT 1`).get();
  return DECISIONES_WEB.some(hay) || hayDatosPagina(sqlite)
    || !!sqlite.prepare("SELECT 1 FROM venta_web_config WHERE clave = 'cuenta_autorizadora' LIMIT 1").get();
}
// La página (E2): cualquier fila de sus tablas o un ajuste suyo obliga a la generación completa.
const CONFIG_PAGINA = Object.freeze(['pausa', 'ps_activo', 'horario_cedis', 'estados_que_liberan', 'ps_id_lang',
  'ps_id_tax_rules_group', 'ps_id_categoria_raiz']);
function hayDatosPagina(sqlite) {
  const hay = tabla => !!sqlite.prepare(`SELECT 1 FROM ${tabla} LIMIT 1`).get();
  return TABLAS.slice(67, 71).some(hay) || !!sqlite.prepare(`SELECT 1 FROM venta_web_config WHERE clave IN
    (${CONFIG_PAGINA.map(() => '?').join(',')}) LIMIT 1`).get(...CONFIG_PAGINA);
}
const traeVentaWeb = manifiesto => Object.hasOwn(manifiesto?.conteos || {}, 'venta_web_config');

// SICAR, venta en línea o conversaciones: cualquiera hace que la copia relacional entre al respaldo.
function tieneDatosSicar(repo) {
  const sqlite = repo.conexionParaRespaldo();
  const hay = tabla => !!sqlite.prepare(`SELECT 1 FROM ${tabla} LIMIT 1`).get();
  return TABLAS_58.slice(1).some(hay) || hayDatosVentaWeb(sqlite) || TABLAS_INVENTARIO.some(hay) || TABLAS_COSTOS_VENTAS.some(hay)
    || (conLeads(sqlite) && TABLAS_LEADS.slice(1).some(hay));
}

/**
 * Restauración que no trae conversaciones (copia vieja o parcial): los mensajes se conservan, pero una liga a un
 * cliente que ya no existe o que se hizo después de la foto ya no es confiable (el JSON vuelve a repartir esos ids).
 * Esas identidades pasan a Por identificar y sus expedientes se sueltan. Misma regla que los vínculos SICAR.
 */
function desligarLeadsParciales(sqlite, clientes, fechaFoto) {
  if (!conLeads(sqlite)) return;
  const ids = new Set((clientes || []).map(c => Number(c.id)));
  const foto = Date.parse(fechaFoto);
  const posterior = valor => !Number.isFinite(foto) || !Number.isFinite(Date.parse(valor)) || Date.parse(valor) > foto;
  const soltarIdentidad = sqlite.prepare('UPDATE lead_identidades_externas SET cliente_id = NULL WHERE id = ?');
  const identidades = sqlite.prepare('SELECT id, cliente_id, creada_en, actualizada_en FROM lead_identidades_externas WHERE cliente_id IS NOT NULL');
  for (const i of identidades.all()) {
    if (!ids.has(Number(i.cliente_id)) || posterior(i.creada_en) || posterior(i.actualizada_en)) soltarIdentidad.run(i.id);
  }
  const soltarExpediente = sqlite.prepare('UPDATE leads SET cliente_id = NULL WHERE id = ?');
  for (const l of sqlite.prepare('SELECT id, cliente_id, creado_en FROM leads WHERE cliente_id IS NOT NULL').all()) {
    if (!ids.has(Number(l.cliente_id)) || posterior(l.creado_en)) soltarExpediente.run(l.id);
  }
}

function columnas(sqlite, tabla) {
  return sqlite.prepare(`PRAGMA table_info(${tabla})`).all().map(c => c.name);
}

function tamano(ruta) {
  try { return fs.statSync(ruta).size; }
  catch (e) { if (e.code === 'ENOENT') return 0; throw e; }
}

function comprobarDisco(sqlite, adicional = 0) {
  if (sqlite.memory) throw new Error('El respaldo SICAR requiere SQLite persistente para una lectura independiente.');
  const espacio = fs.statfsSync(sqlite.name);
  const usados = tamano(sqlite.name) + tamano(`${sqlite.name}-wal`);
  if (espacio.bavail * espacio.bsize - adicional < 250 * 1024 * 1024 || usados + adicional > 750 * 1024 * 1024) {
    throw new Error('No hay reserva de espacio en disco suficiente para el respaldo o la restauración SICAR.');
  }
}

function validarManifiesto(m) {
  if (!m || m.estado !== 'completo' || m.version_esquema !== 2 || m.version !== 1) {
    throw new Error('El respaldo SICAR está incompleto o tiene una versión de esquema incompatible.');
  }
  if (typeof m.snapshot_id !== 'string' || !/^[a-f0-9-]{36}$/.test(m.snapshot_id)
    || !Array.isArray(m.trozos) || m.trozos.length > MAX_TROZOS || !m.conteos
    || typeof m.conteos !== 'object' || Array.isArray(m.conteos)) throw new Error('El manifiesto SICAR es inválido.');
  const tablas = GENERACIONES.find(tablas => Object.keys(m.conteos).length === tablas.length
    && Object.keys(m.conteos).every(t => tablas.includes(t)));
  if (!tablas) {
    throw new Error('El manifiesto SICAR es inválido.');
  }
  const conBandeja = CON_BANDEJA.has(tablas);
  if (conBandeja !== (m.version_leads !== undefined) || (conBandeja && !Number.isSafeInteger(m.version_leads))) {
    throw new Error('El manifiesto SICAR es inválido.');
  }
  const conteos = Object.fromEntries(TODAS.map(t => [t, 0]));
  let anterior = -1;
  const ids = new Set();
  for (const [i, c] of m.trozos.entries()) {
    const orden = tablas.indexOf(c.tabla);
    if (orden < 0 || orden < anterior || c.orden !== i || !Number.isSafeInteger(c.filas) || c.filas <= 0
      || !Number.isSafeInteger(c.bytes) || c.bytes <= 0 || c.bytes > MAX_TROZO
      || !Number.isSafeInteger(c.bytes_json) || c.bytes_json <= 0 || c.bytes_json > MAX_TROZO
      || typeof c.drive_file_id !== 'string' || !c.drive_file_id || ids.has(c.drive_file_id)
      || typeof c.hash !== 'string' || !/^[a-f0-9]{64}$/.test(c.hash)) throw new Error('Un trozo SICAR es inválido o está fuera de orden.');
    anterior = orden;
    ids.add(c.drive_file_id);
    conteos[c.tabla] += c.filas;
  }
  for (const tabla of tablas) {
    if (!Number.isSafeInteger(m.conteos[tabla]) || m.conteos[tabla] < 0 || m.conteos[tabla] !== conteos[tabla]) {
      throw new Error(`El respaldo SICAR está incompleto: conteo de ${tabla}.`);
    }
  }
  if (m.conteos.sicar_esquema !== 2) throw new Error('El historial de esquema SICAR está incompleto.');
}

async function leerTrozo(drive, contexto, m, c) {
  const bytes = await drive.descargarArchivoDeDriveLimitado(contexto.DB, c.drive_file_id, c.bytes);
  if (bytes.length !== c.bytes || hash(bytes) !== c.hash) throw new Error('El hash o tamaño del trozo SICAR no coincide.');
  // El hash autentica exactamente los bytes que generamos con tamaño JSON acotado.
  const datos = desempaquetar(bytes, contexto.llave);
  if (Buffer.byteLength(JSON.stringify(datos)) !== c.bytes_json || datos.snapshot_id !== m.snapshot_id
    || datos.tabla !== c.tabla || datos.orden !== c.orden || !Array.isArray(datos.filas) || datos.filas.length !== c.filas) {
    throw new Error('El contenido del trozo SICAR no coincide con el manifiesto.');
  }
  return datos.filas;
}

async function verificarSnapshotSicar(repo, drive, manifiesto) {
  validarManifiesto(manifiesto);
  const contexto = contextos.get(repo);
  if (!contexto?.llave) throw new Error('Falta configurar la llave del respaldo SICAR.');
  for (const c of manifiesto.trozos) await leerTrozo(drive, contexto, manifiesto, c);
}

async function crearSnapshotSicar(repo, drive, contexto) {
  configurarContexto(repo, contexto);
  const sqlite = repo.conexionParaRespaldo();
  if (fotografiando.has(sqlite)) throw new Error('Ya hay un respaldo SICAR en curso.');
  comprobarDisco(sqlite);
  if (sqlite.pragma('journal_mode', { simple: true }) !== 'wal') {
    throw new Error('La lectura consistente SICAR requiere el modo WAL verificado.');
  }
  fotografiando.add(sqlite);
  let lector, vigilancia, fallo, terminado = false;
  const m = { version: 1, version_esquema: 2, snapshot_id: crypto.randomUUID(),
    estado: 'completo', generado_en: new Date().toISOString(), conteos: {}, trozos: [] };
  let tablasFoto = TABLAS;
  const inicio = Date.now(), walInicial = tamano(`${sqlite.name}-wal`);
  let rechazar;
  const vencimiento = new Promise((_, reject) => { rechazar = reject; });
  const comprobar = () => {
    if (fallo) throw fallo;
    if (Date.now() - inicio >= 60000 || tamano(`${sqlite.name}-wal`) - walInicial > 32 * 1024 * 1024) {
      throw new Error('El snapshot SICAR superó el límite de 60 segundos o 32 MiB de WAL.');
    }
  };
  const esperar = promesa => Promise.race([promesa, vencimiento]);
  const cerrar = () => { if (lector?.open) { lector.exec('ROLLBACK'); lector.close(); } };
  try {
    lector = new Database(sqlite.name, { readonly: true, fileMustExist: true });
    lector.pragma('cache_size = -8192');
    lector.exec('BEGIN');
    // Fija la foto antes del primer await, incluso si Drive tarda en obtener la carpeta.
    if (lector.prepare('SELECT max(version) v FROM sicar_esquema').get().v !== 2) throw new Error('Versión SICAR incompatible.');
    // Sin compras, alertas ni uniones, la generación de 30 tablas representa los mismos datos.
    // Si aparecen, las compras y sus uniones viajan juntas en la generación de 34 tablas; con compras cerradas, en la de 35.
    const hay = tabla => !!lector.prepare(`SELECT 1 FROM ${tabla} LIMIT 1`).get();
    const hayCerradas = hay('compras_cerradas');
    const hayCompras = hayCerradas || TABLAS.slice(30, 34).some(hay);
    const haySeguimiento = TABLAS.slice(35, 44).some(hay);
    const hayResurtido = TABLAS_58.slice(44).some(hay);
    // Con costos de ventas viaja la generación completa; con inventario, la de 76; con datos de la página, la de 71; con decisiones del
    // catálogo (E1), la de 67; sin ellas, la de 58 tablas sigue igual que antes.
    const base = TABLAS_COSTOS_VENTAS.some(hay) ? TABLAS : TABLAS_INVENTARIO.some(hay) ? TABLAS_76 : hayDatosPagina(lector) ? TABLAS_71
      : hayDatosVentaWeb(lector) ? TABLAS_67 : hayResurtido ? TABLAS_58 : haySeguimiento ? TABLAS_44
      : hayCerradas ? TABLAS_35 : hayCompras ? TABLAS_34 : TABLAS_30;
    tablasFoto = base;
    if (conLeads(lector)) {
      tablasFoto = [...base, ...TABLAS_LEADS];
      m.version_leads = versionLeads(lector);
    }
    vigilancia = setInterval(() => {
      try { comprobar(); } catch (e) { fallo = e; cerrar(); rechazar(e); }
    }, 100);
    const carpetaId = await esperar(drive.asegurarCarpetaRespaldos(contexto.DB));
    async function subir(tabla, filas) {
      comprobar();
      if (m.trozos.length >= MAX_TROZOS) throw new Error('El manifiesto SICAR excede el límite de trozos.');
      const datos = { snapshot_id: m.snapshot_id, tabla, orden: m.trozos.length, filas };
      const bytes_json = Buffer.byteLength(JSON.stringify(datos));
      const bytes = empaquetar(datos, contexto.llave);
      if (bytes.length > MAX_TROZO || bytes_json > MAX_TROZO) throw new Error('El trozo SICAR excede el límite de memoria.');
      const subida = drive.subirArchivoADrive(contexto.DB, { nombre: `sicar-${m.snapshot_id}-${datos.orden}.respaldo`,
        mimeType: 'application/octet-stream', contenidoBuffer: bytes, carpetaId }).then(async archivo => {
        if (!archivo?.id) throw new Error('Drive no confirmó el trozo SICAR.');
        contexto.registrarArchivo?.(archivo.id);
        if (terminado) {
          try { await drive.eliminarArchivoDeDrive(contexto.DB, archivo.id); } catch { /* El índice permite reintentar. */ }
        }
        return archivo;
      });
      const archivo = await esperar(subida);
      const c = { tabla, orden: datos.orden, filas: filas.length, bytes: bytes.length, bytes_json,
        hash: hash(bytes), drive_file_id: archivo.id };
      m.trozos.push(c);
      await esperar(leerTrozo(drive, contexto, m, c));
    }
    for (const tabla of tablasFoto) {
      comprobar();
      m.conteos[tabla] = lector.prepare(`SELECT count(*) n FROM ${tabla}`).get().n;
      const campos = columnas(lector, tabla);
      const json = `json_object(${campos.map(c => `'${c}', "${c}"`).join(',')})`;
      const longitud = lector.prepare(`SELECT rowid id, length(CAST(${json} AS BLOB)) n FROM ${tabla} WHERE rowid > ? ORDER BY rowid LIMIT 1`);
      const fila = lector.prepare(`SELECT ${json} dato FROM ${tabla} WHERE rowid = ?`);
      let cursor = -1, filas = [], peso = 0;
      while (true) {
        comprobar();
        const siguiente = longitud.get(cursor);
        if (!siguiente) break;
        if (siguiente.n > MAX_FILAS_BYTES) throw new Error('Una fila SICAR excede el tamaño permitido por trozo.');
        if (peso + siguiente.n + 1 > MAX_FILAS_BYTES) { await subir(tabla, filas); filas = []; peso = 0; }
        filas.push(JSON.parse(fila.get(siguiente.id).dato));
        peso += siguiente.n + 1;
        cursor = siguiente.id;
      }
      if (filas.length) await subir(tabla, filas);
    }
    comprobar();
    validarManifiesto(m);
    m.verificado_en = new Date().toISOString();
    return m;
  } catch (e) {
    cerrar();
    // Limpieza sin esperar: un Drive colgado no puede detener el respaldo del negocio.
    // Los ids quedan en copia.sicar_archivos y la retención los vuelve a intentar.
    for (const c of m.trozos) {
      Promise.resolve().then(() => drive.eliminarArchivoDeDrive(contexto.DB, c.drive_file_id)).catch(() => {});
    }
    throw e;
  } finally {
    terminado = true;
    clearInterval(vigilancia);
    cerrar();
    fotografiando.delete(sqlite);
  }
}

function limpiarPreparacion(sqlite) {
  sqlite.transaction(() => {
    for (const tabla of [...TABLAS].reverse()) sqlite.exec(`DROP TABLE IF EXISTS ${PREFIJO}${tabla}`);
  })();
}

async function prepararRestauracionSicar(repo, drive, manifiesto) {
  validarManifiesto(manifiesto);
  const contexto = contextos.get(repo);
  if (!contexto?.llave) throw new Error('Falta configurar la llave del respaldo SICAR.');
  const sqlite = repo.conexionParaRespaldo();
  if (preparando.has(sqlite)) throw new Error('Ya hay una restauración SICAR preparada.');
  // Reserva conservadora: preparación con índices, reemplazo y journal; no depende de la compresión.
  const reserva = manifiesto.trozos.reduce((n, c) => n + c.bytes_json, 0) * 6 + tamano(sqlite.name) * 2;
  comprobarDisco(sqlite, reserva);
  preparando.add(sqlite);
  let liberada = false;
  const liberar = () => {
    if (liberada) return;
    limpiarPreparacion(sqlite);
    preparando.delete(sqlite);
    liberada = true;
  };
  try {
    const traeLeads = Object.hasOwn(manifiesto.conteos, 'leads');
    if (traeLeads && (!conLeads(sqlite) || versionLeads(sqlite) !== manifiesto.version_leads)) {
      throw new Error('La copia de la bandeja de mensajes no es compatible con esta base.');
    }
    // Las filas de la bandeja se quedan en memoria y entran en la transacción final con llaves foráneas diferidas:
    // sus tablas se referencian entre sí en ciclo y no caben en tablas de preparación con llaves inmediatas.
    const filasLeads = new Map();
    limpiarPreparacion(sqlite);
    sqlite.transaction(() => {
      for (const tabla of TABLAS) {
        const original = sqlite.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(tabla).sql;
        const preparado = original.replace(/\b(?:sicar|facturas|compras|seguimiento|resurtido|venta_web)_[a-z_]+\b/g,
          nombre => TABLAS.includes(nombre) ? PREFIJO + nombre : nombre);
        sqlite.exec(preparado);
      }
    })();
    const renglonesAntiguos = new Map();
    for (const c of manifiesto.trozos) {
      comprobarDisco(sqlite);
      const filas = await leerTrozo(drive, contexto, manifiesto, c);
      const campos = columnas(sqlite, c.tabla);
      if (TABLAS_LEADS.includes(c.tabla)) {
        for (const fila of filas) {
          if (!fila || Object.keys(fila).length !== campos.length || campos.some(k => !Object.hasOwn(fila, k))) {
            throw new Error('Una fila del respaldo de la bandeja tiene columnas incompatibles.');
          }
        }
        filasLeads.set(c.tabla, [...(filasLeads.get(c.tabla) || []), ...filas]);
        continue;
      }
      const sentencia = sqlite.prepare(`INSERT INTO ${PREFIJO}${c.tabla} (${campos.join(',')}) VALUES (${campos.map(() => '?').join(',')})`);
      sqlite.transaction(() => {
        for (const fila of filas) {
          if (c.tabla === 'seguimiento_pendientes' && fila) {
            if (!Object.hasOwn(fila, 'intentos')) fila.intentos = 0;
            for (const campo of ['ultimo_error', 'ultimo_intento', 'reintento_por', 'reintento_en']) {
              if (!Object.hasOwn(fila, campo)) fila[campo] = null;
            }
          }
          if (c.tabla === 'sicar_sucursales_mapa' && fila) {
            if (!Object.hasOwn(fila, 'baja')) fila.baja = 0;
            if (!Object.hasOwn(fila, 'nombre')) fila.nombre = null;
            for (const campo of ['aclarado_en', 'aclarado_nota', 'aclarado_por']) {
              if (!Object.hasOwn(fila, campo)) fila[campo] = null;
            }
          }
          if (c.tabla === 'seguimiento_avisos' && fila) {
            for (const campo of ['saldo_revision', 'fecha_revision']) {
              if (!Object.hasOwn(fila, campo)) fila[campo] = null;
            }
          }
          if (c.tabla === 'sicar_compras_detalle' && fila && !Object.hasOwn(fila, 'factor_diezmilesimas')) {
            fila.factor_diezmilesimas = 10000;
          }
          if (c.tabla === 'facturas_por_llegar' && fila && !Object.hasOwn(manifiesto.conteos, 'facturas_compras')) {
            for (const campo of ['serie', 'folio']) if (!Object.hasOwn(fila, campo)) fila[campo] = null;
          }
          if (c.tabla === 'sicar_proveedores' && fila && !Object.hasOwn(fila, 'rfc')
            && !Object.hasOwn(manifiesto.conteos, 'sicar_compras')) fila.rfc = null;
          // Copia de 72 tablas anterior al recorrido completo (2026-12-09): el agente queda sin vuelta completa, nunca con una inventada.
          if (c.tabla === 'sicar_inventario_agentes' && fila && !Object.hasOwn(fila, 'recorrido_recibido_en')) {
            for (const campo of ['recorrido_iniciado_en', 'recorrido_articulos', 'recorrido_recibido_en']) {
              if (!Object.hasOwn(fila, campo)) fila[campo] = null;
            }
          }
          // Copia anterior a la constancia de bajas (re-revisión 2026-12-09): ninguna confirmación era baja.
          if (c.tabla === 'sicar_inventario_confirmaciones' && fila && !Object.hasOwn(fila, 'baja')) {
            fila.baja = 0;
            if (!Object.hasOwn(fila, 'previo_capturado_en')) fila.previo_capturado_en = null;
          }
          if (c.tabla === 'sicar_detalles' && fila && !Object.hasOwn(fila, 'renglon')) {
            // El snapshot antiguo conserva el orden de rowid, incluso entre trozos.
            const identidad = JSON.stringify([fila.sucursal_id, fila.ven_id]);
            fila.renglon = renglonesAntiguos.get(identidad) ?? 0;
            renglonesAntiguos.set(identidad, fila.renglon + 1);
          }
          if (!fila || Object.keys(fila).length !== campos.length || campos.some(k => !Object.hasOwn(fila, k))) {
            throw new Error('Una fila del respaldo SICAR tiene columnas incompatibles.');
          }
          sentencia.run(...campos.map(k => fila[k]));
        }
      })();
    }
    const versiones = sqlite.prepare(`SELECT version FROM ${PREFIJO}sicar_esquema ORDER BY version`).all();
    if (JSON.stringify(versiones) !== '[{"version":1},{"version":2}]') throw new Error('Historial de esquema SICAR incompatible.');
    let aplicada = false;
    return {
      liberar,
      aplicar(guardarEstado = () => {}, { clientes = null, fechaFoto = manifiesto.generado_en } = {}) {
        if (liberada || aplicada) throw new Error('La preparación SICAR ya fue utilizada o liberada.');
        sqlite.transaction(() => {
          // Conserva las revocaciones también para llaves que aún no existían en la foto.
          sqlite.prepare(`UPDATE ${PREFIJO}sicar_llaves SET revocada=?
            WHERE key_id NOT IN (SELECT key_id FROM sicar_llaves)`).run(new Date().toISOString());
          sqlite.exec(`INSERT OR IGNORE INTO ${PREFIJO}sicar_tiendas(sucursal_id)
            SELECT sucursal_id FROM sicar_llaves WHERE revocada IS NOT NULL;
            INSERT INTO ${PREFIJO}sicar_llaves
            SELECT * FROM sicar_llaves WHERE revocada IS NOT NULL
            ON CONFLICT(key_id) DO UPDATE SET revocada=excluded.revocada`);
          for (const tabla of [...TABLAS].reverse()) sqlite.exec(`DELETE FROM ${tabla}`);
          for (const tabla of TABLAS) sqlite.exec(`INSERT INTO ${tabla} SELECT * FROM ${PREFIJO}${tabla}`);
          // Las existencias vuelven a las de la copia: ningún aviso de vida anterior las respalda. CEDIS queda sin aviso
          // (no fresca) hasta la siguiente comparación completa del agente.
          sqlite.exec('DELETE FROM sicar_avisos_vida');
          if (traeLeads) {
            sqlite.pragma('defer_foreign_keys = ON');
            for (const tabla of [...TABLAS_LEADS].reverse()) sqlite.exec(`DELETE FROM ${tabla}`);
            for (const tabla of TABLAS_LEADS) {
              const campos = columnas(sqlite, tabla);
              const insertar = sqlite.prepare(`INSERT INTO ${tabla} (${campos.join(',')}) VALUES (${campos.map(() => '?').join(',')})`);
              for (const fila of filasLeads.get(tabla) || []) insertar.run(...campos.map(k => fila[k]));
            }
          } else if (clientes) desligarLeadsParciales(sqlite, clientes, fechaFoto);
          // Una copia vieja puede no traer un pedido que ya se mandó: el ciclo no arma borradores hasta que alguien
          // con permiso de aprobar los reactiva (plan de resurtido, Task 9).
          const ahora = new Date().toISOString();
          const pausa = sqlite.prepare("SELECT valor FROM resurtido_config WHERE clave='pedidos_pausados'").get();
          sqlite.prepare(`INSERT INTO resurtido_config(clave, valor, actor, fecha) VALUES ('pedidos_pausados','1','restauracion',?)
            ON CONFLICT(clave) DO UPDATE SET valor='1', actor='restauracion', fecha=excluded.fecha`).run(ahora);
          sqlite.prepare(`INSERT INTO resurtido_config_historial(clave, anterior, nuevo, actor, fecha)
            VALUES ('pedidos_pausados', ?, '1', 'restauracion', ?)`).run(pausa?.valor ?? '0', ahora);
          const resultado = guardarEstado();
          if (resultado?.then) throw new Error('El guardado de estado debe ser síncrono dentro de la transacción SICAR.');
        }).immediate();
        aplicada = true;
      },
    };
  } catch (e) { liberar(); throw e; }
}

module.exports = { crearSnapshotSicar, prepararRestauracionSicar, verificarSnapshotSicar, configurarContexto, tieneDatosSicar,
  desligarLeadsParciales, traeVentaWeb, TABLAS, TABLAS_15, TABLAS_LEADS, MAX_TROZO };
