/**
 * Inventario a costo por tienda (plan 2026-12-04, tareas 2 y 4): tablas hermanas de sicar_existencias.
 *
 * - El costo se guarda TAL CUAL llegó de SICAR (texto, sin IVA) con los impuestos asignados como evidencia.
 *   El costo con IVA no se guarda aquí: lo calcula tableroInventario.js con el criterio fiscal vigente.
 * - La confirmación de cantidad es la fecha de captura del lote del agente, no la de un contacto cualquiera.
 * - Nada de aquí abre transacciones propias al aplicar un lote: corre dentro de la del lote SICAR.
 */

const ESQUEMA_INVENTARIO = `
  CREATE TABLE IF NOT EXISTS sicar_inventario_costos (
    sucursal_id INTEGER NOT NULL, art_id TEXT NOT NULL,
    estado TEXT NOT NULL CHECK (estado IN ('disponible', 'sin_columnas', 'invalido')),
    pre_compra_prom TEXT, precio_compra TEXT, impuestos TEXT,
    capturado_en TEXT, recibido_en TEXT NOT NULL,
    PRIMARY KEY (sucursal_id, art_id),
    FOREIGN KEY (sucursal_id) REFERENCES sicar_tiendas(sucursal_id)
  );
  CREATE TABLE IF NOT EXISTS sicar_inventario_confirmaciones (
    sucursal_id INTEGER NOT NULL, art_id TEXT NOT NULL, capturado_en TEXT, recibido_en TEXT NOT NULL,
    PRIMARY KEY (sucursal_id, art_id),
    FOREIGN KEY (sucursal_id) REFERENCES sicar_tiendas(sucursal_id)
  );
  CREATE TABLE IF NOT EXISTS sicar_inventario_agentes (
    sucursal_id INTEGER PRIMARY KEY NOT NULL, version TEXT, version_recibida_en TEXT, costos_recibidos_en TEXT,
    FOREIGN KEY (sucursal_id) REFERENCES sicar_tiendas(sucursal_id)
  );
  -- Sin llave foránea: una tienda sin agente también tiene foto (sin datos), y no se inventan agentes para cumplir una FK.
  CREATE TABLE IF NOT EXISTS sicar_inventario_fotos (
    fecha TEXT NOT NULL, sucursal_id INTEGER NOT NULL, estado TEXT NOT NULL,
    piezas_diezmilesimas TEXT, articulos_positivos INTEGER, negativos INTEGER, sin_costo INTEGER, costo_cero INTEGER,
    iva_pendiente INTEGER, sin_catalogo INTEGER, sin_confirmar INTEGER,
    subtotal_centavos TEXT, total_centavos TEXT,
    capturado_desde TEXT, capturado_hasta TEXT, recibido_hasta TEXT, costo_desde TEXT,
    agente_version TEXT, motivos TEXT NOT NULL DEFAULT '[]', criterio TEXT, departamentos TEXT NOT NULL DEFAULT '[]',
    firma TEXT NOT NULL, calculado_en TEXT NOT NULL,
    PRIMARY KEY (fecha, sucursal_id)
  );
  CREATE TABLE IF NOT EXISTS sicar_inventario_cierres (
    mes TEXT NOT NULL, sucursal_id INTEGER NOT NULL, art_id TEXT NOT NULL,
    cantidad_diezmilesimas TEXT NOT NULL, departamento TEXT, clave TEXT, descripcion TEXT,
    costo_estado TEXT, pre_compra_prom TEXT, precio_compra TEXT, impuestos TEXT,
    fuente TEXT, costo_unitario_centavos TEXT, valor_centavos TEXT, estado TEXT NOT NULL,
    capturado_en TEXT, recibido_en TEXT, costo_capturado_en TEXT, criterio TEXT, calculado_en TEXT NOT NULL,
    PRIMARY KEY (mes, sucursal_id, art_id)
  );
`;

const TABLAS_INVENTARIO = Object.freeze(['sicar_inventario_costos', 'sicar_inventario_confirmaciones', 'sicar_inventario_agentes',
  'sicar_inventario_fotos', 'sicar_inventario_cierres']);

function migrarInventario(sqlite) {
  sqlite.exec(ESQUEMA_INVENTARIO);
}

// Orden determinista y forma fija: el mismo conjunto de impuestos produce siempre el mismo texto.
function impuestosCanonicos(impuestos) {
  if (impuestos === null || impuestos === undefined) return null;
  const orden = [...impuestos].sort((a, b) => (BigInt(a.imp_id) < BigInt(b.imp_id) ? -1 : 1));
  return JSON.stringify(orden.map(i => ({ imp_id: i.imp_id, tasa: i.tasa, tras: i.tras, status: i.status,
    tipo_factor: i.tipo_factor ?? null })));
}

