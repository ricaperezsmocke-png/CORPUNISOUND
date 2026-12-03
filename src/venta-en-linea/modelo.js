/**
 * modelo.js — Lógica pura de la pantalla de Venta en Línea (Entrega 1). Sin React: se prueba con node --test.
 * El servidor es quien valida de verdad; aquí solo se evita mandar basura y se muestran los datos sin inventarlos.
 */

// Pesos escritos por una persona -> centavos enteros. Sin parseFloat * 100 (1.15 * 100 = 114.99999...).
// Acepta "$12,500.50", "12500.5", "12500". Rechaza tercer decimal, negativos, texto y cero.
export function pesosACentavos(texto) {
  if (typeof texto !== "string") return null;
  const limpio = texto.trim().replace(/^\$\s*/, "").replace(/,/g, "");
  const m = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(limpio);
  if (!m) return null;
  const centavos = Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0"));
  return centavos >= 1 ? centavos : null;
}

export function centavosATexto(centavos) {
  if (!Number.isSafeInteger(centavos)) return "—";
  const pesos = Math.floor(centavos / 100);
  const resto = String(centavos % 100).padStart(2, "0");
  return `$${String(pesos).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${resto}`;
}

export const ESTADOS = {
  autorizado: { texto: "Autorizado", tono: "verde" },
  nuevo_por_aprobar: { texto: "Nuevo por aprobar", tono: "ambar" },
  excluido: { texto: "Excluido", tono: "rojo" },
  sin_precio: { texto: "Sin precio web", tono: "ambar" },
  falta_foto: { texto: "Falta foto: se ve en la pestaña «En la página»", tono: "gris" },
  clave_vacia: { texto: "Sin clave en SICAR", tono: "rojo" },
  clave_duplicada: { texto: "Clave repetida en una tienda", tono: "rojo" },
  clasificacion_en_conflicto: { texto: "Clasificación SICAR en conflicto", tono: "rojo" },
  identidad_sin_observar: { texto: "Cambió en SICAR: vuelve a cargar", tono: "rojo" },
  sin_dato_cedis: { texto: "Sin dato CEDIS", tono: "gris" },
  cero_cedis: { texto: "Cero en CEDIS", tono: "gris" },
  cedis_negativa: { texto: "Existencia negativa en CEDIS", tono: "rojo" },
  cantidad_con_decimales: { texto: "Cantidad con decimales", tono: "rojo" },
  cedis_duplicado: { texto: "CEDIS con clave repetida", tono: "rojo" },
  fecha_lectura_invalida: { texto: "Fecha de lectura inválida", tono: "rojo" },
};

// Un estado que el servidor mande y aquí no se conozca se muestra tal cual: nunca se esconde.
export function etiquetasDeEstados(estados) {
  return (Array.isArray(estados) ? estados : []).map((e) => ({ id: e, ...(ESTADOS[e] || { texto: e, tono: "gris" }) }));
}

// La revocación se distingue de la exclusión: las dos bloquean, pero la persona debe saber cuál fue.
export function textoExclusion(exclusion) {
  if (!exclusion) return null;
  return exclusion.motivo === "revocacion" ? "Revocado por Victor" : "Excluido por Victor";
}

// Existencia de CEDIS: «sin dato» nunca se presenta como cero, y el decimal se muestra completo.
export function textoCedis(cedis) {
  if (!cedis || !cedis.dato_presente) return "Sin dato CEDIS";
  const texto = String(cedis.saldo_texto ?? "");
  const m = /^(-?\d+)\.(\d{4})$/.exec(texto);
  if (!m) return texto || "—";
  if (m[2] === "0000") return `${m[1]} ${Math.abs(Number(m[1])) === 1 ? "pieza" : "piezas"}`;
  return `${m[1]}.${m[2]} (con decimales)`;
}

export function formatoFecha(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "—";
  return new Date(ms).toLocaleString("es-MX", { timeZone: "America/Mexico_City", dateStyle: "medium", timeStyle: "short" });
}

// Errores del servidor en palabras de quien usa la pantalla. 409 = alguien cambió algo: se vuelve a cargar.
export function mensajeDeError(status, cuerpo) {
  if (status === 401) return "Tu sesión terminó. Vuelve a iniciar sesión.";
  if (status === 403) return cuerpo?.error || "No tienes permiso para esta acción.";
  if (status === 409) return `${cuerpo?.error || "El dato cambió mientras lo veías."} Se volvió a cargar la lista.`;
  if (status === 503 && cuerpo?.codigo === "CUENTA_AUTORIZADORA_NO_DISPONIBLE") return cuerpo.error;
  if (status === 503) return cuerpo?.error || "El sistema no está disponible en este momento. Intenta de nuevo.";
  return cuerpo?.error || "No se pudo completar la operación.";
}

export function alternarSeleccion(seleccion, clave) {
  const siguiente = new Set(seleccion);
  if (siguiente.has(clave)) siguiente.delete(clave);
  else siguiente.add(clave);
  return siguiente;
}

// Solo se manda lo que la persona marcó y que sigue en la lista: nunca «todo lo filtrado».
export function loteDeAprobacion(seleccion, filas) {
  const porClave = new Map((filas || []).filter((f) => f.clave).map((f) => [f.clave, f]));
  return [...seleccion].filter((c) => porClave.has(c))
    .map((clave) => ({ clave, revision_esperada: porClave.get(clave).autorizacion.revision }));
}

