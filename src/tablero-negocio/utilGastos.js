/**
 * utilGastos.js — Cómo se presentan los gastos, el cierre de mes y la utilidad neta del Tablero del Negocio, y cómo la
 * pantalla de Gastos separa los gastos «fuera de caja» (plan 2026-12-11, tareas 8 y 10).
 *
 * Sin JSX a propósito, para probarlo con `node --test`. Las cifras y los estados los calcula el SERVIDOR
 * (backend/tableroGastosNeta.js): aquí solo se les pone texto. Reglas que esta capa no puede romper:
 *  - La utilidad neta solo se escribe en pesos con estado «completa». Cualquier otro estado se dice con palabras, sin «$».
 *  - Lo desconocido se queda desconocido: «Sin dato» en pantalla y celda vacía en el CSV, nunca $0.00.
 *  - Centavos llegan como texto exacto y se formatean con BigInt.
 *  - Los permisos fallan cerrando: sin arreglo de permisos no hay botones.
 */
import { pesosDeCentavos, fechaHora } from "./utilInventario.js";

// Mismos textos que backend/tableroGastosNeta.js (ROTULO_NETA y AVISO_GASTOS).
export const ROTULO_NETA = "Utilidad neta (con IVA en ventas y costo)";
export const AVISO_GASTOS = "Los gastos van tal como se capturaron (con o sin IVA según el comprobante).";
export const MES_EN_CURSO_TEXTO = "El mes en curso no se puede cerrar; la utilidad neta queda pendiente hasta cerrarlo.";
export const ENCABEZADOS_CSV_GASTOS = ["Gastos propios", "Parte CEDIS", ROTULO_NETA, "Estado de gastos", "Estado utilidad neta"];

const PERMISO_CERRAR = "cerrar_gastos_mes";
const SUCURSAL_MERCADOLIBRE = 5;
const ENTERO = /^-?\d+$/;
const esEntero = (v) => typeof v === "string" && ENTERO.test(v);
const SIN_DATO = "Sin dato";

const TEXTO_NETA = {
  pendiente_gastos: "Pendiente de gastos",
  pendiente_costos: "Pendiente de costos",
  sin_datos: "Sin datos de ventas",
  no_aplica: "No aplica (se reparte)",
};
const TITULO_NETA = {
  pendiente_gastos: "Falta cerrar los gastos de la tienda o del CEDIS",
  pendiente_costos: "Gastos cerrados, pero a la utilidad bruta le faltan costos",
  no_aplica: "Sus gastos se reparten entre las tiendas",
};
const CORTO_CIERRE = { abierto: "Abierto", cerrado: "Cerrado", desfasado: "Cambió después del cierre" };

/** Pesos como texto decimal para el CSV ("123.45"), sin $ ni comas; desconocido → celda vacía. */
function pesosPlanos(centavos) {
  if (!esEntero(centavos)) return "";
  const valor = BigInt(centavos);
  const abs = valor < 0n ? -valor : valor;
  return `${valor < 0n ? "-" : ""}${abs / 100n}.${(abs % 100n).toString().padStart(2, "0")}`;
}
const pesos = (centavos) => pesosDeCentavos(centavos) || SIN_DATO;
const mismoId = (a, b) => a != null && b != null && Number(a) === Number(b);

/** Permiso por clave. Solo un arreglo concede: sin lista de permisos no se muestra ningún botón. */
export function puedeCon(permisos, clave) {
  return Array.isArray(permisos) && permisos.includes(clave);
}

/** Mismo criterio que el servidor (tableroGastosCierres.js): al menos 5 caracteres sin contar espacios. */
export function motivoReaperturaValido(motivo) {
  return typeof motivo === "string" && motivo.replace(/\s/g, "").length >= 5;
}

/** { texto, titulo, conocida }: cifra en pesos solo con estado «completa» y centavos válidos. */
export function presentarNeta(neta) {
  const estado = neta?.estado;
  if (estado === "completa") {
    const texto = pesosDeCentavos(neta.utilidad_neta_centavos);
    return texto ? { texto, titulo: null, conocida: true } : { texto: SIN_DATO, titulo: null, conocida: false };
  }
  return { texto: TEXTO_NETA[estado] || SIN_DATO, titulo: TITULO_NETA[estado] || null, conocida: false };
}

