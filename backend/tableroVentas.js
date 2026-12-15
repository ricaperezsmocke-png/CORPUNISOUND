/**
 * Tablero del Negocio — ventas, crecimiento y utilidad por tienda (plan 2026-12-10, tareas 5 a 7).
 *
 * Todo se calcula al consultar y no escribe nada. La cifra de ventas es la MISMA de Objetivos (ventaSicarTienda):
 * cliente real + mostrador, vigentes, sin internas. Importes en centavos como texto; lo desconocido es null, nunca 0.
 * Un periodo vacío solo es cero real con historia previa y recepción del agente que certifique el periodo.
 */
const { ventaSicarTienda, rangoDelMes, NO_INTERNA } = require('./sicarVentaReal');
const { fechaLocal } = require('./fechas');
const { tipoDeTienda } = require('./tableroInventario');

const LEYENDA = 'sin restar devoluciones';
const UMBRAL_HORAS = 36;

// ── Fechas (texto local AAAA-MM-DD; límites [desde, hasta)) ────────────────────────────────────────────────────
const diasDelMes = mes => new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).getUTCDate();
function moverMes(mes, delta) {
  const total = Number(mes.slice(0, 4)) * 12 + Number(mes.slice(5, 7)) - 1 + delta;
  return `${String(Math.floor(total / 12)).padStart(4, '0')}-${String((total % 12) + 1).padStart(2, '0')}`;
}
// Del día 1 al día `dia` inclusive; un día que el mes no tiene se recorta a su último día.
function hastaElDia(mes, dia) {
  const ultimo = Math.min(dia, diasDelMes(mes));
  if (ultimo === diasDelMes(mes)) return rangoDelMes(mes);
  return { desde: `${mes}-01`, hasta: `${mes}-${String(ultimo + 1).padStart(2, '0')}` };
}
const mesDeHoy = ahora => fechaLocal(ahora).slice(0, 7);

function periodosVentas(mes, ahora) {
  const hoy = fechaLocal(ahora);
  const parcial = mes === hoy.slice(0, 7);
  const diaCorte = parcial ? Number(hoy.slice(8, 10)) : null;
  const periodo = m => (parcial ? hastaElDia(m, diaCorte) : rangoDelMes(m));
  return { mes, ...rangoDelMes(mes), parcial, dia_corte: diaCorte,
    actual: periodo(mes), anterior: periodo(moverMes(mes, -1)), anual: periodo(moverMes(mes, -12)) };
}

// ── Aritmética exacta ────────────────────────────────────────────────────────────────────────────────────────
// Porcentaje con dos decimales, medio hacia arriba (sobre el valor absoluto); null si la base no es positiva.
function porcentajeTexto(numerador, denominador) {
  if (denominador <= 0n) return null;
  const negativo = numerador < 0n;
  const absoluto = negativo ? -numerador : numerador;
  const centesimas = (absoluto * 20000n / denominador + 1n) / 2n;
  const texto = centesimas.toString().padStart(3, '0');
  return `${negativo && centesimas > 0n ? '-' : ''}${texto.slice(0, -2)}.${texto.slice(-2)}`;
}
const divisionRedondeada = (a, b) => (2n * a + b) / (2n * b);
const texto = v => (v === null ? null : v.toString());

// ── Lectura por tienda ────────────────────────────────────────────────────────────────────────────────────────
const SQL_OBSERVADO = `SELECT EXISTS (SELECT 1 FROM sicar_ventas v
  WHERE v.sucursal_id=@suc AND v.estado='vigente' AND v.fecha_local >= @desde AND v.fecha_local < @hasta AND ${NO_INTERNA('v')})
  OR EXISTS (SELECT 1 FROM sicar_ventas_mostrador
    WHERE sucursal_id=@suc AND estado='vigente' AND fecha_local >= @desde AND fecha_local < @hasta) AS hay`;
const SQL_PRIMERA = `SELECT MIN(f) AS primera, MAX(primera_mostrador) AS primera_mostrador FROM (
  SELECT MIN(v.fecha_local) AS f, NULL AS primera_mostrador FROM sicar_ventas v
    WHERE v.sucursal_id=@suc AND v.estado='vigente' AND ${NO_INTERNA('v')}
  UNION ALL SELECT MIN(CASE WHEN estado='vigente' THEN fecha_local END), MIN(fecha_local)
    FROM sicar_ventas_mostrador WHERE sucursal_id=@suc)`;

