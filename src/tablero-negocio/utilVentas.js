/**
 * utilVentas.js — Cómo se presentan las ventas, la utilidad y el dinero por forma de pago del Tablero del Negocio.
 *
 * Sin JSX a propósito, para probarlo con `node --test`. Las cifras las calcula el SERVIDOR (backend/tableroVentas.js):
 * aquí solo se les pone texto. Reglas que esta capa no puede romper:
 *  - Lo desconocido viaja como null y se queda null: jamás se pinta como $0.00 ni se exporta como 0.
 *  - Una utilidad incompleta se rotula «parcial» y en el CSV va en su propia columna, nunca en la definitiva.
 *  - Centavos llegan como texto exacto y se formatean con BigInt; Number solo para dibujar la gráfica.
 */
import { pesosDeCentavos } from "./utilInventario.js";
import { nombreFormaPago } from "../sicar/cortesSicar.js";
import { ENCABEZADOS_CSV_GASTOS, celdasCSVGastos, celdasCSVGastosTotal } from "./utilGastos.js";

const ENTERO = /^-?\d+$/;
const esEntero = (v) => typeof v === "string" && ENTERO.test(v);
const miles = (digitos) => digitos.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

export const ROTULO_UTILIDAD = "Utilidad bruta (con IVA)";
const MESES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre",
  "Diciembre"];
const MESES_CORTOS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
// Las ocho formas de pago de SICAR (src/sicar/cortesSicar.js), en su orden.
const FORMAS_SICAR = ["1", "2", "3", "4", "5", "6", "7", "8"];

/** "2026-12" → "Diciembre 2026". */
export function nombreMes(mes) {
  const m = typeof mes === "string" ? /^(\d{4})-(\d{2})$/.exec(mes) : null;
  return m ? `${MESES[Number(m[2]) - 1]} ${m[1]}` : "—";
}
const mesCorto = (mes) => `${MESES_CORTOS[Number(mes.slice(5, 7)) - 1]} ${mes.slice(2, 4)}`;

/** Pesos como texto decimal para el CSV ("123.45"), sin $ ni comas; null → celda vacía. */
function pesosPlanos(centavos) {
  if (!esEntero(centavos)) return "";
  const valor = BigInt(centavos);
  const abs = valor < 0n ? -valor : valor;
  return `${valor < 0n ? "-" : ""}${abs / 100n}.${(abs % 100n).toString().padStart(2, "0")}`;
}
/** Pesos con signo explícito: "+$41.66", "-$27.78", "$0.00". */
function pesosConSigno(centavos) {
  if (!esEntero(centavos)) return null;
  const texto = pesosDeCentavos(centavos);
  return BigInt(centavos) > 0n ? `+${texto}` : texto;
}
const conSigno = (n) => (n > 0 ? `+${miles(String(n))}` : n < 0 ? `-${miles(String(-n))}` : "0");
const porcentajeConSigno = (p) => (p === null || p === undefined ? null : `${p.startsWith("-") || p === "0.00" ? "" : "+"}${p}%`);
const entero = (n) => (Number.isInteger(n) ? miles(String(n)) : null);

// ── Periodo ───────────────────────────────────────────────────────────────────────────────────────────────────
/** "Diciembre 2026 · parcial del 1 al 10" o "Noviembre 2026 · mes completo". */
export function textoPeriodo(resumen) {
  if (!resumen) return "—";
  const nombre = nombreMes(resumen.mes);
  return resumen.parcial ? `${nombre} · parcial del 1 al ${resumen.dia_corte}` : `${nombre} · mes completo`;
}
function periodoCSV(resumen) {
  return resumen.parcial
    ? `Parcial del 1 al ${resumen.dia_corte} (referencias del mismo tramo)`
    : "Mes completo";
}

// ── Comparaciones ─────────────────────────────────────────────────────────────────────────────────────────────
const ESTADOS_COMPARACION = {
  comparable: "Comparable",
  referencia_cero: "Antes no vendió",
  sin_historia: "No hay historia cargada suficiente para comparar",
  sin_datos: "Sin datos de ventas este mes",
  sin_referencia: "Sin referencia para comparar",
};

