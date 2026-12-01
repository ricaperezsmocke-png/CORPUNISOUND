const { MAX_PRECIO_WEB_CENTAVOS } = require('./constantes');

const ESQUEMA = `
  CREATE TABLE IF NOT EXISTS venta_web_esquema (
    version INTEGER PRIMARY KEY, aplicada_en TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS venta_web_config (
    clave TEXT PRIMARY KEY NOT NULL, valor_json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS venta_web_productos (
    clave TEXT PRIMARY KEY NOT NULL CHECK (length(trim(clave)) > 0),
    revision_aprobacion INTEGER NOT NULL CHECK (typeof(revision_aprobacion) = 'integer' AND revision_aprobacion >= 1),
    generacion_identidad INTEGER NOT NULL CHECK (typeof(generacion_identidad) = 'integer' AND generacion_identidad >= 1),
    pendiente_revision INTEGER NOT NULL CHECK (pendiente_revision IN (0,1)), motivo TEXT, actualizado_en TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS venta_web_fuentes (
    sucursal_id INTEGER NOT NULL CHECK (typeof(sucursal_id) = 'integer'), art_id TEXT NOT NULL,
    clave TEXT, departamento TEXT, categoria TEXT, fingerprint TEXT NOT NULL, observada_en TEXT NOT NULL,
    PRIMARY KEY (sucursal_id, art_id)
  );
  CREATE TABLE IF NOT EXISTS venta_web_grupos (
    id INTEGER PRIMARY KEY, tipo TEXT NOT NULL CHECK (tipo IN ('departamento','categoria')),
    departamento TEXT, categoria TEXT, selector_json TEXT NOT NULL UNIQUE,
    activo INTEGER NOT NULL CHECK (activo IN (0,1)),
    version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version >= 1),
    actor_id INTEGER NOT NULL CHECK (typeof(actor_id) = 'integer'), actor_login TEXT NOT NULL, fecha TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS venta_web_autorizaciones (
    id INTEGER PRIMARY KEY, clave TEXT NOT NULL REFERENCES venta_web_productos(clave),
    origen_tipo TEXT NOT NULL CHECK (origen_tipo IN ('individual','grupo')),
    origen_id INTEGER NOT NULL CHECK (typeof(origen_id) = 'integer'
      AND ((origen_tipo = 'individual' AND origen_id = 0) OR (origen_tipo = 'grupo' AND origen_id > 0))),
    revision_aprobada INTEGER NOT NULL CHECK (typeof(revision_aprobada) = 'integer' AND revision_aprobada >= 1),
    activa INTEGER NOT NULL CHECK (activa IN (0,1)),
    actor_id INTEGER NOT NULL CHECK (typeof(actor_id) = 'integer'), actor_login TEXT NOT NULL, fecha TEXT NOT NULL,
    UNIQUE (clave, origen_tipo, origen_id)
  );
  CREATE TABLE IF NOT EXISTS venta_web_exclusiones (
    clave TEXT PRIMARY KEY NOT NULL REFERENCES venta_web_productos(clave), activa INTEGER NOT NULL CHECK (activa IN (0,1)),
    motivo TEXT NOT NULL CHECK (motivo IN ('exclusion','revocacion')),
    version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version >= 1),
    actor_id INTEGER NOT NULL CHECK (typeof(actor_id) = 'integer'), actor_login TEXT NOT NULL, fecha TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS venta_web_precios (
    clave TEXT PRIMARY KEY NOT NULL REFERENCES venta_web_productos(clave),
    precio_centavos INTEGER NOT NULL CHECK (typeof(precio_centavos) = 'integer' AND precio_centavos BETWEEN 1 AND ${MAX_PRECIO_WEB_CENTAVOS}),
    generacion_identidad INTEGER NOT NULL CHECK (typeof(generacion_identidad) = 'integer' AND generacion_identidad >= 1),
    version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version >= 1),
    actor_id INTEGER NOT NULL CHECK (typeof(actor_id) = 'integer'), actor_login TEXT NOT NULL, fecha TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS venta_web_bitacora (
    id INTEGER PRIMARY KEY, operacion_id TEXT NOT NULL, accion TEXT NOT NULL, clave TEXT, grupo_id INTEGER,
    actor_id INTEGER CHECK (actor_id IS NULL OR typeof(actor_id) = 'integer'),
    actor_login TEXT NOT NULL, actor_nombre TEXT NOT NULL, fecha TEXT NOT NULL, antes_json TEXT, despues_json TEXT, motivo TEXT,
    CHECK (grupo_id IS NULL OR typeof(grupo_id) = 'integer')
  );
  CREATE INDEX IF NOT EXISTS venta_web_fuentes_clave ON venta_web_fuentes(clave, sucursal_id);
  CREATE INDEX IF NOT EXISTS venta_web_autorizaciones_clave ON venta_web_autorizaciones(clave, activa);
  CREATE INDEX IF NOT EXISTS venta_web_autorizaciones_origen ON venta_web_autorizaciones(origen_tipo, origen_id);
  CREATE INDEX IF NOT EXISTS venta_web_bitacora_clave ON venta_web_bitacora(clave, id);
  CREATE INDEX IF NOT EXISTS venta_web_bitacora_grupo ON venta_web_bitacora(grupo_id, id);
`;

