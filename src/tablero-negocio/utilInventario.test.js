import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  pesosDeCentavos, piezasDeDiezmilesimas, presentarFilaInventario, presentarTotalInventario, presentarComparacion,
  presentarDepartamentos, prepararSerieInventario, filasCSVInventario, caducarResumen, INTERVALO_REFRESCO_MS,
  globoDelDia,
} from "./utilInventario.js";
import { descargarCSV } from "../reportes/exportarCSV.js";

const AHORA = "2026-12-04T18:00:00.000Z";
const RECIENTE = "2026-12-04T15:00:00.000Z";
const VIEJA = "2026-12-01T16:30:00.000Z";

/** Tienda como la devuelve GET /api/tablero-negocio/inventario (backend/tableroInventario.js). */
function tienda(extra = {}) {
  return {
    sucursal_id: 1, nombre: "Ocosingo", tipo: "fisica", agente: { version: "1.1.0", costos_recibidos_en: RECIENTE },
    estado: "valuado", motivos: [], piezas_diezmilesimas: "1250000", articulos_positivos: 80, negativos: 0, sin_costo: 0,
    costo_cero: 0, iva_pendiente: 0, sin_catalogo: 0, costo_no_recibido: 0, subtotal_centavos: "12345678",
    total_centavos: "12345678",
    frescura: { capturado_desde: RECIENTE, capturado_hasta: RECIENTE, recibido_hasta: RECIENTE, costo_desde: RECIENTE,
      sin_confirmar: 0, vieja: false, umbral_horas: 36 },
    departamentos: [], comparacion: { disponible: false, motivo: "sin_cierre" },
    ...extra,
  };
}
const pendiente = (extra) => tienda({ estado: "pendiente", total_centavos: null, ...extra });
const SIN_DATOS = tienda({
  sucursal_id: 7, nombre: "Palenque", estado: "sin_datos", motivos: ["sin_datos"], piezas_diezmilesimas: null,
  articulos_positivos: null, negativos: null, sin_costo: null, costo_cero: null, iva_pendiente: null, sin_catalogo: null,
  costo_no_recibido: null, subtotal_centavos: null, total_centavos: null, agente: { version: null, costos_recibidos_en: null },
  frescura: { capturado_desde: null, capturado_hasta: null, recibido_hasta: null, costo_desde: null, sin_confirmar: null,
    vieja: null, umbral_horas: 36 },
});

test("dinero exacto desde centavos en texto, sin pasar por Number", () => {
  assert.equal(pesosDeCentavos("12345678"), "$123,456.78");
  assert.equal(pesosDeCentavos("5"), "$0.05");
  assert.equal(pesosDeCentavos("0"), "$0.00");
  assert.equal(pesosDeCentavos("900719925474099312"), "$9,007,199,254,740,993.12");
  assert.equal(pesosDeCentavos("-150"), "-$1.50");
  assert.equal(pesosDeCentavos(null), null);
  assert.equal(pesosDeCentavos(undefined), null);
  assert.equal(pesosDeCentavos("12a"), null);
});

test("piezas desde diezmilésimas", () => {
  assert.equal(piezasDeDiezmilesimas("1250000"), "125");
  assert.equal(piezasDeDiezmilesimas("123456789"), "12,345.6789");
  assert.equal(piezasDeDiezmilesimas("15000"), "1.5");
  assert.equal(piezasDeDiezmilesimas(null), null);
});

test("valuada: total definitivo con su rótulo, sin avisos", () => {
  const p = presentarFilaInventario(tienda(), AHORA);
  assert.equal(p.importe.tipo, "total");
  assert.equal(p.importe.texto, "$123,456.78");
  assert.equal(p.importe.titulo, "Inventario a costo con IVA");
  assert.deepEqual(p.avisos, []);
  assert.equal(p.piezas, "125");
  assert.equal(p.sumable, true);
});

