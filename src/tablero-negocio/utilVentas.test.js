import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers";
import {
  presentarVenta, presentarTotalVentas, presentarComparacion, filasCSVVentas, prepararSerieVentas, crearControlCargaVentas,
  combinarRespuestas, textoPeriodo, ENCABEZADOS_CSV_VENTAS,
} from "./utilVentas.js";
import { descargarCSV } from "../reportes/exportarCSV.js";
import * as ventas from "./utilVentas.js";

test('arreglo2: total avisa cuales tiendas carecen de mostrador en pantalla y CSV', () => {
  const r = resumen({ tiendas: [tienda({ avisos: ['sin_mostrador'] }),
    tienda({ sucursal_id: 2, nombre: 'Yajalón' }), tienda({ sucursal_id: 6, nombre: 'CEDIS', avisos: ['sin_mostrador'] })] });
  const avisos = presentarTotalVentas(r).avisos.join(' ');
  assert.match(avisos, /total puede quedar corto/i);
  assert.match(avisos, /Ocosingo, CEDIS/);
  assert.doesNotMatch(avisos, /Yajalón/);
  const csv = filasCSVVentas(r);
  assert.equal(csv.filas.at(-1)[csv.encabezados.indexOf('Avisos')], avisos);
  assert.deepEqual(presentarTotalVentas(resumen({ tiendas: [tienda()] })).avisos, []);
});

test('arreglo2: serie sin mostrador es hueco con explicacion aun si conserva centavos', () => {
  const r = prepararSerieVentas({ meses: ['2024-03'], tiendas: [{ sucursal_id: 1, nombre: 'Ocosingo' }],
    series: [{ sucursal_id: 1, puntos: [{ mes: '2024-03', venta_centavos: '10000', estado: 'sin_mostrador', parcial: false }] }] });
  assert.equal(r.datos[0].t1, null);
  assert.equal(r.hayValores, false);
  assert.equal(r.datos[0].info.t1.texto, 'Sin ventas de mostrador cargadas');
});

test('auditoria: mostrador ausente no es cero en pantalla ni CSV', () => {
  const t = tienda({ venta_centavos: '10000', cliente_centavos: '10000', mostrador_centavos: '0', avisos: ['sin_mostrador'] });
  assert.equal(presentarVenta(t).detalle.mostrador, 'Sin datos');
  assert.equal(presentarVenta(t).venta.texto, '$100.00');
  const csv = filasCSVVentas(resumen({ tiendas: [t] }));
  assert.equal(csv.filas[0][csv.encabezados.indexOf('Venta de mostrador')], '');
  assert.match(csv.filas[0][csv.encabezados.indexOf('Avisos')], /no llegan ventas de mostrador/);
});

test('auditoria: utilidad total sin datos conserva ausencia en pantalla y CSV', () => {
  const r = resumen({ tiendas: [SIN_DATOS], total: { ...resumen().total, venta_centavos: null, subtotal_centavos: null,
    utilidad: { ...SIN_DATOS.utilidad, estado: 'sin_datos' } } });
  assert.equal(presentarTotalVentas(r).utilidad.texto, 'Sin datos de ventas');
  const csv = filasCSVVentas(r);
  assert.equal(csv.filas[1][csv.encabezados.indexOf('Estado de utilidad')], 'Sin datos de ventas');
  assert.equal(csv.filas[1][csv.encabezados.indexOf('Vendido con costo')], '');
});

test('auditoria: sin historia describe la carga disponible en pantalla y CSV', () => {
  const texto = 'No hay historia cargada suficiente para comparar';
  assert.equal(presentarComparacion(vacia('sin_historia'), 'centavos').texto, texto);
  const csv = filasCSVVentas(resumen({ tiendas: [SIN_COSTOS] }));
  assert.equal(csv.filas[0][csv.encabezados.indexOf('Estado vs mes anterior')], texto);
});

test('auditoria: denegacion de turno viejo gana y borra cifras y CSV', () => {
  const c = crearControlCargaVentas();
  const a = c.iniciar('2026-11');
  const b = c.iniciar('2026-12');
  c.aceptar(b, { resumen: resumen(), serie: {} });
  assert.equal(c.aceptar(a, { denegado: true }), 'denegado');
  assert.equal(c.estado().resumen, null);
  assert.equal(c.estado().serie, null);
  assert.deepEqual(filasCSVVentas(c.estado().resumen).filas, []);
  assert.equal(c.aceptar(b, { resumen: resumen(), serie: {} }), 'descartado');
});