function crearRepositorioInventario(sqlite) {
  migrarInventario(sqlite);
  const s = {
    costo: sqlite.prepare(`INSERT INTO sicar_inventario_costos
      (sucursal_id, art_id, estado, pre_compra_prom, precio_compra, impuestos, capturado_en, recibido_en)
      VALUES (@sucursal_id, @art_id, @estado, @pre_compra_prom, @precio_compra, @impuestos, @capturado_en, @recibido_en)
      ON CONFLICT(sucursal_id, art_id) DO UPDATE SET estado=excluded.estado, pre_compra_prom=excluded.pre_compra_prom,
        precio_compra=excluded.precio_compra, impuestos=excluded.impuestos, capturado_en=excluded.capturado_en,
        recibido_en=excluded.recibido_en`),
    confirmar: sqlite.prepare(`INSERT INTO sicar_inventario_confirmaciones (sucursal_id, art_id, capturado_en, recibido_en)
      VALUES (?, ?, ?, ?) ON CONFLICT(sucursal_id, art_id) DO UPDATE SET capturado_en=excluded.capturado_en,
        recibido_en=excluded.recibido_en`),
    borrarCosto: sqlite.prepare('DELETE FROM sicar_inventario_costos WHERE sucursal_id=? AND art_id=?'),
    borrarConfirmacion: sqlite.prepare('DELETE FROM sicar_inventario_confirmaciones WHERE sucursal_id=? AND art_id=?'),
    agente: sqlite.prepare(`INSERT INTO sicar_inventario_agentes (sucursal_id, version, version_recibida_en, costos_recibidos_en)
      VALUES (@sucursal_id, @version, @version_recibida_en, @costos_recibidos_en)
      ON CONFLICT(sucursal_id) DO UPDATE SET
        version=COALESCE(excluded.version, version),
        version_recibida_en=COALESCE(excluded.version_recibida_en, version_recibida_en),
        costos_recibidos_en=COALESCE(excluded.costos_recibidos_en, costos_recibidos_en)`),
    base: sqlite.prepare(`SELECT e.sucursal_id, e.art_id, e.existencia_diezmilesimas, e.actualizado_en,
        a.clave, a.descripcion, a.departamento, (a.art_id IS NOT NULL) AS en_catalogo,
        c.estado AS costo_estado, c.pre_compra_prom, c.precio_compra, c.impuestos,
        c.capturado_en AS costo_capturado_en, c.recibido_en AS costo_recibido_en,
        f.capturado_en AS confirmado_capturado_en, f.recibido_en AS confirmado_recibido_en
      FROM sicar_existencias e
      LEFT JOIN sicar_articulos a ON a.sucursal_id = e.sucursal_id AND a.art_id = e.art_id
      LEFT JOIN sicar_inventario_costos c ON c.sucursal_id = e.sucursal_id AND c.art_id = e.art_id
      LEFT JOIN sicar_inventario_confirmaciones f ON f.sucursal_id = e.sucursal_id AND f.art_id = e.art_id
      WHERE (@sucursal IS NULL OR e.sucursal_id = @sucursal)
      ORDER BY e.sucursal_id, length(e.art_id), e.art_id`),
    agentes: sqlite.prepare('SELECT sucursal_id, version, version_recibida_en, costos_recibidos_en FROM sicar_inventario_agentes'),
  };

  function guardarCosto({ sucursalId, articulo, capturadoEn, recibidoEn }) {
    const c = articulo.costo;
    s.costo.run({ sucursal_id: sucursalId, art_id: articulo.art_id, estado: c.estado,
      pre_compra_prom: c.pre_compra_prom ?? null, precio_compra: c.precio_compra ?? null,
      impuestos: impuestosCanonicos(c.impuestos), capturado_en: capturadoEn ?? null, recibido_en: recibidoEn });
  }
  function confirmarExistencia({ sucursalId, artId, capturadoEn, recibidoEn }) {
    s.confirmar.run(sucursalId, artId, capturadoEn ?? null, recibidoEn);
  }
  function darDeBaja({ sucursalId, artId }) {
    s.borrarCosto.run(sucursalId, artId);
    s.borrarConfirmacion.run(sucursalId, artId);
  }

  // Se llama DENTRO de la transacción del lote, después de escribir sicar_existencias.
  function aplicarExistencias({ sucursalId, lote, recibidoEn }) {
    const capturadoEn = lote.captured_at ?? null;
    let conCosto = false;
    for (const e of lote.existencias || []) {
      if (e.existencia === null) { darDeBaja({ sucursalId, artId: e.art_id }); continue; }
      confirmarExistencia({ sucursalId, artId: e.art_id, capturadoEn, recibidoEn });
      // Sin campo costo = agente anterior: el costo guardado conserva su procedencia y su fecha.
      if (Object.hasOwn(e, 'costo')) { guardarCosto({ sucursalId, articulo: e, capturadoEn, recibidoEn }); conCosto = true; }
    }
    const version = lote.inventario_agente?.version ?? null;
    if (version || conCosto) {
      s.agente.run({ sucursal_id: sucursalId, version, version_recibida_en: version ? recibidoEn : null,
        costos_recibidos_en: conCosto ? recibidoEn : null });
    }
  }

  function leerBaseInventario(sucursalId = null) {
    return s.base.all({ sucursal: sucursalId === null ? null : Number(sucursalId) }).map(f => ({
      ...f, en_catalogo: f.en_catalogo === 1, impuestos: f.impuestos === null ? null : JSON.parse(f.impuestos),
    }));
  }
  const leerAgentes = () => s.agentes.all();

  return { guardarCosto, confirmarExistencia, darDeBaja, aplicarExistencias, leerBaseInventario, leerAgentes, conexion: () => sqlite };
}

module.exports = { crearRepositorioInventario, migrarInventario, TABLAS_INVENTARIO, impuestosCanonicos };