function valoresComparacion(c, medida) {
  if (medida === "numero") return { referencia: Number.isInteger(c.referencia) ? c.referencia : null, cambio: c.cambio };
  return { referencia: c.referencia_centavos, cambio: c.cambio_centavos };
}
function signoCambio(cambio, medida) {
  if (medida === "numero") return Number.isInteger(cambio) ? Math.sign(cambio) : null;
  if (!esEntero(cambio)) return null;
  const v = BigInt(cambio);
  return v > 0n ? 1 : v < 0n ? -1 : 0;
}

// Peso del descuento: el cambio llega en puntos porcentuales ("1.50"). Más descuento es margen regalado, así que los colores
// van al revés que en ventas: subir es rojo y bajar es verde.
const PUNTOS = /^-?\d+\.\d{2}$/;
function presentarPuntos(c) {
  const cambio = c.estado === "comparable" && PUNTOS.test(c.cambio_puntos ?? "") ? c.cambio_puntos : null;
  const signo = cambio === null || /^-?0\.00$/.test(cambio) ? 0 : cambio.startsWith("-") ? -1 : 1;
  const flecha = signo === 1 ? "sube" : signo === -1 ? "baja" : null;
  const color = flecha === "sube" ? "roja" : flecha === "baja" ? "verde" : null;
  const texto = cambio !== null
    ? `${signo === 1 ? "+" : ""}${signo === 0 ? "0.00" : cambio} pts`
    : ESTADOS_COMPARACION[c.estado] || "Comparación no disponible";
  return { estado: c.estado, texto, flecha, color, referencia: c.referencia_porcentaje ?? null, cambio, porcentaje: null };
}

/**
 * Comparación de una medida contra una referencia (mes anterior o año anterior).
 * medida: "centavos" (ventas, ticket), "numero" (número de ventas) o "puntos" (% de descuento).
 * Flecha solo con cambio distinto de cero.
 */
export function presentarComparacion(c, medida) {
  if (!c) return { estado: null, texto: "Sin dato", flecha: null, color: null };
  if (medida === "puntos") return presentarPuntos(c);
  const { referencia, cambio } = valoresComparacion(c, medida);
  const signo = c.estado === "comparable" || c.estado === "referencia_cero" ? signoCambio(cambio, medida) : null;
  const flecha = signo === 1 ? "sube" : signo === -1 ? "baja" : null;
  const color = flecha === "sube" ? "verde" : flecha === "baja" ? "roja" : null;
  const cambioTexto = medida === "numero" ? (Number.isInteger(cambio) ? conSigno(cambio) : null) : pesosConSigno(cambio);
  let texto;
  if (c.estado === "comparable" && cambioTexto !== null) {
    const pct = porcentajeConSigno(c.porcentaje);
    texto = `${cambioTexto}${pct ? ` (${pct})` : ""}`;
  } else if (c.estado === "referencia_cero" && cambioTexto !== null) {
    texto = `${medida === "numero" ? "antes 0" : "antes $0"} · ${cambioTexto}`;
  } else {
    texto = ESTADOS_COMPARACION[c.estado] || "Comparación no disponible";
  }
  return { estado: c.estado, texto, flecha, color, referencia, cambio, porcentaje: c.porcentaje ?? null };
}

function comparacionesDe(t) {
  const par = (obj, medida) => ({ anterior: presentarComparacion(obj?.anterior, medida), anual: presentarComparacion(obj?.anual, medida) });
  return { venta: par(t.comparaciones, "centavos"), numero: par(t.comparaciones_numero_ventas, "numero"),
    ticket: par(t.comparaciones_ticket, "centavos"), descuento: par(t.comparaciones_descuento, "puntos") };
}

// ── Utilidad ──────────────────────────────────────────────────────────────────────────────────────────────────
const MOTIVOS_COSTO = {
  sin_costo_agente: "El agente de la tienda no mandó costos",
  articulo_sin_costo: "Artículo sin costo en SICAR (incluye costo $0)",
  iva_pendiente: "IVA del artículo por confirmar",
  costo_no_es_del_dia: "El costo recibido no es del día de la venta",
  anterior_a_costos: "Venta de antes de que el sistema empezara a guardar costos",
  cantidad_invalida: "Cantidad de piezas no válida en SICAR",
  sin_detalle: "Ventas sin detalle de artículos",
};
export const textoMotivoCosto = (m) => MOTIVOS_COSTO[m] || `Otro motivo (${m})`;