function contextoTienda(sqlite, sucursalId, ahora) {
  const primeras = sqlite.prepare(SQL_PRIMERA).get({ suc: sucursalId });
  const primeraFecha = primeras.primera ?? null;
  // El mostrador se carga por meses completos (el agente arranca el 1 de enero de 2025): cuenta desde el día 1 del mes
  // de su primera venta, no desde su hora, para no perder el mes en que empieza.
  const primeraMostrador = primeras.primera_mostrador ? `${String(primeras.primera_mostrador).slice(0, 7)}-01T00:00:00` : null;
  const agente = sqlite.prepare('SELECT ultima_recepcion FROM sicar_tiendas WHERE sucursal_id=?').get(sucursalId);
  return { primeraFecha, primeraMostrador, agente, ahora };
}

function esCeroReal({ desde, hasta }, { primeraFecha, primeraMostrador, agente, ahora }) {
  if (!agente || primeraFecha === null || !(primeraFecha < `${desde}T00:00:00`)) return false;
  if (primeraMostrador === null || primeraMostrador > `${desde}T00:00:00`) return false;
  const recepcion = agente.ultima_recepcion ? new Date(agente.ultima_recepcion) : null;
  if (!recepcion || !Number.isFinite(recepcion.getTime()) || recepcion > ahora) return false;
  const hoy = fechaLocal(ahora);
  if (desde <= hoy && hoy < hasta) {
    const edad = ahora.getTime() - recepcion.getTime();
    return edad >= 0 && edad <= UMBRAL_HORAS * 3600000;
  }
  // `hasta` es medianoche local exclusiva: comparar días locales respeta la zona incluso en historia con horario de verano.
  return hasta <= hoy && fechaLocal(recepcion) >= hasta;
}

const sinMostradorCargado = (periodo, contexto) =>
  contexto.primeraMostrador === null || `${periodo.desde}T00:00:00` < contexto.primeraMostrador;

// Misma certificación de cero para mes oficial, tramos de comparación y serie.
function ventaDelPeriodo(sqlite, sucursalId, { desde, hasta }, contexto) {
  const observado = !!sqlite.prepare(SQL_OBSERVADO).get({ suc: sucursalId, desde, hasta }).hay;
  if (!observado && esCeroReal({ desde, hasta }, contexto)) {
    return { observado: true, ceroReal: true, venta: 0n, numero: 0n, cliente: 0n, mostrador: 0n, motivo: null };
  }
  if (!observado) return { observado, venta: null, numero: null, cliente: null, mostrador: null, motivo: null };
  const v = ventaSicarTienda(sqlite, { sucursal_id: sucursalId, desde, hasta });
  return { observado, venta: BigInt(v.venta_centavos), numero: BigInt(v.ventas), cliente: BigInt(v.cliente_centavos),
    mostrador: BigInt(v.mostrador_centavos), motivo: v.motivo };
}
const ticketDe = p => (p.observado && p.numero > 0n ? divisionRedondeada(p.venta, p.numero) : null);

// Estado de una comparación: sin datos del periodo actual, sin historia antes de la referencia, o cifra comparable.
function estadoComparacion({ actualObservado, primeraFecha, referencia }) {
  if (!actualObservado) return 'sin_datos';
  if (primeraFecha === null || !(primeraFecha < referencia.desde)) return 'sin_historia';
  return null;
}