/** Texto del cierre de una tienda: quién y cuándo cerró, abierto, o que los gastos cambiaron tras cerrar. */
function presentarCierre(cierre) {
  const estado = cierre?.estado;
  if (estado === "cerrado") {
    const cuando = fechaHora(cierre.en);
    return { estado, texto: `Cerrado por ${cierre.por || "—"}${cuando ? ` el ${cuando}` : ""}`, detalle: null };
  }
  if (estado === "desfasado") {
    return { estado, texto: "Cambió después del cierre: hay que revisar y volver a cerrar",
      detalle: `Lo cerró ${cierre.por || "—"}${fechaHora(cierre.en) ? ` el ${fechaHora(cierre.en)}` : ""}` };
  }
  if (estado === "abierto") return { estado, texto: "Abierto", detalle: null };
  return { estado: null, texto: SIN_DATO, detalle: null };
}

/** Gastos de UNA sucursal del resumen de gastos: propios, parte del CEDIS, grupos y cierre. */
export function presentarGastosTienda(t) {
  if (!t) return { propios: SIN_DATO, parteCedis: SIN_DATO, grupos: [], numero: null, cierre: presentarCierre(null) };
  let parteCedis = "No aplica";
  if (t.tipo === "cedis") parteCedis = "Se reparte entre las tiendas";
  else if (t.recibe_reparto) parteCedis = pesos(t.parte_cedis_centavos);
  return {
    propios: pesos(t.propios_centavos), parteCedis,
    grupos: (t.grupos || []).map((g) => ({ nombre: g.nombre || "Sin grupo", texto: pesos(g.centavos) })),
    numero: Number.isInteger(t.numero_gastos) ? t.numero_gastos : null,
    cierre: presentarCierre(t.cierre),
  };
}

/** Nota corta junto a la cifra de gastos: deja claro que la cifra todavía puede cambiar. */
function notaGastos(t, resumenGastos) {
  if (!t || !resumenGastos) return null;
  if (!resumenGastos.cierre_permitido) return "Mes en curso: puede cambiar";
  const propio = CORTO_CIERRE[t.cierre?.estado] || SIN_DATO;
  const cedis = resumenGastos.cedis?.cierre?.estado;
  if (t.recibe_reparto && cedis !== "cerrado") return `${propio} · CEDIS: ${CORTO_CIERRE[cedis] || SIN_DATO}`;
  return propio;
}

const ERROR_GASTOS = "No se pudieron leer los gastos";
const FALTAN_VENTAS = "Faltan ventas de alguna tienda";

/**
 * Si el servidor no pudo leer los gastos (/ventas responde gastos: { error }), el mensaje con el folio culpable; si no,
 * null. Sin esto la pantalla decía «Mes en curso» o «Falta cerrar los gastos» aunque el mes fuera pasado.
 */
function errorDeGastos(g) {
  if (!g || !Object.hasOwn(g, "error") || g.error == null || g.error === false) return null;
  const mensaje = typeof g.error === "string" ? g.error.trim() : "";
  if (!mensaje) return ERROR_GASTOS;
  return mensaje.startsWith(ERROR_GASTOS) ? mensaje : `${ERROR_GASTOS}: ${mensaje}`;
}

/** Con los gastos ilegibles, la neta pendiente de gastos no dice «falta cerrar»: dice que no se pudieron leer. */
function netaConError(neta, error) {
  const p = presentarNeta(neta);
  return error && neta?.estado === "pendiente_gastos" ? { ...p, titulo: ERROR_GASTOS } : p;
}

/**
 * Neta del renglón de total. Con alguna tienda sin ventas SICAR (tiendas_sin_datos) el servidor la manda «sin_datos»;
 * para el total eso se dice «Faltan ventas de alguna tienda» y cuáles. Sin ventas de ninguna tienda, «Sin datos de ventas».
 */