test("agente viejo: «Falta actualizar el agente» y nunca $0", () => {
  const fila = pendiente({ motivos: ["agente_sin_costos", "sin_costo"], sin_costo: 80, costo_no_recibido: 80,
    subtotal_centavos: "0", agente: { version: null, costos_recibidos_en: null } });
  const p = presentarFilaInventario(fila, AHORA);
  assert.ok(p.avisos.some((a) => a.startsWith("Falta actualizar el agente")), p.avisos.join(" | "));
  assert.equal(p.importe.tipo, "pendiente");
  assert.doesNotMatch(JSON.stringify(p), /\$0\.00/);
  assert.equal(p.importe.texto, "Sin valor conocido todavía");
  assert.equal(p.importe.titulo, "Total pendiente");
});

test("actualizado sin costo: «N artículos sin costo», y el costo cero cuenta ahí mismo", () => {
  const fila = pendiente({ motivos: ["sin_costo"], sin_costo: 3, costo_cero: 2, subtotal_centavos: "500000" });
  const p = presentarFilaInventario(fila, AHORA);
  const aviso = p.avisos.find((a) => a.startsWith("3 artículos sin costo"));
  assert.ok(aviso, p.avisos.join(" | "));
  assert.match(aviso, /2 con costo \$0 en SICAR/);
  assert.equal(p.importe.texto, "Parcial: $5,000.00");
  assert.match(p.importe.detalle, /faltan 3 artículos sin costo/);
});

test("agente viejo y además artículos sin costo en SICAR no se cuentan dos veces", () => {
  const fila = pendiente({ motivos: ["agente_sin_costos", "sin_costo"], sin_costo: 10, costo_no_recibido: 7, subtotal_centavos: "100" });
  const p = presentarFilaInventario(fila, AHORA);
  assert.ok(p.avisos.some((a) => a.includes("7 artículos llegaron sin costo")), p.avisos.join(" | "));
  assert.ok(p.avisos.some((a) => a.startsWith("3 artículos sin costo")), p.avisos.join(" | "));
});

test("costo recibido sin base fiscal: «IVA por confirmar»", () => {
  const p = presentarFilaInventario(pendiente({ motivos: ["iva_pendiente"], iva_pendiente: 4, subtotal_centavos: "100" }), AHORA);
  assert.ok(p.avisos.some((a) => a.startsWith("IVA por confirmar")), p.avisos.join(" | "));
  assert.match(p.importe.detalle, /IVA por confirmar/);
});

test("datos viejos: «Sin confirmar desde …» con la fecha más antigua", () => {
  const fila = pendiente({ motivos: ["vieja"],
    frescura: { ...tienda().frescura, capturado_desde: VIEJA, costo_desde: RECIENTE, vieja: true } });
  const p = presentarFilaInventario(fila, AHORA);
  assert.match(p.frescura.texto, /^Sin confirmar desde 01\/12\/2026 10:30$/);
  assert.equal(p.frescura.vieja, true);
  assert.match(p.importe.detalle, /sin confirmar desde 01\/12\/2026 10:30/);
});

test("un contacto nuevo del agente no cambia el texto de frescura", () => {
  const base = pendiente({ motivos: ["vieja"], frescura: { ...tienda().frescura, capturado_desde: VIEJA, vieja: true } });
  const conContacto = { ...base, agente: { version: "1.1.0", costos_recibidos_en: AHORA },
    frescura: { ...base.frescura, recibido_hasta: AHORA, capturado_hasta: AHORA } };
  assert.equal(presentarFilaInventario(conContacto, AHORA).frescura.texto, presentarFilaInventario(base, AHORA).frescura.texto);
});

test("filas previas sin fecha de captura: «Recepción …; captura sin confirmar»", () => {
  const fila = pendiente({ motivos: ["sin_confirmar", "vieja"],
    frescura: { ...tienda().frescura, capturado_desde: null, sin_confirmar: 80, vieja: true, recibido_hasta: VIEJA } });
  assert.equal(presentarFilaInventario(fila, AHORA).frescura.texto, "Recepción 01/12/2026 10:30; captura sin confirmar");
});

