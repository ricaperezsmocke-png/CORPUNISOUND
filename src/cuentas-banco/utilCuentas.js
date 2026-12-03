/**
 * utilCuentas.js — Lo que comparten las pantallas de Cuentas Bancarias.
 *
 * Sin JSX a propósito: solo datos, formatos y clases. El servidor valida todo
 * de nuevo (tipos, montos, cuentas activas); esto solo arma la pantalla.
 */
import { comprimirImagen } from "../comprimirImagen.js";

/**
 * Copia de TIPOS_MOVIMIENTO de backend/cuentasBanco.js: no hay ruta que la
 * entregue. Si el servidor cambia la lista, rechaza lo que no conozca, así que
 * un tipo de más aquí no puede colar nada; uno de menos solo no se ofrece.
 */
export const TIPOS_MOVIMIENTO = [
  { tipo: "PAGO_PROVEEDOR", direccion: "SALIDA", etiqueta: "Pago a proveedor" },
  { tipo: "COMISION_BANCARIA", direccion: "SALIDA", etiqueta: "Comisión o cargo bancario" },
  { tipo: "RETIRO", direccion: "SALIDA", etiqueta: "Retiro" },
  { tipo: "OTRA_SALIDA", direccion: "SALIDA", etiqueta: "Otra salida" },
  { tipo: "TERMINAL_TARJETA", direccion: "ENTRADA", etiqueta: "Abono de terminal de tarjeta" },
  { tipo: "MERCADOLIBRE_WEB", direccion: "ENTRADA", etiqueta: "MercadoLibre / venta web" },
  { tipo: "TRANSFERENCIA_CLIENTE", direccion: "ENTRADA", etiqueta: "Transferencia de cliente" },
  { tipo: "OTRA_ENTRADA", direccion: "ENTRADA", etiqueta: "Otra entrada" },
  { tipo: "TRASPASO", direccion: "TRASPASO", etiqueta: "Traspaso entre cuentas" },
];

export const GRUPOS_TIPO = [
  { nombre: "Entradas", direccion: "ENTRADA" },
  { nombre: "Salidas", direccion: "SALIDA" },
  { nombre: "Traspaso", direccion: "TRASPASO" },
];

export const SIN_SALDO_INICIAL = "Sin saldo inicial — captúralo para calcular";

const formatoPesos = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });

/** $1,234.50 (con signo menos si es negativo: un sobregiro se ve como tal). */
export function pesos(n) {
  return formatoPesos.format(Number(n) || 0);
}

/**
 * La diferencia real − calculado contada como dato, nunca como culpa: no nombra
 * a nadie (spec §2, anti-metas). null si falta el saldo del banco o el calculado.
 */
export function textoDiferencia(diferencia) {
  if (diferencia == null) return null;
  const centavos = Math.round(Number(diferencia) * 100);
  if (centavos === 0) return "Cuadra";
  const cuanto = pesos(Math.abs(centavos) / 100);
  return `El banco dice ${cuanto} ${centavos > 0 ? "más" : "menos"} que el sistema`;
}

/** "•• 1234" para mostrar la cuenta sin el número completo. */
export const terminacion = (c) => (c?.ultimos4 ? `•• ${c.ultimos4}` : "");

const CAMPOS_HISTORIAL = {
  nombre: "Nombre", banco: "Banco", ultimos4: "Últimos 4 dígitos", nota: "Nota", activa: "Activa",
};

function camposLegibles(datos) {
  return datos !== null && typeof datos === "object" && !Array.isArray(datos)
    && Object.keys(datos).length > 0
    && Object.entries(datos).every(([campo, valor]) => Object.hasOwn(CAMPOS_HISTORIAL, campo)
      && typeof valor === (campo === "activa" ? "boolean" : "string"));
}

const valorLegible = (valor) => typeof valor === "boolean" ? (valor ? "sí" : "no") : (valor || "(vacío)");

