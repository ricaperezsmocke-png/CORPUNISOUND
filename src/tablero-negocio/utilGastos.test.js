import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ROTULO_NETA, AVISO_GASTOS, MES_EN_CURSO_TEXTO, presentarNeta, presentarGastosTienda, presentarGastosDeVentas, filasCierre,
  presentarHistorialCierres, puedeCon, motivoReaperturaValido, celdasCSVGastos, celdasCSVGastosTotal, ENCABEZADOS_CSV_GASTOS,
  filtrarGastosPorOrigen, etiquetaOrigenGasto, puedeCorregirOrigen, sucursalesParaFueraDeCaja, fechaMinimaFueraDeCaja,
} from "./utilGastos.js";

const cierre = (estado, extra = {}) => ({ estado, por: null, en: null, motivo: null, ...extra });
const fila = (extra = {}) => ({
  sucursal_id: 1, nombre: "Ocosingo", tipo: "fisica", recibe_reparto: true, propios_centavos: "125050",
  parte_cedis_centavos: "25001", grupos: [{ grupo_id: 3, nombre: "Renta", centavos: "100000" }, { grupo_id: null, nombre: "Sin grupo",
    centavos: "25050" }], numero_gastos: 2, cierre: cierre("abierto"), ...extra,
});
const cedis = (estado = "abierto", extra = {}) => fila({ sucursal_id: 6, nombre: "CEDIS", tipo: "cedis", recibe_reparto: false,
  propios_centavos: "100001", parte_cedis_centavos: "0", cierre: cierre(estado), repartido_entre: [1, 2, 3, 4], ...extra });
function gastos(extra = {}) {
  const tiendas = extra.tiendas || [fila(), fila({ sucursal_id: 7, nombre: "INNOTEC", recibe_reparto: false, parte_cedis_centavos: "0" }),
    cedis()];
  return { mes: "2026-11", parcial: false, cierre_permitido: true, tiendas, cedis: tiendas.find((t) => t.sucursal_id === 6) || cedis(),
    total: { gastos_centavos: "300000", estado_cierres: "pendiente", pendientes: [1, 6] }, ...extra };
}
const neta = (estado, centavos = null) => ({ estado, utilidad_neta_centavos: centavos, rotulo: ROTULO_NETA });

test("rotulos iguales al servidor", () => {
  assert.equal(ROTULO_NETA, "Utilidad neta (con IVA en ventas y costo)");
  assert.equal(AVISO_GASTOS, "Los gastos van tal como se capturaron (con o sin IVA según el comprobante).");
  assert.match(MES_EN_CURSO_TEXTO, /El mes en curso no se puede cerrar; la utilidad neta queda pendiente hasta cerrarlo/);
});

test("presentar neta nunca muestra cifra pendiente", () => {
  for (const [estado, texto] of [["pendiente_gastos", "Pendiente de gastos"], ["pendiente_costos", "Pendiente de costos"],
    ["sin_datos", "Sin datos de ventas"], ["no_aplica", "No aplica (se reparte)"], ["raro", "Sin dato"]]) {
    const p = presentarNeta(neta(estado, "1000"));
    assert.equal(p.texto, texto);
    assert.equal(p.conocida, false);
    assert.doesNotMatch(p.texto + (p.titulo || ""), /\$/);
  }
  assert.equal(presentarNeta(null).texto, "Sin dato");
  assert.equal(presentarNeta(undefined).conocida, false);
});

test("presentar neta completa en pesos", () => {
  assert.deepEqual(presentarNeta(neta("completa", "349949")).texto, "$3,499.49");
  assert.equal(presentarNeta(neta("completa", "349949")).conocida, true);
  assert.equal(presentarNeta(neta("completa", "-5000")).texto, "-$50.00");
  // Completa sin cifra válida no se inventa: se dice que no hay dato.
  assert.equal(presentarNeta(neta("completa", null)).texto, "Sin dato");
  assert.equal(presentarNeta(neta("completa", "12.5")).conocida, false);
});

test("cierre desfasado se rotula", () => {
  const p = presentarGastosTienda(fila({ cierre: cierre("desfasado", { por: "Victor", en: "2026-12-02T16:00:00.000Z" }) }));
  assert.match(p.cierre.texto, /Cambió después del cierre/);
  assert.match(p.cierre.texto, /hay que revisar y volver a cerrar/);
});

