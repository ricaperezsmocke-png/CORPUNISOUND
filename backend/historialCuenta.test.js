const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  crearCuenta, capturarSaldoInicial, editarCuenta, crearMovimientoCuenta, cancelarMovimientoCuenta,
  capturarSaldoBanco, cancelarSaldoBanco, historialCuenta,
} = require("./cuentasBanco");
const { asignarCuentaDeposito } = require("./depositos");

const usuario = { nombre: "Contador" };
const drive = {
  asegurarCarpetaCuentaBanco: async () => "carpeta",
  subirArchivoADrive: async () => ({ id: "archivo", webViewLink: "https://drive.google.com/archivo" }),
};
const datos = {
  cuenta_id: 1, tipo: "RETIRO", monto: 10, descripcion: "Retiro",
  archivo: { nombre_archivo: "a.pdf", tipo_mime: "application/pdf", contenido_base64: "cHJ1ZWJh" },
};
function prepararDB() {
  const DB = { cuenta_comun: {
    cuentas: [], bitacora_cuentas: [], movimientos_cuenta: [], saldos_banco: [], depositos: [], deposito_movimientos: [],
  } };
  for (const nombre of ["Principal", "Segunda", "Otra"]) crearCuenta(DB, { nombre, banco: "BBVA", ultimos4: "1234" }, usuario);
  return DB;
}

test("historial: corrección inicial conserva anterior, nuevo, usuario y motivo", () => {
  const DB = prepararDB();
  capturarSaldoInicial(DB, 1, { saldo: 100, fecha: "2026-01-01" }, usuario);
  capturarSaldoInicial(DB, 1, { saldo: 200, fecha: "2026-01-01", motivo: "Revisión del estado" }, usuario);
  const r = historialCuenta(DB, "1").find((x) => x.descripcion.includes("Motivo:"));
  assert.equal(r.usuario, "Contador");
  assert.equal(r.origen, "cuenta");
  assert.equal(r.tipo, "saldo_inicial");
  assert.match(r.descripcion, /\$100\.00.*→.*\$200\.00.*Revisión del estado/);
});

test("historial: cancelación y traspaso en ambas cuentas, excluye otra cuenta", async () => {
  const DB = prepararDB();
  const m = await crearMovimientoCuenta(DB, { ...datos, tipo: "TRASPASO", cuenta_destino_id: 2 }, usuario, drive);
  cancelarMovimientoCuenta(DB, m.id, "Cuenta equivocada", { nombre: "Victor" });
  await crearMovimientoCuenta(DB, { ...datos, cuenta_id: 3 }, usuario, drive);
  for (const id of [1, 2]) {
    const filas = historialCuenta(DB, id).filter((r) => r.origen === "movimiento");
    assert.equal(filas.length, 2);
    const r = filas.find((x) => x.tipo === "cancelacion");
    assert.equal(r.usuario, "Victor");
    assert.match(r.descripcion, /Cuenta equivocada/);
  }
});

test("historial: folios sin usar se filtran por origen y destino, omite antiguos sin cuenta", async () => {
  const DB = prepararDB();
  const falla = { asegurarCarpetaCuentaBanco: async () => { throw new Error("Drive caído"); } };
  for (const extra of [{ tipo: "TRASPASO", cuenta_destino_id: 2 }, { cuenta_id: 3 }]) {
    await assert.rejects(crearMovimientoCuenta(DB, { ...datos, ...extra }, usuario, falla), /Drive caído/);
  }
  DB.cuenta_comun.bitacora_cuentas.push({ entidad: "movimiento", entidad_id: 90, tipo: "folio_sin_usar" });
  for (const id of [1, 2]) {
    const filas = historialCuenta(DB, id).filter((r) => r.tipo === "folio_sin_usar");
    assert.equal(filas.length, 1);
    assert.match(filas[0].descripcion, /MCB-0001/);
  }
});