const ESTADOS_UTILIDAD = {
  completa: "Completa",
  incompleta: "Incompleta: solo cuenta lo que tiene costo",
  sin_costos: "Sin costos: ningún artículo vendido tiene costo",
  sin_detalle: "Sin detalle: SICAR no mandó los artículos de estas ventas",
  sin_ventas: "Sin ventas en el mes",
  sin_datos: "Sin datos de ventas",
};
const textoEstadoUtilidad = (e) => ESTADOS_UTILIDAD[e] || "Estado desconocido";

function presentarUtilidad(u, sinDatosDeVentas) {
  const base = { etiqueta: ROTULO_UTILIDAD, estado: u?.estado ?? null };
  if (sinDatosDeVentas || u?.estado === 'sin_datos') {
    return { ...base, texto: "Sin datos de ventas", titulo: null, parcial: false, conocida: false };
  }
  if (!u) return { ...base, texto: "Sin dato", titulo: null, parcial: false, conocida: false };
  const cifra = pesosDeCentavos(u.utilidad_centavos);
  if (u.estado === "completa" && cifra) return { ...base, texto: cifra, titulo: "Completa", parcial: false, conocida: true };
  if (u.estado === "incompleta" && cifra) {
    return { ...base, texto: cifra, titulo: "Parcial: solo lo que tiene costo", parcial: true, conocida: true };
  }
  const textos = { sin_costos: "Sin costos", sin_detalle: "Sin detalle de artículos", sin_ventas: "Sin ventas en el mes" };
  return { ...base, texto: textos[u.estado] || "Estado desconocido", titulo: null, parcial: false, conocida: false };
}

function margenDe(u) {
  if (!u || u.margen_porcentaje === null || u.margen_porcentaje === undefined) return "—";
  return u.estado === "completa" ? `${u.margen_porcentaje}%` : `${u.margen_porcentaje}% sobre lo que tiene costo`;
}
const coberturaDe = (u) => (u && u.cobertura_porcentaje ? `${u.cobertura_porcentaje}% con costo` : "Cobertura sin dato");

// ── Dinero que entró por forma de pago ───────────────────────────────────────────────────────────────────────
function presentarPagos(pagos, ventaCentavos, nombres) {
  if (!pagos || pagos.estado === "sin_datos") {
    return { estado: "sin_datos", texto: "Sin cortes de caja SICAR en el mes", formas: [], total: null, diferencia: null };
  }
  const porId = new Map((pagos.formas || []).map((f) => [String(f.tpa_id), f]));
  const ids = [...FORMAS_SICAR, ...[...porId.keys()].filter((id) => !FORMAS_SICAR.includes(id))];
  const formas = ids.map((id) => {
    const f = porId.get(id);
    const texto = f ? pesosDeCentavos(f.calculado_centavos) : null;
    return { id, nombre: nombreFormaPago(id), texto: texto || "Sin movimientos", porcentaje: f?.porcentaje ? `${f.porcentaje}%` : null };
  });
  let diferencia = null;
  if (esEntero(pagos.total_centavos) && esEntero(ventaCentavos)) {
    const centavos = (BigInt(pagos.total_centavos) - BigInt(ventaCentavos)).toString();
    diferencia = `${pesosConSigno(centavos)} contra las ventas del mes`;
  }
  const faltan = (pagos.tiendas_sin_cortes || []).map((id) => nombres.get(id) || `Tienda ${id}`);
  const texto = pagos.estado === "parcial"
    ? `Parcial: faltan cortes de ${faltan.join(", ")}`
    : `${plural(pagos.cortes, "corte", "cortes")} de caja SICAR`;
  return { estado: pagos.estado, texto, formas, total: pesosDeCentavos(pagos.total_centavos), diferencia };
}

// ── Avisos de la tienda ──────────────────────────────────────────────────────────────────────────────────────
const AVISOS = {
  sin_integracion: "Sin conexión con SICAR para esta tienda.",
  sin_agente: "Esta tienda no tiene agente SICAR: no hay ventas que mostrar.",
  sin_mostrador: "Todavía no llegan ventas de mostrador (público en general) de este mes: la cifra puede quedar corta.",
};
const textoAviso = (a) => AVISOS[a] || `Aviso: ${a}`;

// ── Una tienda ────────────────────────────────────────────────────────────────────────────────────────────────
function cifra(centavos, sinDatos, siNull = "Sin dato") {
  if (sinDatos) return "Sin datos";
  return pesosDeCentavos(centavos) || siNull;
}

