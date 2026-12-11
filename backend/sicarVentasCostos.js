const { normalizarCostoConIva, CRITERIO_SICAR4 } = require('./tableroInventario');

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
  `);
}

module.exports = { migrarCostosVentas, TABLAS_COSTOS_VENTAS, evaluarCostoVenta };