function netaDelTotal(resumen, error) {
  const neta = resumen?.total?.neta;
  const faltan = Array.isArray(resumen?.total?.tiendas_sin_datos) ? resumen.total.tiendas_sin_datos : [];
  const tiendas = resumen?.tiendas || [];
  if (neta?.estado !== "sin_datos" || !faltan.length || faltan.length >= tiendas.length) return netaConError(neta, error);
  const nombres = faltan.map((id) => tiendas.find((t) => mismoId(t.sucursal_id, id))?.nombre || `Tienda ${id}`);
  return { texto: FALTAN_VENTAS, titulo: `Sin ventas SICAR de: ${nombres.join(", ")}`, conocida: false };
}
/** Lo que la tabla de ventas pinta de gastos y utilidad neta, por tienda y para el total. */
export function presentarGastosDeVentas(resumen) {
  const g = resumen?.gastos || null;
  const error = errorDeGastos(g);
  const porTienda = new Map();
  for (const t of resumen?.tiendas || []) {
    const fila = g?.tiendas?.find((x) => mismoId(x.sucursal_id, t.sucursal_id)) || null;
    porTienda.set(t.sucursal_id, { ...presentarGastosTienda(fila), nota: error || notaGastos(fila, g), neta: netaConError(t.neta, error) });
  }
  const total = {
    propios: g ? pesos(g.total?.gastos_centavos) : SIN_DATO,
    parteCedis: g && !error ? "Incluida en el total" : SIN_DATO,
    nota: g ? textoEstadoCierres(g) : null,
    neta: netaDelTotal(resumen, error),
    grupos: [], numero: null, cierre: presentarCierre(null),
  };
  return { porTienda, total, error };
}

function textoEstadoCierres(g) {
  const error = errorDeGastos(g);
  if (error) return error;
  if (!g.cierre_permitido) return "Mes en curso: puede cambiar";
  return g.total?.estado_cierres === "completo" ? "Todas cerradas" : "Pendiente";
}

/**
 * Renglones de la sección de cierre: toda sucursal no virtual del mes. accion es «cerrar», «reabrir» o null.
 * Sin permiso o con el mes en curso no hay acción. «Cambió después del cierre» se reabre: el servidor no deja volver a
 * cerrar sin reabrir antes.
 */
export function filasCierre(resumenGastos, permisos) {
  if (!resumenGastos) return [];
  const puedeCerrar = puedeCon(permisos, PERMISO_CERRAR) && resumenGastos.cierre_permitido === true;
  return (resumenGastos.tiendas || []).filter((t) => t.tipo !== "virtual").map((t) => {
    const p = presentarGastosTienda(t);
    let accion = null;
    if (puedeCerrar) accion = t.cierre?.estado === "abierto" ? "cerrar" : t.cierre?.estado ? "reabrir" : null;
    return {
      sucursal_id: t.sucursal_id, nombre: t.nombre || `Tienda ${t.sucursal_id}`, estado: t.cierre?.estado ?? null,
      texto: p.cierre.texto, detalle: p.cierre.detalle, total: p.propios, numero: p.numero,
      sinGastos: t.numero_gastos === 0, accion,
    };
  });
}

/** Bitácora de cierres y reaperturas del mes: quién, cuándo, motivo y lo que había al momento. */
export function presentarHistorialCierres(historial, nombres) {
  return (Array.isArray(historial) ? historial : []).map((e) => ({
    id: e.id, accion: e.accion === "reapertura" ? "Reapertura" : "Cierre",
    tienda: nombres?.get(Number(e.sucursal_id)) || `Tienda ${e.sucursal_id}`,
    por: e.usuario || "—", cuando: fechaHora(e.fecha_hora) || "—", motivo: e.motivo || null,
    foto: `${e.numero_gastos === 1 ? "1 gasto" : `${e.numero_gastos ?? "?"} gastos`} por ${pesos(e.total_centavos)}`,
  }));
}

function estadoNetaCSV(neta) {
  if (neta?.estado === "completa") return esEntero(neta.utilidad_neta_centavos) ? "Completa" : SIN_DATO;
  return TEXTO_NETA[neta?.estado] || SIN_DATO;
}
const netaCSV = (neta) => (neta?.estado === "completa" ? pesosPlanos(neta.utilidad_neta_centavos) : "");