test("total pendiente y subtotal nunca llevan el mismo rótulo que el total", () => {
  const valuada = presentarFilaInventario(tienda(), AHORA);
  const parcial = presentarFilaInventario(pendiente({ motivos: ["sin_costo"], sin_costo: 1, subtotal_centavos: "12345678" }), AHORA);
  assert.notEqual(valuada.importe.titulo, parcial.importe.titulo);
  assert.notEqual(valuada.importe.texto, parcial.importe.texto);
  assert.match(parcial.importe.texto, /^Parcial: /);
});

test("sin datos tiene prioridad: no hay importe ni otros avisos", () => {
  const p = presentarFilaInventario(SIN_DATOS, AHORA);
  assert.equal(p.importe.tipo, "sin_datos");
  assert.equal(p.importe.texto, "Sin datos de inventario");
  assert.equal(p.piezas, null);
  assert.equal(p.avisos.length, 1);
  assert.match(p.avisos[0], /agente/);
  assert.doesNotMatch(JSON.stringify(p), /\$0|NaN|null artículos|undefined/);
});

test("negativos y sin catálogo se avisan aparte", () => {
  const p = presentarFilaInventario(pendiente({ motivos: ["negativos", "sin_catalogo"], negativos: 2, sin_catalogo: 5 }), AHORA);
  assert.ok(p.avisos.some((a) => a.startsWith("2 artículos con existencia negativa")), p.avisos.join(" | "));
  assert.ok(p.avisos.some((a) => a.startsWith("5 artículos sin catálogo")), p.avisos.join(" | "));
});

test("MercadoLibre: fila informativa que no suma", () => {
  const p = presentarFilaInventario({ sucursal_id: 5, nombre: "MercadoLibre", tipo: "virtual", nota: "Virtual; inventario en tiendas" });
  assert.equal(p.sumable, false);
  assert.equal(p.importe.tipo, "informativa");
  assert.equal(p.importe.texto, "Virtual; inventario en tiendas");
});

test("CEDIS sí suma", () => {
  assert.equal(presentarFilaInventario(tienda({ sucursal_id: 6, nombre: "CEDIS", tipo: "cedis" }), AHORA).sumable, true);
});

test("total del negocio: definitivo solo completo; si no, pendiente con parcial y tiendas faltantes", () => {
  const completo = presentarTotalInventario({ total: { total_centavos: "100", subtotal_centavos: "100", piezas_diezmilesimas: "10000",
    completo: true, pendientes: [], tiendas_con_datos: 2, tiendas_incluidas: 2, comparacion: { disponible: false, motivo: "sin_cierre" } },
  tiendas: [tienda()] });
  assert.equal(completo.importe.tipo, "total");
  const faltante = presentarTotalInventario({ total: { total_centavos: null, subtotal_centavos: "100", piezas_diezmilesimas: "10000",
    completo: false, pendientes: [7], tiendas_con_datos: 1, tiendas_incluidas: 2, comparacion: { disponible: false, motivo: "actual_incompleto" } },
  tiendas: [tienda(), SIN_DATOS] });
  assert.equal(faltante.importe.tipo, "pendiente");
  assert.equal(faltante.importe.titulo, "Total pendiente");
  assert.equal(faltante.importe.texto, "Parcial: $1.00");
  assert.match(faltante.importe.detalle, /Palenque/);
});

test("comparación solo con cierres comparables", () => {
  assert.match(presentarComparacion({ disponible: false, motivo: "sin_cierre" }).texto, /Sin comparación/);
  assert.match(presentarComparacion({ disponible: false, motivo: "cobertura_distinta" }).texto, /mismas tiendas/);
  assert.match(presentarComparacion({ disponible: false, motivo: "actual_incompleto" }).texto, /incompleto/);
  assert.match(presentarComparacion(undefined).texto, /Sin comparación/);
  const sube = presentarComparacion({ disponible: true, fecha: "2026-11-30", anterior_centavos: "10000", diferencia_centavos: "2500",
    porcentaje: "25.0" });
  assert.equal(sube.texto, "+$25.00 (+25.0 %) contra el cierre del 30/11/2026");
  const baja = presentarComparacion({ disponible: true, fecha: "2026-11-30", anterior_centavos: "10000", diferencia_centavos: "-2500",
    porcentaje: "-25.0" });
  assert.equal(baja.texto, "-$25.00 (-25.0 %) contra el cierre del 30/11/2026");
});

