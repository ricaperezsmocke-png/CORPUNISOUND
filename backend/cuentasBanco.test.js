const { test } = require("node:test");
const assert = require("node:assert/strict");
const { construirDBPrueba } = require("./testHelpers");
const { fechaLocal } = require("./fechas");
const { TOPE_IMPORTE } = require("./importes");
const {
  crearCuenta, editarCuenta, capturarSaldoInicial, buscarCuenta, opcionesDeCuenta,
  TIPOS_MOVIMIENTO, bitacora,
} = require("./cuentasBanco");

const usuario = { id: 7, nombre: "Contador" };
const datos = { nombre: "BBVA Ocosingo", banco: "BBVA", ultimos4: "0123", nota: "Principal" };

function prepararDB() {
  const DB = construirDBPrueba();
  DB.cuenta_comun = {
    ...DB.cuenta_comun, cuentas: [], bitacora_cuentas: [], ultimo_id_cuenta: 0,
  };
  return DB;
}

test("crea cuentas activas sin saldo y no acepta valores internos del cuerpo", () => {
  const DB = prepararDB();
  const cuenta = crearCuenta(DB, { ...datos, activa: false, saldo_inicial: 999, creada_por: "Otra persona" }, usuario);
  assert.equal(cuenta.id, 1);
  assert.equal(cuenta.activa, true);
  assert.equal(cuenta.saldo_inicial, null);
  assert.equal(cuenta.saldo_inicial_fecha, null);
  assert.equal(cuenta.drive_folder_id, null);
  assert.equal(cuenta.creada_por, usuario.nombre);
  assert.equal(cuenta.ultimos4, "0123");
  assert.ok(Number.isFinite(Date.parse(cuenta.fecha_hora)));
  assert.equal(crearCuenta(DB, { ...datos, nombre: "Segunda" }, usuario).id, 2);
});

test("rechaza nombres y bancos vacíos, últimos cuatro inválidos y duplicados normalizados", () => {
  const DB = prepararDB();
  for (const ultimos4 of ["12a4", "12345", "", "123", null]) {
    assert.throws(() => crearCuenta(DB, { ...datos, ultimos4 }, usuario), /dígitos/);
  }
  for (const campo of ["nombre", "banco"]) {
    assert.throws(() => crearCuenta(DB, { ...datos, [campo]: "  " }, usuario), /obligatorio/);
  }
  assert.equal(DB.cuenta_comun.ultimo_id_cuenta, 0);
  crearCuenta(DB, datos, usuario);
  assert.throws(() => crearCuenta(DB, { ...datos, nombre: " bbva ocosingo " }, usuario), /nombre/);
  assert.equal(DB.cuenta_comun.cuentas.length, 1);
});

test("edición por lista blanca, bitácora antes y después, desactivación sin borrar", () => {
  const DB = prepararDB();
  const cuenta = crearCuenta(DB, datos, usuario);
  editarCuenta(DB, "1", { saldo_inicial: 999, id: 99, creada_por: "Otra persona" }, usuario);
  assert.equal(cuenta.saldo_inicial, null);
  assert.equal(cuenta.id, 1);
  assert.equal(cuenta.creada_por, usuario.nombre);
  editarCuenta(DB, 1, { nombre: " BBVA Principal ", banco: " BBVA México ", ultimos4: "4567", nota: " Nueva " }, usuario);
  assert.equal(cuenta.nombre, "BBVA Principal");
  assert.equal(cuenta.banco, "BBVA México");
  assert.equal(cuenta.nota, "Nueva");
  const registro = DB.cuenta_comun.bitacora_cuentas.at(-1);
  assert.match(registro.descripcion, /BBVA Ocosingo/);
  assert.match(registro.descripcion, /BBVA Principal/);
  assert.equal(registro.usuario, usuario.nombre);
  editarCuenta(DB, 1, { activa: false }, usuario);
  assert.deepEqual(opcionesDeCuenta(DB), []);
  assert.equal(DB.cuenta_comun.cuentas.length, 1);
  editarCuenta(DB, 1, { activa: true }, usuario);
  assert.deepEqual(opcionesDeCuenta(DB), [{ id: 1, nombre: cuenta.nombre, banco: cuenta.banco, ultimos4: "4567" }]);
});

test("ediciones inválidas no cambian la cuenta ni la bitácora", () => {
  const DB = prepararDB();
  const cuenta = crearCuenta(DB, datos, usuario);
  crearCuenta(DB, { ...datos, nombre: "Otra cuenta" }, usuario);
  for (const cambios of [
    { activa: "false" }, { activa: 0 }, { activa: null }, { nombre: " otra CUENTA " },
    { banco: "" }, { ultimos4: "abcd" }, { nombre: "Cambio parcial", activa: "true" },
  ]) {
    const antes = JSON.stringify(DB.cuenta_comun);
    assert.throws(() => editarCuenta(DB, cuenta.id, cambios, usuario));
    assert.equal(JSON.stringify(DB.cuenta_comun), antes);
  }
});

