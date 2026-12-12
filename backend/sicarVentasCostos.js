const { normalizarCostoConIva, CRITERIO_SICAR4 } = require('./tableroInventario');
const { fechaLocal } = require('./fechas');

const TABLAS_COSTOS_VENTAS = Object.freeze(['sicar_ventas_costos']);
const HORA_MS = 60 * 60 * 1000;
const TOLERANCIA_RELOJ_MS = 10 * 60 * 1000;
const FECHA_LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?$/;
const INSTANTE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?)(Z|[+-]\d{2}:\d{2})$/;
const FORMATO_MEXICO = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

// Usa UTC solo como representación numérica de los componentes, sin asumir el huso de la venta.
function componentesComoUtc(texto) {
  if (typeof texto !== 'string' || !FECHA_LOCAL.test(texto)) return NaN;
  const canonica = texto.includes('.') ? texto.padEnd(23, '0') : `${texto}.000`;
  const ms = Date.parse(`${canonica}Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString() === `${canonica}Z` ? ms : NaN;
}

function instanteConZona(texto) {
  const partes = typeof texto === 'string' ? INSTANTE.exec(texto) : null;
  if (!partes || !Number.isFinite(componentesComoUtc(partes[1]))) return NaN;
  return Date.parse(texto);
}

function componentesEnMexico(ms) {
  const p = Object.fromEntries(FORMATO_MEXICO.formatToParts(new Date(ms)).map(({ type, value }) => [type, value]));
  const milisegundos = new Date(ms).getUTCMilliseconds().toString().padStart(3, '0');
  return componentesComoUtc(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}.${milisegundos}`);
}

function instanteVenta(fechaLocalVenta) {
  const local = componentesComoUtc(fechaLocalVenta);
  if (!Number.isFinite(local)) return NaN;
  let candidato = local;
  // Ajustar con la zona IANA y comprobar ida y vuelta: una hora inexistente nunca se normaliza a otra.
  for (let intento = 0; intento < 4; intento++) {
    const representado = componentesEnMexico(candidato);
    if (!Number.isFinite(representado)) return NaN;
    if (representado === local) return candidato;
    candidato += local - representado;
  }
  return NaN;
}

