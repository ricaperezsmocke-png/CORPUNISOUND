import { test } from "node:test";
import assert from "node:assert/strict";
import { CATEGORIAS, moduloVisible, categoriasVisibles } from "./menuCategorias.js";

/** Administrador de verdad: todos los módulos y todos los permisos que el menú pide. */
const ADMIN = {
  modulos: ["pos", "corte", "gastos", "cuenta_comun", "inventario", "crm",
            "radar_demanda", "ml", "reportes", "admin", "respaldos"],
  permisos: ["realizar_corte_caja", "ver_gastos", "ver_estado_cuenta", "realizar_traspasos",
             "gestionar_garantias", "ver_respaldos", "usar_gerente_ventas",
             "editar_objetivos_venta", "ver_radar_demanda", "registrar_demanda",
             "ver_resumen_demanda", "ver_reportes", "editar_configuracion_pos",
             "cerrar_mes_objetivos", "ver_existencias_sicar", "ver_cortes_sicar",
             "ver_traspasos_sicar", "ver_facturas_por_llegar", "ver_seguimiento_facturas"],
};

test("el administrador ve las tres categorías y los 20 módulos", () => {
  const vistas = categoriasVisibles(ADMIN);
  assert.equal(vistas.length, 3);
  assert.deepEqual(vistas.map((c) => c.id), ["operacion", "comercial", "administracion"]);
  assert.equal(vistas.reduce((n, c) => n + c.modulos.length, 0), 20);
});

test("una categoría sin módulos visibles no se dibuja", () => {
  // Cajera: solo Punto de Venta y Corte de Caja. Comercial y Administración
  // le quedan vacías y no deben aparecer como encabezados muertos.
  const cajera = { modulos: ["pos", "corte"], permisos: ["realizar_corte_caja"] };
  const vistas = categoriasVisibles(cajera);
  assert.deepEqual(vistas.map((c) => c.id), ["operacion"]);
  assert.deepEqual(vistas[0].modulos.map((m) => m.id), ["pos", "corte"]);
});

test("basta CUALQUIERA de los permisos de la lista", () => {
  // A "Objetivos" se entra, entre otras puertas, como vendedora
  // con usar_gerente_ventas y la jefatura con editar_objetivos_venta. Con una
  // sola clave, un rol que solo tuviera la de jefatura no vería el módulo.
  const soloJefatura = { modulos: ["pos"], permisos: ["editar_objetivos_venta"] };
  const objetivo = CATEGORIAS
    .flatMap((c) => c.modulos)
    .find((m) => m.id === "gerencia_ventas");
  assert.equal(moduloVisible(objetivo, soloJefatura), true);

  const soloVendedora = { modulos: ["pos"], permisos: ["usar_gerente_ventas"] };
  assert.equal(moduloVisible(objetivo, soloVendedora), true);

  const ninguno = { modulos: ["pos"], permisos: ["cerrar_venta"] };
  assert.equal(moduloVisible(objetivo, ninguno), false);
});

test("un usuario sin listas declaradas no se filtra", () => {
  // El default permisivo del código actual: si el backend todavía no mandó
  // modulos/permisos, se muestra todo en vez de dejar el menú vacío.
  const vistas = categoriasVisibles({});
  assert.equal(vistas.length, 3);
  assert.equal(vistas.reduce((n, c) => n + c.modulos.length, 0), 25);
});

test("hacen falta el módulo Y el permiso, no uno solo", () => {
  const gastos = CATEGORIAS.flatMap((c) => c.modulos).find((m) => m.id === "gastos");
  assert.equal(moduloVisible(gastos, { modulos: ["gastos"], permisos: [] }), false);
  assert.equal(moduloVisible(gastos, { modulos: [], permisos: ["ver_gastos"] }), false);
  assert.equal(moduloVisible(gastos, { modulos: ["gastos"], permisos: ["ver_gastos"] }), true);
});

test("filtrar no muta CATEGORIAS", () => {
  // categoriasVisibles se llama en cada dibujado. Si mutara la fuente, el menú
  // se iría vaciando solo.
  const antes = CATEGORIAS.map((c) => c.modulos.length);
  categoriasVisibles({ modulos: [], permisos: [] });
  assert.deepEqual(CATEGORIAS.map((c) => c.modulos.length), antes);
});

test("Configuración es módulo de primer nivel en administración", () => {
  const admin = CATEGORIAS.find((c) => c.id === "administracion");
  const config = admin.modulos.find((m) => m.id === "configuracion");
  assert.ok(config, "Configuración debe estar en ADMINISTRACIÓN");
  assert.equal(config.modulo, "pos");
  assert.deepEqual(config.permiso, ["editar_configuracion_pos", "activar_pantallas_caja"]);
});