test("cierre anterior en cero: diferencia absoluta y porcentaje no disponible", () => {
  const c = presentarComparacion({ disponible: true, fecha: "2026-11-30", anterior_centavos: "0", diferencia_centavos: "500",
    porcentaje: null });
  assert.equal(c.texto, "+$5.00 (porcentaje no disponible) contra el cierre del 30/11/2026");
});

test("departamentos: null es «Sin departamento» y lo parcial dice parcial", () => {
  const fila = pendiente({ departamentos: [
    { departamento: "Guitarras", piezas_diezmilesimas: "20000", articulos_positivos: 2, negativos: 0, sin_costo: 0, iva_pendiente: 0,
      subtotal_centavos: "300000" },
    { departamento: null, piezas_diezmilesimas: "10000", articulos_positivos: 1, negativos: 1, sin_costo: 1, iva_pendiente: 0,
      subtotal_centavos: "0" },
  ] });
  const [g, sin] = presentarDepartamentos(fila);
  assert.equal(g.nombre, "Guitarras");
  assert.equal(g.importe, "Parcial: $3,000.00");
  assert.equal(sin.nombre, "Sin departamento");
  assert.equal(sin.importe, "Sin valor conocido");
  const valuados = presentarDepartamentos(tienda({ departamentos: [fila.departamentos[0]] }));
  assert.equal(valuados[0].importe, "$3,000.00");
});

const HISTORIAL = {
  desde: "2026-12-01", hasta: "2026-12-03", fechas: ["2026-12-01", "2026-12-02", "2026-12-03"],
  tiendas: [{ sucursal_id: 1, nombre: "Ocosingo", tipo: "fisica" }, { sucursal_id: 6, nombre: "CEDIS", tipo: "cedis" }],
  series: [
    { sucursal_id: 1, puntos: [
      { estado: "valuado", total_centavos: "100000", subtotal_centavos: "100000" },
      null,
      { estado: "pendiente", total_centavos: null, subtotal_centavos: "90000", motivos: ["sin_costo"] },
    ] },
    { sucursal_id: 6, puntos: [{ estado: "valuado", total_centavos: "0", subtotal_centavos: "0" }, null, null] },
  ],
  total: { puntos: [
    { total_centavos: "100000", subtotal_centavos: "100000", tiendas_con_foto: 2, tiendas_incluidas: 2 },
    null,
    { total_centavos: null, subtotal_centavos: "90000", tiendas_con_foto: 1, tiendas_incluidas: 2 },
  ] },
};

test("curvas: huecos y pendientes quedan null, nunca cero; el subtotal no entra en la línea", () => {
  const s = prepararSerieInventario(HISTORIAL);
  assert.deepEqual(s.lineas.map((l) => l.clave), ["total", "t1", "t6"]);
  assert.equal(s.datos[0].t1, 1000);
  assert.equal(s.datos[0].t6, 0); // cero real valuado, sí se dibuja
  assert.equal(s.datos[1].t1, null);
  assert.equal(s.datos[1].total, null);
  assert.equal(s.datos[2].t1, null);
  assert.equal(s.datos[2].total, null);
  assert.equal(s.datos[2].info.t1.texto, "Pendiente (parcial $900.00)");
  assert.equal(s.datos[1].info.t1.texto, "Sin foto ese día");
  assert.equal(s.datos[2].info.total.texto, "Pendiente (parcial $900.00) · 1 de 2 tiendas con foto");
  assert.equal(s.hayValores, true);
});

test("serie vacía o sin días completos lo dice", () => {
  const vacia = prepararSerieInventario({ fechas: ["2026-12-01"], tiendas: [], series: [], total: { puntos: [null] } });
  assert.equal(vacia.hayValores, false);
  assert.equal(prepararSerieInventario(null).datos.length, 0);
});

