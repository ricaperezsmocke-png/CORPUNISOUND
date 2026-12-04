const { test } = require("node:test");
const assert = require("node:assert/strict");
const { crearCuenta, editarCuenta } = require("./cuentasBanco");
const { crearDeposito, cancelarDeposito, asignarCuentaDeposito, listarDepositos } = require("./depositos");
const { TOPE_IMPORTE } = require("./importes");

test("rechaza montos que redondean a cero sin consumir folio y conserva 250.10", async () => {
  const DB = prepararDB();
  const antes = JSON.stringify(DB.cuenta_comun);
  await assert.rejects(crearDeposito(DB, { ...datos, monto: 0.001 }, 1, usuario, driveFalso), /mayor que cero/);
  assert.equal(JSON.stringify(DB.cuenta_comun), antes);
  const deposito = await crearDeposito(DB, datos, 1, usuario, driveFalso);
  assert.equal(deposito.folio, "DEP-0001");
  assert.equal(deposito.monto, 250.10);
});

test("rechaza depósitos mayores al tope de importes antes de reservar folio", async () => {
  const DB = prepararDB();
  const antes = JSON.stringify(DB.cuenta_comun);
  await assert.rejects(
    crearDeposito(DB, { ...datos, monto: TOPE_IMPORTE + 1 }, 1, usuario, driveFalso), /cifra que el sistema no puede registrar/
  );
  assert.equal(JSON.stringify(DB.cuenta_comun), antes);
});

const usuario = { id: 7, nombre: "Ana" };
const alcance = { verTodas: true, sucursalId: null };
const datos = { monto: 250.10, forma_pago: "EFECTIVO" };
const driveFalso = {
  asegurarCarpetaDepositosSucursal: async () => "carpeta-1",
  subirArchivoADrive: async () => ({ id: "file-1", webViewLink: "https://drive/file-1" }),
};

function prepararDB() {
  return {
    pos: { sucursales: [{ id: 1, nombre: "Ocosingo" }] },
    cuenta_comun: {
      depositos: [], deposito_movimientos: [], ultimo_id: 0,
      cuentas: [], bitacora_cuentas: [], ultimo_id_cuenta: 0,
    },
  };
}

function cuentaActiva(DB, nombre = "BBVA Ocosingo") {
  return crearCuenta(DB, { nombre, banco: "BBVA", ultimos4: "1234" }, usuario);
}

test("exige cuenta antes de reservar folio y normaliza el id de texto", async () => {
  const DB = prepararDB();
  const cuenta = cuentaActiva(DB);
  for (const cuenta_id of [undefined, null, "", "   "]) {
    await assert.rejects(
      crearDeposito(DB, { ...datos, cuenta_id }, 1, usuario, driveFalso),
      /Elige la cuenta a la que entró el depósito/
    );
  }
  assert.equal(DB.cuenta_comun.ultimo_id, 0);
  assert.equal(DB.cuenta_comun.depositos.length, 0);
  assert.equal(DB.cuenta_comun.deposito_movimientos.length, 0);
  const d = await crearDeposito(DB, { ...datos, cuenta_id: String(cuenta.id) }, 1, usuario, driveFalso);
  assert.equal(d.folio, "DEP-0001");
  assert.equal(d.cuenta_id, cuenta.id);
  assert.match(DB.cuenta_comun.deposito_movimientos[0].descripcion, /BBVA Ocosingo/);
  assert.equal(DB.cuenta_comun.deposito_movimientos[0].usuario, "Ana");
});

test("rechaza cuentas inactivas e ids inválidos sin consumir folio", async () => {
  const DB = prepararDB();
  cuentaActiva(DB);
  const inactiva = cuentaActiva(DB, "Otra cuenta");
  editarCuenta(DB, inactiva.id, { activa: false }, usuario);
  for (const cuenta_id of [inactiva.id, 999, 0, -1, 1.5, "abc", true, [1], {}]) {
    await assert.rejects(crearDeposito(DB, { ...datos, cuenta_id }, 1, usuario, driveFalso), /cuenta/i);
  }
  assert.equal(DB.cuenta_comun.depositos.length, 0);
  assert.equal(DB.cuenta_comun.ultimo_id, 0);
});

