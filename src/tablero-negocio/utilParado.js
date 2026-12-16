/**
 * utilParado.js — Presentación y CSV de «Dinero parado en inventario» (Tablero del Negocio).
 *
 * Sin JSX, para probarlo con `node --test`. El dinero lo calcula el SERVIDOR: aquí solo se le pone texto.
 * Nunca se suma ni se redondea; lo desconocido (null) jamás se pinta como $0.
 */
import { pesosDeCentavos, pesosPlanos, piezasDeDiezmilesimas, fechaCorta } from "./utilInventario.js";

export const GRUPOS_PARADO = [
  { clave: "90", titulo: "90–179 días" },
  { clave: "180", titulo: "180–364 días" },
  { clave: "365", titulo: "365+ días" },
];
export const TOPE_PANTALLA = 200;
export const TEXTO_MOVIMIENTO = {
  venta: "Venta", salida_interna: "Salida interna", compra: "Compra", traspaso_entrada: "Traspaso recibido",
};
const SIN_MOVIMIENTO = "Sin movimiento registrado";
const SIN_DATOS = "Sin datos";

/** Una celda de grupo: «$348.00 (3)» y, aparte, «N sin costo». Sin valor del servidor → «Sin datos». */
export function presentarGrupo(g) {
  const valor = pesosDeCentavos(g?.valor_centavos);
  const n = Number.isInteger(g?.articulos) ? g.articulos : null;
  const texto = valor === null ? SIN_DATOS : `${valor}${n === null ? "" : ` (${n})`}`;
  const sc = Number.isInteger(g?.articulos_sin_costo) ? g.articulos_sin_costo : 0;
  return { texto, sinCosto: sc > 0 ? `${sc} sin costo` : null };
}

const ARTICULOS_PARADOS = (n, resto) => `${n} ${n === 1 ? "artículo parado" : "artículos parados"} ${resto}`;
const TEXTO_MOTIVO = {
  recorrido_incompleto: () => "recorrido incompleto",
  vieja: () => "datos de más de 36 horas",
  sin_costo: (t) => ARTICULOS_PARADOS(t.sin_costo ?? 0, "sin costo"),
  iva_pendiente: (t) => `${t.iva_pendiente ?? 0} con IVA por confirmar`,
};

function textoEstado(t) {
  if (t.estado === "definitivo") return null;
  if (t.estado === "sin_datos") return "Sin datos de inventario";
  if (t.estado === "sin_historia") return "Sin historia de movimientos";
  const motivos = (t.motivos ?? []).filter((m) => TEXTO_MOTIVO[m]).map((m) => TEXTO_MOTIVO[m](t));
  return motivos.length ? `Provisional: ${motivos.join(", ")}` : "Provisional";
}

export function presentarTiendaParado(t) {
  const fecha = fechaCorta(t.historia_desde);
  const avisoHistoria = t.historia_corta && fecha
    ? `${t.nombre}: historia cargada desde ${fecha} — los grupos largos pueden quedarse cortos` : null;
  const n = t.traspasos_no_ubicados;
  const noUbicados = n > 0
    ? (n === 1 ? "1 traspaso hacia esta tienda no aparece en su SICAR (no cuenta para el reloj)"
      : `${n} traspasos hacia esta tienda no aparecen en su SICAR (no cuentan para el reloj)`) : null;
  return {
    nombre: t.nombre,
    celdas: GRUPOS_PARADO.map((g) => presentarGrupo(t.grupos?.[g.clave])),
    total: presentarGrupo(t.total),
    provisional: t.estado !== "definitivo",
    estado: textoEstado(t),
    avisoHistoria,
    noUbicados,
  };
}

/** «105 días» o, con historia corta, «al menos 228 días (desde que hay registro, 01/05/2026)». */
export function textoDias(a, historiaDesde) {
  const dias = `${a.dias_parado} días`;
  if (!a.al_menos) return dias;
  const desde = fechaCorta(historiaDesde);
  return desde ? `al menos ${dias} (desde que hay registro, ${desde})` : `al menos ${dias}`;
}

export function filtrarDetalle(articulos, grupo) {
  if (!Array.isArray(articulos)) return [];
  return grupo ? articulos.filter((a) => a.grupo === grupo) : articulos;
}

export const ENCABEZADOS_CSV_PARADO = [
  "Tienda", "Clave", "Artículo", "Existencia", "Costo unitario con IVA", "Valor con IVA", "Días parado",
  "Al menos (historia corta)", "Grupo", "Última venta", "Último movimiento", "Fecha último movimiento", "Estado de la tienda",
];

const tituloGrupo = (clave) => GRUPOS_PARADO.find((g) => g.clave === clave)?.titulo ?? "";

export function filasCSVParado(tienda) {
  const estado = textoEstado(tienda) ?? "Definitivo";
  const filas = filtrarDetalle(tienda.articulos, null).map((a) => {
    const mov = a.ultimo_movimiento ?? {};
    return [
      tienda.nombre, a.clave ?? "", a.descripcion ?? "", piezasDeDiezmilesimas(a.existencia_diezmilesimas) ?? "",
      pesosPlanos(a.costo_unitario_centavos), a.valor_centavos == null ? "Sin costo" : pesosPlanos(a.valor_centavos),
      a.dias_parado ?? "", a.al_menos ? "Sí" : "No", tituloGrupo(a.grupo), fechaCorta(a.ultima_venta) ?? "",
      TEXTO_MOVIMIENTO[mov.tipo] ?? SIN_MOVIMIENTO, fechaCorta(mov.fecha) ?? "", estado,
    ];
  });
  return { encabezados: ENCABEZADOS_CSV_PARADO, filas };
}
