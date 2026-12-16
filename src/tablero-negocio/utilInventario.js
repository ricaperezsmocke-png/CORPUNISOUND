/**
 * utilInventario.js — Cómo se presenta el inventario a costo del Tablero del Negocio.
 *
 * Sin JSX a propósito, para probarlo con `node --test`. El dinero lo calcula el SERVIDOR
 * (backend/tableroInventario.js): aquí solo se le pone texto, nunca se suma ni se redondea.
 *
 * Reglas que esta capa no puede romper:
 *  - Lo desconocido viaja como null y se queda null: jamás se pinta como $0.
 *  - Un subtotal de una tienda incompleta se rotula «Parcial», nunca como el total.
 *  - El costo cero cuenta como «sin costo» (decisión de Victor, 2026-12-04).
 *  - Centavos y piezas llegan como texto exacto; se formatean con BigInt, sin pasar por Number.
 */
import { ZONA_TIENDA } from "../fechas.js";

const ENTERO = /^-?\d+$/;

function miles(digitos) {
  return digitos.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** "12345678" → "$123,456.78". null/undefined/basura → null (nunca "$0.00"). */
export function pesosDeCentavos(centavos) {
  if (typeof centavos !== "string" || !ENTERO.test(centavos)) return null;
  const valor = BigInt(centavos);
  const negativo = valor < 0n;
  const abs = negativo ? -valor : valor;
  const texto = `$${miles((abs / 100n).toString())}.${(abs % 100n).toString().padStart(2, "0")}`;
  return negativo ? `-${texto}` : texto;
}

/** Pesos como número decimal en texto para el CSV ("123456.78"), sin $ ni comas: Excel lo suma. */
export function pesosPlanos(centavos) {
  if (typeof centavos !== "string" || !ENTERO.test(centavos)) return "";
  const valor = BigInt(centavos);
  const abs = valor < 0n ? -valor : valor;
  return `${valor < 0n ? "-" : ""}${abs / 100n}.${(abs % 100n).toString().padStart(2, "0")}`;
}

function decimalDeDiezmilesimas(texto, conMiles) {
  if (typeof texto !== "string" || !ENTERO.test(texto)) return null;
  const valor = BigInt(texto);
  const abs = valor < 0n ? -valor : valor;
  const entero = (abs / 10000n).toString();
  const fraccion = (abs % 10000n).toString().padStart(4, "0").replace(/0+$/, "");
  const base = conMiles ? miles(entero) : entero;
  return `${valor < 0n ? "-" : ""}${base}${fraccion ? `.${fraccion}` : ""}`;
}

/** "1250000" → "125"; "123456789" → "12,345.6789". null → null. */
export const piezasDeDiezmilesimas = (texto) => decimalDeDiezmilesimas(texto, true);

const formatoFechaHora = new Intl.DateTimeFormat("es-MX", {
  timeZone: ZONA_TIENDA, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

/** ISO UTC → "01/12/2026 10:30" en hora de la tienda. */
export function fechaHora(iso) {
  if (!iso || Number.isNaN(Date.parse(iso))) return null;
  return formatoFechaHora.format(new Date(iso)).replace(",", "");
}

/** "2026-11-30" → "30/11/2026". */
export function fechaCorta(fecha) {
  const m = typeof fecha === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(fecha) : null;
  return m ? `${m[3]}/${m[2]}/${m[1]}` : null;
}

const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
const masAntigua = (a, b) => {
  if (!a) return b || null;
  if (!b) return a;
  return Date.parse(b) < Date.parse(a) ? b : a;
};

/** Frescura de la tienda. Solo depende de la captura y del costo: un contacto nuevo del agente no la cambia. */
function presentarFrescura(f) {
  if (!f) return { texto: "—", vieja: false };
  if (f.sin_confirmar > 0 && !f.capturado_desde) {
    return { texto: `Recepción ${fechaHora(f.recibido_hasta) || "sin fecha"}; captura sin confirmar`, vieja: true };
  }
  const desde = masAntigua(masAntigua(f.capturado_desde, f.costo_desde), f.recorrido_desde);
  if (f.vieja) {
    // Del servidor: sin_confirmar incluye los artículos con existencia que no llegaron en la última vuelta completa.
    const fuera = Number.isInteger(f.fuera_del_recorrido) && f.fuera_del_recorrido > 0 ? f.fuera_del_recorrido : null;
    const sinFecha = f.sin_confirmar > 0 && fuera !== null ? f.sin_confirmar - fuera : f.sin_confirmar;
    const partes = [];
    if (fuera) partes.push(`${plural(fuera, "artículo no llegó", "artículos no llegaron")} en la última vuelta completa del agente`);
    if (sinFecha > 0) partes.push(`${plural(sinFecha, "artículo", "artículos")} sin fecha de captura`);
    const extra = partes.length ? ` (${partes.join("; ")})` : "";
    return { texto: `Sin confirmar desde ${fechaHora(desde) || "fecha desconocida"}${extra}`, vieja: true };
  }
  return { texto: desde ? `Al día (dato más antiguo: ${fechaHora(desde)})` : "—", vieja: false };
}

const RECORRIDO_INCOMPLETO = "El agente de esta tienda todavía no termina de mandar el inventario completo "
  + "(lo que se ve puede ser solo una parte); el total aparece cuando termine su vuelta completa";
const recorridoIncompleto = (t) => Array.isArray(t.motivos) && t.motivos.includes("recorrido_incompleto");
const vencida = (horas) => `El dato ya tiene más de ${horas} horas desde su última confirmación; se está volviendo a consultar`;

/** Avisos de una tienda con datos, en el orden en que un dueño los atiende. */
function avisosDeTienda(t) {
  const avisos = [];
  if (recorridoIncompleto(t)) avisos.push(RECORRIDO_INCOMPLETO);
  if (Array.isArray(t.motivos) && t.motivos.includes("vencida")) avisos.push(vencida(t.frescura?.umbral_horas || 36));
  const noRecibido = t.costo_no_recibido > 0 ? t.costo_no_recibido : 0;
  const sinCostoSicar = t.sin_costo > noRecibido ? t.sin_costo - noRecibido : 0;
  if (noRecibido > 0) {
    const version = t.agente?.version ? ` (versión ${t.agente.version})` : "";
    avisos.push(`Falta actualizar el agente${version}: ${plural(noRecibido, "artículo llegó", "artículos llegaron")} sin costo`);
  }
  if (sinCostoSicar > 0) {
    const ceros = t.costo_cero > 0 ? `, ${t.costo_cero} con costo $0 en SICAR` : "";
    avisos.push(`${plural(sinCostoSicar, "artículo", "artículos")} sin costo (no suman${ceros}); corrígelos en SICAR`);
  }
  if (t.iva_pendiente > 0) avisos.push(`IVA por confirmar en ${plural(t.iva_pendiente, "artículo", "artículos")} (no suman)`);
  if (t.negativos > 0) avisos.push(`${plural(t.negativos, "artículo", "artículos")} con existencia negativa (no restan piezas ni dinero)`);
  if (t.sin_catalogo > 0) avisos.push(`${plural(t.sin_catalogo, "artículo", "artículos")} sin catálogo (van en «Sin departamento»)`);
  return avisos;
}

/** Lo que falta para que el parcial sea total, en frase corta. */
function faltantesDeTienda(t, frescura) {
  const faltan = [];
  if (recorridoIncompleto(t)) faltan.push("la vuelta completa del agente (inventario completo)");
  if (t.sin_costo > 0) faltan.push(plural(t.sin_costo, "artículo sin costo", "artículos sin costo"));
  if (t.iva_pendiente > 0) faltan.push(`IVA por confirmar en ${t.iva_pendiente}`);
  if (t.costo_no_recibido > 0) faltan.push("agente sin actualizar");
  if (frescura.vieja) faltan.push(frescura.texto.charAt(0).toLowerCase() + frescura.texto.slice(1));
  return faltan;
}

// Artículos con existencia que sí tienen valor. Un contador ausente no se supone cero: sin él no se afirma nada.
function valuados(t) {
  const cuentas = [t.articulos_positivos, t.sin_costo, t.iva_pendiente];
  if (!cuentas.every(Number.isInteger)) return null;
  return t.articulos_positivos - t.sin_costo - t.iva_pendiente;
}

/**
 * Una fila de tienda (física, CEDIS o la virtual de MercadoLibre) lista para pintar.
 * importe.tipo: total | pendiente | sin_datos | informativa.
 */
export function presentarFilaInventario(t) {
  const base = { id: t.sucursal_id, nombre: t.nombre || `Tienda ${t.sucursal_id}`, tipo: t.tipo };
  if (t.tipo === "virtual") {
    return { ...base, sumable: false, piezas: null, articulos: null, avisos: [], frescura: { texto: "—", vieja: false },
      importe: { tipo: "informativa", titulo: "No suma al total", texto: t.nota || "Virtual; inventario en tiendas", detalle: null },
      comparacion: null, departamentos: [] };
  }
  if (t.estado === "sin_datos") {
    return { ...base, sumable: true, piezas: null, articulos: null, frescura: { texto: "—", vieja: false },
      avisos: ["El agente de esta tienda todavía no ha mandado existencias"],
      importe: { tipo: "sin_datos", titulo: "Sin datos de inventario", texto: "Sin datos de inventario", detalle: null },
      comparacion: presentarComparacion(t.comparacion), departamentos: [] };
  }
  const frescura = presentarFrescura(t.frescura);
  let importe;
  if (t.estado === "valuado" && t.total_centavos !== null && t.total_centavos !== undefined) {
    importe = { tipo: "total", titulo: "Inventario a costo con IVA", texto: pesosDeCentavos(t.total_centavos), detalle: null };
  } else {
    const faltan = faltantesDeTienda(t, frescura);
    const conocido = valuados(t) > 0 && pesosDeCentavos(t.subtotal_centavos);
    importe = { tipo: "pendiente", titulo: "Total pendiente",
      texto: conocido ? `Parcial: ${conocido}` : "Sin valor conocido todavía",
      detalle: faltan.length ? `faltan ${faltan.join(", ")}` : "falta confirmar datos" };
  }
  return { ...base, sumable: true, piezas: piezasDeDiezmilesimas(t.piezas_diezmilesimas), articulos: t.articulos_positivos,
    avisos: avisosDeTienda(t), frescura, importe, comparacion: presentarComparacion(t.comparacion),
    departamentos: presentarDepartamentos(t) };
}

/** Fila «Total del negocio»: definitivo solo si TODAS las tiendas incluidas están valuadas. */
export function presentarTotalInventario(resumen) {
  const total = resumen?.total || {};
  const nombres = new Map((resumen?.tiendas || []).map((t) => [t.sucursal_id, t.nombre || `Tienda ${t.sucursal_id}`]));
  const piezas = piezasDeDiezmilesimas(total.piezas_diezmilesimas);
  let importe;
  if (total.completo && total.total_centavos !== null && total.total_centavos !== undefined) {
    importe = { tipo: "total", titulo: "Inventario del negocio a costo con IVA", texto: pesosDeCentavos(total.total_centavos), detalle: null };
  } else {
    const faltan = (total.pendientes || []).map((id) => nombres.get(id) || `Tienda ${id}`);
    const conocido = pesosDeCentavos(total.subtotal_centavos);
    importe = { tipo: "pendiente", titulo: "Total pendiente",
      texto: conocido ? `Parcial: ${conocido}` : "Sin valor conocido todavía",
      detalle: faltan.length ? `faltan por completar: ${faltan.join(", ")}` : "falta confirmar datos" };
  }
  const cobertura = total.tiendas_incluidas
    ? `${total.tiendas_con_datos ?? "—"} de ${total.tiendas_incluidas} tiendas con datos` : null;
  return { nombre: "Total del negocio", piezas, importe, cobertura, comparacion: presentarComparacion(total.comparacion) };
}

const SIN_COMPARAR = {
  sin_cierre: "Sin comparación disponible: no hay cierre del mes anterior",
  actual_incompleto: "Sin comparación: el valor de hoy está incompleto",
  cierre_incompleto: "Sin comparación: el cierre del mes anterior quedó incompleto",
  criterio_distinto: "Sin comparación: el cierre se calculó con otro criterio de IVA",
  cobertura_distinta: "Sin comparación: el cierre no incluyó las mismas tiendas",
};

/** Diferencia contra el cierre del mes anterior, tal como la calculó el servidor. Sin base comparable, no hay número. */
export function presentarComparacion(c) {
  if (!c || !c.disponible) {
    return { disponible: false, texto: SIN_COMPARAR[c?.motivo] || "Sin comparación disponible" };
  }
  const dif = pesosDeCentavos(c.diferencia_centavos);
  if (!dif) return { disponible: false, texto: "Sin comparación disponible" };
  const signo = dif.startsWith("-") ? "" : "+";
  let porcentaje = "porcentaje no disponible";
  if (c.porcentaje !== null && c.porcentaje !== undefined) porcentaje = `${c.porcentaje.startsWith("-") ? "" : "+"}${c.porcentaje} %`;
  const fecha = fechaCorta(c.fecha);
  return { disponible: true, texto: `${signo}${dif} (${porcentaje}) contra el cierre${fecha ? ` del ${fecha}` : ""}` };
}

/** Desglose por departamento. El importe de un departamento con faltantes, o de una tienda pendiente, dice «Parcial». */
export function presentarDepartamentos(t) {
  const completa = t?.estado === "valuado";
  return (t?.departamentos || []).map((d) => {
    const conValor = d.articulos_positivos - d.sin_costo - d.iva_pendiente;
    const monto = pesosDeCentavos(d.subtotal_centavos);
    let importe = "Sin valor conocido";
    if (conValor > 0 && monto) importe = completa && d.sin_costo === 0 && d.iva_pendiente === 0 ? monto : `Parcial: ${monto}`;
    const faltan = [];
    if (d.sin_costo > 0) faltan.push(plural(d.sin_costo, "sin costo", "sin costo"));
    if (d.iva_pendiente > 0) faltan.push(`${d.iva_pendiente} IVA por confirmar`);
    if (d.negativos > 0) faltan.push(`${d.negativos} negativos`);
    return { nombre: d.departamento === null || d.departamento === undefined ? "Sin departamento" : d.departamento,
      piezas: piezasDeDiezmilesimas(d.piezas_diezmilesimas), articulos: d.articulos_positivos, importe, avisos: faltan.join(" · ") };
  });
}

/** Centavos exactos → pesos como número solo para dibujar la gráfica. null sigue null. */
function pesosParaGrafica(centavos) {
  if (typeof centavos !== "string" || !ENTERO.test(centavos)) return null;
  const valor = BigInt(centavos);
  return Number(valor / 100n) + Number(valor % 100n) / 100;
}

// Misma regla que la tabla (presentarFilaInventario): sin ningún artículo valuado, el subtotal no es un valor conocido.
// Sin contadores (total del negocio, fotos viejas) solo un subtotal distinto de cero cuenta como parcial.
function parcialConocido(p) {
  const parcial = pesosDeCentavos(p.subtotal_centavos);
  if (!parcial) return null;
  const n = valuados(p);
  if (n !== null) return n > 0 ? parcial : null;
  return /^0+$/.test(p.subtotal_centavos) ? null : parcial;
}

function infoPunto(p) {
  if (!p) return { texto: "Sin foto ese día" };
  if (p.total_centavos !== null && p.total_centavos !== undefined) return { texto: pesosDeCentavos(p.total_centavos) };
  const parcial = parcialConocido(p);
  return { texto: parcial ? `Pendiente (parcial ${parcial})` : "Pendiente (sin valor conocido todavía)" };
}

/**
 * Serie del historial para Recharts. Solo se dibuja el valor DEFINITIVO: un día sin foto o pendiente queda null
 * (hueco, la línea no se conecta ni baja a cero). El parcial va al tooltip, nunca a la línea.
 */
export function prepararSerieInventario(historial) {
  if (!historial || !Array.isArray(historial.fechas)) return { datos: [], lineas: [], hayValores: false };
  const tiendas = historial.tiendas || [];
  const porId = new Map((historial.series || []).map((s) => [s.sucursal_id, s.puntos || []]));
  const totales = historial.total?.puntos || [];
  const lineas = [{ clave: "total", nombre: "Total del negocio" },
    ...tiendas.map((t) => ({ clave: `t${t.sucursal_id}`, nombre: t.nombre || `Tienda ${t.sucursal_id}` }))];
  let hayValores = false;
  const datos = historial.fechas.map((fecha, i) => {
    const fila = { fecha, etiqueta: fechaCorta(fecha), info: {} };
    const tot = totales[i] || null;
    fila.total = pesosParaGrafica(tot?.total_centavos);
    const cobertura = tot ? ` · ${tot.tiendas_con_foto} de ${tot.tiendas_incluidas} tiendas con foto` : "";
    fila.info.total = { texto: `${infoPunto(tot).texto}${cobertura}` };
    for (const t of tiendas) {
      const p = (porId.get(t.sucursal_id) || [])[i] || null;
      const clave = `t${t.sucursal_id}`;
      fila[clave] = pesosParaGrafica(p?.total_centavos);
      fila.info[clave] = infoPunto(p);
    }
    if (lineas.some((l) => fila[l.clave] !== null)) hayValores = true;
    return fila;
  });
  return { datos, lineas, hayValores };
}

const ESTADO_CSV = { total: "Valuado", pendiente: "Total pendiente", sin_datos: "Sin datos de inventario", informativa: "Informativa" };

export const ENCABEZADOS_CSV = [
  "Tienda", "Tipo", "Piezas", "Artículos con existencia", "Inventario a costo con IVA (definitivo)", "Subtotal conocido con IVA (parcial)",
  "Estado", "Artículos sin costo (incluye costo cero)", "Con costo cero", "IVA por confirmar", "Existencia negativa", "Sin catálogo",
  "Versión del agente", "Captura más antigua", "Captura más reciente", "Última recepción", "Costo confirmado desde", "Frescura",
  "Comparación contra cierre anterior", "Avisos",
];

const TIPO_CSV = { fisica: "Tienda", cedis: "CEDIS", virtual: "Virtual" };
const celda = (v) => (v === null || v === undefined ? "" : v);

function filaCSVTienda(t) {
  const p = presentarFilaInventario(t);
  if (t.tipo === "virtual") {
    const vacias = Array(ENCABEZADOS_CSV.length - 3).fill("");
    const fila = [p.nombre, TIPO_CSV.virtual, ...vacias];
    fila[ENCABEZADOS_CSV.indexOf("Estado")] = `Informativa, no suma: ${p.importe.texto}`;
    return fila;
  }
  const f = t.frescura || {};
  const estado = p.importe.tipo === "pendiente" ? `${ESTADO_CSV.pendiente}: ${p.importe.texto}; ${p.importe.detalle}` : ESTADO_CSV[p.importe.tipo];
  return [p.nombre, TIPO_CSV[t.tipo] || t.tipo, celda(decimalDeDiezmilesimas(t.piezas_diezmilesimas, false)), celda(t.articulos_positivos),
    pesosPlanos(t.total_centavos), pesosPlanos(t.subtotal_centavos), estado, celda(t.sin_costo), celda(t.costo_cero),
    celda(t.iva_pendiente), celda(t.negativos), celda(t.sin_catalogo), celda(t.agente?.version), celda(fechaHora(f.capturado_desde)),
    celda(fechaHora(f.capturado_hasta)), celda(fechaHora(f.recibido_hasta)), celda(fechaHora(f.costo_desde)),
    p.frescura.texto === "—" ? "" : p.frescura.texto, p.comparacion ? p.comparacion.texto : "", p.avisos.join("; ")];
}

/** Encabezados y renglones para descargarCSV (src/reportes/exportarCSV.js), que es quien escapa comas y fórmulas. */
export function filasCSVInventario(resumen) {
  const filas = [...(resumen?.tiendas || []), ...(resumen?.virtuales || [])].map(filaCSVTienda);
  const tot = presentarTotalInventario(resumen);
  const total = resumen?.total || {};
  const fila = Array(ENCABEZADOS_CSV.length).fill("");
  fila[0] = tot.nombre;
  fila[2] = celda(decimalDeDiezmilesimas(total.piezas_diezmilesimas, false));
  fila[4] = pesosPlanos(total.total_centavos);
  fila[5] = pesosPlanos(total.subtotal_centavos);
  fila[6] = tot.importe.tipo === "total" ? ESTADO_CSV.total : `${ESTADO_CSV.pendiente}: ${tot.importe.texto}; ${tot.importe.detalle}`;
  fila[ENCABEZADOS_CSV.indexOf("Frescura")] = celda(tot.cobertura);
  fila[ENCABEZADOS_CSV.indexOf("Comparación contra cierre anterior")] = tot.comparacion.texto;
  filas.push(fila);
  return { encabezados: ENCABEZADOS_CSV, filas };
}

/** Cada cuánto vuelve a consultar la pantalla abierta (además de al recuperar el foco). */
export const INTERVALO_REFRESCO_MS = 10 * 60 * 1000;

const INCOMPLETO = { disponible: false, motivo: "actual_incompleto" };

// Momento en que vence el dato de una tienda: el más antiguo de captura, costo y vuelta completa, más el umbral.
// null = no se puede saber (sin ninguna fecha válida): quien llama lo trata como vencido.
function venceEn(frescura, umbralHoras) {
  const f = frescura || {};
  const fechas = [f.capturado_desde, f.costo_desde, f.recorrido_desde].filter((x) => x && Number.isFinite(Date.parse(x)));
  if (!fechas.length) return null;
  const masVieja = Math.min(...fechas.map((x) => Date.parse(x)));
  return masVieja + umbralHoras * 3600 * 1000;
}

/**
 * Caducidad local del resumen ya recibido: la pantalla puede quedarse abierta horas. Una tienda «valuado» cuyo dato
 * más antiguo pasó el umbral deja de ser total (pasa a pendiente con su parcial), y con ella el total del negocio,
 * hasta que llegue una respuesta nueva del servidor. Función pura: no toca el resumen original.
 */
export function caducarResumen(resumen, ahora) {
  if (!resumen || !Array.isArray(resumen.tiendas)) return resumen;
  const vencidas = [];
  let cambio = false;
  const tiendas = resumen.tiendas.map((t) => {
    // Sin datos no hay frescura que caducar; ya vencida según el servidor, nada que agregar.
    if (t.estado === "sin_datos" || t.tipo === "virtual" || t.frescura?.vieja === true) return t;
    const umbral = Number(t.frescura?.umbral_horas) > 0 ? Number(t.frescura.umbral_horas)
      : Number(resumen.umbral_horas) > 0 ? Number(resumen.umbral_horas) : 36;
    const vence = venceEn(t.frescura, umbral);
    if (vence !== null && ahora < vence) return t;
    cambio = true;
    // Toda tienda con datos pierde «Al día»; el total solo se retira donde lo había.
    const caducada = { ...t, motivos: [...(t.motivos || []), "vencida"], frescura: { ...(t.frescura || {}), vieja: true } };
    if (t.estado !== "valuado") return caducada;
    vencidas.push(t.sucursal_id);
    return { ...caducada, estado: "pendiente", total_centavos: null, comparacion: INCOMPLETO };
  });
  if (!cambio) return resumen;
  if (!vencidas.length) return { ...resumen, tiendas };
  const total = resumen.total || {};
  const pendientes = [...(total.pendientes || []), ...vencidas.filter((id) => !(total.pendientes || []).includes(id))];
  return { ...resumen, tiendas,
    total: { ...total, total_centavos: null, completo: false, pendientes, comparacion: INCOMPLETO } };
}

/**
 * Contenido del globo del historial para el día bajo el dedo. Funciona aunque TODAS las líneas de ese día sean null
 * (todo pendiente o sin foto): el día se busca en la fila del payload, por su índice o por su etiqueta. Nunca inventa
 * valores: cada renglón es el texto ya preparado por prepararSerieInventario. null = no hay día que mostrar.
 */
export function globoDelDia({ payload, label, activeIndex, datos, lineas }) {
  const filas = Array.isArray(datos) ? datos : [];
  // Recharts puede mandar el índice como número o como texto ("2").
  const indice = /^\d+$/.test(String(activeIndex)) ? Number(activeIndex) : -1;
  let fila = (Array.isArray(payload) ? payload.find((p) => p && p.payload && p.payload.info) : null)?.payload || null;
  if (!fila && indice >= 0 && filas[indice] && filas[indice].etiqueta === label) fila = filas[indice];
  if (!fila) fila = filas.find((d) => d.etiqueta === label) || null;
  if (!fila) return null;
  return { titulo: fila.etiqueta, renglones: (lineas || []).map((l) => ({ clave: l.clave, nombre: l.nombre, color: l.color,
    texto: fila.info?.[l.clave]?.texto || "Sin dato" })) };
}