// Mismas reglas para importe, número de ventas y ticket. `formato` convierte el BigInt a la salida de cada medida.
function comparacion({ estado, periodo, actual, referencia, sufijo }) {
  const campos = (ref, cambio, pct) => ({ [`referencia${sufijo}`]: ref, [`cambio${sufijo}`]: cambio, porcentaje: pct });
  const base = { desde: periodo.desde, hasta: periodo.hasta };
  if (estado) return { ...base, estado, ...campos(null, null, null) };
  if (referencia === null || actual === null) return { ...base, estado: 'sin_referencia', ...campos(null, null, null) };
  const cambio = actual - referencia;
  return { ...base, estado: referencia > 0n ? 'comparable' : 'referencia_cero',
    ...campos(referencia, cambio, porcentajeTexto(cambio, referencia)) };
}
const comoCentavos = c => ({ ...c, referencia_centavos: texto(c.referencia_centavos), cambio_centavos: texto(c.cambio_centavos) });
// Peso del descuento: comparación en puntos porcentuales entre los % ya redondeados (lo que se ve en pantalla cuadra).
// `actual` y `referencia` son { importe, descuento } en BigInt, o null si no se leyó.
const centesimas = pct => BigInt(pct.replace('.', ''));
function puntosTexto(c) {
  const absoluto = (c < 0n ? -c : c).toString().padStart(3, '0');
  return `${c < 0n ? '-' : ''}${absoluto.slice(0, -2)}.${absoluto.slice(-2)}`;
}
function comparacionDescuento({ estado, periodo, actual, referencia }) {
  const base = { desde: periodo.desde, hasta: periodo.hasta };
  const vacia = e => ({ ...base, estado: e, referencia_porcentaje: null, cambio_puntos: null });
  if (estado) return vacia(estado);
  const pctActual = actual ? porcentajeDescuento(actual.descuento, actual.importe) : null;
  const pctReferencia = referencia ? porcentajeDescuento(referencia.descuento, referencia.importe) : null;
  if (pctActual === null || pctReferencia === null) return vacia('sin_referencia');
  return { ...base, estado: 'comparable', referencia_porcentaje: pctReferencia,
    cambio_puntos: puntosTexto(centesimas(pctActual) - centesimas(pctReferencia)) };
}
const comoNumero = c => ({ ...c, referencia: c.referencia === null ? null : Number(c.referencia),
  cambio: c.cambio === null ? null : Number(c.cambio) });

function resumirTienda(sqlite, sucursal, periodos, ahora) {
  const id = sucursal.sucursal_id;
  const contexto = contextoTienda(sqlite, id, ahora);
  const { primeraFecha } = contexto;
  const oficial = ventaDelPeriodo(sqlite, id, rangoDelMes(periodos.mes), contexto);
  const actual = periodos.parcial ? ventaDelPeriodo(sqlite, id, periodos.actual, contexto) : oficial;
  const utilidad = acumularUtilidad(sqlite, { sucursal_id: id, ...rangoDelMes(periodos.mes) });
  const pesoDe = rango => ({ importe: rango.importe, descuento: rango.descuento });
  const descActual = actual.observado
    ? pesoDe(periodos.parcial ? acumularUtilidad(sqlite, { sucursal_id: id, ...periodos.actual }).a : utilidad.a) : null;
  const comparaciones = {}, numero = {}, ticket = {}, descuento = {}, crudas = {};
  for (const clave of ['anterior', 'anual']) {
    const periodo = periodos[clave];
    let estado = estadoComparacion({ actualObservado: actual.observado, primeraFecha, referencia: periodo });
    if (!estado && (sinMostradorCargado(periodos.actual, contexto) || sinMostradorCargado(periodo, contexto))) {
      estado = 'sin_referencia';
    }
    const ref = estado ? null : ventaDelPeriodo(sqlite, id, periodo, contexto);
    if (!estado && !ref.observado) estado = 'sin_datos';
    const refVenta = estado ? null : ref.venta;
    const refNumero = estado ? null : ref.numero;
    const refDesc = estado ? null : pesoDe(acumularUtilidad(sqlite, { sucursal_id: id, ...periodo }).a);
    crudas[clave] = { estado, periodo, actual, refVenta, refNumero, descActual, refDesc };
    descuento[clave] = comparacionDescuento({ estado, periodo, actual: descActual, referencia: refDesc });
    comparaciones[clave] = comoCentavos(comparacion({ estado, periodo, actual: actual.venta, referencia: refVenta, sufijo: '_centavos' }));
    numero[clave] = comoNumero(comparacion({ estado, periodo, actual: actual.numero, referencia: refNumero, sufijo: '' }));
    ticket[clave] = comoCentavos(comparacion({ estado, periodo, actual: ticketDe(actual),
      referencia: ref && refNumero > 0n ? divisionRedondeada(refVenta, refNumero) : null, sufijo: '_centavos' }));
  }
  const avisos = oficial.observado && oficial.motivo ? [oficial.motivo] : [];
  const pagos = acumularPagos(sqlite, { sucursal_id: id, ...rangoDelMes(periodos.mes) });
  return {
    tienda: {
      sucursal_id: id, nombre: sucursal.nombre, estado: oficial.observado ? 'con_datos' : 'sin_datos', avisos,
      venta_centavos: texto(oficial.venta), cliente_centavos: texto(oficial.cliente), mostrador_centavos: texto(oficial.mostrador),
      numero_ventas: oficial.numero === null ? null : Number(oficial.numero), ticket_promedio_centavos: texto(ticketDe(oficial)),
      primera_fecha: primeraFecha, comparaciones, comparaciones_numero_ventas: numero, comparaciones_ticket: ticket,
      comparaciones_descuento: descuento, utilidad: consultarUtilidadDe(utilidad), pagos: consultarPagosDe(pagos),
    },
    oficial, crudas, utilidad: utilidad.a, pagos,
  };
}