test("las subcategorías cuelgan de Punto de Venta y de Inventario", () => {
  const porId = Object.fromEntries(CATEGORIAS.flatMap((c) => c.modulos).map((m) => [m.id, m]));
  assert.deepEqual(porId.pos.hijos.map((h) => h.id), ["consultas", "apartados"]);
  assert.deepEqual(porId.inventario.hijos.map((h) => h.id), ["recepcion"]);
});

/**
 * Los 15 pares (módulo, permiso) congelados como dato literal.
 *
 * Los 14 primeros vienen del `Dashboard.jsx` anterior al 2026-08-25, cuando el
 * menú se mudó a este archivo; `configuracion` se agregó ahí mismo. NO son
 * decoración: cada par decide quién ve qué. Cambiar uno cambia a quién le
 * aparece un módulo en la tienda.
 *
 * Sin esta prueba, cambiar el `modulo` de Garantías de "inventario" a "pos"
 * pasaba con las otras ocho pruebas en verde, y a partir de ahí cualquier rol
 * con el módulo pos y el permiso gestionar_garantias la veía sin deberlo.
 *
 * Si esta prueba falla, la pregunta NO es "cómo la arreglo" sino "¿de verdad
 * quiero cambiar quién ve este módulo?". Si la respuesta es sí, se actualiza
 * la tabla; si es no, el error está en menuCategorias.js.
 */
const PARES_CONGELADOS = {
  pos:             { modulo: "pos",           permiso: undefined },
  corte:           { modulo: "corte",         permiso: "realizar_corte_caja" },
  gastos:          { modulo: "gastos",        permiso: "ver_gastos" },
  inventario:      { modulo: "inventario",    permiso: undefined },
  traspasos:       { modulo: "inventario",    permiso: "realizar_traspasos" },
  existencias_sicar: { modulo: "inventario",  permiso: "ver_existencias_sicar" },
  traspasos_sicar: { modulo: "inventario",  permiso: "ver_traspasos_sicar" },
  facturas_por_llegar: { modulo: "inventario", permiso: "ver_facturas_por_llegar" },
  seguimiento_facturas: { modulo: "inventario", permiso: "ver_seguimiento_facturas" },
  resurtido: { modulo: "inventario", permiso: "ver_resurtido" },
  cortes_sicar:    { modulo: "admin",         permiso: "ver_cortes_sicar" },
  crm:             { modulo: "crm",           permiso: undefined },
  radar_demanda:   { modulo: "radar_demanda", permiso: ["ver_radar_demanda", "registrar_demanda", "ver_resumen_demanda"] },
  ml:              { modulo: "ml",            permiso: undefined },
  venta_en_linea:  { modulo: "venta_en_linea", permiso: "ver_venta_en_linea" },
  gerencia_ventas: { modulo: "pos", permiso: [
    "usar_gerente_ventas", "editar_objetivos_venta", "administrar_metas_personalizadas", "anular_capturas_metas", "cerrar_mes_objetivos",
  ] },
  reportes:        { modulo: "reportes",      permiso: "ver_reportes" },
  estado_cuenta:   { modulo: "cuenta_comun",  permiso: "ver_estado_cuenta" },
  cuentas_banco:   { modulo: "tablero_negocio", permiso: "ver_tablero_negocio" }, // 2026-12-01: cuentas bancarias
  tablero_negocio: { modulo: "tablero_negocio", permiso: "ver_tablero_negocio" }, // 2026-12-04: inventario a costo
  garantias:       { modulo: "inventario",    permiso: "gestionar_garantias" },
  supervision:     { modulo: "supervision",   permiso: ["realizar_visitas_tienda", "administrar_checklist_visitas", "atender_fallas_visita", "ver_supervision"] },
  roles:           { modulo: "admin",         permiso: undefined },
  respaldos:       { modulo: "respaldos",     permiso: "ver_respaldos" },
  configuracion:   { modulo: "pos",           permiso: ["editar_configuracion_pos", "activar_pantallas_caja"] }, // 2026-10-15: interruptores de caja
};

test("ningún módulo cambió de módulo ni de permiso", () => {
  const actuales = Object.fromEntries(
    CATEGORIAS.flatMap((c) => c.modulos).map((m) => [m.id, { modulo: m.modulo, permiso: m.permiso }])
  );
  // Comparar el objeto entero y no módulo por módulo: así el fallo también
  // atrapa uno que se haya agregado o borrado, no solo uno que cambió.
  assert.deepEqual(actuales, PARES_CONGELADOS);
});

test("administradora con pos y solo cerrar_mes_objetivos ve Objetivos", () => {
  const vistas = categoriasVisibles({ modulos: ["pos"], permisos: ["cerrar_mes_objetivos"] });
  assert.ok(vistas.flatMap((c) => c.modulos).some((m) => m.nombre === "Objetivos"));
});