test('auditoria: denegacion avisa al padre sin esperar la otra peticion', async () => {
  const fuente = readFileSync(new URL('./VentasUtilidad.jsx', import.meta.url), 'utf8');
  assert.match(fuente, /await recibirCargaVentas\(/);
  assert.doesNotMatch(fuente, /Promise\.all/);
  for (const negarResumen of [true, false]) {
    const c = crearControlCargaVentas();
    const turno = c.iniciar('2026-12');
    let resolver, avisos = 0, vista;
    const pendiente = new Promise(resolve => { resolver = resolve; });
    const denegada = Promise.resolve({ denegado: true });
    const carga = ventas.recibirCargaVentas({ control: c, turno,
      resumen: negarResumen ? denegada : pendiente, serie: negarResumen ? pendiente : denegada,
      onCambio: v => { vista = v; }, onDenegado: () => { avisos++; } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(avisos, 1);
    assert.equal(vista.denegado, true);
    assert.equal(vista.resumen, null);
    resolver({ datos: resumen() });
    await carga;
    assert.equal(avisos, 1);
    assert.equal(c.estado().serie, null);
  }
});

test('auditoria: efectivo y tarjeta aparecen en tabla y tarjeta sin abrir detalle', () => {
  const fuente = readFileSync(new URL('./VentasTiendas.jsx', import.meta.url), 'utf8');
  for (const nombre of ['RenglonTabla', 'Tarjeta']) {
    const cuerpo = fuente.split(`function ${nombre}(`)[1].split('\nfunction ')[0];
    assert.match(cuerpo, /<ResumenPagos pagos=\{p\.pagos\} \/>/);
  }
  assert.match(fuente, /Efectivo \/ Tarjeta/);
});

/** Comparación como la devuelve GET /api/tablero-negocio/ventas (backend/tableroVentas.js). */
const comp = (estado, referencia, cambio, porcentaje, sufijo = "_centavos") => ({
  desde: "2026-11-01", hasta: "2026-11-11", estado, [`referencia${sufijo}`]: referencia, [`cambio${sufijo}`]: cambio, porcentaje,
});
const vacia = (estado, sufijo) => comp(estado, null, null, null, sufijo);

function tienda(extra = {}) {
  return {
    sucursal_id: 1, nombre: "Ocosingo", estado: "con_datos", avisos: [],
    venta_centavos: "25000", cliente_centavos: "20000", mostrador_centavos: "5000", numero_ventas: 3, ticket_promedio_centavos: "8333",
    primera_fecha: "2025-01-02",
    comparaciones: { anterior: comp("comparable", "20834", "4166", "20.00"), anual: comp("comparable", "27778", "-2778", "-10.00") },
    comparaciones_numero_ventas: { anterior: comp("comparable", 3, 0, "0.00", ""), anual: comp("referencia_cero", 0, 3, null, "") },
    comparaciones_ticket: { anterior: comp("comparable", "6944", "1389", "20.00"), anual: vacia("sin_referencia") },
    utilidad: {
      estado: "incompleta", utilidad_centavos: "2600", costo_centavos: "17400", vendido_con_costo_centavos: "20000",
      vendido_sin_costo_centavos: "5000", renglones_con_costo: 2, renglones_sin_costo: 1, margen_porcentaje: "13.00",
      cobertura_porcentaje: "80.00", motivos: [{ motivo: "iva_pendiente", renglones: 1, vendido_centavos: "5000" }],
      diferencias: [{ ven_id: "77", origen: "cliente", total_centavos: "10101", detalles_centavos: "10000", diferencia_centavos: "101",
        cuadra: false }],
      descuento_centavos: "400", descuento_porcentaje: "2.00",
    },
    pagos: { estado: "con_datos", cortes: 4, total_centavos: "30000",
      formas: [{ tpa_id: "1", calculado_centavos: "24000", porcentaje: "80.00" }, { tpa_id: "6", calculado_centavos: "6000", porcentaje: "20.00" }] },
    ...extra,
  };
}

const SIN_DATOS = tienda({
  sucursal_id: 2, nombre: "Yajalón", estado: "sin_datos", avisos: ["sin_agente"], venta_centavos: null, cliente_centavos: null,
  mostrador_centavos: null, numero_ventas: null, ticket_promedio_centavos: null, primera_fecha: null,
  comparaciones: { anterior: vacia("sin_datos"), anual: vacia("sin_datos") },
  comparaciones_numero_ventas: { anterior: vacia("sin_datos", ""), anual: vacia("sin_datos", "") },
  comparaciones_ticket: { anterior: vacia("sin_datos"), anual: vacia("sin_datos") },
  utilidad: { estado: "sin_ventas", utilidad_centavos: null, costo_centavos: null, vendido_con_costo_centavos: "0",
    vendido_sin_costo_centavos: "0", renglones_con_costo: 0, renglones_sin_costo: 0, margen_porcentaje: null, cobertura_porcentaje: null,
    motivos: [], diferencias: [], descuento_centavos: "0", descuento_porcentaje: null },
  pagos: { estado: "sin_datos", cortes: 0, total_centavos: null, formas: [] },
});

const SIN_COSTOS = tienda({
  sucursal_id: 3, nombre: "San Cristóbal, Centro", utilidad: { ...tienda().utilidad, estado: "sin_costos", utilidad_centavos: null,
    costo_centavos: null, vendido_con_costo_centavos: "0", vendido_sin_costo_centavos: "25000", renglones_con_costo: 0,
    renglones_sin_costo: 3, margen_porcentaje: null, cobertura_porcentaje: "0.00", diferencias: [],
    motivos: [{ motivo: "anterior_a_costos", renglones: 3, vendido_centavos: "25000" }] },
  comparaciones: { anterior: vacia("sin_historia"), anual: comp("referencia_cero", "0", "25000", null) },
});

function resumen(extra = {}) {
  return {
    mes: "2026-12", desde: "2026-12-01", hasta: "2027-01-01", parcial: true, dia_corte: 10,
    periodos: { actual: { desde: "2026-12-01", hasta: "2026-12-11" }, anterior: { desde: "2026-11-01", hasta: "2026-11-11" },
      anual: { desde: "2025-12-01", hasta: "2025-12-11" } },
    consultado_en: "2026-12-10T18:00:00.000Z", leyenda: "sin restar devoluciones",
    tiendas: [tienda(), SIN_DATOS, SIN_COSTOS],
    total: {
      venta_centavos: null, subtotal_centavos: "50000", tiendas_sin_datos: [2], numero_ventas: null, ticket_promedio_centavos: null,
      comparaciones: { anterior: vacia("sin_historia"), anual: vacia("sin_historia") },
      comparaciones_numero_ventas: { anterior: vacia("sin_historia", ""), anual: vacia("sin_historia", "") },
      comparaciones_ticket: { anterior: vacia("sin_historia"), anual: vacia("sin_historia") },
      utilidad: { estado: "incompleta", utilidad_centavos: "2600", costo_centavos: "17400", vendido_con_costo_centavos: "20000",
        vendido_sin_costo_centavos: "30000", renglones_con_costo: 2, renglones_sin_costo: 4, margen_porcentaje: "13.00",
        cobertura_porcentaje: "40.00", descuento_centavos: "800", descuento_porcentaje: "1.57" },
      pagos: { estado: "parcial", cortes: 8, total_centavos: "60000", tiendas_sin_cortes: [2],
        formas: [{ tpa_id: "1", calculado_centavos: "48000", porcentaje: "80.00" }, { tpa_id: "6", calculado_centavos: "12000",
          porcentaje: "20.00" }] },
    },
    ...extra,
  };
}

const todoElTexto = (obj) => JSON.stringify(obj);

test("presentacion conserva desconocidos", () => {
  const p = presentarVenta(tienda());
  assert.equal(p.venta.texto, "$250.00");
  assert.equal(p.utilidad.etiqueta, "Utilidad bruta (con IVA)");
  assert.equal(p.utilidad.texto, "$26.00");
  assert.equal(p.utilidad.parcial, true);
  assert.match(p.utilidad.titulo, /parcial/i);
  assert.equal(p.cobertura, "80.00% con costo");
  assert.match(p.margen, /13\.00%/);
  assert.equal(p.numero.texto, "3");
  assert.equal(p.ticket.texto, "$83.33");
  assert.equal(p.descuento.texto, "2.00%");
  assert.equal(p.detalle.vendidoSinCosto, "$50.00");
  assert.equal(p.detalle.renglonesSinCosto, "1 renglón");
  assert.equal(p.detalle.cliente, "$200.00");
  assert.equal(p.detalle.mostrador, "$50.00");
  assert.match(p.detalle.motivos[0].texto, /IVA/);
  assert.equal(p.detalle.motivos[0].vendido, "$50.00");
  assert.equal(p.detalle.diferencias[0].diferencia, "$1.01");

  // Comparaciones: 20% verde hacia arriba, −10% rojo hacia abajo, 0% sin flecha.
  assert.equal(p.comparaciones.venta.anterior.flecha, "sube");
  assert.equal(p.comparaciones.venta.anterior.color, "verde");
  assert.match(p.comparaciones.venta.anterior.texto, /\+20\.00%/);
  assert.equal(p.comparaciones.venta.anual.flecha, "baja");
  assert.equal(p.comparaciones.venta.anual.color, "roja");
  assert.match(p.comparaciones.venta.anual.texto, /-10\.00%/);
  assert.equal(p.comparaciones.numero.anterior.flecha, null);
  // Referencia cero: «antes 0», cambio visible y sin porcentaje.
  assert.match(p.comparaciones.numero.anual.texto, /antes 0/);
  assert.match(p.comparaciones.numero.anual.texto, /\+3/);
  assert.doesNotMatch(p.comparaciones.numero.anual.texto, /%/);
  assert.equal(p.comparaciones.ticket.anual.flecha, null);
  assert.match(p.comparaciones.ticket.anual.texto, /sin referencia/i);

  const s = presentarVenta(SIN_DATOS);
  assert.match(s.venta.texto, /sin datos/i);
  assert.match(s.utilidad.texto, /sin datos/i);
  assert.match(s.numero.texto, /sin datos/i);
  assert.match(s.ticket.texto, /sin datos/i);
  assert.match(s.comparaciones.venta.anterior.texto, /sin datos/i);
  assert.match(s.avisos[0], /agente/i);
  assert.match(s.pagos.texto, /sin cortes/i);
  assert.doesNotMatch(todoElTexto(s), /\$0\.00/);

  const c = presentarVenta(SIN_COSTOS);
  assert.match(c.utilidad.texto, /sin costos/i);
  assert.match(c.comparaciones.venta.anterior.texto, /historia cargada suficiente/i);
  assert.equal(c.comparaciones.venta.anterior.flecha, null);
  assert.match(c.comparaciones.venta.anual.texto, /antes \$0/);
  assert.match(c.comparaciones.venta.anual.texto, /\+\$250\.00/);
  assert.doesNotMatch(c.comparaciones.venta.anual.texto, /%/);
  assert.equal(c.comparaciones.venta.anual.flecha, "sube");
  assert.match(c.detalle.motivos[0].texto, /antes de que/i);
  assert.doesNotMatch(c.utilidad.texto, /\$0\.00/);
});

test("estados de utilidad y de pagos tienen texto claro", () => {
  const conUtilidad = (u) => presentarVenta(tienda({ utilidad: { ...tienda().utilidad, ...u } })).utilidad;
  const completa = conUtilidad({ estado: "completa", vendido_sin_costo_centavos: "0", renglones_sin_costo: 0, motivos: [] });
  assert.equal(completa.parcial, false);
  assert.equal(completa.texto, "$26.00");
  assert.match(conUtilidad({ estado: "sin_detalle", utilidad_centavos: null }).texto, /sin detalle/i);
  assert.match(conUtilidad({ estado: "sin_ventas", utilidad_centavos: null }).texto, /sin ventas/i);
  assert.match(conUtilidad({ estado: "raro", utilidad_centavos: null }).texto, /desconocido/i);

  const pagos = presentarVenta(tienda()).pagos;
  assert.equal(pagos.formas.length, 8);
  assert.deepEqual(pagos.formas.slice(0, 2).map((f) => [f.nombre, f.texto, f.porcentaje]),
    [["Efectivo", "$240.00", "80.00%"], ["Cheque", "Sin movimientos", null]]);
  assert.equal(pagos.formas[5].nombre, "Tarjeta");
  assert.match(pagos.diferencia, /\+\$50\.00/);

  const total = presentarTotalVentas(resumen());
  assert.match(total.pagos.texto, /parcial/i);
  assert.match(total.pagos.texto, /Yajalón/);
  assert.match(total.venta.titulo, /pendiente/i);
  assert.equal(total.venta.texto, "$500.00");
  assert.match(total.venta.detalle, /Yajalón/);
  assert.match(total.numero.texto, /pendiente/i);
  assert.match(total.comparaciones.venta.anterior.texto, /historia cargada suficiente/i);
  assert.equal(total.utilidad.parcial, true);
  assert.doesNotMatch(todoElTexto(total.numero), /\$0\.00/);
  assert.equal(presentarTotalVentas({ ...resumen(), total: null }), null);
});

test("periodo parcial y completo", () => {
  assert.match(textoPeriodo(resumen()), /Diciembre 2026/);
  assert.match(textoPeriodo(resumen()), /al 10/);
  assert.equal(textoPeriodo({ ...resumen(), mes: "2026-11", parcial: false, dia_corte: null }), "Noviembre 2026 · mes completo");
});

test("csv reproduce tabla", () => {
  const { encabezados, filas } = filasCSVVentas(resumen());
  assert.ok(encabezados.includes("Utilidad bruta (con IVA)"));
  assert.deepEqual(encabezados, ENCABEZADOS_CSV_VENTAS);
  const col = (n) => {
    const i = encabezados.indexOf(n);
    assert.ok(i >= 0, `falta columna ${n}`);
    return i;
  };
  assert.equal(filas.length, 4);
  for (const f of filas) assert.equal(f.length, encabezados.length);
  const [oco, yaj, sc, total] = filas;
  assert.equal(oco[col("Mes")], "2026-12");
  assert.match(oco[col("Periodo")], /parcial/i);
  assert.equal(oco[col("Tienda")], "Ocosingo");
  assert.equal(oco[col("Ventas")], "250.00");
  assert.equal(oco[col("Número de ventas")], "3");
  assert.equal(oco[col("Ticket promedio")], "83.33");
  assert.equal(oco[col("% de descuento")], "2.00");
  assert.equal(oco[col("Ventas mes anterior")], "208.34");
  assert.equal(oco[col("Cambio vs mes anterior")], "41.66");
  assert.equal(oco[col("% vs mes anterior")], "20.00");
  assert.equal(oco[col("Estado vs mes anterior")], "Comparable");
  assert.equal(oco[col("Cambio vs mismo mes del año anterior")], "-27.78");
  assert.equal(oco[col("Número de ventas año anterior")], "0");
  assert.match(oco[col("Estado número de ventas vs año anterior")], /antes 0/i);
  // Incompleta nunca se exporta como completa: la cifra va en la columna de parcial.
  assert.equal(oco[col("Utilidad bruta (con IVA)")], "");
  assert.equal(oco[col("Utilidad bruta (con IVA) parcial, solo lo que tiene costo")], "26.00");
  assert.match(oco[col("Estado de utilidad")], /incompleta/i);
  assert.equal(oco[col("Margen %")], "13.00");
  assert.equal(oco[col("Cobertura % (vendido con costo)")], "80.00");
  assert.equal(oco[col("Vendido sin costo")], "50.00");
  assert.equal(oco[col("Renglones sin costo")], "1");
  assert.equal(oco[col("Efectivo (cortes SICAR)")], "240.00");
  assert.equal(oco[col("Tarjeta (cortes SICAR)")], "60.00");

  assert.equal(yaj[col("Ventas")], "");
  assert.match(yaj[col("Estado de ventas")], /sin datos/i);
  assert.equal(yaj[col("Utilidad bruta (con IVA)")], "");
  assert.equal(yaj[col("Efectivo (cortes SICAR)")], "");
  assert.match(yaj[col("Avisos")], /agente/i);
  assert.equal(yaj[col("Ventas mes anterior")], "");
  assert.match(yaj[col("Estado vs mes anterior")], /sin datos/i);

  assert.equal(sc[col("Ventas mismo mes del año anterior")], "0.00");
  assert.equal(sc[col("% vs mismo mes del año anterior")], "");
  assert.match(sc[col("Estado vs mismo mes del año anterior")], /antes \$0/);
  assert.equal(sc[col("Utilidad bruta (con IVA) parcial, solo lo que tiene costo")], "");
  assert.match(sc[col("Estado de utilidad")], /sin costos/i);

  assert.equal(total[col("Tienda")], "Total del negocio");
  assert.equal(total[col("Ventas")], "");
  assert.equal(total[col("Subtotal conocido (parcial)")], "500.00");
  assert.match(total[col("Estado de ventas")], /pendiente/i);
  assert.equal(total[col("Utilidad bruta (con IVA)")], "");
  assert.match(total[col("Estado de cortes")], /parcial/i);
  for (const f of filas) for (const celda of f) assert.notEqual(celda, null);
});

test("csv completa va en la columna definitiva", () => {
  const r = resumen({ tiendas: [tienda({ utilidad: { ...tienda().utilidad, estado: "completa" } })] });
  const { encabezados, filas } = filasCSVVentas(r);
  assert.equal(filas[0][encabezados.indexOf("Utilidad bruta (con IVA)")], "26.00");
  assert.equal(filas[0][encabezados.indexOf("Utilidad bruta (con IVA) parcial, solo lo que tiene costo")], "");
});

test("csv pasa por descargarCSV: coma, comillas y fórmula quedan protegidos una sola vez", async () => {
  let blob = null;
  const antes = { URL: globalThis.URL, document: globalThis.document };
  globalThis.URL = { createObjectURL: (b) => { blob = b; return "blob:x"; }, revokeObjectURL: () => {} };
  globalThis.document = { createElement: () => ({ click() {} }) };
  try {
    const r = resumen({ tiendas: [tienda({ nombre: "=HYPERLINK(\"x\")" }), SIN_COSTOS] });
    const { encabezados, filas } = filasCSVVentas(r);
    descargarCSV("ventas.csv", encabezados, filas);
  } finally {
    globalThis.URL = antes.URL;
    globalThis.document = antes.document;
  }
  const texto = await blob.text();
  assert.match(texto, /"San Cristóbal, Centro"/);
  assert.match(texto, /"'=HYPERLINK\(""x""\)"/);
  assert.match(texto, /Utilidad bruta \(con IVA\)/);
});

test("serie y peticiones viejas", () => {
  const serie = {
    meses: ["2026-10", "2026-11", "2026-12"], tiendas: [{ sucursal_id: 1, nombre: "Ocosingo" }, { sucursal_id: 2, nombre: null }],
    series: [
      { sucursal_id: 1, puntos: [
        { mes: "2026-10", venta_centavos: "10000", estado: "con_datos", parcial: false },
        { mes: "2026-11", venta_centavos: null, estado: "sin_datos", parcial: false },
        { mes: "2026-12", venta_centavos: "0", estado: "con_datos", parcial: true }] },
      { sucursal_id: 2, puntos: [
        { mes: "2026-10", venta_centavos: "12345678", estado: "con_datos", parcial: false },
        { mes: "2026-11", venta_centavos: "5", estado: "con_datos", parcial: false },
        { mes: "2026-12", venta_centavos: null, estado: "sin_datos", parcial: true }] },
    ],
  };
  const s = prepararSerieVentas(serie);
  assert.deepEqual(s.datos.map((d) => d.t1), [100, null, 0]);
  assert.deepEqual(s.lineas.map((l) => l.nombre), ["Ocosingo", "Tienda 2"]);
  assert.equal(s.datos[0].info.t1.texto, "$100.00");
  assert.match(s.datos[1].info.t1.texto, /sin datos/i);
  assert.match(s.datos[2].info.t1.texto, /^\$0\.00/);
  assert.match(s.datos[2].info.t1.texto, /en curso/i);
  assert.equal(s.datos[0].info.t2.texto, "$123,456.78");
  assert.equal(s.datos[1].t2, 0.05);
  assert.equal(s.hayValores, true);
  assert.deepEqual(prepararSerieVentas({ meses: [], tiendas: [], series: [] }).datos, []);
  assert.deepEqual(prepararSerieVentas(null).datos, []);

  // A noviembre, B diciembre; B resuelve antes que A: queda diciembre.
  const c = crearControlCargaVentas();
  const a = c.iniciar("2026-11");
  assert.equal(c.estado().cargando, true);
  const b = c.iniciar("2026-12");
  assert.equal(c.aceptar(b, { resumen: resumen(), serie }), "aceptado");
  assert.equal(c.aceptar(a, { resumen: resumen({ mes: "2026-11" }), serie }), "descartado");
  assert.equal(c.estado().resumen.mes, "2026-12");
  assert.equal(c.estado().mes, "2026-12");
  assert.equal(c.estado().cargando, false);

  // Cambiar de mes borra las cifras del anterior en cuanto se pide el nuevo.
  const d = c.iniciar("2026-10");
  assert.equal(c.estado().resumen, null);
  assert.equal(c.estado().serie, null);
  // Error: limpia y permite reintentar.
  assert.equal(c.aceptar(d, { error: "No se pudo" }), "aceptado");
  assert.equal(c.estado().error, "No se pudo");
  assert.equal(c.estado().resumen, null);
  const e = c.iniciar("2026-10");
  assert.equal(c.estado().error, null);
  assert.equal(c.aceptar(e, { resumen: resumen({ mes: "2026-10" }), serie }), "aceptado");
  assert.equal(c.estado().resumen.mes, "2026-10");

  // 401/403: borra todo e invalida los turnos pendientes; una respuesta tardía no restaura nada.
  const f = c.iniciar("2026-09");
  const g = c.iniciar("2026-08");
  assert.equal(c.aceptar(g, { denegado: true }), "denegado");
  assert.equal(c.estado().denegado, true);
  assert.equal(c.estado().resumen, null);
  assert.equal(c.aceptar(f, { resumen: resumen(), serie }), "descartado");
  assert.equal(c.estado().resumen, null);
  assert.equal(c.iniciar("2026-12"), null);

  // Cerrar (pantalla desmontada) también invalida todo.
  const h = crearControlCargaVentas();
  const t = h.iniciar("2026-12");
  h.aceptar(t, { resumen: resumen(), serie });
  const u = h.iniciar("2026-11");
  h.cerrar();
  assert.equal(h.estado().resumen, null);
  assert.equal(h.aceptar(u, { resumen: resumen(), serie }), "descartado");
  assert.equal(h.estado().resumen, null);
});

test("combinar respuestas: negado gana, luego error, luego datos", () => {
  assert.deepEqual(combinarRespuestas({ datos: 1 }, { datos: 2 }), { resumen: 1, serie: 2 });
  assert.deepEqual(combinarRespuestas({ datos: 1 }, { denegado: true }), { denegado: true });
  assert.deepEqual(combinarRespuestas({ error: "x" }, { denegado: true }), { denegado: true });
  assert.deepEqual(combinarRespuestas({ error: "x" }, { datos: 2 }), { error: "x" });
  assert.deepEqual(combinarRespuestas({ datos: 1 }, { error: "y" }), { error: "y" });
});

test("presentarComparacion de ticket y de número", () => {
  const t = presentarComparacion(comp("comparable", "10000", "-500", "-5.00"), "centavos");
  assert.equal(t.flecha, "baja");
  assert.match(t.texto, /-\$5\.00/);
  const n = presentarComparacion(comp("comparable", 10, 2, "20.00", ""), "numero");
  assert.match(n.texto, /\+2/);
  assert.match(n.texto, /\+20\.00%/);
  assert.equal(presentarComparacion(null, "numero").flecha, null);
});

test("el código no convierte nulos en cero", () => {
  const fuente = readFileSync(new URL("./utilVentas.js", import.meta.url), "utf8");
  assert.doesNotMatch(fuente, /\|\|\s*0(?![.\d])/);
  assert.doesNotMatch(fuente, /\?\?\s*0(?![.\d])/);
  assert.doesNotMatch(fuente, /Number\(null\)/);
});

test("descuento: subir es flecha roja, bajar es verde, cero sin flecha; texto en puntos y csv", () => {
  const desc = (estado, referencia, cambio) => ({ desde: "2026-11-01", hasta: "2026-11-11", estado, referencia_porcentaje: referencia,
    cambio_puntos: cambio });
  const t = tienda({ comparaciones_descuento: { anterior: desc("comparable", "2.50", "1.50"), anual: desc("comparable", "3.00", "-0.75") } });
  const p = presentarVenta(t);
  assert.deepEqual([p.comparaciones.descuento.anterior.flecha, p.comparaciones.descuento.anterior.color], ["sube", "roja"]);
  assert.match(p.comparaciones.descuento.anterior.texto, /^\+1\.50 pts/);
  assert.deepEqual([p.comparaciones.descuento.anual.flecha, p.comparaciones.descuento.anual.color], ["baja", "verde"]);
  assert.match(p.comparaciones.descuento.anual.texto, /^-0\.75 pts/);
  const cero = presentarComparacion(desc("comparable", "2.00", "0.00"), "puntos");
  assert.deepEqual([cero.flecha, cero.color], [null, null]);
  assert.match(cero.texto, /0\.00 pts/);
  const sinRef = presentarComparacion(desc("sin_referencia", null, null), "puntos");
  assert.deepEqual([sinRef.flecha, sinRef.texto], [null, "Sin referencia para comparar"]);
  assert.equal(presentarVenta(tienda()).comparaciones.descuento.anterior.texto, "Sin dato");

  const { encabezados, filas } = filasCSVVentas(resumen({ tiendas: [t, SIN_DATOS] }));
  const col = (n) => {
    const i = encabezados.indexOf(n);
    assert.ok(i >= 0, `falta columna ${n}`);
    return i;
  };
  for (const f of filas) assert.equal(f.length, encabezados.length);
  assert.deepEqual([filas[0][col("% de descuento mes anterior")], filas[0][col("Cambio en puntos de descuento vs mes anterior")],
    filas[0][col("Estado descuento vs mes anterior")]], ["2.50", "1.50", "Comparable"]);
  assert.deepEqual([filas[0][col("% de descuento año anterior")], filas[0][col("Cambio en puntos de descuento vs año anterior")],
    filas[0][col("Estado descuento vs año anterior")]], ["3.00", "-0.75", "Comparable"]);
  assert.equal(filas[1][col("Cambio en puntos de descuento vs mes anterior")], "");
});

test("csv trae utilidad neta", () => {
  const cierre = { estado: "abierto", por: null, en: null, motivo: null };
  const filaGastos = (id) => ({ sucursal_id: id, nombre: `T${id}`, tipo: "fisica", recibe_reparto: true, propios_centavos: "10000",
    parte_cedis_centavos: "2500", grupos: [], numero_gastos: 1, cierre });
  const neta = { estado: "pendiente_gastos", utilidad_neta_centavos: "1234", rotulo: "Utilidad neta (con IVA en ventas y costo)" };
  const base = resumen();
  const r = { ...base, tiendas: base.tiendas.map((t) => ({ ...t, neta })), total: { ...base.total, neta },
    gastos: { mes: "2026-12", cierre_permitido: false, tiendas: [filaGastos(1), filaGastos(2), filaGastos(3)],
      cedis: { ...filaGastos(6), tipo: "cedis", recibe_reparto: false, parte_cedis_centavos: "0" },
      total: { gastos_centavos: "30000", estado_cierres: "pendiente", pendientes: [1, 2, 3, 6] } } };
  const { encabezados, filas } = filasCSVVentas(r);
  assert.ok(encabezados.includes("Utilidad neta (con IVA en ventas y costo)"));
  assert.ok(encabezados.includes("Parte CEDIS"));
  for (const f of filas) assert.equal(f.length, encabezados.length);
  const i = (n) => encabezados.indexOf(n);
  assert.equal(filas[0][i("Utilidad neta (con IVA en ventas y costo)")], "");
  assert.equal(filas[0][i("Estado utilidad neta")], "Pendiente de gastos");
  assert.equal(filas[0][i("Gastos propios")], "100.00");
  assert.equal(filas.at(-1)[i("Utilidad neta (con IVA en ventas y costo)")], "");
  assert.equal(filas.at(-1)[i("Estado utilidad neta")], "Pendiente de gastos");
  // Sin datos de gastos del servidor (respuesta vieja): columnas presentes y vacías, nunca 0.
  const viejo = filasCSVVentas(resumen());
  assert.equal(viejo.filas[0][i("Gastos propios")], "");
  assert.equal(viejo.filas[0][i("Estado utilidad neta")], "Sin dato");
});

// Revisión 2026-12-14: si el servidor no pudo leer los gastos, el CSV dice por qué (con el folio), no «mes en curso».
test("csv con gastos ilegibles: el mensaje del servidor en lugar de mes en curso", () => {
  const mensaje = "No se pudieron leer los gastos del mes: El gasto GA-0042 tiene un monto no válido";
  const neta = { estado: "pendiente_gastos", utilidad_neta_centavos: null, rotulo: "Utilidad neta (con IVA en ventas y costo)" };
  const base = resumen();
  const r = { ...base, mes: "2026-10", tiendas: base.tiendas.map((t) => ({ ...t, neta })), total: { ...base.total, neta },
    gastos: { error: mensaje } };
  const { encabezados, filas } = filasCSVVentas(r);
  const i = (n) => encabezados.indexOf(n);
  for (const f of [filas[0], filas.at(-1)]) {
    assert.equal(f[i("Estado de gastos")], mensaje);
    assert.equal(f[i("Utilidad neta (con IVA en ventas y costo)")], "");
    assert.equal(f[i("Gastos propios")], "");
    assert.doesNotMatch(f.join("|"), /Mes en curso|Falta cerrar/);
  }
});