/** Todo lo que la tabla, la tarjeta y el detalle muestran de UNA tienda. */
export function presentarVenta(t, nombres = new Map()) {
  const sinDatos = t.estado === "sin_datos";
  const u = t.utilidad || null;
  const numero = sinDatos ? "Sin datos" : entero(t.numero_ventas) ?? "Sin dato";
  const ticket = sinDatos ? "Sin datos" : pesosDeCentavos(t.ticket_promedio_centavos) || "Sin ventas";
  return {
    id: t.sucursal_id, nombre: t.nombre || `Tienda ${t.sucursal_id}`, sinDatos,
    venta: { texto: sinDatos ? "Sin datos de ventas" : cifra(t.venta_centavos, false), titulo: null, detalle: null },
    numero: { texto: numero }, ticket: { texto: ticket }, descuento: presentarDescuento(u, sinDatos),
    comparaciones: comparacionesDe(t),
    utilidad: presentarUtilidad(u, sinDatos), margen: sinDatos ? "—" : margenDe(u), cobertura: sinDatos ? "—" : coberturaDe(u),
    avisos: (t.avisos || []).map(textoAviso),
    pagos: presentarPagos(t.pagos, t.venta_centavos, nombres),
    detalle: presentarDetalle(t, u, sinDatos),
  };
}

function presentarDescuento(u, sinDatos) {
  if (sinDatos) return { texto: "Sin datos", monto: null };
  if (!u || !u.descuento_porcentaje) return { texto: "Sin ventas", monto: null };
  return { texto: `${u.descuento_porcentaje}%`, monto: pesosDeCentavos(u.descuento_centavos) };
}

function presentarDetalle(t, u, sinDatos) {
  if (sinDatos) return { cliente: null, mostrador: null, vendidoSinCosto: null, renglonesSinCosto: null, motivos: [], diferencias: [] };
  return {
    cliente: pesosDeCentavos(t.cliente_centavos),
    mostrador: t.avisos?.includes('sin_mostrador') ? 'Sin datos' : pesosDeCentavos(t.mostrador_centavos),
    costo: pesosDeCentavos(u?.costo_centavos), vendidoConCosto: pesosDeCentavos(u?.vendido_con_costo_centavos),
    vendidoSinCosto: pesosDeCentavos(u?.vendido_sin_costo_centavos),
    renglonesSinCosto: Number.isInteger(u?.renglones_sin_costo) ? plural(u.renglones_sin_costo, "renglón", "renglones") : null,
    estadoUtilidad: textoEstadoUtilidad(u?.estado),
    motivos: (u?.motivos || []).map((m) => ({ clave: m.motivo, texto: textoMotivoCosto(m.motivo),
      renglones: m.ventas === undefined ? plural(m.renglones, "renglón", "renglones") : plural(m.ventas, 'venta', 'ventas'),
      vendido: pesosDeCentavos(m.vendido_centavos) || "Sin dato" })),
    diferencias: (u?.diferencias || []).map((d) => ({ clave: `${d.origen}-${d.ven_id}`, venta: d.ven_id,
      origen: d.origen === "mostrador" ? "Mostrador" : "Cliente", total: pesosDeCentavos(d.total_centavos) || "Sin dato",
      detalles: pesosDeCentavos(d.detalles_centavos) || "Sin dato", diferencia: pesosDeCentavos(d.diferencia_centavos) || "Sin dato" })),
  };
}