test("Objetivos reúne los cinco permisos y sustituye las entradas de metas y cierre", () => {
  const modulos = CATEGORIAS.flatMap((c) => c.modulos);
  assert.equal(modulos.some((m) => ["metas_okrs", "cierre_objetivos"].includes(m.id)), false);
  const modulo = modulos.find((m) => m.id === "gerencia_ventas");
  assert.equal(modulo.nombre, "Objetivos");
  const permisos = [
    "usar_gerente_ventas", "editar_objetivos_venta", "administrar_metas_personalizadas", "anular_capturas_metas", "cerrar_mes_objetivos",
  ];
  assert.deepEqual(modulo.permiso, permisos);
  for (const permiso of permisos) {
    assert.equal(moduloVisible(modulo, { modulos: ["pos"], permisos: [permiso] }), true, permiso);
  }
  assert.equal(moduloVisible(modulo, { modulos: ["pos"], permisos: ["realizar_corte_caja"] }), false);
});

// ── Interruptores de pantallas de caja (spec 2026-10-15-pantallas-caja) ──
import { vistaApagada } from "./menuCategorias.js";
const ids = (cats) => cats.flatMap((c) => c.modulos.map((m) => m.id));
const APAGADAS = { punto_venta: false, corte_caja: false, gastos_caja: false, dinero_garantias_caja: false, depositos: false };

test("sin interruptores (o todos encendidos) el menú queda igual que hoy", () => {
  assert.deepEqual(ids(categoriasVisibles(ADMIN, undefined)), ids(categoriasVisibles(ADMIN)));
  assert.deepEqual(ids(categoriasVisibles(ADMIN, { punto_venta: true, corte_caja: true })), ids(categoriasVisibles(ADMIN)));
});

test("una pantalla apagada desaparece del menú para todos; las demás siguen", () => {
  const tienda = { ...ADMIN, sucursal_id: 1, ver_todas: false };
  const vistas = ids(categoriasVisibles(tienda, APAGADAS));
  for (const fuera of ["pos", "corte", "gastos"]) assert.ok(!vistas.includes(fuera), fuera);
  for (const sigue of ["inventario", "crm", "ml", "gerencia_ventas", "garantias", "estado_cuenta", "reportes"]) {
    assert.ok(vistas.includes(sigue), sigue);
  }
});

test("con Corte apagado lo sigue viendo quien ve la tienda de MercadoLibre", () => {
  assert.ok(ids(categoriasVisibles({ ...ADMIN, ver_todas: true }, APAGADAS)).includes("corte"));
  assert.ok(ids(categoriasVisibles({ ...ADMIN, ver_todas: false, sucursal_id: 5 }, APAGADAS)).includes("corte"));
  assert.ok(!ids(categoriasVisibles({ ...ADMIN, ver_todas: false, sucursal_id: 1 }, APAGADAS)).includes("corte"));
});

test("entrar directo a una pantalla apagada da su aviso; corte con ML no", () => {
  const tienda = { ...ADMIN, ver_todas: false, sucursal_id: 1 };
  assert.match(vistaApagada("pos", APAGADAS, tienda), /desactivada por el administrador/);
  assert.match(vistaApagada("gastos", APAGADAS, tienda), /desactivada/);
  assert.match(vistaApagada("corte", APAGADAS, tienda), /desactivada/);
  assert.equal(vistaApagada("corte", APAGADAS, { ...ADMIN, ver_todas: true }), null);
  assert.equal(vistaApagada("crm", APAGADAS, tienda), null);
  assert.equal(vistaApagada("pos", {}, tienda), null);
});

test("Configuración también la ve quien solo tiene el permiso de interruptores", () => {
  const soloInterruptores = { modulos: ["pos", "admin"], permisos: ["activar_pantallas_caja"] };
  assert.ok(ids(categoriasVisibles(soloInterruptores)).includes("configuracion"));
});

test("Existencias SICAR solo aparece con el modulo inventario y el permiso ver_existencias_sicar", () => {
  const modulo = CATEGORIAS.flatMap((c) => c.modulos).find((m) => m.id === "existencias_sicar");
  assert.equal(modulo.nombre, "Existencias SICAR");
  assert.equal(moduloVisible(modulo, { modulos: ["inventario"], permisos: ["ver_existencias_sicar"] }), true);
  assert.equal(moduloVisible(modulo, { modulos: ["inventario"], permisos: ["realizar_traspasos"] }), false);
  assert.equal(moduloVisible(modulo, { modulos: ["pos"], permisos: ["ver_existencias_sicar"] }), false);
});