export const ACCIONES_HISTORIAL = {
  autorizar_grupo: "Autorizó un grupo",
  revocar_grupo: "Revocó un grupo",
  autorizar_producto: "Autorizó el producto",
  revocar_producto: "Revocó el producto",
  excluir_producto: "Excluyó el producto",
  levantar_exclusion: "Levantó la exclusión",
  aprobar_nuevo: "Aprobó un producto nuevo",
  precio_web: "Cambió el precio web",
  invalidar_por_cambio_sicar: "Venció por un cambio en SICAR",
  vincular_cuenta_autorizadora: "Vinculó la cuenta autorizadora",
  agregar_capturista_precio: "Dio captura de precio web a",
  quitar_capturista_precio: "Quitó la captura de precio web a",
  ajustes_pagina: "Cambió los ajustes de la página",
};
const NOMBRES_AJUSTE = { ps_id_tax_rules_group: "grupo de impuestos", ps_id_categoria_raiz: "sección raíz", ps_id_lang: "idioma" };

const MOTIVOS = {
  cambio_de_clasificacion_en_sicar: "cambió su departamento o categoría en SICAR",
  cambio_de_clave_en_sicar: "cambió su clave en SICAR",
  exclusion: "exclusión", revocacion: "revocación",
};
export const textoMotivo = (motivo) => (motivo ? MOTIVOS[motivo] || motivo.replace(/_/g, " ") : "");

export function resumenHistorial(fila) {
  const accion = ACCIONES_HISTORIAL[fila.accion] || fila.accion;
  if (fila.accion === "precio_web") {
    const antes = fila.antes?.precio_centavos, despues = fila.despues?.precio_centavos;
    return `${accion}: ${antes == null ? "sin precio" : centavosATexto(antes)} → ${centavosATexto(despues)}`;
  }
  if (fila.accion === "autorizar_grupo") return `${accion} (${fila.despues?.miembros?.length ?? 0} productos)`;
  if (fila.accion === "agregar_capturista_precio" || fila.accion === "quitar_capturista_precio") {
    return `${accion} ${fila.despues?.nombre ?? "?"} (${fila.despues?.login ?? "?"})`;
  }
  if (fila.accion === "ajustes_pagina") {
    return `${accion}: ${Object.entries(fila.despues || {}).map(([k, v]) => `${NOMBRES_AJUSTE[k] || k} ${v}`).join(", ")}`;
  }
  return accion;
}

// ---- La página (Entrega 2) ----
const FRESCURA = {
  AL_DIA: "CEDIS al día",
  CIERRE_VALIDO: "CEDIS con la lectura del cierre (fuera de horario)",
  VENCIDA: "CEDIS lleva más de 30 minutos sin avisar: la página no vende",
  SIN_AVISO: "CEDIS nunca ha avisado: la página no vende",
  CONFIG_INVALIDA: "El horario de CEDIS está mal configurado: la página no vende",
};
export const textoFrescura = (f) => (f ? FRESCURA[f.motivo] || f.motivo : "Sin dato de CEDIS");

const MOTIVOS_APAGADO = {
  SIN_FOTO: "Falta foto",
  SIN_REVISAR: "Todavía no se revisa en la página",
  ESPERA_PARTE_2B: "Listo, pero todavía no se vende (Parte 2b)",
};
export const textoMotivoApagado = (m) => (m ? MOTIVOS_APAGADO[m] || m.replace(/_/g, " ") : "");

const AVISOS = {
  PRECIO_REGRESADO: "Alguien cambió el precio en el panel; se regresó al precio web",
  PRENDIDO_A_MANO: "Alguien lo prendió en el panel; se apagó",
  PRODUCTO_AJENO_PRENDIDO: "Había un producto prendido que no dio de alta CORPUNISOUND; se apagó",
  ALTA_RECHAZADA: "La página no aceptó darlo de alta; se reintenta al cambiar su descripción en SICAR o en 24 horas",
  PRODUCTO_ADOPTADO: "Ya existía en la página con esa clave; se tomó en vez de duplicarlo",
  REFERENCIA_REPETIDA: "Hay dos o más productos con esa clave en la página; no se tocó",
  CATEGORIA_AMBIGUA: "Hay dos secciones iguales en la página; no se tocó",
  CLAVE_NO_PUBLICABLE: "La clave tiene signos que la página no acepta",
  SIN_SECCION: "No tiene departamento SICAR claro para ponerlo en una sección",
  FALTA_GRUPO_IMPUESTOS: "Falta decir el grupo de impuestos (IVA 16%) de la página: no se da de alta nada",
  CONFIG_INVALIDA: "Un ajuste de la página está mal",
  PRODUCTO_BORRADO_EN_PAGINA: "Alguien lo borró en la página",
  VENTA_SIN_EXISTENCIA_PERMITIDA: "Alguien le puso piezas o «vender sin existencia» en el panel; se regresó a 0",
  ERROR_AL_APAGAR: "La página no dejó apagarlo o ponerle existencia 0; se reintenta cada 5 minutos",
};
export const textoAviso = (codigo) => AVISOS[codigo] || String(codigo || "").replace(/_/g, " ");

export const textoConexion = (c) => (c === "ok" ? "Conectada" : c === "sin_llave" ? "Sin llave de la página (falta ponerla en Render)" : c || "—");