/** El renglón «Total del negocio». null si el servidor no mandó total (no hay tiendas con agente). */
export function presentarTotalVentas(resumen) {
  const total = resumen?.total;
  if (!total) return null;
  const nombres = new Map((resumen.tiendas || []).map((t) => [t.sucursal_id, t.nombre || `Tienda ${t.sucursal_id}`]));
  const faltan = (total.tiendas_sin_datos || []).map((id) => nombres.get(id) || `Tienda ${id}`);
  const sinMostrador = (resumen.tiendas || []).filter(t => t.avisos?.includes('sin_mostrador')).map(t => nombres.get(t.sucursal_id));
  const avisos = sinMostrador.length
    ? [`El total puede quedar corto: sin ventas de mostrador cargadas en ${sinMostrador.join(', ')}.`] : [];
  const definitivo = pesosDeCentavos(total.venta_centavos);
  const venta = definitivo
    ? { texto: definitivo, titulo: null, detalle: null }
    : { texto: pesosDeCentavos(total.subtotal_centavos) || "Sin datos", titulo: "Total pendiente",
      detalle: faltan.length ? `Parcial: faltan datos de ${faltan.join(", ")}` : null };
  const pendiente = faltan.length > 0;
  const numero = entero(total.numero_ventas) ?? (pendiente ? "Total pendiente" : "Sin dato");
  const ticket = pesosDeCentavos(total.ticket_promedio_centavos) || (pendiente ? "Total pendiente" : "Sin ventas");
  return {
    id: "total", nombre: "Total del negocio", sinDatos: false, venta, numero: { texto: numero }, ticket: { texto: ticket },
    descuento: presentarDescuento(total.utilidad, false), comparaciones: comparacionesDe(total),
    utilidad: presentarUtilidad(total.utilidad, false), margen: margenDe(total.utilidad), cobertura: coberturaDe(total.utilidad),
    avisos, pagos: presentarPagos(total.pagos, total.venta_centavos, nombres),
    detalle: { ...presentarDetalle({}, { ...total.utilidad, motivos: [], diferencias: [] }, false), cliente: null, mostrador: null },
  };
}

// ── CSV ───────────────────────────────────────────────────────────────────────────────────────────────────────
const COLUMNAS_COMPARACION = [
  ["comparaciones", "centavos", { anterior: ["Ventas mes anterior", "Cambio vs mes anterior", "% vs mes anterior",
    "Estado vs mes anterior"], anual: ["Ventas mismo mes del año anterior", "Cambio vs mismo mes del año anterior",
    "% vs mismo mes del año anterior", "Estado vs mismo mes del año anterior"] }],
  ["comparaciones_numero_ventas", "numero", { anterior: ["Número de ventas mes anterior", "Cambio número de ventas vs mes anterior",
    "% número de ventas vs mes anterior", "Estado número de ventas vs mes anterior"], anual: ["Número de ventas año anterior",
    "Cambio número de ventas vs año anterior", "% número de ventas vs año anterior", "Estado número de ventas vs año anterior"] }],
  ["comparaciones_ticket", "centavos", { anterior: ["Ticket mes anterior", "Cambio ticket vs mes anterior", "% ticket vs mes anterior",
    "Estado ticket vs mes anterior"], anual: ["Ticket año anterior", "Cambio ticket vs año anterior", "% ticket vs año anterior",
    "Estado ticket vs año anterior"] }],
  ["comparaciones_descuento", "puntos", { anterior: ["% de descuento mes anterior", "Cambio en puntos de descuento vs mes anterior",
    "Estado descuento vs mes anterior"], anual: ["% de descuento año anterior", "Cambio en puntos de descuento vs año anterior",
    "Estado descuento vs año anterior"] }],
];

export const ENCABEZADOS_CSV_VENTAS = [
  "Mes", "Periodo", "Tienda", "Estado de ventas", "Ventas", "Subtotal conocido (parcial)", "Venta a cliente", "Venta de mostrador",
  "Número de ventas", "Ticket promedio", "Descuento", "% de descuento",
  ...COLUMNAS_COMPARACION.flatMap(([, , n]) => [...n.anterior, ...n.anual]),
  ROTULO_UTILIDAD, `${ROTULO_UTILIDAD} parcial, solo lo que tiene costo`, "Estado de utilidad", "Costo con IVA", "Margen %",
  "Cobertura % (vendido con costo)", "Vendido con costo", "Vendido sin costo", "Renglones sin costo",
  "Efectivo (cortes SICAR)", "Tarjeta (cortes SICAR)", "Dinero que entró (cortes SICAR)", "Estado de cortes", "Avisos",
  // Gastos y utilidad neta al final (plan 2026-12-11, tarea 8): la neta pendiente va vacía con su estado al lado.
  ...ENCABEZADOS_CSV_GASTOS,
];

