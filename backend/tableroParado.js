/**
 * Dinero parado en inventario (plan 2026-12-15): lectura de los últimos movimientos de cada artículo con existencia.
 *
 * - Solo lee: no escribe precios, catálogo, existencias ni altas.
 * - Todas las fechas SICAR ya vienen en hora local de la tienda: el día es SUBSTR(fecha, 1, 10), sin conversión de zona.
 * - Los últimos movimientos salen de una pasada por fuente y tienda agrupada por artículo (SQL_MOVIMIENTOS); SQLite
 *   agrega en su propio árbol temporal, sin pasar la historia de ventas a JavaScript.
 */
const { NO_INTERNA } = require('./sicarVentaReal');
const { contextoTienda } = require('./tableroVentas');
const { valuarArticulo, resumirInventario, tipoDeTienda, CRITERIO_SICAR4 } = require('./tableroInventario');
const { fechaLocal } = require('./fechas');

// Una sola pasada por fuente y tienda, agrupada por artículo (antes: una subconsulta por artículo y columna, que recorría
// la historia de cada artículo y las ventas de cliente dos veces). Las ventas vigentes se leen primero por su índice (en
// cliente, cubriente) y la regla de interna (NO_INTERNA) se evalúa UNA vez por venta; venta e interna salen de la misma
// pasada. Luego se baja a sus renglones por la llave (sucursal_id, ven_id). CROSS JOIN fija ese orden en el planeador.
const SQL_MOVIMIENTOS = `WITH vc AS MATERIALIZED (
  SELECT v.ven_id, SUBSTR(v.fecha_local, 1, 10) AS dia, CASE WHEN ${NO_INTERNA('v')} THEN 0 ELSE 1 END AS es_interna
  FROM sicar_ventas v WHERE v.sucursal_id = @suc AND v.estado = 'vigente'
), cli AS MATERIALIZED (
  SELECT d.art_id, MAX(CASE WHEN vc.es_interna = 0 THEN vc.dia END) AS venta_cliente,
    MAX(CASE WHEN vc.es_interna = 1 THEN vc.dia END) AS interna
  FROM vc CROSS JOIN sicar_detalles d ON d.sucursal_id = @suc AND d.ven_id = vc.ven_id GROUP BY d.art_id
), vmo AS MATERIALIZED (
  SELECT vm.ven_id, SUBSTR(vm.fecha_local, 1, 10) AS dia
  FROM sicar_ventas_mostrador vm WHERE vm.sucursal_id = @suc AND vm.estado = 'vigente'
), mos AS MATERIALIZED (
  SELECT dm.art_id, MAX(vmo.dia) AS venta_mostrador
  FROM vmo CROSS JOIN sicar_detalles_mostrador dm ON dm.sucursal_id = @suc AND dm.ven_id = vmo.ven_id GROUP BY dm.art_id
), com AS MATERIALIZED (
  SELECT cd.art_id, MAX(SUBSTR(c.fecha, 1, 10)) AS compra
  FROM sicar_compras_detalle cd CROSS JOIN sicar_compras c ON c.sucursal_id = cd.sucursal_id AND c.com_id = cd.com_id
  WHERE cd.sucursal_id = @suc AND c.estado = 'vigente' AND CAST(cd.cantidad AS REAL) > 0 GROUP BY cd.art_id
), tra AS MATERIALIZED (
  SELECT td.art_id, MAX(SUBSTR(COALESCE(t.fecha_aplicado, t.fecha), 1, 10)) AS traspaso
  FROM sicar_traspasos_detalle td CROSS JOIN sicar_traspasos t ON t.sucursal_id = td.sucursal_id AND t.tra_id = td.tra_id
  WHERE td.sucursal_id = @suc AND t.estado = 'recibido' AND CAST(td.cantidad AS REAL) > 0
    AND EXISTS (SELECT 1 FROM sicar_sucursales_mapa m WHERE m.sicar_sucursal = t.suc_destino AND m.sucursal_id = @suc)
  GROUP BY td.art_id
)
SELECT e.art_id, cli.venta_cliente, mos.venta_mostrador, cli.interna, com.compra, tra.traspaso
  FROM sicar_existencias e
  LEFT JOIN cli ON cli.art_id = e.art_id LEFT JOIN mos ON mos.art_id = e.art_id
  LEFT JOIN com ON com.art_id = e.art_id LEFT JOIN tra ON tra.art_id = e.art_id
  WHERE e.sucursal_id = @suc AND e.existencia_diezmilesimas > 0
  ORDER BY e.art_id`;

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
  // Cliente, compras y traspasos se cargan desde el primer registro de SICAR: su arranque es el primer evento, no un
  // recorte, así que vale el MÁS ANTIGUO. Solo el mostrador está recortado (2025-01-01): si arranca después, manda él.
  const dia = f => (f === null || f === undefined ? null : String(f).slice(0, 10));
  const completas = [a.ventas, a.compras, a.traspasos].map(dia).filter(Boolean);
  const inicio = completas.length ? completas.reduce((min, d) => (d < min ? d : min)) : null;
  const mostrador = dia(primeraMostrador);
  if (inicio === null) return mostrador;
  return mostrador !== null && mostrador > inicio ? mostrador : inicio;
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