test("historial: asignación a depósito viejo, excluye otros depósitos y tipos", () => {
  const DB = prepararDB();
  DB.cuenta_comun.depositos.push({ id: 7, estatus: "activo", cuenta_id: null });
  asignarCuentaDeposito(DB, 7, "1", usuario);
  DB.cuenta_comun.deposito_movimientos.push({ deposito_id: 7, tipo: "creacion" });
  const filas = historialCuenta(DB, 1).filter((r) => r.origen === "deposito");
  assert.equal(filas.length, 1);
  assert.equal(filas[0].usuario, "Contador");
  assert.equal(filas[0].descripcion, "Cuenta asignada: Principal");
  assert.equal(historialCuenta(DB, 2).filter((r) => r.origen === "deposito").length, 0);
});

test("historial: edición y cancelación de saldo del banco quedan visibles solo en su cuenta", async () => {
  const DB = prepararDB();
  editarCuenta(DB, 1, { nota: "Revisada" }, usuario);
  capturarSaldoInicial(DB, 1, { saldo: 100, fecha: "2026-01-01" }, usuario);
  const s = await capturarSaldoBanco(DB, 1, { saldo: 101, fecha: "2026-01-02" }, usuario);
  cancelarSaldoBanco(DB, s.id, "Captura duplicada", { nombre: "Victor" });
  const filas = historialCuenta(DB, 1);
  assert.ok(filas.some((r) => r.tipo === "edicion" && r.descripcion.includes("Revisada")));
  const r = filas.find((x) => x.origen === "saldo_banco" && x.tipo === "cancelacion");
  assert.equal(r.usuario, "Victor");
  assert.match(r.descripcion, /Captura duplicada/);
  assert.equal(historialCuenta(DB, 2).filter((x) => x.origen === "saldo_banco").length, 0);
});

test("historial: orden descendente entre fuentes, forma exacta y lectura sin mutaciones", () => {
  const DB = prepararDB();
  DB.cuenta_comun.bitacora_cuentas[0].fecha = "2026-01-01T00:00:00.000Z";
  editarCuenta(DB, 1, { nota: "Nueva" }, usuario);
  DB.cuenta_comun.bitacora_cuentas.at(-1).fecha = "2026-01-03T00:00:00.000Z";
  DB.cuenta_comun.depositos.push({ id: 7, estatus: "activo" });
  asignarCuentaDeposito(DB, 7, 1, usuario);
  DB.cuenta_comun.deposito_movimientos[0].fecha = "2026-01-02T00:00:00.000Z";
  const antes = JSON.stringify(DB);
  const filas = historialCuenta(DB, 1);
  assert.deepEqual(filas.map((r) => r.fecha.slice(0, 10)), ["2026-01-03", "2026-01-02", "2026-01-01"]);
  for (const r of filas) assert.deepEqual(Object.keys(r).sort(), ["descripcion", "fecha", "origen", "tipo", "usuario"]);
  assert.equal(JSON.stringify(DB), antes);
});

test("historial: cuenta inexistente usa buscarCuenta", () => {
  assert.throws(() => historialCuenta(prepararDB(), 999), /Cuenta no encontrada/);
});

test("historial: asignacion muestra folio y monto del deposito sin mutar datos", () => {
  const DB = prepararDB();
  DB.cuenta_comun.depositos.push(
    { id: 9, folio: "DEP-0009", monto: 999, estatus: "activo", cuenta_id: 2 },
    { id: 3, folio: "DEP-0003", monto: 1250.5, estatus: "activo", cuenta_id: null },
  );
  asignarCuentaDeposito(DB, 3, 1, usuario);
  DB.cuenta_comun.deposito_movimientos[0].deposito_id = "3";
  const antes = structuredClone(DB);
  const filas = historialCuenta(DB, 1).filter((r) => r.origen === "deposito");
  assert.equal(filas.length, 1);
  assert.equal(filas[0].descripcion, "DEP-0003 ($1250.50): Cuenta asignada: Principal");
  assert.deepEqual(DB, antes);
});
