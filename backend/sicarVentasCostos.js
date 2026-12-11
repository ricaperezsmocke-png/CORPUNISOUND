const TABLAS_COSTOS_VENTAS = Object.freeze(['sicar_ventas_costos']);

function migrarCostosVentas(sqlite) {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS sicar_ventas_costos (
      sucursal_id INTEGER NOT NULL,
      ven_id TEXT NOT NULL,
      art_id TEXT NOT NULL,
      costo_unitario_centavos TEXT,
      fuente TEXT,
      criterio TEXT,
      costo_capturado_en TEXT,
      congelado_en TEXT,
      motivo TEXT,
      PRIMARY KEY (sucursal_id, ven_id, art_id),
      FOREIGN KEY (sucursal_id) REFERENCES sicar_tiendas(sucursal_id),
      CHECK (COALESCE(
        (costo_unitario_centavos IS NOT NULL
          AND costo_unitario_centavos NOT GLOB '*[^0-9]*'
          AND ltrim(costo_unitario_centavos, '0') <> ''
          AND fuente IN ('promedio', 'ultima')
          AND criterio IS NOT NULL AND costo_capturado_en IS NOT NULL AND congelado_en IS NOT NULL
          AND motivo IS NULL)
        OR (costo_unitario_centavos IS NULL AND fuente IS NULL AND criterio IS NULL AND congelado_en IS NULL
          AND motivo IN ('sin_costo_agente', 'articulo_sin_costo', 'iva_pendiente', 'costo_no_es_del_dia')),
        0))
    );
    CREATE INDEX IF NOT EXISTS sicar_ventas_costos_pendientes
      ON sicar_ventas_costos(sucursal_id, art_id, ven_id) WHERE motivo IS NOT NULL;
  `);
}

module.exports = { migrarCostosVentas, TABLAS_COSTOS_VENTAS };