function celdasComparacion(c, medida) {
  if (medida === "puntos") {
    if (!c) return ["", "", "Sin dato"];
    const p = presentarComparacion(c, medida);
    return [p.referencia ?? "", p.cambio ?? "", ESTADOS_COMPARACION[c.estado] || p.texto];
  }
  if (!c) return ["", "", "", "Sin dato"];
  const p = presentarComparacion(c, medida);
  const plano = (v) => (medida === "numero" ? (Number.isInteger(v) ? String(v) : "") : pesosPlanos(v));
  const estado = c.estado === "referencia_cero" ? `${ESTADOS_COMPARACION.referencia_cero} (${p.texto})` : ESTADOS_COMPARACION[c.estado] || p.texto;
  return [plano(p.referencia), plano(p.cambio), c.porcentaje ?? "", estado];
}

function formaPlana(pagos, id) {
  if (!pagos || pagos.estado === "sin_datos") return "";
  const f = (pagos.formas || []).find((x) => String(x.tpa_id) === id);
  return f ? pesosPlanos(f.calculado_centavos) : "0.00";
}

function filaCSV(resumen, t, { nombre, estadoVentas, subtotal, avisos, pagosTexto, gastos }) {
  const u = t.utilidad || {};
  const sinDatos = t.estado === "sin_datos" || u.estado === 'sin_datos';
  return [
    resumen.mes, periodoCSV(resumen), nombre, estadoVentas, pesosPlanos(t.venta_centavos), subtotal,
    pesosPlanos(t.cliente_centavos), t.avisos?.includes('sin_mostrador') ? '' : pesosPlanos(t.mostrador_centavos),
    Number.isInteger(t.numero_ventas) ? String(t.numero_ventas) : "", pesosPlanos(t.ticket_promedio_centavos),
    sinDatos ? "" : pesosPlanos(u.descuento_centavos), sinDatos ? "" : u.descuento_porcentaje ?? "",
    ...COLUMNAS_COMPARACION.flatMap(([campo, medida]) => [...celdasComparacion(t[campo]?.anterior, medida),
      ...celdasComparacion(t[campo]?.anual, medida)]),
    u.estado === "completa" ? pesosPlanos(u.utilidad_centavos) : "",
    u.estado === "incompleta" ? pesosPlanos(u.utilidad_centavos) : "",
    sinDatos ? "Sin datos de ventas" : textoEstadoUtilidad(u.estado), pesosPlanos(u.costo_centavos), u.margen_porcentaje ?? "",
    u.cobertura_porcentaje ?? "", sinDatos ? "" : pesosPlanos(u.vendido_con_costo_centavos),
    sinDatos ? "" : pesosPlanos(u.vendido_sin_costo_centavos),
    sinDatos || !Number.isInteger(u.renglones_sin_costo) ? "" : String(u.renglones_sin_costo),
    formaPlana(t.pagos, "1"), formaPlana(t.pagos, "6"), pesosPlanos(t.pagos?.total_centavos), pagosTexto, avisos,
    ...gastos,
  ];
}

/** Encabezados y filas del CSV: una fila por tienda y el total al final. Los nulos quedan vacíos con su estado al lado. */
export function filasCSVVentas(resumen) {
  if (!resumen) return { encabezados: ENCABEZADOS_CSV_VENTAS, filas: [] };
  const nombres = new Map((resumen.tiendas || []).map((t) => [t.sucursal_id, t.nombre || `Tienda ${t.sucursal_id}`]));
  const filas = (resumen.tiendas || []).map((t) => {
    const p = presentarVenta(t, nombres);
    return filaCSV(resumen, t, { nombre: p.nombre, estadoVentas: p.sinDatos ? "Sin datos de ventas" : "Con datos",
      subtotal: "", avisos: p.avisos.join(" | "), pagosTexto: p.pagos.texto, gastos: celdasCSVGastos(resumen, t) });
  });
  const total = presentarTotalVentas(resumen);
  if (total) {
    const t = resumen.total;
    const pendiente = t.venta_centavos === null;
    filas.push(filaCSV(resumen, { ...t, cliente_centavos: null, mostrador_centavos: null }, {
      nombre: total.nombre, estadoVentas: pendiente ? `Total pendiente${total.venta.detalle ? `. ${total.venta.detalle}` : ""}` : "Total",
      subtotal: pendiente ? pesosPlanos(t.subtotal_centavos) : "", avisos: total.avisos.join(' | '), pagosTexto: total.pagos.texto,
      gastos: celdasCSVGastosTotal(resumen),
    }));
  }
  return { encabezados: ENCABEZADOS_CSV_VENTAS, filas };
}