// ── Utilidad bruta con costo congelado (tarea 6) ─────────────────────────────────────────────────────────────
// Misma población que ventaSicarTienda: cliente no interno vigente + mostrador vigente. LEFT JOIN para no perder faltantes.
const SQL_RENGLONES = `
  SELECT d.importe_centavos AS importe, d.descuento_centavos AS descuento, d.cantidad,
    c.costo_unitario_centavos AS unitario, c.motivo, (c.sucursal_id IS NULL) AS sin_fila
  FROM sicar_ventas v JOIN sicar_detalles d ON d.sucursal_id=v.sucursal_id AND d.ven_id=v.ven_id
  LEFT JOIN sicar_ventas_costos c ON c.sucursal_id=d.sucursal_id AND c.ven_id=d.ven_id AND c.art_id=d.art_id
  WHERE v.sucursal_id=@suc AND v.estado='vigente' AND v.fecha_local >= @desde AND v.fecha_local < @hasta AND ${NO_INTERNA('v')}
  UNION ALL
  SELECT d.importe_centavos, d.descuento_centavos, d.cantidad, c.costo_unitario_centavos, c.motivo, (c.sucursal_id IS NULL)
  FROM sicar_ventas_mostrador v JOIN sicar_detalles_mostrador d ON d.sucursal_id=v.sucursal_id AND d.ven_id=v.ven_id
  LEFT JOIN sicar_ventas_costos c ON c.sucursal_id=d.sucursal_id AND c.ven_id=d.ven_id AND c.art_id=d.art_id
  WHERE v.sucursal_id=@suc AND v.estado='vigente' AND v.fecha_local >= @desde AND v.fecha_local < @hasta`;
const SQL_CABECERAS = `
  SELECT v.ven_id, 'cliente' AS origen, v.total_centavos AS total, v.cuadra,
    NOT EXISTS (SELECT 1 FROM sicar_detalles d WHERE d.sucursal_id=v.sucursal_id AND d.ven_id=v.ven_id) AS sin_detalle,
    (SELECT COALESCE(SUM(d.importe_centavos), 0) FROM sicar_detalles d WHERE d.sucursal_id=v.sucursal_id AND d.ven_id=v.ven_id) AS detalles
  FROM sicar_ventas v
  WHERE v.sucursal_id=@suc AND v.estado='vigente' AND v.fecha_local >= @desde AND v.fecha_local < @hasta AND ${NO_INTERNA('v')}
  UNION ALL
  SELECT v.ven_id, 'mostrador', v.total_centavos, NULL,
    NOT EXISTS (SELECT 1 FROM sicar_detalles_mostrador d WHERE d.sucursal_id=v.sucursal_id AND d.ven_id=v.ven_id),
    (SELECT COALESCE(SUM(d.importe_centavos), 0) FROM sicar_detalles_mostrador d WHERE d.sucursal_id=v.sucursal_id AND d.ven_id=v.ven_id)
  FROM sicar_ventas_mostrador v
  WHERE v.sucursal_id=@suc AND v.estado='vigente' AND v.fecha_local >= @desde AND v.fecha_local < @hasta
  ORDER BY 2, 1`;
const TOLERANCIA_DIFERENCIA = 100n; // $1.00 por redondeos de SICAR
const CANTIDAD = /^(-?)(\d+)(?:\.(\d{1,4}))?$/;

