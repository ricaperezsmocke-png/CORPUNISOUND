import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GRUPOS_PARADO, presentarGrupo, presentarTiendaParado, textoDias, TEXTO_MOVIMIENTO, filtrarDetalle, TOPE_PANTALLA,
  ENCABEZADOS_CSV_PARADO, filasCSVParado,
} from "./utilParado.js";

const grupoVacio = { articulos: 0, valor_centavos: "0", articulos_sin_costo: 0 };
const tienda = (extra = {}) => ({
  sucursal_id: 1, nombre: "Ocosingo", estado: "definitivo", motivos: [], historia_desde: "2025-01-01", historia_corta: false,
  traspasos_no_ubicados: 0, grupos: { 90: grupoVacio, 180: grupoVacio, 365: grupoVacio },
  total: { articulos: 0, valor_centavos: "0", articulos_sin_costo: 0 }, sin_costo: 0, iva_pendiente: 0, articulos: [], ...extra,
});

test("celda sin costo nunca dice $0", () => {
  assert.deepEqual(presentarGrupo({ articulos: 3, valor_centavos: "34800", articulos_sin_costo: 1 }), { texto: "$348.00 (3)", sinCosto: "1 sin costo" });
  assert.equal(presentarGrupo({ articulos: 3, valor_centavos: "34800", articulos_sin_costo: 2 }).sinCosto, "2 sin costo");
  const sin = presentarGrupo({ articulos: null, valor_centavos: null, articulos_sin_costo: null });
  assert.ok(!sin.texto.includes("$"));
  assert.equal(sin.sinCosto, null);
  assert.ok(!presentarGrupo(null).texto.includes("$"));
  assert.equal(presentarGrupo(grupoVacio).sinCosto, null);
});

test("grupos fijos", () => {
  assert.deepEqual(GRUPOS_PARADO.map((g) => g.clave), ["90", "180", "365"]);
  assert.equal(GRUPOS_PARADO[0].titulo, "90–179 días");
  assert.equal(TOPE_PANTALLA, 200);
});

test("provisional con motivos", () => {
  const p = presentarTiendaParado(tienda({ estado: "provisional", motivos: ["vieja", "sin_costo"], sin_costo: 2 }));
  assert.equal(p.estado, "Provisional: datos de más de 36 horas, 2 artículos parados sin costo");
  assert.equal(p.provisional, true);
  assert.match(presentarTiendaParado(tienda({ estado: "provisional", motivos: ["sin_costo"], sin_costo: 1 })).estado, /1 artículo parado sin costo/);
  assert.match(presentarTiendaParado(tienda({ estado: "provisional", motivos: ["recorrido_incompleto", "iva_pendiente"], iva_pendiente: 4 })).estado,
    /recorrido incompleto, 4 con IVA por confirmar/);
  const d = presentarTiendaParado(tienda());
  assert.equal(d.estado, null);
  assert.equal(d.provisional, false);
  assert.equal(d.celdas.length, 3);
  assert.equal(d.nombre, "Ocosingo");
});

test("sin datos y sin historia no se rompen ni dicen $0", () => {
  for (const [estado, texto] of [["sin_datos", "Sin datos de inventario"], ["sin_historia", "Sin historia de movimientos"]]) {
    const p = presentarTiendaParado(tienda({ estado, motivos: [estado], grupos: null, total: null, sin_costo: null, iva_pendiente: null, articulos: null }));
    assert.equal(p.estado, texto);
    assert.equal(p.celdas.length, 3);
    assert.ok(![...p.celdas.map((c) => c.texto), String(p.total.texto)].some((t) => t.includes("$")));
  }
});

test("aviso de historia corta y traspasos no ubicados", () => {
  const p = presentarTiendaParado(tienda({ nombre: "San Cristóbal", historia_corta: true, historia_desde: "2026-02-03" }));
  assert.equal(p.avisoHistoria, "San Cristóbal: historia cargada desde 03/02/2026 — los grupos largos pueden quedarse cortos");
  assert.equal(p.noUbicados, null);
  assert.equal(presentarTiendaParado(tienda()).avisoHistoria, null);
  assert.equal(presentarTiendaParado(tienda({ traspasos_no_ubicados: 2 })).noUbicados,
    "2 traspasos hacia esta tienda no aparecen en su SICAR (no cuentan para el reloj)");
});

