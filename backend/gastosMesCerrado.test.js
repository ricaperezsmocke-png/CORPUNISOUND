const { test } = require("node:test");
const assert = require("node:assert/strict");
const { construirDBPrueba } = require("./testHelpers");
const { listarCategorias } = require("./gastosCategorias");
const { crearGasto, cancelarGasto, corregirOrigenGasto } = require("./gastos");
const { cerrarGastosMes, reabrirGastosMes } = require("./tableroGastosCierres");
const { fechaLocal } = require("./fechas");

const USUARIO = { id: 1, nombre: "Victor" };
const ALCANCE = { verTodas: true, sucursalId: null };

function driveFalso() {
  const llamadas = [];
  return {
    llamadas,
    asegurarCarpetaGastosSucursal: async () => { llamadas.push("carpeta"); return "carpeta-1"; },
    subirArchivoADrive: async () => {
      llamadas.push("archivo");
      return { id: "archivo-1", webViewLink: "https://example.test/comprobante" };
    },
  };
}

function datosBase(DB) {
  return {
    categoria_id: listarCategorias(DB, {}).find(c => c.nombre === "Combustible").id,
    concepto: "Gasolina", monto: 500, forma_pago: "EFECTIVO",
    archivo: {
      nombre_archivo: "ticket.jpg", tipo_mime: "image/jpeg",
      contenido_base64: Buffer.from("comprobante de prueba").toString("base64"),
    },
  };
}

function mensaje(mes, tienda) {
  return `Los gastos de ${mes} de ${tienda} ya están cerrados. `
    + "Pide que se reabra el mes (con motivo) antes de registrar o cancelar.";
}

function sembrarCierreActual(DB) {
  const mes = fechaLocal().slice(0, 7);
  // Solo para probar el candado sin incorporar las opciones de fecha de T5.
  DB.gastos.cierres = [{
    id: 1, sucursal_id: 1, mes, accion: "cierre", fecha_hora: new Date().toISOString(),
    usuario_id: USUARIO.id, usuario: USUARIO.nombre, motivo: null,
    total_centavos: "0", numero_gastos: 0, gastos_ids: [],
  }];
  DB.gastos.ultimo_id_cierre = 1;
  return mes;
}

function prepararMesPasado() {
  const DB = construirDBPrueba();
  DB.pos.cortes_caja = [];
  const gasto = {
    id: 1, folio: "GA-0001", sucursal_id: 1, fecha: "2026-11-10",
    fecha_hora: "2026-11-10T18:00:00.000Z", monto: 500,
    categoria_id: datosBase(DB).categoria_id, estatus: "activo", motivo_cancelacion: null,
    origen: "CAJON", caja_id: null, corte_id: null,
  };
  DB.gastos.gastos.push(gasto);
  cerrarGastosMes(DB, { sucursal_id: 1, mes: "2026-11" }, USUARIO, new Date("2026-12-10T18:00:00Z"));
  return { DB, gasto };
}

test("mes cerrado rechaza cancelar sin mutar gasto ni bitácora", () => {
  const { DB, gasto } = prepararMesPasado();
  const antes = structuredClone(DB.gastos);
  const tienda = DB.pos.sucursales.find(s => s.id === 1).nombre;
  assert.throws(() => cancelarGasto(DB, gasto.id, "Duplicado", USUARIO, ALCANCE), {
    message: mensaje("2026-11", tienda),
  });
  assert.deepEqual(DB.gastos, antes);
});

test("rechazo al crear no sube a Drive ni gasta folio y usa el nombre real de la tienda", async () => {
  const DB = construirDBPrueba();
  DB.pos.sucursales.find(s => s.id === 1).nombre = "Tienda de prueba Ámbar";
  const mes = sembrarCierreActual(DB);
  DB.gastos.ultimo_id = 12;
  const antes = structuredClone(DB.gastos);
  const drive = driveFalso();
  await assert.rejects(() => crearGasto(DB, datosBase(DB), "1", USUARIO, drive), {
    message: mensaje(mes, "Tienda de prueba Ámbar"),
  });
  assert.deepEqual(drive.llamadas, []);
  assert.deepEqual(DB.gastos, antes);
});

