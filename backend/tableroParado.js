/**
 * Dinero parado en inventario (plan 2026-12-15): lectura de los últimos movimientos de cada artículo con existencia.
 *
 * - Solo lee: no escribe precios, catálogo, existencias ni altas.
 * - Todas las fechas SICAR ya vienen en hora local de la tienda: el día es SUBSTR(fecha, 1, 10), sin conversión de zona.
 * - Cada columna es una subconsulta correlacionada por (sucursal_id, art_id) que resuelve con los índices por artículo,
 *   sin cargar la historia de ventas en memoria.
 */
const { NO_INTERNA } = require('./sicarVentaReal');
const { contextoTienda } = require('./tableroVentas');

const SQL_MOVIMIENTOS = `SELECT e.art_id,
  (SELECT MAX(SUBSTR(v.fecha_local, 1, 10)) FROM sicar_detalles d
    JOIN sicar_ventas v ON v.sucursal_id = d.sucursal_id AND v.ven_id = d.ven_id
    WHERE d.sucursal_id = e.sucursal_id AND d.art_id = e.art_id AND v.estado = 'vigente' AND ${NO_INTERNA('v')}) AS venta_cliente,
  (SELECT MAX(SUBSTR(vm.fecha_local, 1, 10)) FROM sicar_detalles_mostrador dm
    JOIN sicar_ventas_mostrador vm ON vm.sucursal_id = dm.sucursal_id AND vm.ven_id = dm.ven_id
    WHERE dm.sucursal_id = e.sucursal_id AND dm.art_id = e.art_id AND vm.estado = 'vigente') AS venta_mostrador,
  (SELECT MAX(SUBSTR(v.fecha_local, 1, 10)) FROM sicar_detalles d
    JOIN sicar_ventas v ON v.sucursal_id = d.sucursal_id AND v.ven_id = d.ven_id
    WHERE d.sucursal_id = e.sucursal_id AND d.art_id = e.art_id AND v.estado = 'vigente' AND NOT (${NO_INTERNA('v')})) AS interna,
  (SELECT MAX(SUBSTR(c.fecha, 1, 10)) FROM sicar_compras_detalle cd
    JOIN sicar_compras c ON c.sucursal_id = cd.sucursal_id AND c.com_id = cd.com_id
    WHERE cd.sucursal_id = e.sucursal_id AND cd.art_id = e.art_id AND c.estado = 'vigente' AND CAST(cd.cantidad AS REAL) > 0) AS compra,
  (SELECT MAX(SUBSTR(COALESCE(t.fecha_aplicado, t.fecha), 1, 10)) FROM sicar_traspasos_detalle td
    JOIN sicar_traspasos t ON t.sucursal_id = td.sucursal_id AND t.tra_id = td.tra_id
    JOIN sicar_sucursales_mapa m ON m.sicar_sucursal = t.suc_destino
    WHERE td.sucursal_id = e.sucursal_id AND td.art_id = e.art_id AND t.sucursal_id = e.sucursal_id AND t.estado = 'recibido'
      AND m.sucursal_id = e.sucursal_id AND CAST(td.cantidad AS REAL) > 0) AS traspaso
  FROM sicar_existencias e
  WHERE e.sucursal_id = @suc AND e.existencia_diezmilesimas > 0`;

function leerMovimientos(sqlite, sucursalId) {
  const movimientos = new Map();
  for (const f of sqlite.prepare(SQL_MOVIMIENTOS).all({ suc: sucursalId })) {
    movimientos.set(f.art_id, {
      venta_cliente: f.venta_cliente ?? null, venta_mostrador: f.venta_mostrador ?? null, interna: f.interna ?? null,
      compra: f.compra ?? null, traspaso: f.traspaso ?? null,
    });
  }
  return movimientos;
}

const SQL_ARRANQUES = `SELECT
  (SELECT MIN(fecha_local) FROM sicar_ventas WHERE sucursal_id = @suc) AS ventas,
  (SELECT MIN(fecha) FROM sicar_compras WHERE sucursal_id = @suc) AS compras,
  (SELECT MIN(fecha) FROM sicar_traspasos WHERE sucursal_id = @suc) AS traspasos`;

// Desde cuándo la tienda tiene historia completa: el arranque MÁS RECIENTE entre sus fuentes (las vacías se ignoran).
function historiaDesde(sqlite, sucursalId, ahora) {
  const a = sqlite.prepare(SQL_ARRANQUES).get({ suc: sucursalId });
  const { primeraMostrador } = contextoTienda(sqlite, sucursalId, ahora);
  const dias = [a.ventas, primeraMostrador, a.compras, a.traspasos]
    .filter(f => f !== null && f !== undefined).map(f => String(f).slice(0, 10));
  if (dias.length === 0) return null;
  return dias.reduce((max, d) => (d > max ? d : max));
}

// Traspasos hacia la tienda que solo conocemos por la copia de otra tienda (origen): la tienda aún no mandó su fila.
const SQL_NO_UBICADOS = `SELECT COUNT(*) AS n FROM (
  SELECT DISTINCT t.folio, t.suc_origen, t.suc_destino FROM sicar_traspasos t
    JOIN sicar_sucursales_mapa m ON m.sicar_sucursal = t.suc_destino
    WHERE m.sucursal_id = @suc AND t.sucursal_id <> @suc AND t.estado IN ('enviado', 'recibido')
      AND NOT EXISTS (SELECT 1 FROM sicar_traspasos p WHERE p.folio = t.folio AND p.suc_origen = t.suc_origen
        AND p.suc_destino = t.suc_destino AND p.sucursal_id = @suc))`;

function traspasosNoUbicados(sqlite, sucursalId) {
  return sqlite.prepare(SQL_NO_UBICADOS).get({ suc: sucursalId }).n;
}

module.exports = { SQL_MOVIMIENTOS, leerMovimientos, historiaDesde, traspasosNoUbicados };