test("sin cuentas activas registra cuenta_id null, incluso en bases antiguas", async () => {
  for (const estado of ["antigua", "vacía", "inactiva"]) {
    const DB = prepararDB();
    if (estado === "antigua") delete DB.cuenta_comun.cuentas;
    if (estado === "inactiva") {
      const cuenta = cuentaActiva(DB);
      editarCuenta(DB, cuenta.id, { activa: false }, usuario);
    }
    const d = await crearDeposito(DB, { ...datos, cuenta_id: 999 }, 1, usuario, driveFalso);
    assert.equal(d.cuenta_id, null);
    assert.equal(listarDepositos(DB, {}, alcance)[0].cuenta_nombre, null);
  }
});

test("asigna una sola vez a depósitos antiguos y registra quién y qué cuenta", async () => {
  for (const antiguo of [false, true]) {
    const DB = prepararDB();
    const d = await crearDeposito(DB, datos, 1, usuario, driveFalso);
    if (antiguo) delete d.cuenta_id;
    const cuenta = cuentaActiva(DB);
    const otra = cuentaActiva(DB, "Otra cuenta");
    assert.equal(asignarCuentaDeposito(DB, String(d.id), String(cuenta.id), usuario), d);
    assert.equal(d.cuenta_id, cuenta.id);
    const movimiento = DB.cuenta_comun.deposito_movimientos.find((m) => m.tipo === "cuenta");
    assert.equal(movimiento.deposito_id, d.id);
    assert.equal(movimiento.usuario, "Ana");
    assert.match(movimiento.descripcion, /BBVA Ocosingo/);
    for (const id of [cuenta.id, otra.id]) {
      assert.throws(() => asignarCuentaDeposito(DB, d.id, id, usuario), /Ese depósito ya tiene cuenta — no se puede cambiar/);
    }
    assert.equal(d.cuenta_id, cuenta.id);
    assert.equal(DB.cuenta_comun.deposito_movimientos.filter((m) => m.tipo === "cuenta").length, 1);
  }
});

test("asignar rechaza depósito no activo, inexistente y cuenta inválida sin mutar", async () => {
  const DB = prepararDB();
  const d = await crearDeposito(DB, datos, 1, usuario, driveFalso);
  const cuenta = cuentaActiva(DB);
  editarCuenta(DB, cuenta.id, { activa: false }, usuario);
  for (const id of [cuenta.id, null, "", 999, true, [1]]) {
    assert.throws(() => asignarCuentaDeposito(DB, d.id, id, usuario), /cuenta/i);
  }
  editarCuenta(DB, cuenta.id, { activa: true }, usuario);
  assert.throws(() => asignarCuentaDeposito(DB, 999, cuenta.id, usuario), /Depósito no encontrado/);
  cancelarDeposito(DB, d.id, "Duplicado", usuario, alcance);
  assert.throws(() => asignarCuentaDeposito(DB, d.id, cuenta.id, usuario), /cancelado|activo/);
  d.estatus = "desconocido";
  assert.throws(() => asignarCuentaDeposito(DB, d.id, cuenta.id, usuario), /activo/);
  assert.equal(d.cuenta_id, null);
  assert.equal(DB.cuenta_comun.deposito_movimientos.filter((m) => m.tipo === "cuenta").length, 0);
});

test("listar muestra nombre de cuenta incluso inactiva y null para depósitos viejos", async () => {
  const DB = prepararDB();
  const viejo = await crearDeposito(DB, datos, 1, usuario, driveFalso);
  delete viejo.cuenta_id;
  const cuenta = cuentaActiva(DB);
  const d = await crearDeposito(DB, { ...datos, cuenta_id: cuenta.id }, 1, usuario, driveFalso);
  editarCuenta(DB, cuenta.id, { activa: false }, usuario);
  const lista = listarDepositos(DB, {}, alcance);
  assert.equal(lista.find((x) => x.id === d.id).cuenta_nombre, cuenta.nombre);
  assert.equal(lista.find((x) => x.id === viejo.id).cuenta_nombre, null);
});