const RESUMEN = {
  fecha: "2026-12-04", consultado_en: AHORA,
  tiendas: [
    tienda({ nombre: "Tienda, Centro ñ" }),
    pendiente({ sucursal_id: 2, nombre: "=HYPERLINK(\"x\")", motivos: ["sin_costo"], sin_costo: 3, costo_cero: 1, subtotal_centavos: "250" }),
    SIN_DATOS,
  ],
  virtuales: [{ sucursal_id: 5, nombre: "MercadoLibre", tipo: "virtual", nota: "Virtual; inventario en tiendas" }],
  total: { total_centavos: null, subtotal_centavos: "12345928", piezas_diezmilesimas: "2500000", completo: false, pendientes: [2, 7],
    tiendas_con_datos: 2, tiendas_incluidas: 3, comparacion: { disponible: false, motivo: "actual_incompleto" } },
};

test("CSV: encabezado distingue IVA; nulos son celda vacía con estado, nunca $0", () => {
  const { encabezados, filas } = filasCSVInventario(RESUMEN);
  const col = (nombre) => encabezados.indexOf(nombre);
  assert.ok(col("Inventario a costo con IVA (definitivo)") >= 0);
  assert.ok(col("Subtotal conocido con IVA (parcial)") >= 0);
  assert.ok(col("Artículos sin costo (incluye costo cero)") >= 0);
  for (const nombre of ["Tienda", "Piezas", "Artículos con existencia", "Existencia negativa", "Estado", "IVA por confirmar",
    "Captura más antigua", "Última recepción", "Frescura"]) assert.ok(col(nombre) >= 0, nombre);
  const [ocosingo, segunda, palenque, ml, total] = filas;
  assert.equal(ocosingo[col("Inventario a costo con IVA (definitivo)")], "123456.78");
  assert.equal(segunda[col("Inventario a costo con IVA (definitivo)")], "");
  assert.equal(segunda[col("Subtotal conocido con IVA (parcial)")], "2.50");
  assert.equal(segunda[col("Artículos sin costo (incluye costo cero)")], 3);
  assert.match(segunda[col("Estado")], /Total pendiente/);
  assert.equal(palenque[col("Piezas")], "");
  assert.equal(palenque[col("Subtotal conocido con IVA (parcial)")], "");
  assert.match(palenque[col("Estado")], /Sin datos de inventario/);
  assert.equal(ml[col("Inventario a costo con IVA (definitivo)")], "");
  assert.match(ml[col("Estado")], /no suma/);
  assert.equal(total[col("Tienda")], "Total del negocio");
  assert.equal(total[col("Inventario a costo con IVA (definitivo)")], "");
  assert.equal(total[col("Subtotal conocido con IVA (parcial)")], "123459.28");
  for (const fila of filas) for (const celda of fila) assert.doesNotMatch(String(celda), /NaN|undefined|null|\$0\.00/);
  // Ningún importe desconocido se vuelve "0" o "0.00": solo vacío.
  const dinero = [col("Inventario a costo con IVA (definitivo)"), col("Subtotal conocido con IVA (parcial)")];
  for (const fila of [segunda, palenque, ml, total]) assert.notEqual(fila[dinero[0]], "0.00");
  assert.equal(palenque[col("Artículos sin costo (incluye costo cero)")], "");
});

test("CSV pasa por descargarCSV: coma, acentos y fórmula quedan protegidos", async () => {
  let blob = null;
  const antes = { URL: globalThis.URL, document: globalThis.document };
  globalThis.URL = { createObjectURL: (b) => { blob = b; return "blob:x"; }, revokeObjectURL: () => {} };
  globalThis.document = { createElement: () => ({ click() {} }) };
  try {
    const { encabezados, filas } = filasCSVInventario(RESUMEN);
    descargarCSV("inventario.csv", encabezados, filas);
  } finally {
    globalThis.URL = antes.URL;
    globalThis.document = antes.document;
  }
  const texto = await blob.text();
  assert.match(texto, /"Tienda, Centro ñ"/);
  assert.match(texto, /"'=HYPERLINK\(""x""\)"/);
  assert.match(texto, /Artículos sin costo \(incluye costo cero\)/);
});

test("el código no convierte nulos en cero", () => {
  const fuente = readFileSync(new URL("./utilInventario.js", import.meta.url), "utf8");
  assert.doesNotMatch(fuente, /\|\|\s*0(?![.\d])/);
  assert.doesNotMatch(fuente, /\?\?\s*0(?![.\d])/);
  assert.doesNotMatch(fuente, /Number\(null\)/);
});