/** Celdas de gastos para el renglón de una tienda del CSV de ventas, en el orden de ENCABEZADOS_CSV_GASTOS. */
export function celdasCSVGastos(resumen, t) {
  const g = resumen?.gastos;
  const error = errorDeGastos(g);
  if (error) return ["", "", netaCSV(t?.neta), error, estadoNetaCSV(t?.neta)];
  const fila = g?.tiendas?.find((x) => mismoId(x.sucursal_id, t?.sucursal_id));
  if (!fila) return ["", "", netaCSV(t?.neta), SIN_DATO, estadoNetaCSV(t?.neta)];
  const parte = fila.recibe_reparto ? pesosPlanos(fila.parte_cedis_centavos) : "";
  return [pesosPlanos(fila.propios_centavos), parte, netaCSV(t?.neta), notaGastos(fila, g), estadoNetaCSV(t?.neta)];
}

/** Celdas de gastos del renglón «Total del negocio»: todos los gastos del mes, la parte del CEDIS ya va incluida. */
export function celdasCSVGastosTotal(resumen) {
  const g = resumen?.gastos;
  const neta = resumen?.total?.neta;
  const total = netaDelTotal(resumen, null);
  const estadoNeta = total.texto === FALTAN_VENTAS ? FALTAN_VENTAS : estadoNetaCSV(neta);
  if (!g) return ["", "", netaCSV(neta), SIN_DATO, estadoNeta];
  return [pesosPlanos(g.total?.gastos_centavos), "", netaCSV(neta), textoEstadoCierres(g), estadoNeta];
}

// ── Pantalla de Gastos ─────────────────────────────────────────────────────────────────────────────────────────
const fueraDeCaja = (g) => g?.fuera_de_corte === true;

/**
 * Filtro «Origen» de la lista de gastos. Un gasto fuera de caja nunca cuenta como del cajón (no salió de ningún cajón de
 * hoy) y tiene su propio filtro. Los históricos sin origen siguen contando como del cajón, igual que antes.
 */
export function filtrarGastosPorOrigen(gastos, filtro) {
  const lista = Array.isArray(gastos) ? gastos : [];
  if (!filtro) return lista;
  if (filtro === "FUERA_DE_CAJA") return lista.filter(fueraDeCaja);
  return lista.filter((g) => !fueraDeCaja(g) && g.forma_pago === "EFECTIVO" && (g.origen || "CAJON") === filtro);
}

/** Columna «Origen»: «Fuera de caja» manda sobre la forma de pago; el resto se ve igual que antes. */
export function etiquetaOrigenGasto(g) {
  if (fueraDeCaja(g)) return "Fuera de caja";
  if (g?.forma_pago !== "EFECTIVO") return "—";
  return (g.origen || "CAJON") === "CAJA_FUERTE" ? "Caja fuerte" : "Cajón";
}

/**
 * Botón de cancelar: un gasto fuera de caja pide además registrar_gasto_fuera_de_caja y ver_todas_las_sucursales (el
 * servidor responde 403 sin ellos). Falla cerrando: sin arreglo de permisos no se ofrece. Un gasto normal no pide más.
 */
export function puedeCancelarFueraDeCaja(g, permisos) {
  if (!fueraDeCaja(g)) return true;
  return puedeCon(permisos, "registrar_gasto_fuera_de_caja") && puedeCon(permisos, "ver_todas_las_sucursales");
}

/** Un gasto fuera de caja no tiene origen de caja que corregir (el servidor también lo rechaza). */
export const puedeCorregirOrigen = (g) => !fueraDeCaja(g);

/** Sucursales que se pueden elegir para un gasto fuera de caja: todas menos MercadoLibre (virtual). */
export function sucursalesParaFueraDeCaja(sucursales) {
  return (Array.isArray(sucursales) ? sucursales : []).filter((s) => Number(s.id) !== SUCURSAL_MERCADOLIBRE);
}

/** Fecha más antigua que acepta el servidor: el mismo día de hace 24 meses ("2026-12-14" → "2024-12-14"). */
export function fechaMinimaFueraDeCaja(hoy) {
  return `${Number(hoy.slice(0, 4)) - 2}${hoy.slice(4)}`;
}