// Entrega 2: lo que CORPUNISOUND creó en la página. Solo se tocan secciones y productos de estas tablas.
const ESQUEMA_2 = `
  CREATE TABLE IF NOT EXISTS venta_web_ps_categorias (
    selector TEXT PRIMARY KEY NOT NULL, departamento TEXT NOT NULL, categoria TEXT,
    id_category INTEGER NOT NULL UNIQUE CHECK (typeof(id_category) = 'integer' AND id_category > 0),
    link_rewrite TEXT NOT NULL UNIQUE, creada_en TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS venta_web_ps_productos (
    clave TEXT PRIMARY KEY NOT NULL REFERENCES venta_web_productos(clave),
    id_product INTEGER NOT NULL UNIQUE CHECK (typeof(id_product) = 'integer' AND id_product > 0),
    id_stock_available INTEGER CHECK (id_stock_available IS NULL OR typeof(id_stock_available) = 'integer'),
    creado_en TEXT NOT NULL, origen TEXT NOT NULL CHECK (origen IN ('creado','adoptado')),
    ultimo_estado_json TEXT, revisado_en TEXT
  );
  CREATE TABLE IF NOT EXISTS venta_web_ps_escrituras (
    id INTEGER PRIMARY KEY, ciclo_id TEXT NOT NULL, clave TEXT, recurso TEXT NOT NULL,
    id_externo INTEGER CHECK (id_externo IS NULL OR typeof(id_externo) = 'integer'), accion TEXT NOT NULL,
    antes_json TEXT, despues_json TEXT, resultado TEXT NOT NULL CHECK (resultado IN ('ok','error')), fecha TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS venta_web_ps_avisos (
    id INTEGER PRIMARY KEY, codigo TEXT NOT NULL, clave TEXT, detalle_json TEXT, primera_vez TEXT NOT NULL,
    ultima_vez TEXT NOT NULL, veces INTEGER NOT NULL CHECK (typeof(veces) = 'integer' AND veces >= 1),
    atendido INTEGER NOT NULL DEFAULT 0 CHECK (atendido IN (0,1)), UNIQUE (codigo, clave)
  );
  CREATE INDEX IF NOT EXISTS venta_web_ps_escrituras_clave ON venta_web_ps_escrituras(clave, id);
`;
const TABLAS_E2 = Object.freeze(['ps_categorias', 'ps_productos', 'ps_escrituras', 'ps_avisos']);

function migrarVentaEnLinea(sqlite) {
  sqlite.transaction(() => {
    const configExistente = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name='venta_web_config'").get();
    sqlite.exec(ESQUEMA);
    sqlite.exec(ESQUEMA_2);
    // Un objeto ajeno con el mismo nombre no debe convertirse en una migración aparentemente válida.
    for (const nombre of ['esquema', 'config', 'productos', 'fuentes', 'grupos', 'autorizaciones', 'exclusiones', 'precios', 'bitacora',
      ...TABLAS_E2]) {
      const tabla = `venta_web_${nombre}`;
      if (!sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(tabla)) {
        throw new Error(`No se pudo crear la tabla ${tabla}.`);
      }
    }
    const aplicada = new Date().toISOString();
    sqlite.prepare('INSERT OR IGNORE INTO venta_web_esquema(version, aplicada_en) VALUES (1, ?)').run(aplicada);
    sqlite.prepare('INSERT OR IGNORE INTO venta_web_esquema(version, aplicada_en) VALUES (2, ?)').run(aplicada);
    if (!configExistente) {
      sqlite.prepare('INSERT INTO venta_web_config(clave, valor_json) VALUES (?, ?)').run('instalacion_inicial', 'true');
    }
  })();
}

module.exports = { migrarVentaEnLinea, TABLAS_E2 };