test("Traspasos SICAR y Facturas por Llegar piden modulo inventario y su propio permiso", () => {
  const modulos = CATEGORIAS.flatMap((c) => c.modulos);
  for (const [id, permiso] of [["traspasos_sicar", "ver_traspasos_sicar"], ["facturas_por_llegar", "ver_facturas_por_llegar"],
    ["seguimiento_facturas", "ver_seguimiento_facturas"]]) {
    const modulo = modulos.find((m) => m.id === id);
    assert.equal(moduloVisible(modulo, { modulos: ["inventario"], permisos: [permiso] }), true);
    assert.equal(moduloVisible(modulo, { modulos: ["inventario"], permisos: ["ver_existencias_sicar", "realizar_traspasos"] }), false);
    assert.equal(moduloVisible(modulo, { modulos: ["pos"], permisos: [permiso] }), false);
  }
});

test("Cortes SICAR solo aparece con el modulo admin y el permiso ver_cortes_sicar", () => {
  const modulo = CATEGORIAS.flatMap((c) => c.modulos).find((m) => m.id === "cortes_sicar");
  assert.equal(modulo.nombre, "Cortes SICAR");
  assert.equal(moduloVisible(modulo, { modulos: ["admin"], permisos: ["ver_cortes_sicar"] }), true);
  assert.equal(moduloVisible(modulo, { modulos: ["admin"], permisos: ["asignar_cajeros_sicar"] }), false);
  assert.equal(moduloVisible(modulo, { modulos: ["pos"], permisos: ["ver_cortes_sicar"] }), false);
});

test("Venta en Línea pide su módulo y su permiso exacto; un permiso vecino no basta", () => {
  const venta = CATEGORIAS.flatMap((c) => c.modulos).find((m) => m.id === "venta_en_linea");
  assert.equal(venta.permiso, "ver_venta_en_linea");
  assert.equal(moduloVisible(venta, { modulos: ["venta_en_linea"], permisos: ["capturar_precio_web", "autorizar_venta_en_linea"] }), false);
  assert.equal(moduloVisible(venta, { modulos: [], permisos: ["ver_venta_en_linea"] }), false);
  assert.equal(moduloVisible(venta, { modulos: ["venta_en_linea"], permisos: ["ver_venta_en_linea"] }), true);
});

test("Cuentas Bancarias vive en ADMINISTRACIÓN y pide tablero_negocio + ver_tablero_negocio", () => {
  const admin = CATEGORIAS.find((c) => c.id === "administracion");
  const cuentas = admin.modulos.find((m) => m.id === "cuentas_banco");
  assert.ok(cuentas, "Cuentas Bancarias debe estar en ADMINISTRACIÓN");
  assert.equal(cuentas.nombre, "Cuentas Bancarias");
  // La cajera registra depósitos con cuenta, pero no debe ver el menú de saldos.
  const cajera = { modulos: ["cuenta_comun", "tablero_negocio"], permisos: ["registrar_depositos", "ver_estado_cuenta"] };
  assert.equal(moduloVisible(cuentas, cajera), false);
  const vecinos = ["registrar_movimientos_cuenta", "cancelar_movimientos_cuenta", "capturar_saldo_banco", "administrar_cuentas"];
  assert.equal(moduloVisible(cuentas, { modulos: ["tablero_negocio"], permisos: vecinos }), false);
  assert.equal(moduloVisible(cuentas, { modulos: ["cuenta_comun"], permisos: ["ver_tablero_negocio"] }), false);
  assert.equal(moduloVisible(cuentas, { modulos: ["tablero_negocio"], permisos: ["ver_tablero_negocio"] }), true);
});

test("Tablero del Negocio: en ADMINISTRACIÓN, solo con el permiso de la Fase 1, sin quitar Cuentas Bancarias", () => {
  const admin = CATEGORIAS.find((c) => c.id === "administracion");
  const tablero = admin.modulos.find((m) => m.id === "tablero_negocio");
  assert.ok(tablero, "Tablero del Negocio debe estar en ADMINISTRACIÓN");
  assert.equal(tablero.nombre, "Tablero del Negocio");
  const contador = { modulos: ["tablero_negocio"], permisos: ["ver_tablero_negocio"] };
  const ids = categoriasVisibles(contador).flatMap((c) => c.modulos.map((m) => m.id));
  assert.deepEqual(ids, ["tablero_negocio", "cuentas_banco"]);
  const cajera = { modulos: ["pos", "corte", "tablero_negocio"], permisos: ["realizar_corte_caja", "ver_reportes"] };
  const deCajera = categoriasVisibles(cajera).flatMap((c) => c.modulos.map((m) => m.id));
  assert.equal(deCajera.includes("tablero_negocio"), false);
  assert.equal(deCajera.includes("cuentas_banco"), false);
});