test("mes abierto sigue igual", async () => {
  const DB = construirDBPrueba();
  const drive = driveFalso();
  const gasto = await crearGasto(DB, datosBase(DB), 1, USUARIO, drive);
  assert.equal(gasto.fecha, fechaLocal(gasto.fecha_hora));
  assert.equal(gasto.fecha, fechaLocal());
  assert.equal(gasto.folio, "GA-0001");
  assert.equal(gasto.estatus, "activo");
  assert.deepEqual(drive.llamadas, ["carpeta", "archivo"]);
});

test("reabrir permite cancelar", () => {
  const { DB, gasto } = prepararMesPasado();
  reabrirGastosMes(DB, { sucursal_id: 1, mes: "2026-11", motivo: "Corregir duplicado" }, USUARIO);
  cancelarGasto(DB, gasto.id, "Duplicado", USUARIO, ALCANCE);
  assert.equal(gasto.estatus, "cancelado");
  assert.equal(gasto.motivo_cancelacion, "Duplicado");
  assert.equal(DB.gastos.gasto_movimientos.at(-1).tipo, "cancelacion");
});

test("cierre de otra tienda o de otro mes no bloquea crear", async () => {
  const { DB } = prepararMesPasado();
  const gasto = await crearGasto(DB, datosBase(DB), 1, USUARIO, driveFalso());
  assert.equal(gasto.estatus, "activo");
  sembrarCierreActual(DB);
  const otraTienda = await crearGasto(DB, datosBase(DB), 2, USUARIO, driveFalso());
  assert.equal(otraTienda.sucursal_id, 2);
});

test("mes cerrado conserva las validaciones previas al candado", async () => {
  const DB = construirDBPrueba();
  sembrarCierreActual(DB);
  const drive = driveFalso();
  await assert.rejects(() => crearGasto(DB, { ...datosBase(DB), monto: 0 }, 1, USUARIO, drive), /mayor que cero/);
  assert.deepEqual(drive.llamadas, []);
});

test("mes cerrado permite corregir origen sin cambiar los totales", () => {
  const { DB, gasto } = prepararMesPasado();
  const cierres = structuredClone(DB.gastos.cierres);
  corregirOrigenGasto(DB, gasto.id, { origen: "CAJA_FUERTE" }, USUARIO, ALCANCE);
  assert.equal(gasto.origen, "CAJA_FUERTE");
  assert.equal(gasto.monto, 500);
  assert.equal(gasto.fecha, "2026-11-10");
  assert.deepEqual(DB.gastos.cierres, cierres);
});

test("cierre desfasado sigue bloqueando la cancelación", () => {
  const { DB, gasto } = prepararMesPasado();
  gasto.monto = 600;
  const antes = structuredClone(DB.gastos);
  assert.throws(() => cancelarGasto(DB, gasto.id, "Duplicado", USUARIO, ALCANCE), /ya están cerrados/);
  assert.deepEqual(DB.gastos, antes);
});

// M1: MercadoLibre (5) no se cierra (D-C7); su mes queda cerrado cuando todas las tiendas que exige el total lo están.
const CIERRE = new Date("2026-12-10T18:00:00Z");
function prepararVirtualTodoCerrado() {
  const DB = construirDBPrueba();
  DB.pos.cortes_caja = [];
  const gasto = {
    id: 1, folio: "GA-0001", sucursal_id: 5, fecha: "2026-11-10",
    fecha_hora: "2026-11-10T18:00:00.000Z", monto: 300,
    categoria_id: datosBase(DB).categoria_id, estatus: "activo", motivo_cancelacion: null,
    origen: "CAJON", caja_id: null, corte_id: null,
  };
  DB.gastos.gastos.push(gasto);
  for (const id of [1, 2, 3, 4, 6]) {
    cerrarGastosMes(DB, { sucursal_id: id, mes: "2026-11", confirmar_sin_gastos: true }, USUARIO, CIERRE);
  }
  return { DB, gasto };
}