// Costo del renglón = unitario congelado × cantidad, redondeado medio hacia arriba (lejos de cero) DESPUÉS de multiplicar.
function costoRenglon(unitario, cantidad) {
  const p = typeof cantidad === 'string' ? CANTIDAD.exec(cantidad) : null;
  if (!p) return null;
  const diezmilesimas = BigInt(p[2] + (p[3] ?? '').padEnd(4, '0'));
  const absoluto = (2n * BigInt(unitario) * diezmilesimas + 10000n) / 20000n;
  return p[1] === '-' ? -absoluto : absoluto;
}

function estadoUtilidad({ conCosto, sinCosto, hayVentas, hayDiferencias }) {
  if (!hayVentas && !conCosto && !sinCosto) return 'sin_ventas';
  if (!conCosto) return sinCosto ? 'sin_costos' : 'sin_detalle';
  return sinCosto || hayDiferencias ? 'incompleta' : 'completa';
}

function salidaUtilidad(a) {
  const conCosto = a.renglones_con > 0;
  return {
    estado: a.estado, utilidad_centavos: conCosto ? texto(a.vendidoCon - a.costo) : null, costo_centavos: conCosto ? texto(a.costo) : null,
    vendido_con_costo_centavos: texto(a.vendidoCon), vendido_sin_costo_centavos: texto(a.vendidoSin),
    renglones_con_costo: a.renglones_con, renglones_sin_costo: a.renglones_sin,
    margen_porcentaje: conCosto ? porcentajeTexto(a.vendidoCon - a.costo, a.vendidoCon) : null,
    cobertura_porcentaje: porcentajeTexto(a.vendidoCon, a.ventaOficial),
  };
}
// % de descuento sobre el precio antes de descontar (importe + descuento). Única definición: tienda, total y comparaciones.
const porcentajeDescuento = (descuento, importe) => porcentajeTexto(descuento, importe + descuento);
const pesoDescuento = (descuento, importe) => ({ descuento_centavos: texto(descuento), descuento_porcentaje: porcentajeDescuento(descuento, importe) });

function acumularUtilidad(sqlite, { sucursal_id, desde, hasta }) {
  const params = { suc: sucursal_id, desde, hasta };
  const a = { costo: 0n, vendidoCon: 0n, vendidoSin: 0n, renglones_con: 0, renglones_sin: 0, importe: 0n, descuento: 0n, ventaOficial: 0n };
  const motivos = new Map();
  for (const r of sqlite.prepare(SQL_RENGLONES).all(params)) {
    const importe = BigInt(r.importe);
    a.importe += importe;
    a.descuento += BigInt(r.descuento);
    const costo = r.unitario === null ? null : costoRenglon(r.unitario, r.cantidad);
    if (costo !== null) {
      a.costo += costo;
      a.vendidoCon += importe;
      a.renglones_con++;
      continue;
    }
    // Sin fila: venta anterior a los costos (o restaurada); se informa al consultar, nunca se escribe ni se toma como cero.
    const motivo = r.sin_fila ? 'anterior_a_costos' : (r.motivo ?? 'cantidad_invalida');
    const m = motivos.get(motivo) ?? { motivo, renglones: 0, vendido: 0n };
    m.renglones++;
    m.vendido += importe;
    motivos.set(motivo, m);
    a.vendidoSin += importe;
    a.renglones_sin++;
  }
  const cabeceras = sqlite.prepare(SQL_CABECERAS).all(params);
  const sinDetalle = cabeceras.filter(c => c.sin_detalle);
  if (sinDetalle.length) motivos.set('sin_detalle', {
    motivo: 'sin_detalle', renglones: 0, ventas: sinDetalle.length, vendido: sumar(sinDetalle.map(c => BigInt(c.total))),
  });
  a.ventaOficial = sumar(cabeceras.map(c => BigInt(c.total)));
  const diferencias = cabeceras.map(c => ({ c, diferencia: BigInt(c.total) - BigInt(c.detalles) }))
    .filter(({ diferencia }) => (diferencia < 0n ? -diferencia : diferencia) > TOLERANCIA_DIFERENCIA)
    .map(({ c, diferencia }) => ({ ven_id: c.ven_id, origen: c.origen, total_centavos: String(c.total), detalles_centavos: String(c.detalles),
      diferencia_centavos: texto(diferencia), cuadra: c.cuadra === null ? null : c.cuadra === 1 }));
  a.estado = estadoUtilidad({ conCosto: a.renglones_con > 0, sinCosto: a.renglones_sin > 0, hayVentas: cabeceras.length > 0,
    hayDiferencias: diferencias.length > 0 || sinDetalle.length > 0 });
  return { a, motivos: [...motivos.values()].sort((x, y) => (x.motivo < y.motivo ? -1 : 1)), diferencias };
}