test("buscar normaliza ids de texto y rechaza ids ausentes o inválidos", () => {
  const DB = prepararDB();
  const cuenta = crearCuenta(DB, datos, usuario);
  assert.equal(buscarCuenta(DB, "1"), cuenta);
  for (const id of [null, undefined, "", "  ", true, [], 0, -1, 1.5, "inexistente", 99]) {
    assert.throws(() => buscarCuenta(DB, id), /Cuenta no encontrada/);
  }
});

test("saldo inicial acepta cero, sobregiro y pesos redondeados", () => {
  for (const [saldo, esperado] of [[0, 0], [-20.25, -20.25], [12.346, 12.35], ["25.10", 25.1]]) {
    const DB = prepararDB();
    crearCuenta(DB, datos, usuario);
    const cuenta = capturarSaldoInicial(DB, "1", { saldo, fecha: fechaLocal() }, usuario);
    assert.equal(cuenta.saldo_inicial, esperado);
    assert.equal(cuenta.saldo_inicial_fecha, fechaLocal());
    assert.equal("saldo_inicial" in opcionesDeCuenta(DB)[0], false);
  }
});

test("saldo inicial rechaza importes inválidos y fechas inválidas o futuras sin mutar", () => {
  const DB = prepararDB();
  crearCuenta(DB, datos, usuario);
  const manana = new Date(`${fechaLocal()}T12:00:00Z`);
  manana.setUTCDate(manana.getUTCDate() + 1);
  const antes = JSON.stringify(DB.cuenta_comun);
  for (const saldo of [null, undefined, "", " ", true, [], {}, NaN, Infinity, -Infinity, TOPE_IMPORTE + 1]) {
    assert.throws(() => capturarSaldoInicial(DB, 1, { saldo, fecha: fechaLocal() }, usuario), /importe|saldo/i);
    assert.equal(JSON.stringify(DB.cuenta_comun), antes);
  }
  for (const fecha of [manana.toISOString().slice(0, 10), "2025-02-30", "2025-13-01", "01/12/2025", "", null]) {
    assert.throws(() => capturarSaldoInicial(DB, 1, { saldo: 10, fecha }, usuario), /fecha/i);
    assert.equal(JSON.stringify(DB.cuenta_comun), antes);
  }
});

test("corregir saldo exige motivo incluso desde cero y conserva ambos valores en bitácora", () => {
  const DB = prepararDB();
  crearCuenta(DB, datos, usuario);
  capturarSaldoInicial(DB, 1, { saldo: 0, fecha: "2025-11-30" }, usuario);
  for (const motivo of [undefined, "", "  "]) {
    assert.throws(() => capturarSaldoInicial(DB, 1, { saldo: 999, fecha: "2025-12-01", motivo }, usuario), /motivo/i);
  }
  assert.equal(buscarCuenta(DB, 1).saldo_inicial, 0);
  capturarSaldoInicial(DB, 1, { saldo: 999, fecha: "2025-12-01", motivo: "Corrección del estado de cuenta" }, usuario);
  const registros = DB.cuenta_comun.bitacora_cuentas.filter((r) => r.tipo === "saldo_inicial");
  assert.equal(registros.length, 2);
  assert.match(registros[0].descripcion, /0\.00/);
  assert.match(registros[1].descripcion, /0\.00.*999\.00/);
  assert.match(registros[1].descripcion, /2025-11-30.*2025-12-01/);
  assert.match(registros[1].descripcion, /Corrección del estado de cuenta/);
  assert.ok(registros.every((r) => r.usuario === usuario.nombre && r.entidad_id === 1 && r.entidad === "cuenta"));
});

test("exporta los nueve tipos y direcciones del plan y registra bitácora con ids únicos", () => {
  assert.deepEqual(TIPOS_MOVIMIENTO.map(({ tipo, direccion }) => [tipo, direccion]), [
    ["PAGO_PROVEEDOR", "SALIDA"], ["COMISION_BANCARIA", "SALIDA"], ["RETIRO", "SALIDA"],
    ["OTRA_SALIDA", "SALIDA"], ["TERMINAL_TARJETA", "ENTRADA"], ["MERCADOLIBRE_WEB", "ENTRADA"],
    ["TRANSFERENCIA_CLIENTE", "ENTRADA"], ["OTRA_ENTRADA", "ENTRADA"], ["TRASPASO", "TRASPASO"],
  ]);
  assert.ok(TIPOS_MOVIMIENTO.every((t) => t.etiqueta));
  const DB = prepararDB();
  bitacora(DB, "cuenta", 1, "edicion", "Antes → después", usuario);
  bitacora(DB, "cuenta", 1, "edicion", "Otro cambio", usuario);
  const registros = DB.cuenta_comun.bitacora_cuentas;
  assert.deepEqual(registros.map((r) => r.id), [1, 2]);
  assert.equal(registros[0].descripcion, "Antes → después");
  assert.ok(Number.isFinite(Date.parse(registros[0].fecha)));
});