// Recorrido completo (revisión 2026-12-09): el servidor no da total si el agente no ha terminado su vuelta completa.
test("recorrido incompleto: aviso claro para el dueño y el parcial lo dice", () => {
  const p = presentarFilaInventario(pendiente({ motivos: ["recorrido_incompleto"], subtotal_centavos: "500000" }), AHORA);
  const aviso = p.avisos.find((a) => a.startsWith("El agente de esta tienda todavía no termina de mandar el inventario completo"));
  assert.ok(aviso, p.avisos.join(" | "));
  assert.match(aviso, /el total aparece cuando termine/);
  assert.equal(p.importe.tipo, "pendiente");
  assert.equal(p.importe.texto, "Parcial: $5,000.00");
  assert.match(p.importe.detalle, /faltan la vuelta completa del agente \(inventario completo\)/);
  assert.doesNotMatch(p.importe.detalle, /falta confirmar datos/);
});

test("artículos que no llegaron en la última vuelta completa se nombran así, no como «sin fecha de captura»", () => {
  const fila = pendiente({ motivos: ["sin_confirmar", "vieja"],
    frescura: { ...tienda().frescura, sin_confirmar: 3, fuera_del_recorrido: 2, vieja: true, recorrido_desde: RECIENTE } });
  const texto = presentarFilaInventario(fila, AHORA).frescura.texto;
  assert.match(texto, /2 artículos no llegaron en la última vuelta completa del agente/);
  assert.match(texto, /1 artículo sin fecha de captura/);
  const solo = pendiente({ motivos: ["sin_confirmar", "vieja"],
    frescura: { ...tienda().frescura, sin_confirmar: 1, fuera_del_recorrido: 1, vieja: true, recorrido_desde: RECIENTE } });
  assert.doesNotMatch(presentarFilaInventario(solo, AHORA).frescura.texto, /sin fecha de captura/);
});

test("la vuelta completa vieja cuenta como el dato más antiguo de la frescura", () => {
  const fila = pendiente({ motivos: ["vieja"], frescura: { ...tienda().frescura, recorrido_desde: VIEJA, vieja: true } });
  assert.equal(presentarFilaInventario(fila, AHORA).frescura.texto, "Sin confirmar desde 01/12/2026 10:30");
});

// Pantalla abierta (revisión 2026-12-09): el «Al día» caduca solo, aunque nadie apriete Actualizar.
const ABIERTO = {
  fecha: "2026-12-04", consultado_en: AHORA, umbral_horas: 36,
  tiendas: [
    tienda({ frescura: { ...tienda().frescura, recorrido_desde: "2026-12-04T14:00:00.000Z", fuera_del_recorrido: 0 },
      comparacion: { disponible: true, fecha: "2026-11-30", diferencia_centavos: "100", porcentaje: "1.0" } }),
    tienda({ sucursal_id: 6, nombre: "CEDIS", tipo: "cedis", frescura: { ...tienda().frescura, capturado_desde: "2026-12-04T17:00:00.000Z",
      costo_desde: "2026-12-04T17:00:00.000Z", recorrido_desde: "2026-12-04T16:00:00.000Z" } }),
  ],
  virtuales: [{ sucursal_id: 5, nombre: "MercadoLibre", tipo: "virtual", nota: "Virtual; inventario en tiendas" }],
  total: { total_centavos: "24691356", subtotal_centavos: "24691356", piezas_diezmilesimas: "2500000", completo: true, pendientes: [],
    tiendas_con_datos: 2, tiendas_incluidas: 2, comparacion: { disponible: true, fecha: "2026-11-30", diferencia_centavos: "5", porcentaje: "0.1" } },
};

test("caducidad local: antes del umbral no cambia nada", () => {
  // El dato más antiguo de Ocosingo es la vuelta de las 14:00: vence a las 02:00 del día 6 (UTC).
  assert.deepEqual(caducarResumen(ABIERTO, Date.parse("2026-12-06T01:59:59.000Z")), ABIERTO);
  assert.equal(caducarResumen(null, Date.parse(AHORA)), null);
});