test("cierre cerrado y abierto", () => {
  const cerrado = presentarGastosTienda(fila({ cierre: cierre("cerrado", { por: "Victor", en: "2026-12-02T16:00:00.000Z" }) }));
  assert.match(cerrado.cierre.texto, /^Cerrado por Victor el 02\/12\/2026 10:00$/);
  assert.equal(presentarGastosTienda(fila()).cierre.texto, "Abierto");
});

test("gastos de tienda en pesos con grupos y parte cedis", () => {
  const p = presentarGastosTienda(fila());
  assert.equal(p.propios, "$1,250.50");
  assert.equal(p.parteCedis, "$250.01");
  assert.deepEqual(p.grupos, [{ nombre: "Renta", texto: "$1,000.00" }, { nombre: "Sin grupo", texto: "$250.50" }]);
  assert.equal(presentarGastosTienda(fila({ recibe_reparto: false, parte_cedis_centavos: "0" })).parteCedis, "No aplica");
  assert.equal(presentarGastosTienda(cedis()).parteCedis, "Se reparte entre las tiendas");
  assert.equal(presentarGastosTienda(null).propios, "Sin dato");
  assert.equal(presentarGastosTienda(fila({ propios_centavos: null })).propios, "Sin dato");
});

test("ventas con gastos: tienda, cedis y total; sin gastos del servidor todo sin dato", () => {
  const resumen = { tiendas: [{ sucursal_id: 1, neta: neta("pendiente_gastos") }, { sucursal_id: "6", neta: neta("no_aplica") }],
    total: { neta: neta("completa", "1499999") }, gastos: gastos({ mes: "2026-11" }) };
  const g = presentarGastosDeVentas(resumen);
  assert.equal(g.porTienda.get(1).propios, "$1,250.50");
  assert.equal(g.porTienda.get(1).neta.texto, "Pendiente de gastos");
  assert.match(g.porTienda.get(1).nota, /abierto/i);
  assert.equal(g.porTienda.get("6").neta.texto, "No aplica (se reparte)");
  assert.equal(g.total.propios, "$3,000.00");
  assert.equal(g.total.neta.texto, "$14,999.99");
  const sin = presentarGastosDeVentas({ tiendas: [{ sucursal_id: 1 }], total: {} });
  assert.equal(sin.porTienda.get(1).propios, "Sin dato");
  assert.equal(sin.porTienda.get(1).neta.texto, "Sin dato");
  assert.equal(sin.total.neta.conocida, false);
});

test("sin permiso no hay boton", () => {
  for (const permisos of [["ver_tablero_negocio"], [], null, undefined, "cerrar_gastos_mes"]) {
    assert.ok(filasCierre(gastos(), permisos).every((f) => f.accion === null), String(permisos));
  }
});

test("con permiso: abierto cierra, cerrado y desfasado reabren; mes en curso sin botones; virtual fuera", () => {
  const permisos = ["ver_tablero_negocio", "cerrar_gastos_mes"];
  const r = gastos({ tiendas: [fila(), fila({ sucursal_id: 2, nombre: "Yajalón", numero_gastos: 0, propios_centavos: "0",
    cierre: cierre("cerrado", { por: "Ana", en: "2026-12-01T18:00:00.000Z" }) }),
  fila({ sucursal_id: 3, cierre: cierre("desfasado") }), fila({ sucursal_id: 5, tipo: "virtual" }), cedis()] });
  const filas = filasCierre(r, permisos);
  assert.deepEqual(filas.map((f) => [f.sucursal_id, f.accion]), [[1, "cerrar"], [2, "reabrir"], [3, "reabrir"], [6, "cerrar"]]);
  assert.equal(filas[0].sinGastos, false);
  assert.equal(filas[1].sinGastos, true);
  assert.equal(filas[0].total, "$1,250.50");
  assert.ok(filasCierre({ ...r, cierre_permitido: false }, permisos).every((f) => f.accion === null));
  assert.deepEqual(filasCierre(null, permisos), []);
});

test("permiso solo con arreglo; motivo igual que el servidor", () => {
  assert.equal(puedeCon(["a"], "a"), true);
  assert.equal(puedeCon(undefined, "a"), false);
  assert.equal(puedeCon("a", "a"), false);
  assert.equal(motivoReaperturaValido("  a b c d "), false);
  assert.equal(motivoReaperturaValido("abcde"), true);
  assert.equal(motivoReaperturaValido(null), false);
});