test("virtual: con todas las tiendas cerradas no se cancela su gasto del mes", () => {
  const { DB, gasto } = prepararVirtualTodoCerrado();
  const antes = structuredClone(DB.gastos);
  assert.throws(() => cancelarGasto(DB, gasto.id, "Duplicado", USUARIO, ALCANCE), {
    message: "Los gastos de 2026-11 ya están cerrados en todas las tiendas. Pide que se reabra alguna tienda de ese mes "
      + "(con motivo) antes de registrar o cancelar gastos de MercadoLibre.",
  });
  assert.equal(gasto.estatus, "activo");
  assert.deepEqual(DB.gastos, antes);
});

test("virtual: un cierre desfasado también cuenta como cerrado", () => {
  const { DB, gasto } = prepararVirtualTodoCerrado();
  DB.gastos.gastos.push({ ...gasto, id: 2, folio: "GA-0002", sucursal_id: 1 });
  assert.throws(() => cancelarGasto(DB, gasto.id, "Duplicado", USUARIO, ALCANCE), /cerrados en todas las tiendas/);
  assert.equal(gasto.estatus, "activo");
});

test("virtual: reabrir cualquier tienda desbloquea la cancelación", () => {
  const { DB, gasto } = prepararVirtualTodoCerrado();
  reabrirGastosMes(DB, { sucursal_id: 2, mes: "2026-11", motivo: "Corregir MercadoLibre" }, USUARIO, CIERRE);
  cancelarGasto(DB, gasto.id, "Duplicado", USUARIO, ALCANCE);
  assert.equal(gasto.estatus, "cancelado");
});

test("virtual: con una tienda sin cerrar se cancela", () => {
  const DB = construirDBPrueba();
  const gasto = { id: 1, folio: "GA-0001", sucursal_id: 5, fecha: "2026-11-10", fecha_hora: "2026-11-10T18:00:00.000Z",
    monto: 300, categoria_id: datosBase(DB).categoria_id, estatus: "activo", origen: "CAJON", caja_id: null, corte_id: null };
  DB.gastos.gastos.push(gasto);
  for (const id of [1, 2, 3, 6]) {
    cerrarGastosMes(DB, { sucursal_id: id, mes: "2026-11", confirmar_sin_gastos: true }, USUARIO, CIERRE);
  }
  cancelarGasto(DB, gasto.id, "Duplicado", USUARIO, ALCANCE);
  assert.equal(gasto.estatus, "cancelado");
});

test("virtual: el mes en curso no se bloquea aunque haya cierres sembrados", async () => {
  const DB = construirDBPrueba();
  const mes = fechaLocal().slice(0, 7);
  DB.gastos.cierres = [1, 2, 3, 4, 6].map((id, i) => ({
    id: i + 1, sucursal_id: id, mes, accion: "cierre", fecha_hora: new Date().toISOString(),
    usuario_id: USUARIO.id, usuario: USUARIO.nombre, motivo: null, total_centavos: "0", numero_gastos: 0, gastos_ids: [],
  }));
  DB.gastos.ultimo_id_cierre = 5;
  const gasto = await crearGasto(DB, datosBase(DB), 5, USUARIO, driveFalso());
  assert.equal(gasto.sucursal_id, 5);
  cancelarGasto(DB, gasto.id, "Duplicado", USUARIO, ALCANCE);
  assert.equal(gasto.estatus, "cancelado");
});

// B1: el candado se vuelve a revisar después de la subida a Drive.
test("si el mes se cierra durante la subida a Drive el gasto no se guarda", async () => {
  const DB = construirDBPrueba();
  DB.pos.cortes_caja = [];
  const drive = driveFalso();
  const subir = drive.subirArchivoADrive;
  drive.subirArchivoADrive = async (...args) => {
    cerrarGastosMes(DB, { sucursal_id: 1, mes: "2026-11", confirmar_sin_gastos: true }, USUARIO, CIERRE);
    return subir(...args);
  };
  const movimientos = structuredClone(DB.gastos.gasto_movimientos);
  await assert.rejects(() => crearGasto(DB, datosBase(DB), 1, USUARIO, drive, null, {
    fueraDeCaja: { fecha: "2026-11-15" }, ahora: new Date("2026-12-14T18:00:00Z"),
  }), { message: mensaje("2026-11", "Ocosingo") });
  assert.deepEqual(drive.llamadas, ["carpeta", "archivo"]);
  assert.deepEqual(DB.gastos.gastos, []);
  assert.deepEqual(DB.gastos.gasto_movimientos, movimientos);
});