// --- Tarea 2: reloj por artículo y detalle de una tienda ---

const GRUPOS = Object.freeze([
  Object.freeze({ clave: '90', desde: 90, hasta: 179 }),
  Object.freeze({ clave: '180', desde: 180, hasta: 364 }),
  Object.freeze({ clave: '365', desde: 365, hasta: null }),
]);

function grupoDe(dias) {
  if (!Number.isInteger(dias)) return null;
  const g = GRUPOS.find(x => dias >= x.desde && (x.hasta === null || dias <= x.hasta));
  return g ? g.clave : null;
}

// Días calendario entre dos 'AAAA-MM-DD' (medianoches UTC: sin corrimientos por horario de verano).
const DIA = /^(\d{4})-(\d{2})-(\d{2})$/;
function medianoche(dia) {
  const m = DIA.exec(dia);
  if (!m) throw new Error(`Día inválido: ${dia}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}
function diasEntre(desde, hasta) {
  return Math.round((medianoche(hasta) - medianoche(desde)) / 86400000);
}

const mayorDia = (a, b) => (a === null ? b : b === null ? a : (b > a ? b : a));

/**
 * Reloj de un artículo: días desde su último movimiento (venta, salida interna, compra o traspaso recibido).
 * Si no hay movimiento, o es anterior a la historia cargada, no se presume más de lo cargado: `al_menos` y se cuenta
 * desde `historiaDesde`. Empate del mismo día: venta, salida interna, compra, traspaso.
 */
function relojArticulo({ mov, historiaDesde: desde, hoy }) {
  const ultima_venta = mayorDia(mov.venta_cliente ?? null, mov.venta_mostrador ?? null);
  const candidatos = [['venta', ultima_venta], ['salida_interna', mov.interna ?? null], ['compra', mov.compra ?? null],
    ['traspaso_entrada', mov.traspaso ?? null]];
  let ultimo = { tipo: null, fecha: null };
  for (const [tipo, fecha] of candidatos) {
    if (fecha !== null && (ultimo.fecha === null || fecha > ultimo.fecha)) ultimo = { tipo, fecha };
  }
  if (ultimo.fecha === null || (desde !== null && desde !== undefined && ultimo.fecha < desde)) {
    const dias_parado = desde === null || desde === undefined ? null : diasEntre(desde, hoy);
    return { dias_parado, al_menos: true, ultima_venta, ultimo_movimiento: ultimo };
  }
  return { dias_parado: diasEntre(ultimo.fecha, hoy), al_menos: false, ultima_venta, ultimo_movimiento: ultimo };
}

const SIN_MOVIMIENTO = Object.freeze({ venta_cliente: null, venta_mostrador: null, interna: null, compra: null, traspaso: null });
const acumulador = () => ({ articulos: 0, valor: 0n, articulos_sin_costo: 0 });
const cifra = a => ({ articulos: a.articulos, valor_centavos: a.valor.toString(), articulos_sin_costo: a.articulos_sin_costo });

// Valor desc (sin costo al final), luego días desc, luego art_id.
function ordenDetalle(a, b) {
  if (a.valor_centavos === null || b.valor_centavos === null) {
    if (a.valor_centavos !== b.valor_centavos) return a.valor_centavos === null ? 1 : -1;
  } else {
    const va = BigInt(a.valor_centavos);
    const vb = BigInt(b.valor_centavos);
    if (va !== vb) return va > vb ? -1 : 1;
  }
  if (a.dias_parado !== b.dias_parado) return b.dias_parado - a.dias_parado;
  return a.art_id < b.art_id ? -1 : a.art_id > b.art_id ? 1 : 0;
}

/**
 * Dinero parado de una tienda. `filas` = leerBaseInventario(id). Solo existencia > 0 y 90 días o más.
 * Un artículo sin costo o con IVA pendiente cuenta en `articulos` y en su contador, pero nunca suma centavos.
 * `sucursal` acepta `{ id, nombre }` (catálogo de sucursales) o `{ sucursal_id, nombre }`.
 */
function paradoDeTienda({ sqlite, filas, sucursal, ahora, criterio }) {
  const id = Number(sucursal.id ?? sucursal.sucursal_id);
  const hoy = fechaLocal(ahora);
  const desde = historiaDesde(sqlite, id, ahora);
  const movimientos = leerMovimientos(sqlite, id);
  const grupos = Object.fromEntries(GRUPOS.map(g => [g.clave, acumulador()]));
  const total = acumulador();
  let sin_costo = 0;
  let iva_pendiente = 0;
  const articulos = [];
  for (const fila of filas) {
    if (Number(fila.sucursal_id) !== id || BigInt(fila.existencia_diezmilesimas) <= 0n) continue;
    const reloj = relojArticulo({ mov: movimientos.get(fila.art_id) ?? SIN_MOVIMIENTO, historiaDesde: desde, hoy });
    const grupo = grupoDe(reloj.dias_parado);
    if (grupo === null) continue;
    const v = valuarArticulo(fila, criterio);
    const valuado = v.estado === 'valuado';
    for (const acc of [grupos[grupo], total]) {
      acc.articulos += 1;
      if (valuado) acc.valor += BigInt(v.valor_centavos);
      else acc.articulos_sin_costo += 1;
    }
    if (v.estado === 'sin_costo') sin_costo += 1;
    else if (v.estado === 'iva_pendiente') iva_pendiente += 1;
    articulos.push({
      art_id: fila.art_id, clave: fila.clave ?? null, descripcion: fila.descripcion ?? null, grupo,
      // Cantidades por HTTP viajan como texto (contrato del plan): la pantalla y el CSV solo aceptan texto.
      existencia_diezmilesimas: String(fila.existencia_diezmilesimas),
      costo_unitario_centavos: valuado ? v.unitario_centavos : null, valor_centavos: valuado ? v.valor_centavos : null,
      dias_parado: reloj.dias_parado, al_menos: reloj.al_menos, ultima_venta: reloj.ultima_venta,
      ultimo_movimiento: reloj.ultimo_movimiento,
    });
  }
  articulos.sort(ordenDetalle);
  return {
    sucursal_id: id, nombre: sucursal.nombre ?? null, historia_desde: desde,
    historia_corta: desde !== null && diasEntre(desde, hoy) < 365,
    traspasos_no_ubicados: traspasosNoUbicados(sqlite, id),
    grupos: Object.fromEntries(GRUPOS.map(g => [g.clave, cifra(grupos[g.clave])])),
    total: cifra(total), sin_costo, iva_pendiente, articulos,
  };
}

// --- Tarea 3: resumen del negocio y estado provisional (opción B, spec §6.3) ---

const SIN_CIFRA = Object.freeze({ articulos: null, valor_centavos: null, articulos_sin_costo: null });
const sinCifras = () => Object.fromEntries(GRUPOS.map(g => [g.clave, { ...SIN_CIFRA }]));

/**
 * De fase 2 solo se leen dos señales de frescura: `recorrido_incompleto` (motivos) y `frescura.vieja`. Su estado y su total
 * se ignoran a propósito: un artículo sin costo que NO está parado no vuelve provisional la cifra de dinero parado.
 */
function motivosDe(parado, fase2) {
  const motivos = [];
  if (fase2?.motivos?.includes('recorrido_incompleto')) motivos.push('recorrido_incompleto');
  if (fase2?.frescura?.vieja) motivos.push('vieja');
  if (parado.sin_costo > 0) motivos.push('sin_costo');
  if (parado.iva_pendiente > 0) motivos.push('iva_pendiente');
  return motivos;
}

function tiendaParada({ sqlite, filas, sucursal, ahora, criterio, fase2, conDetalle }) {
  const parado = paradoDeTienda({ sqlite, filas, sucursal, ahora, criterio });
  const { articulos, ...resto } = parado;
  const conExistencia = filas.some(f => BigInt(f.existencia_diezmilesimas) > 0n);
  let tienda;
  if (!filas.length) {
    tienda = { ...resto, grupos: sinCifras(), total: { ...SIN_CIFRA }, sin_costo: null, iva_pendiente: null,
      estado: 'sin_datos', motivos: ['sin_datos'] };
  } else if (parado.historia_desde === null && conExistencia) {
    tienda = { ...resto, grupos: null, total: null, sin_costo: null, iva_pendiente: null, estado: 'sin_historia', motivos: ['sin_historia'] };
  } else {
    const motivos = motivosDe(parado, fase2);
    tienda = { ...resto, estado: motivos.length ? 'provisional' : 'definitivo', motivos };
  }
  return conDetalle && tienda.grupos !== null && tienda.estado !== 'sin_datos' ? { ...tienda, articulos } : tienda;
}

/**
 * Resumen de dinero parado de todas las tiendas del negocio salvo MercadoLibre (virtual). CEDIS e Innotec entran.
 * `inventario` = repositorio de fase 2 (`leerBaseInventario`, `leerAgentes`). Solo lee.
 * Cada `valor_centavos` es la suma conocida; `estado` dice si es definitiva.
 */
function resumirParado({ sqlite, inventario, sucursales, ahora, criterio = CRITERIO_SICAR4, conDetalle = false }) {
  const tiendas = incluidasDe(sucursales).map(sucursal => tiendaDelResumen({ sqlite, inventario, sucursal, ahora, criterio,
    conDetalle }));
  return cerrarResumen(tiendas, ahora);
}

const cederHilo = () => new Promise(resolve => setImmediate(resolve));

/**
 * Lo mismo que resumirParado, pero calcula tienda por tienda y entre una y otra suelta el hilo (setImmediate): el servidor
 * atiende las cajas mientras tanto y ningún bloque dura más que una tienda. Las rutas usan esta.
 * Solo se cede ENTRE tiendas: cada tienda se lee entera dentro de su bloque (ver tiendaDelResumen).
 */
async function resumirParadoCediendo({ sqlite, inventario, sucursales, ahora, criterio = CRITERIO_SICAR4, conDetalle = false,
  ceder = cederHilo }) {
  const tiendas = [];
  for (const sucursal of incluidasDe(sucursales)) {
    await ceder();
    tiendas.push(tiendaDelResumen({ sqlite, inventario, sucursal, ahora, criterio, conDetalle }));
  }
  return cerrarResumen(tiendas, ahora);
}

const incluidasDe = sucursales => [...sucursales].filter(x => tipoDeTienda(Number(x.id ?? x.sucursal_id)) !== 'virtual')
  .map(x => ({ ...x, id: Number(x.id ?? x.sucursal_id) })).sort((a, b) => a.id - b.id);

/**
 * Una tienda se lee COMPLETA en un solo bloque síncrono y dentro de una transacción de lectura: existencias y costos,
 * agente/frescura (fase 2), movimientos, historia y traspasos no ubicados ven el mismo estado. Un lote del agente que llegue
 * mientras se cede entre tiendas cae antes o después de la tienda, nunca a la mitad (antes se mezclaban: existencia vieja
 * con movimientos nuevos daba cifras que no correspondían a ningún momento real).
 */
function tiendaDelResumen({ sqlite, inventario, sucursal, ahora, criterio, conDetalle }) {
  const leer = () => {
    const filas = inventario.leerBaseInventario(sucursal.id);
    const agentes = inventario.leerAgentes().filter(a => Number(a.sucursal_id) === sucursal.id);
    const fase2 = resumirInventario({ sucursales: [sucursal], filas, agentes, ahora, criterioConfirmado: criterio }).tiendas[0];
    return tiendaParada({ sqlite, filas, sucursal, ahora, criterio, fase2, conDetalle });
  };
  return sqlite.inTransaction ? leer() : sqlite.transaction(leer)();
}

function cerrarResumen(tiendas, ahora) {
  const conDatos = tiendas.filter(x => x.grupos !== null && x.estado !== 'sin_datos');
  const sumar = cifras => {
    if (!conDatos.length) return { ...SIN_CIFRA };
    return cifras.reduce((acc, c) => ({ articulos: acc.articulos + c.articulos,
      valor_centavos: (BigInt(acc.valor_centavos) + BigInt(c.valor_centavos)).toString(),
      articulos_sin_costo: acc.articulos_sin_costo + c.articulos_sin_costo }), { articulos: 0, valor_centavos: '0', articulos_sin_costo: 0 });
  };
  const pendientes = tiendas.filter(x => x.estado !== 'definitivo').map(x => x.sucursal_id);
  return {
    fecha: fechaLocal(ahora), calculado_en: ahora.toISOString(), tiendas,
    total: {
      grupos: Object.fromEntries(GRUPOS.map(g => [g.clave, sumar(conDatos.map(x => x.grupos[g.clave]))])),
      ...sumar(conDatos.map(x => x.total)),
      estado: tiendas.length > 0 && pendientes.length === 0 ? 'definitivo' : 'provisional', pendientes,
      traspasos_no_ubicados: tiendas.reduce((n, x) => n + x.traspasos_no_ubicados, 0),
    },
  };
}

module.exports = {
  SQL_MOVIMIENTOS, leerMovimientos, historiaDesde, traspasosNoUbicados,
  GRUPOS, grupoDe, diasEntre, relojArticulo, paradoDeTienda, resumirParado, resumirParadoCediendo,
};