function consultarUtilidadTienda(sqlite, rango) {
  return consultarUtilidadDe(acumularUtilidad(sqlite, rango));
}
function consultarUtilidadDe({ a, motivos, diferencias }) {
  return { ...salidaUtilidad(a), motivos: motivos.map(m => ({ motivo: m.motivo, renglones: m.renglones,
    ...(m.ventas === undefined ? {} : { ventas: m.ventas }), vendido_centavos: texto(m.vendido) })),
    diferencias, ...pesoDescuento(a.descuento, a.importe) };
}

// Total: suma lo conocido; solo es completa si todas las tiendas lo son (o no vendieron) y ninguna quedó sin datos.
function totalUtilidad(acumulados, tiendasSinDatos) {
  const t = { costo: 0n, vendidoCon: 0n, vendidoSin: 0n, renglones_con: 0, renglones_sin: 0, importe: 0n, descuento: 0n, ventaOficial: 0n };
  for (const a of acumulados) for (const k of Object.keys(t)) t[k] += a[k];
  const estados = acumulados.map(a => a.estado);
  const completa = tiendasSinDatos === 0 && estados.includes('completa') && estados.every(e => e === 'completa' || e === 'sin_ventas');
  // Si no es completa, nunca se presenta como tal: con algo de costo es "incompleta"; sin costo, "sin_costos" o "sin_detalle".
  t.estado = completa ? 'completa' : estadoUtilidad({ conCosto: t.renglones_con > 0, sinCosto: t.renglones_sin > 0,
    hayVentas: estados.some(e => e !== 'sin_ventas'), hayDiferencias: true });
  if (tiendasSinDatos === acumulados.length) t.estado = 'sin_datos';
  return { ...salidaUtilidad(t), ...pesoDescuento(t.descuento, t.importe) };
}

// ── Dinero que entró por forma de pago (tarea 7) ─────────────────────────────────────────────────────────────
// Solo `calculado` de los pagos del corte; nunca lo contado ni el retiro. Los IDs se devuelven tal cual: el nombre lo pone
// la pantalla con nombreFormaPago. Incluye abonos y anticipos, así que no cuadra al centavo con las ventas.
const SQL_CORTES = `SELECT COUNT(*) AS n FROM sicar_cortes WHERE sucursal_id=@suc AND fecha_local >= @desde AND fecha_local < @hasta`;
const SQL_PAGOS = `SELECT p.tpa_id, SUM(p.calculado_centavos) AS calculado FROM sicar_cortes c
  JOIN sicar_cortes_pagos p ON p.sucursal_id=c.sucursal_id AND p.cor_id=c.cor_id
  WHERE c.sucursal_id=@suc AND c.fecha_local >= @desde AND c.fecha_local < @hasta
  GROUP BY p.tpa_id ORDER BY CAST(p.tpa_id AS INTEGER), p.tpa_id`;

function salidaPagos(formas, total) {
  if (total === null || total <= 0n) {
    return formas.map(([tpa_id, calculado]) => ({ tpa_id, calculado_centavos: texto(calculado), porcentaje: null }));
  }
  // Restos mayores; empates por el orden estable de tpa_id. Piso matemático también para cobros negativos.
  const partes = formas.map(([tpa_id, calculado], orden) => {
    const numerador = calculado * 10000n;
    const base = numerador / total - (numerador % total < 0n ? 1n : 0n);
    return { tpa_id, calculado, orden, base, resto: numerador - base * total };
  });
  let faltan = 10000n - sumar(partes.map(p => p.base));
  const prioridad = [...partes].sort((a, b) => a.resto === b.resto ? a.orden - b.orden : a.resto > b.resto ? -1 : 1);
  for (const p of prioridad) {
    if (faltan === 0n) break;
    p.base++;
    faltan--;
  }
  return partes.map(p => ({ tpa_id: p.tpa_id, calculado_centavos: texto(p.calculado), porcentaje: puntosTexto(p.base) }));
}