// ── Gráfica de 12 meses ──────────────────────────────────────────────────────────────────────────────────────
// Number SOLO para dibujar; el globo muestra el texto exacto desde centavos.
function pesosParaGrafica(centavos) {
  if (!esEntero(centavos)) return null;
  const valor = BigInt(centavos);
  return Number(valor / 100n) + Number(valor % 100n) / 100;
}

/** Datos para Recharts: una línea por tienda; mes sin datos = hueco (null), cero observado = 0. */
export function prepararSerieVentas(serie) {
  if (!serie || !Array.isArray(serie.meses)) return { datos: [], lineas: [], hayValores: false };
  const tiendas = serie.tiendas || [];
  const porId = new Map((serie.series || []).map((s) => [s.sucursal_id, s.puntos || []]));
  const lineas = tiendas.map((t) => ({ clave: `t${t.sucursal_id}`, nombre: t.nombre || `Tienda ${t.sucursal_id}` }));
  let hayValores = false;
  const datos = serie.meses.map((mes, i) => {
    const fila = { mes, etiqueta: mesCorto(mes), info: {} };
    for (const t of tiendas) {
      const p = (porId.get(t.sucursal_id) || [])[i] || null;
      const clave = `t${t.sucursal_id}`;
      fila[clave] = p && p.estado === "con_datos" ? pesosParaGrafica(p.venta_centavos) : null;
      if (fila[clave] !== null) hayValores = true;
      const exacto = p && p.estado === "con_datos" ? pesosDeCentavos(p.venta_centavos) : null;
      const ausencia = p?.estado === 'sin_mostrador' ? 'Sin ventas de mostrador cargadas' : 'Sin datos de ventas';
      fila.info[clave] = { texto: exacto ? `${exacto}${p.parcial ? " (mes en curso)" : ""}` : ausencia };
    }
    return fila;
  });
  return { datos, lineas, hayValores };
}

// ── Control de cargas ─────────────────────────────────────────────────────────────────────────────────────────
/** Junta las dos respuestas (resumen y serie). Un «sin permiso» en cualquiera manda sobre todo; luego el error. */
export function combinarRespuestas(resumen, serie) {
  if (resumen?.denegado || serie?.denegado) return { denegado: true };
  if (resumen?.error || serie?.error) return { error: resumen?.error || serie?.error };
  return { resumen: resumen.datos, serie: serie.datos };
}

export async function recibirCargaVentas({ control, turno, resumen, serie, onCambio, onDenegado }) {
  const publicar = (datos) => {
    const resultado = control.aceptar(turno, datos);
    if (resultado === 'descartado') return;
    onCambio(control.estado());
    if (resultado === 'denegado') onDenegado?.();
  };
  const observar = (respuesta) => {
    if (respuesta?.denegado) publicar(respuesta);
    return respuesta;
  };
  const [r, s] = await Promise.all([resumen.then(observar), serie.then(observar)]);
  publicar(combinarRespuestas(r, s));
}

/**
 * Turnos de carga de la sección. Solo la última petición puede pintar; cambiar de mes borra las cifras del anterior;
 * un «sin permiso» o cerrar la pantalla borra todo e invalida para siempre las respuestas que sigan en camino.
 */
export function crearControlCargaVentas() {
  let turno = 0;
  let cerrado = false;
  let actual = { mes: null, cargando: false, resumen: null, serie: null, error: null, denegado: false };
  const borrar = (denegado) => {
    turno++;
    cerrado = true;
    actual = { mes: null, cargando: false, resumen: null, serie: null, error: null, denegado };
  };
  return {
    iniciar(mes) {
      if (cerrado) return null;
      turno++;
      actual = { mes, cargando: true, resumen: null, serie: null, error: null, denegado: false };
      return turno;
    },
    aceptar(t, resultado) {
      if (cerrado) return "descartado";
      if (!resultado || resultado.denegado) {
        borrar(true);
        return "denegado";
      }
      if (t !== turno) return "descartado";
      if (resultado.error) actual = { ...actual, cargando: false, resumen: null, serie: null, error: resultado.error };
      else actual = { ...actual, cargando: false, resumen: resultado.resumen, serie: resultado.serie, error: null };
      return "aceptado";
    },
    cerrar() { borrar(actual.denegado); },
    estado() { return { ...actual }; },
  };
}