test("caducidad local: pasado el umbral se retira «Al día» y el total pasa a pendiente sin perder lo conocido", () => {
  const ahora = Date.parse("2026-12-06T02:00:00.000Z");
  const r = caducarResumen(ABIERTO, ahora);
  const [oco, cedis] = r.tiendas;
  assert.equal(oco.estado, "pendiente");
  assert.equal(oco.total_centavos, null);
  assert.equal(oco.subtotal_centavos, "12345678");
  assert.equal(oco.frescura.vieja, true);
  assert.ok(oco.motivos.includes("vencida"));
  assert.equal(oco.comparacion.disponible, false);
  assert.equal(cedis.estado, "valuado", "CEDIS vence hasta las 04:00 del día 6");
  const fila = presentarFilaInventario(oco, ahora);
  assert.equal(fila.importe.tipo, "pendiente");
  assert.equal(fila.importe.texto, "Parcial: $123,456.78");
  assert.doesNotMatch(fila.frescura.texto, /Al día/);
  assert.match(fila.frescura.texto, /^Sin confirmar desde 04\/12\/2026 08:00/);
  assert.ok(fila.avisos.some((a) => a.includes("más de 36 horas")), fila.avisos.join(" | "));
  assert.equal(r.total.total_centavos, null);
  assert.equal(r.total.completo, false);
  assert.deepEqual(r.total.pendientes, [1]);
  assert.equal(r.total.comparacion.disponible, false);
  const total = presentarTotalInventario(r);
  assert.equal(total.importe.tipo, "pendiente");
  assert.match(total.importe.detalle, /Ocosingo/);
  // El CSV descargado con la pantalla vencida tampoco dice «Valuado».
  const { encabezados, filas } = filasCSVInventario(r);
  assert.match(filas[0][encabezados.indexOf("Estado")], /^Total pendiente/);
  assert.equal(filas[0][encabezados.indexOf("Inventario a costo con IVA (definitivo)")], "");
  // El original no se toca: llega una respuesta nueva y se vuelve a evaluar desde cero.
  assert.equal(ABIERTO.tiendas[0].estado, "valuado");
});

test("caducidad local: una tienda valuada sin ninguna fecha confirmada se trata como vencida (falla cerrando)", () => {
  const sinFechas = { ...ABIERTO, tiendas: [tienda({ frescura: { ...tienda().frescura, capturado_desde: null, costo_desde: null } })],
    total: { ...ABIERTO.total, tiendas_incluidas: 1 } };
  const r = caducarResumen(sinFechas, Date.parse(AHORA));
  assert.equal(r.tiendas[0].total_centavos, null);
  assert.equal(r.total.total_centavos, null);
});

test("la pantalla vuelve a consultar cada 10 minutos", () => {
  assert.equal(INTERVALO_REFRESCO_MS, 10 * 60 * 1000);
});

// Historial (revisión 2026-12-09): el globo de un día con TODAS las líneas pendientes también enseña fecha y parcial.
test("globo del historial: un día con todas las líneas en null muestra fecha y parcial, sin dibujar ceros", () => {
  const s = prepararSerieInventario(HISTORIAL);
  const lineas = s.lineas.map((l) => ({ ...l, color: "#000" }));
  const dia = s.datos[2]; // total y Ocosingo pendientes, CEDIS sin foto: todas las series null
  assert.deepEqual([dia.total, dia.t1, dia.t6], [null, null, null], "ninguna línea se dibuja ese día");
  // Así llega con filterNull={false}: una entrada por línea, todas con value null.
  const payload = lineas.map((l) => ({ dataKey: l.clave, value: null, payload: dia }));
  const g = globoDelDia({ payload, label: dia.etiqueta, activeIndex: 2, datos: s.datos, lineas });
  assert.equal(g.titulo, dia.etiqueta);
  assert.deepEqual(g.renglones.map((r) => [r.clave, r.texto]), [
    ["total", "Pendiente (parcial $900.00) · 1 de 2 tiendas con foto"], ["t1", "Pendiente (parcial $900.00)"], ["t6", "Sin foto ese día"]]);
  // Aunque la librería mande el payload vacío, el día se encuentra por su índice o su etiqueta.
  assert.deepEqual(globoDelDia({ payload: [], label: dia.etiqueta, activeIndex: 2, datos: s.datos, lineas }), g);
  assert.deepEqual(globoDelDia({ payload: [], label: dia.etiqueta, activeIndex: undefined, datos: s.datos, lineas }), g);
  assert.equal(globoDelDia({ payload: [], label: "no existe", datos: s.datos, lineas }), null);
  // Solo las líneas visibles van al globo.
  assert.deepEqual(globoDelDia({ payload, label: dia.etiqueta, activeIndex: 2, datos: s.datos, lineas: lineas.slice(1, 2) })
    .renglones.map((r) => r.clave), ["t1"]);
});

