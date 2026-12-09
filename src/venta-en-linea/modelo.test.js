import { test } from "node:test";
import assert from "node:assert/strict";
import {
  pesosACentavos, centavosATexto, etiquetasDeEstados, textoCedis, formatoFecha, mensajeDeError, alternarSeleccion,
  loteDeAprobacion, resumenHistorial, textoExclusion, textoFrescura, textoMotivoApagado, textoAviso, textoConexion,
} from "./modelo.js";

test("pesos a centavos exacto, sin flotantes, y rechazo de lo que no es un precio", () => {
  assert.equal(pesosACentavos("1.15"), 115);
  assert.equal(pesosACentavos("$12,500.50"), 1250050);
  assert.equal(pesosACentavos("12500.5"), 1250050);
  assert.equal(pesosACentavos(" 0.01 "), 1);
  assert.equal(pesosACentavos("9999999.99"), 999999999);
  for (const malo of ["", "0", "0.00", "1.155", "-5", "abc", "1e3", "12.", ".5", "1,2,3.4.5", null, 12]) {
    assert.equal(pesosACentavos(malo), null, String(malo));
  }
});

test("centavos a texto con miles y dos decimales", () => {
  assert.equal(centavosATexto(1250050), "$12,500.50");
  assert.equal(centavosATexto(1), "$0.01");
  assert.equal(centavosATexto(100000000), "$1,000,000.00");
  assert.equal(centavosATexto(null), "—");
});

test("estados conocidos llevan texto; uno desconocido se muestra, no se esconde", () => {
  const e = etiquetasDeEstados(["autorizado", "falta_foto", "estado_nuevo_del_servidor"]);
  assert.deepEqual(e.map((x) => x.texto), ["Autorizado", "Falta foto: se ve en la pestaña «En la página»", "estado_nuevo_del_servidor"]);
  assert.deepEqual(etiquetasDeEstados(undefined), []);
  assert.equal(textoExclusion({ motivo: "revocacion" }), "Revocado por Victor");
  assert.equal(textoExclusion(null), null);
});

test("CEDIS: sin dato no es cero, cero sí es cero, decimal y negativo se muestran completos", () => {
  assert.equal(textoCedis({ dato_presente: false }), "Sin dato CEDIS");
  assert.equal(textoCedis(null), "Sin dato CEDIS");
  assert.equal(textoCedis({ dato_presente: true, saldo_texto: "0.0000" }), "0 piezas");
  assert.equal(textoCedis({ dato_presente: true, saldo_texto: "1.0000" }), "1 pieza");
  assert.equal(textoCedis({ dato_presente: true, saldo_texto: "12.0000" }), "12 piezas");
  assert.equal(textoCedis({ dato_presente: true, saldo_texto: "-1.0000" }), "-1 pieza");
  assert.equal(textoCedis({ dato_presente: true, saldo_texto: "1.5000" }), "1.5000 (con decimales)");
});

test("fechas inválidas no truenan la pantalla", () => {
  assert.equal(formatoFecha("no es fecha"), "—");
  assert.equal(formatoFecha(null), "—");
  assert.match(formatoFecha("2026-11-29T18:00:00.000Z"), /2026/);
});

test("errores en palabras de la persona: 409 avisa que se recargó; 503 de cuenta muestra el motivo", () => {
  assert.match(mensajeDeError(409, { error: "El producto cambió." }), /volvió a cargar/);
  assert.equal(mensajeDeError(503, { codigo: "CUENTA_AUTORIZADORA_NO_DISPONIBLE", error: "Cerrada" }), "Cerrada");
  assert.match(mensajeDeError(401, {}), /sesión/);
  assert.match(mensajeDeError(500, null), /No se pudo/);
});

test("el lote de aprobación es solo lo marcado que sigue en la lista, con su revisión", () => {
  let sel = alternarSeleccion(new Set(), "A");
  sel = alternarSeleccion(sel, "B");
  sel = alternarSeleccion(sel, "B");
  sel = alternarSeleccion(sel, "C");
  const filas = [{ clave: "A", autorizacion: { revision: 3 } }, { clave: "D", autorizacion: { revision: 1 } }];
  assert.deepEqual(loteDeAprobacion(sel, filas), [{ clave: "A", revision_esperada: 3 }]);
});

test("el historial resume precios y grupos", () => {
  assert.equal(resumenHistorial({ accion: "precio_web", antes: { precio_centavos: null }, despues: { precio_centavos: 650000 } }),
    "Cambió el precio web: sin precio → $6,500.00");
  assert.equal(resumenHistorial({ accion: "autorizar_grupo", despues: { miembros: [1, 2] } }), "Autorizó un grupo (2 productos)");
  assert.equal(resumenHistorial({ accion: "otra_cosa" }), "otra_cosa");
  assert.equal(resumenHistorial({ accion: "agregar_capturista_precio", despues: { nombre: "Laura", login: "laura" } }),
    "Dio captura de precio web a Laura (laura)");
  assert.equal(resumenHistorial({ accion: "quitar_capturista_precio", despues: { nombre: "Laura", login: "laura" } }),
    "Quitó la captura de precio web a Laura (laura)");
});

test("el motivo del historial se lee en palabras, con acentos", async () => {
  const { textoMotivo } = await import("./modelo.js");
  assert.equal(textoMotivo("cambio_de_clasificacion_en_sicar"), "cambió su departamento o categoría en SICAR");
  assert.equal(textoMotivo("algo_nuevo"), "algo nuevo");
  assert.equal(textoMotivo(null), "");
});

test("pagina: textos de CEDIS, motivos, avisos y conexion en palabras de quien usa la pantalla", () => {
  assert.equal(textoFrescura({ fresca: true, motivo: "AL_DIA" }), "CEDIS al día");
  assert.match(textoFrescura({ fresca: true, motivo: "CIERRE_VALIDO" }), /cierre/i);
  assert.match(textoFrescura({ fresca: false, motivo: "VENCIDA" }), /sin avisar/i);
  assert.match(textoFrescura({ fresca: false, motivo: "SIN_AVISO" }), /nunca/i);
  assert.match(textoFrescura(null), /sin dato/i);
  assert.equal(textoMotivoApagado("SIN_FOTO"), "Falta foto");
  assert.match(textoMotivoApagado("ESPERA_PARTE_2B"), /todavía no se vende/i);
  assert.equal(textoMotivoApagado("RARO_NUEVO"), "RARO NUEVO");
  assert.match(textoAviso("PRECIO_REGRESADO"), /precio/i);
  assert.match(textoAviso("PRODUCTO_AJENO_PRENDIDO"), /apagó/i);
  assert.match(textoAviso("FALTA_GRUPO_IMPUESTOS"), /impuestos/i);
  assert.equal(textoAviso("OTRO_CODIGO"), "OTRO CODIGO");
  assert.match(textoConexion("sin_llave"), /llave/i);
  assert.equal(textoConexion("ok"), "Conectada");
  assert.equal(resumenHistorial({ accion: "ajustes_pagina", despues: { ps_id_tax_rules_group: 9 } }),
    "Cambió los ajustes de la página: grupo de impuestos 9");
});