function acumularPagos(sqlite, { sucursal_id, desde, hasta }) {
  const params = { suc: sucursal_id, desde, hasta };
  const cortes = sqlite.prepare(SQL_CORTES).get(params).n;
  const formas = sqlite.prepare(SQL_PAGOS).all(params).map(f => [f.tpa_id, BigInt(f.calculado)]);
  return { cortes, formas, total: cortes ? sumar(formas.map(([, v]) => v)) : null };
}

function consultarPagosTienda(sqlite, rango) {
  return consultarPagosDe(acumularPagos(sqlite, rango));
}
function consultarPagosDe({ cortes, formas, total }) {
  if (!cortes) return { estado: 'sin_datos', cortes: 0, total_centavos: null, formas: [] };
  return { estado: 'con_datos', cortes, total_centavos: texto(total), formas: salidaPagos(formas, total) };
}

// Total: suma de lo conocido; si alguna tienda no tiene cortes en el periodo, el total es parcial y dice cuáles faltan.
function totalPagos(resumenes) {
  const conCortes = resumenes.filter(r => r.pagos.cortes > 0);
  const faltantes = resumenes.filter(r => r.pagos.cortes === 0).map(r => r.tienda.sucursal_id);
  if (!conCortes.length) return { estado: 'sin_datos', cortes: 0, total_centavos: null, tiendas_sin_cortes: faltantes, formas: [] };
  const porForma = new Map();
  for (const r of conCortes) for (const [tpa, v] of r.pagos.formas) porForma.set(tpa, (porForma.get(tpa) ?? 0n) + v);
  const formas = [...porForma].sort(([a], [b]) => (Number(a) - Number(b)) || (a < b ? -1 : a > b ? 1 : 0));
  const total = sumar(conCortes.map(r => r.pagos.total));
  return { estado: faltantes.length ? 'parcial' : 'completo', cortes: conCortes.reduce((n, r) => n + r.pagos.cortes, 0),
    total_centavos: texto(total), tiendas_sin_cortes: faltantes, formas: salidaPagos(formas, total) };
}

// Tiendas con agente SICAR (sicar_tiendas), sin MercadoLibre; el nombre sale del catálogo de sucursales.
function tiendasSicar(sqlite, sucursales) {
  const nombres = new Map((sucursales || []).map(s => [Number(s.id), s.nombre ?? null]));
  return sqlite.prepare('SELECT sucursal_id FROM sicar_tiendas ORDER BY sucursal_id').all()
    .map(r => Number(r.sucursal_id)).filter(id => tipoDeTienda(id) !== 'virtual')
    .map(id => ({ sucursal_id: id, nombre: nombres.get(id) ?? null }));
}

const sumar = valores => valores.reduce((n, v) => n + v, 0n);

// Comparación global: solo si TODAS las tiendas tienen referencia utilizable; se calcula sobre sumas, nunca promediando %.
function compararTotal(resumenes, clave, medida) {
  const crudas = resumenes.map(r => r.crudas[clave]);
  const periodo = crudas[0].periodo;
  const estados = crudas.map(c => c.estado);
  const estado = ['sin_historia', 'sin_datos', 'sin_referencia'].find(e => estados.includes(e)) ?? null;
  const actual = estado ? null : sumar(crudas.map(c => c.actual[medida]));
  const referencia = estado ? null : sumar(crudas.map(c => (medida === 'venta' ? c.refVenta : c.refNumero)));
  return { estado, periodo, actual, referencia };
}

// Descuento global: sobre sumas de importe y descuento de todas las tiendas, con el mismo estado que la venta global.
function compararDescuentoTotal(resumenes, clave) {
  const { estado, periodo } = compararTotal(resumenes, clave, 'venta');
  if (estado) return comparacionDescuento({ estado, periodo });
  const sumarPeso = lista => ({ importe: sumar(lista.map(p => p?.importe ?? 0n)), descuento: sumar(lista.map(p => p?.descuento ?? 0n)) });
  const crudas = resumenes.map(r => r.crudas[clave]);
  return comparacionDescuento({ estado, periodo, actual: sumarPeso(crudas.map(c => c.descActual)), referencia: sumarPeso(crudas.map(c => c.refDesc)) });
}