function evaluarCostoVenta({ fechaLocalVenta, costo, agenteConCostos, recibidoEn, ahora }) {
  const base = {
    costo_unitario_centavos: null, fuente: null, criterio: null,
    costo_capturado_en: costo?.capturado_en ?? null, congelado_en: null, motivo: null,
  };
  const pendiente = motivo => ({ ...base, motivo });
  if (!costo) return pendiente(agenteConCostos ? 'articulo_sin_costo' : 'sin_costo_agente');
  if (costo.estado !== 'disponible') return pendiente('articulo_sin_costo');

  const venta = instanteVenta(fechaLocalVenta);
  const captura = instanteConZona(costo.capturado_en);
  const recepcion = instanteConZona(recibidoEn);
  if (![venta, captura, recepcion].every(Number.isFinite)
    || captura < venta - 36 * HORA_MS || captura > venta + 24 * HORA_MS
    || captura > recepcion + TOLERANCIA_RELOJ_MS) {
    return pendiente('costo_no_es_del_dia');
  }

  const normalizado = normalizarCostoConIva(costo, CRITERIO_SICAR4);
  if (normalizado.estado === 'iva_pendiente') return pendiente('iva_pendiente');
  if (normalizado.estado !== 'disponible' || BigInt(normalizado.unitario_centavos) <= 0n) {
    return pendiente('articulo_sin_costo');
  }
  return {
    ...base, costo_unitario_centavos: normalizado.unitario_centavos,
    fuente: normalizado.fuente === 'preCompraProm' ? 'promedio' : 'ultima',
    criterio: CRITERIO_SICAR4.version, congelado_en: ahora.toISOString(),
  };
}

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
    CREATE INDEX IF NOT EXISTS sicar_ventas_fecha_costos
      ON sicar_ventas(sucursal_id, fecha_local, ven_id);
    CREATE INDEX IF NOT EXISTS sicar_mostrador_fecha_costos
      ON sicar_ventas_mostrador(sucursal_id, fecha_local, ven_id);
  `);
}

// Participa de la transacción del lote; nunca elimina ni reemplaza un costo congelado.
function crearRepositorioCostosVentas(sqlite) {
  const articulosVenta = sqlite.prepare(`
    SELECT DISTINCT d.art_id, v.fecha_local FROM sicar_detalles d
    JOIN sicar_ventas v ON v.sucursal_id=d.sucursal_id AND v.ven_id=d.ven_id
    WHERE d.sucursal_id=@sucursalId AND d.ven_id=@venId
      AND (@artId IS NULL OR d.art_id=@artId)
    UNION
    SELECT DISTINCT d.art_id, v.fecha_local FROM sicar_detalles_mostrador d
    JOIN sicar_ventas_mostrador v ON v.sucursal_id=d.sucursal_id AND v.ven_id=d.ven_id
    WHERE d.sucursal_id=@sucursalId AND d.ven_id=@venId
      AND (@artId IS NULL OR d.art_id=@artId)`);
  const existente = sqlite.prepare(`SELECT motivo FROM sicar_ventas_costos
    WHERE sucursal_id=? AND ven_id=? AND art_id=?`);
  const costoActual = sqlite.prepare('SELECT * FROM sicar_inventario_costos WHERE sucursal_id=? AND art_id=?');
  const agente = sqlite.prepare('SELECT costos_recibidos_en FROM sicar_inventario_agentes WHERE sucursal_id=?');
  // Solo pendientes cuya venta todavía cabe en la ventana: uno de hace días ya no puede resolverse nunca.
  // CROSS JOIN fija ventas recientes como bucle exterior: nunca empieza por todos los pendientes del artículo.
  const pendientes = sqlite.prepare(`SELECT c.ven_id
    FROM sicar_ventas v INDEXED BY sicar_ventas_fecha_costos CROSS JOIN sicar_ventas_costos c
    WHERE v.sucursal_id=@sucursalId AND v.fecha_local >= @limite
      AND c.sucursal_id=v.sucursal_id AND c.ven_id=v.ven_id AND c.art_id=@artId AND c.motivo IS NOT NULL
    UNION
    SELECT c.ven_id
    FROM sicar_ventas_mostrador m INDEXED BY sicar_mostrador_fecha_costos CROSS JOIN sicar_ventas_costos c
    WHERE m.sucursal_id=@sucursalId AND m.fecha_local >= @limite
      AND c.sucursal_id=m.sucursal_id AND c.ven_id=m.ven_id AND c.art_id=@artId AND c.motivo IS NOT NULL`);
  const guardar = sqlite.prepare(`INSERT INTO sicar_ventas_costos
    (sucursal_id, ven_id, art_id, costo_unitario_centavos, fuente, criterio, costo_capturado_en, congelado_en, motivo)
    VALUES (@sucursalId, @venId, @art_id, @costo_unitario_centavos, @fuente, @criterio, @costo_capturado_en, @congelado_en, @motivo)
    ON CONFLICT(sucursal_id, ven_id, art_id) DO UPDATE SET
      costo_unitario_centavos=excluded.costo_unitario_centavos, fuente=excluded.fuente, criterio=excluded.criterio,
      costo_capturado_en=excluded.costo_capturado_en, congelado_en=excluded.congelado_en, motivo=excluded.motivo
    WHERE sicar_ventas_costos.motivo IS NOT NULL`);

  function evaluarArticulos({ sucursalId, venId, ahora, artId = null, soloAusentes = false }) {
    const conteo = { evaluadas: 0, congeladas: 0, pendientes: 0 };
    for (const articulo of articulosVenta.all({ sucursalId, venId, artId })) {
      const previo = existente.get(sucursalId, venId, articulo.art_id);
      if (previo && (soloAusentes || previo.motivo === null)) continue;
      const costo = costoActual.get(sucursalId, articulo.art_id);
      if (costo) {
        // El inventario persiste TEXT JSON. Evidencia fiscal ilegible equivale a IVA pendiente.
        try { costo.impuestos = JSON.parse(costo.impuestos); }
        catch { costo.impuestos = null; }
      }
      const evaluacion = evaluarCostoVenta({ fechaLocalVenta: articulo.fecha_local, costo,
        agenteConCostos: !!agente.get(sucursalId)?.costos_recibidos_en, recibidoEn: costo?.recibido_en, ahora });
      guardar.run({ sucursalId, venId, art_id: articulo.art_id, ...evaluacion });
      conteo.evaluadas++;
      conteo[evaluacion.motivo === null ? 'congeladas' : 'pendientes']++;
    }
    return conteo;
  }

  function evaluarVenta({ sucursalId, venId, ahora }) {
    evaluarArticulos({ sucursalId, venId, ahora });
  }

  function reintentarArticulos({ sucursalId, artIds, ahora }) {
    for (const artId of new Set(artIds)) {
      const limite = limiteReintento(ahora, costoActual.get(sucursalId, artId)?.capturado_en);
      // Busca cada pendiente por identidad desde el rango de fechas; un artículo ausente del detalle queda intacto.
      for (const { ven_id: venId } of pendientes.all({ sucursalId, artId, limite })) {
        evaluarArticulos({ sucursalId, venId, ahora, artId });
      }
    }
  }

  function evaluarAusentes({ sucursalId, venId, ahora }) {
    return evaluarArticulos({ sucursalId, venId, ahora, soloAusentes: true });
  }
  return { evaluarVenta, reintentarArticulos, evaluarAusentes };
}

// Fecha local mínima de una venta que todavía puede congelar: la captura no puede pasar de 24 h después de la venta.
// Se toma el instante más temprano entre ahora y la captura (lote atrasado) y una hora de holgura; evaluarCostoVenta
// sigue decidiendo exacto, este límite solo evita recorrer pendientes que ya no pueden resolverse.
function limiteReintento(ahora, capturadoEn) {
  const captura = instanteConZona(capturadoEn);
  const base = Number.isFinite(captura) ? Math.min(ahora.getTime(), captura) : ahora.getTime();
  const p = Object.fromEntries(FORMATO_MEXICO.formatToParts(new Date(base - 25 * HORA_MS)).map(({ type, value }) => [type, value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}

const DIAS_ARRANQUE = 3;
// Al arrancar solo se evalúan llaves sin fila de ventas de los últimos 3 días locales. La historia vieja no recibe
// fila (el tablero la reporta como anterior_a_costos al consultar) y un motivo ya creado no se reevalúa aquí.
function evaluarVentasExistentes(sqlite, { ahora }) {
  const desde = fechaLocal(new Date(ahora.getTime() - DIAS_ARRANQUE * 24 * HORA_MS));
  const ausentes = sqlite.prepare(`
    SELECT DISTINCT v.sucursal_id, v.ven_id FROM sicar_ventas v
    JOIN sicar_detalles d ON d.sucursal_id=v.sucursal_id AND d.ven_id=v.ven_id
    WHERE v.fecha_local >= @desde AND NOT EXISTS (SELECT 1 FROM sicar_ventas_costos c
      WHERE c.sucursal_id=d.sucursal_id AND c.ven_id=d.ven_id AND c.art_id=d.art_id)
    UNION
    SELECT DISTINCT v.sucursal_id, v.ven_id FROM sicar_ventas_mostrador v
    JOIN sicar_detalles_mostrador d ON d.sucursal_id=v.sucursal_id AND d.ven_id=v.ven_id
    WHERE v.fecha_local >= @desde AND NOT EXISTS (SELECT 1 FROM sicar_ventas_costos c
      WHERE c.sucursal_id=d.sucursal_id AND c.ven_id=d.ven_id AND c.art_id=d.art_id)`);
  const costos = crearRepositorioCostosVentas(sqlite);
  return sqlite.transaction(() => {
    const total = { evaluadas: 0, congeladas: 0, pendientes: 0 };
    for (const { sucursal_id: sucursalId, ven_id: venId } of ausentes.all({ desde })) {
      const conteo = costos.evaluarAusentes({ sucursalId, venId, ahora });
      for (const clave of Object.keys(total)) total[clave] += conteo[clave];
    }
    return total;
  })();
}

module.exports = {
  migrarCostosVentas, TABLAS_COSTOS_VENTAS, evaluarCostoVenta, crearRepositorioCostosVentas, evaluarVentasExistentes,
};