test("historial con quien, cuando, motivo y foto", () => {
  const h = presentarHistorialCierres([
    { id: 1, sucursal_id: 1, mes: "2026-11", accion: "cierre", fecha_hora: "2026-12-02T16:00:00.000Z", usuario: "Victor", motivo: null,
      total_centavos: "125050", numero_gastos: 2 },
    { id: 2, sucursal_id: 1, mes: "2026-11", accion: "reapertura", fecha_hora: "2026-12-03T16:00:00.000Z", usuario: "Victor",
      motivo: "Faltó la luz", total_centavos: "125050", numero_gastos: 2 },
  ], new Map([[1, "Ocosingo"]]));
  assert.equal(h[0].accion, "Cierre");
  assert.equal(h[0].tienda, "Ocosingo");
  assert.equal(h[0].cuando, "02/12/2026 10:00");
  assert.equal(h[0].foto, "2 gastos por $1,250.50");
  assert.equal(h[1].accion, "Reapertura");
  assert.equal(h[1].motivo, "Faltó la luz");
  assert.deepEqual(presentarHistorialCierres(undefined, new Map()), []);
});

test("celdas csv de gastos: pendiente sin cifra, completa con cifra", () => {
  assert.deepEqual(ENCABEZADOS_CSV_GASTOS, ["Gastos propios", "Parte CEDIS", ROTULO_NETA, "Estado de gastos", "Estado utilidad neta"]);
  const r = { gastos: gastos() };
  const pendiente = celdasCSVGastos(r, { sucursal_id: 1, neta: neta("pendiente_gastos", "999") });
  assert.deepEqual(pendiente, ["1250.50", "250.01", "", "Abierto · CEDIS: Abierto", "Pendiente de gastos"]);
  const completa = celdasCSVGastos({ gastos: gastos({ tiendas: [fila({ cierre: cierre("cerrado", { por: "V", en: "2026-12-02T16:00:00.000Z" }) }),
    cedis("cerrado")] }) }, { sucursal_id: "1", neta: neta("completa", "349949") });
  assert.deepEqual(completa, ["1250.50", "250.01", "3499.49", "Cerrado", "Completa"]);
  assert.deepEqual(celdasCSVGastos({}, { sucursal_id: 1 }), ["", "", "", "Sin dato", "Sin dato"]);
  const total = celdasCSVGastosTotal({ gastos: gastos(), total: { neta: neta("pendiente_gastos") } });
  assert.deepEqual(total, ["3000.00", "", "", "Pendiente", "Pendiente de gastos"]);
});

test("gastos fuera de caja: nunca bajo cajon, etiqueta propia y sin corregir origen", () => {
  const lista = [
    { id: 1, forma_pago: "EFECTIVO", origen: null, monto: 100 },
    { id: 2, forma_pago: "EFECTIVO", origen: "CAJA_FUERTE", monto: 200 },
    { id: 3, forma_pago: "EFECTIVO", origen: null, fuera_de_corte: true, monto: 500 },
    { id: 4, forma_pago: "TRANSFERENCIA", origen: null, fuera_de_corte: true, monto: 700 },
    { id: 5, forma_pago: "TARJETA", origen: "CAJON", monto: 50 },
  ];
  const ids = (f) => filtrarGastosPorOrigen(lista, f).map((g) => g.id);
  assert.deepEqual(ids(""), [1, 2, 3, 4, 5]);
  assert.deepEqual(ids("CAJON"), [1]);
  assert.deepEqual(ids("CAJA_FUERTE"), [2]);
  assert.deepEqual(ids("FUERA_DE_CAJA"), [3, 4]);
  assert.deepEqual(lista.map(etiquetaOrigenGasto), ["Cajón", "Caja fuerte", "Fuera de caja", "Fuera de caja", "—"]);
  assert.deepEqual(lista.map(puedeCorregirOrigen), [true, true, false, false, true]);
});

test("fuera de caja: sin MercadoLibre y fecha minima 24 meses", () => {
  const s = sucursalesParaFueraDeCaja([{ id: 1, nombre: "Ocosingo" }, { id: 5, nombre: "MercadoLibre" }, { id: "6", nombre: "CEDIS" }]);
  assert.deepEqual(s.map((x) => x.nombre), ["Ocosingo", "CEDIS"]);
  assert.deepEqual(sucursalesParaFueraDeCaja(null), []);
  assert.equal(fechaMinimaFueraDeCaja("2026-12-14"), "2024-12-14");
});