function resumirTotal(resumenes) {
  if (!resumenes.length) return null;
  const conDatos = resumenes.filter(r => r.oficial.observado);
  const sinDatos = resumenes.filter(r => !r.oficial.observado).map(r => r.tienda.sucursal_id);
  const subtotal = conDatos.length ? sumar(conDatos.map(r => r.oficial.venta)) : null;
  const subtotalNumero = conDatos.length ? sumar(conDatos.map(r => r.oficial.numero)) : null;
  const completo = sinDatos.length === 0;
  const venta = completo ? subtotal : null;
  const numero = completo ? subtotalNumero : null;
  const comparaciones = {}, numeroComp = {}, ticketComp = {}, descuentoComp = {};
  for (const clave of ['anterior', 'anual']) {
    descuentoComp[clave] = compararDescuentoTotal(resumenes, clave);
    const v = compararTotal(resumenes, clave, 'venta');
    const n = compararTotal(resumenes, clave, 'numero');
    comparaciones[clave] = comoCentavos(comparacion({ ...v, sufijo: '_centavos' }));
    numeroComp[clave] = comoNumero(comparacion({ ...n, sufijo: '' }));
    const ticketActual = v.actual !== null && n.actual > 0n ? divisionRedondeada(v.actual, n.actual) : null;
    const ticketRef = v.referencia !== null && n.referencia > 0n ? divisionRedondeada(v.referencia, n.referencia) : null;
    ticketComp[clave] = comoCentavos(comparacion({ estado: v.estado, periodo: v.periodo, actual: ticketActual, referencia: ticketRef,
      sufijo: '_centavos' }));
  }
  return {
    venta_centavos: texto(venta), subtotal_centavos: texto(subtotal), tiendas_sin_datos: sinDatos,
    numero_ventas: numero === null ? null : Number(numero),
    ticket_promedio_centavos: venta !== null && numero > 0n ? texto(divisionRedondeada(venta, numero)) : null,
    comparaciones, comparaciones_numero_ventas: numeroComp, comparaciones_ticket: ticketComp,
    comparaciones_descuento: descuentoComp,
    utilidad: totalUtilidad(resumenes.map(r => r.utilidad), sinDatos.length), pagos: totalPagos(resumenes),
  };
}

function consultarVentasMes(sqlite, { mes, ahora, sucursales }) {
  const periodos = periodosVentas(mes ?? mesDeHoy(ahora), ahora);
  const resumenes = tiendasSicar(sqlite, sucursales).map(s => resumirTienda(sqlite, s, periodos, ahora));
  return {
    mes: periodos.mes, desde: periodos.desde, hasta: periodos.hasta, parcial: periodos.parcial, dia_corte: periodos.dia_corte,
    periodos: { actual: periodos.actual, anterior: periodos.anterior, anual: periodos.anual },
    consultado_en: ahora.toISOString(), leyenda: LEYENDA,
    tiendas: resumenes.map(r => r.tienda), total: resumirTotal(resumenes),
  };
}

// Serie mensual inclusiva [desde, hasta]: sin datos o sin mostrador se dibujan como huecos; cero válido → '0'.
function consultarSerieVentas(sqlite, { desde, hasta, ahora, sucursales }) {
  const meses = [];
  for (let m = desde; m <= hasta; m = moverMes(m, 1)) meses.push(m);
  const actual = mesDeHoy(ahora);
  const tiendas = tiendasSicar(sqlite, sucursales);
  const series = tiendas.map(t => {
    const contexto = contextoTienda(sqlite, t.sucursal_id, ahora);
    return { sucursal_id: t.sucursal_id, puntos: meses.map(mes => {
      const periodo = rangoDelMes(mes);
      const p = ventaDelPeriodo(sqlite, t.sucursal_id, periodo, contexto);
      const estado = sinMostradorCargado(periodo, contexto) ? 'sin_mostrador' : !p.observado ? 'sin_datos' : 'con_datos';
      return { mes, venta_centavos: texto(p.venta), estado, parcial: mes === actual };
    }) };
  });
  return { meses, tiendas, series };
}

module.exports = {
  periodosVentas, consultarVentasMes, consultarSerieVentas, consultarUtilidadTienda, consultarPagosTienda, moverMes, porcentajeTexto,
  contextoTienda,
  LEYENDA,
};