/** Solo presenta la bitácora; ante cualquier formato inesperado conserva el texto completo. */
export function descripcionLegible(renglon) {
  const original = renglon?.descripcion;
  if (renglon?.origen !== "cuenta" || typeof original !== "string") return original;
  try {
    if (renglon.tipo === "creacion" && original.startsWith("Cuenta creada: ")) {
      const datos = JSON.parse(original.slice("Cuenta creada: ".length));
      if (!camposLegibles(datos) || Object.keys(datos).length !== 4
        || !["nombre", "banco", "ultimos4", "nota"].every((campo) => Object.hasOwn(datos, campo))) return original;
      const texto = `Cuenta creada: ${valorLegible(datos.nombre)}, ${valorLegible(datos.banco)} •• ${valorLegible(datos.ultimos4)}`;
      return texto + (datos.nota ? ` — Nota: ${datos.nota}` : "");
    }
    if (renglon.tipo === "edicion") {
      const partes = original.match(/^(\{.*\}) → (\{.*\})$/s);
      if (!partes) return original;
      const antes = JSON.parse(partes[1]);
      const despues = JSON.parse(partes[2]);
      if (!camposLegibles(antes) || !camposLegibles(despues)
        || Object.keys(antes).length !== Object.keys(despues).length
        || !Object.keys(antes).every((campo) => Object.hasOwn(despues, campo))) return original;
      const cambios = Object.entries(CAMPOS_HISTORIAL)
        .filter(([campo]) => antes[campo] !== despues[campo])
        .map(([campo, etiqueta]) => `${etiqueta}: ${valorLegible(antes[campo])} → ${valorLegible(despues[campo])}`);
      return cambios.join("; ") || original;
    }
  } catch {
    return original;
  }
  return original;
}

/** Primer y último día del mes "YYYY-MM". */
export function rangoDelMes(mes) {
  const [anio, numMes] = mes.split("-").map(Number);
  const ultimo = new Date(anio, numMes, 0).getDate();
  return { fecha_inicio: `${mes}-01`, fecha_fin: `${mes}-${String(ultimo).padStart(2, "0")}` };
}

export const MIME_OK = ["application/pdf", "image/jpeg", "image/png"];
export const TAM_MAX = 10 * 1024 * 1024;

/** Valida tipo, comprime si es foto y revisa el tamaño. Lanza con el mensaje para la pantalla. */
export async function prepararComprobante(original) {
  if (!MIME_OK.includes(original.type)) throw new Error("Solo se acepta PDF, JPG o PNG");
  const listo = await comprimirImagen(original);
  if (listo.size > TAM_MAX) throw new Error("El archivo no puede pesar más de 10 MB");
  return { archivo: listo, pesoOriginal: listo.size < original.size ? original.size : null };
}

export function leerArchivoComoBase64(archivo) {
  return new Promise((resolve, reject) => {
    const lector = new FileReader();
    lector.onload = () => resolve(String(lector.result).split(",")[1]);
    lector.onerror = reject;
    lector.readAsDataURL(archivo);
  });
}

/** Lee la respuesta y lanza con el `{ error }` del servidor si no fue 2xx. */
export async function respuestaOError(r) {
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error || `El sistema respondió con error ${r.status}`);
  return data;
}

// Clases largas de Tailwind, fuera de las líneas de JSX (regla de 200 caracteres).
export const inputCls = "w-full neu-campo rounded-lg px-2.5 py-1.5 text-sm focus:outline-none focus:border-blue-500";
export const etiquetaCls = "text-xs text-slate-500 block mb-1";
export const fondoModalCls = "fixed inset-0 bg-black/40 flex items-center justify-center z-40 p-4";
export const panelModalCls = "neu-panel rounded-2xl shadow-xl w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden";
export const cabeceraModalCls = "px-4 py-3 border-b border-black/5 flex items-center justify-between shrink-0";
export const cuerpoModalCls = "flex-1 min-h-0 overflow-y-auto p-4 space-y-3";
export const pieModalCls = "px-4 py-3 border-t border-black/5 flex items-center justify-end gap-2 shrink-0";
export const botonSecundarioCls = "px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 rounded";
export const botonPrimarioCls = "px-4 py-1.5 text-sm bg-[#1a7fe8] text-white rounded hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed";
export const botonPeligroCls = "px-4 py-1.5 text-sm bg-red-600 text-white rounded hover:bg-red-700 disabled:opacity-40 disabled:cursor-not-allowed";
export const botonBarraCls = "flex items-center gap-1.5 neu-boton rounded-lg px-3 py-1.5 text-sm text-slate-600";
export const botonAccionCls = "flex items-center gap-1.5 bg-[#1a7fe8] text-white rounded px-3 py-1.5 text-sm hover:bg-blue-700";
export const errorCajaCls = "bg-red-50 border border-red-300 text-red-700 text-sm rounded px-3 py-2";