test("el globo del historial no filtra los días sin valor", () => {
  const fuente = readFileSync(new URL("./HistorialInventario.jsx", import.meta.url), "utf8");
  assert.match(fuente, /<Tooltip[^>]*filterNull=\{false\}/);
  assert.match(fuente, /globoDelDia\(/);
});

// Re-revisión 2026-12-09, hallazgo 3: también caduca la frescura de una tienda PENDIENTE con captura reciente.
test("caducidad local: una tienda pendiente deja de decir «Al día» pasado el umbral; sin total que retirar", () => {
  const pend = pendiente({ motivos: ["sin_costo"], sin_costo: 1, subtotal_centavos: "500000",
    frescura: { ...tienda().frescura, recorrido_desde: RECIENTE } });
  const resumen = { ...ABIERTO, tiendas: [pend, SIN_DATOS],
    total: { ...ABIERTO.total, total_centavos: null, completo: false, pendientes: [1, 7] } };
  assert.match(presentarFilaInventario(pend, AHORA).frescura.texto, /^Al día/);
  const antes = caducarResumen(resumen, Date.parse("2026-12-06T02:59:59.000Z"));
  assert.deepEqual(antes, resumen, "antes de 36 h no cambia");
  const r = caducarResumen(resumen, Date.parse("2026-12-06T15:00:00.000Z")); // 48 h después
  const fila = presentarFilaInventario(r.tiendas[0], AHORA);
  assert.doesNotMatch(fila.frescura.texto, /Al día/);
  assert.match(fila.frescura.texto, /^Sin confirmar desde 04\/12\/2026 09:00/);
  assert.equal(fila.frescura.vieja, true);
  assert.ok(fila.avisos.some((a) => a.includes("más de 36 horas")), fila.avisos.join(" | "));
  assert.equal(fila.importe.texto, "Parcial: $5,000.00", "el parcial se conserva");
  assert.deepEqual(r.tiendas[1], SIN_DATOS, "sin datos no tiene frescura que caducar");
  assert.deepEqual(r.total.pendientes, [1, 7], "no se duplican pendientes");
});

// Revisión 2026-12-09 (navegador): el globo usa la misma regla que la tabla; un parcial de $0.00 por falta de costos
// no es un valor conocido.
test("globo del historial: tienda pendiente sin ningún artículo valuado dice «sin valor conocido todavía», no $0.00", () => {
  const h = { fechas: ["2026-12-01"], tiendas: [{ sucursal_id: 1, nombre: "Ocosingo", tipo: "fisica" }],
    series: [{ sucursal_id: 1, puntos: [{ estado: "pendiente", total_centavos: null, subtotal_centavos: "0", articulos_positivos: 3,
      sin_costo: 3, iva_pendiente: 0 }] }], total: { puntos: [null] } };
  const s = prepararSerieInventario(h);
  assert.equal(s.datos[0].info.t1.texto, "Pendiente (sin valor conocido todavía)");
  const con = { ...h, series: [{ sucursal_id: 1, puntos: [{ ...h.series[0].puntos[0], subtotal_centavos: "90000", sin_costo: 2 }] }] };
  assert.equal(prepararSerieInventario(con).datos[0].info.t1.texto, "Pendiente (parcial $900.00)");
});