test("texto de dias", () => {
  assert.equal(textoDias({ dias_parado: 228, al_menos: true }, "2026-05-01"), "al menos 228 días (desde que hay registro, 01/05/2026)");
  assert.equal(textoDias({ dias_parado: 105, al_menos: false }, "2026-05-01"), "105 días");
});

test("textos de movimiento y filtro", () => {
  assert.equal(TEXTO_MOVIMIENTO.traspaso_entrada, "Traspaso recibido");
  const arts = [{ grupo: "90" }, { grupo: "365" }, { grupo: "90" }];
  assert.equal(filtrarDetalle(arts, "90").length, 2);
  assert.equal(filtrarDetalle(arts, null).length, 3);
  assert.deepEqual(filtrarDetalle(null, "90"), []);
});

test("csv completo y sin costo vacio", () => {
  const arts = Array.from({ length: 250 }, (_, i) => ({
    art_id: i, clave: `C${i}`, descripcion: `Guitarra ${i}`, grupo: "365", existencia_diezmilesimas: "20000",
    costo_unitario_centavos: "575000", valor_centavos: "1150000", dias_parado: 400, al_menos: false, ultima_venta: "2025-01-05",
    ultimo_movimiento: { tipo: "venta", fecha: "2025-01-05" },
  }));
  arts.push({ art_id: 999, clave: "X", descripcion: "Sin costo", grupo: "90", existencia_diezmilesimas: "10000", costo_unitario_centavos: null,
    valor_centavos: null, dias_parado: 228, al_menos: true, ultima_venta: null, ultimo_movimiento: { tipo: null, fecha: null } });
  const { encabezados, filas } = filasCSVParado(tienda({ articulos: arts }));
  assert.deepEqual(encabezados, ENCABEZADOS_CSV_PARADO);
  assert.equal(filas.length, 251);
  const i = (n) => encabezados.indexOf(n);
  assert.equal(filas[0][i("Valor con IVA")], "11500.00");
  assert.equal(filas[0][i("Costo unitario con IVA")], "5750.00");
  assert.equal(filas[0][i("Existencia")], "2");
  assert.equal(filas[0][i("Grupo")], "365+ días");
  assert.equal(filas[0][i("Última venta")], "05/01/2025");
  assert.equal(filas[0][i("Último movimiento")], "Venta");
  const sc = filas[250];
  assert.equal(sc[i("Valor con IVA")], "Sin costo");
  assert.equal(sc[i("Costo unitario con IVA")], "");
  assert.equal(sc[i("Al menos (historia corta)")], "Sí");
  assert.equal(sc[i("Último movimiento")], "Sin movimiento registrado");
  assert.ok(encabezados.includes("Artículo") && encabezados.includes("Días parado"));
  assert.deepEqual(filasCSVParado(tienda({ articulos: null })).filas, []);
});

test("traspasos no ubicados: singular con 1", () => {
  assert.equal(presentarTiendaParado(tienda({ traspasos_no_ubicados: 1 })).noUbicados,
    "1 traspaso hacia esta tienda no aparece en su SICAR (no cuenta para el reloj)");
  assert.equal(presentarTiendaParado(tienda({ traspasos_no_ubicados: 3 })).noUbicados,
    "3 traspasos hacia esta tienda no aparecen en su SICAR (no cuentan para el reloj)");
});

test("csv: existencia que llega como texto del servidor", () => {
  const art = { art_id: "7", clave: "C7", descripcion: "Bajo", grupo: "90", existencia_diezmilesimas: "30000",
    costo_unitario_centavos: "11600", valor_centavos: "34800", dias_parado: 120, al_menos: false, ultima_venta: "2026-08-01",
    ultimo_movimiento: { tipo: "venta", fecha: "2026-08-01" } };
  const { encabezados, filas } = filasCSVParado(tienda({ articulos: [art] }));
  assert.equal(filas[0][encabezados.indexOf("Existencia")], "3");
});