const { test } = require("node:test");
const assert = require("node:assert/strict");
const { construirDBPrueba } = require("./testHelpers");
const { fechaLocal } = require("./fechas");
const {
  crearCuenta, capturarSaldoInicial, crearMovimientoCuenta, cancelarMovimientoCuenta,
  saldoCalculado, capturarSaldoBanco, cancelarSaldoBanco, resumenCuentas, detalleCuenta,
} = require("./cuentasBanco");
const { crearDeposito, cancelarDeposito, asignarCuentaDeposito } = require("./depositos");

const usuario = { id: 7, nombre: "Contador" };
const archivo = { nombre_archivo: "ficha.pdf", tipo_mime: "application/pdf", contenido_base64: "cHJ1ZWJh" };
const drive = {
  asegurarCarpetaCuentaBanco: async () => "carpeta",
  asegurarCarpetaDepositosSucursal: async () => "carpeta",
  subirArchivoADrive: async () => ({ id: "archivo", webViewLink: "https://drive.google.com/archivo" }),
};
const driveCaido = {
  asegurarCarpetaCuentaBanco: async () => { throw new Error("Drive caído"); },
  subirArchivoADrive: async () => { throw new Error("Drive caído"); },
};
const todas = { verTodas: true, sucursalId: null };
const HASTA = "2026-12-31";

test("saldo inicial rechaza depósitos del mismo día sin cambiar cuenta ni bitácora", async () => {
  const DB = prepararDB();
  const dep = await deposito(DB, 8000, 1, "2026-12-01");
  dep.cuenta_id = "1";
  const antes = JSON.stringify(DB.cuenta_comun);
  assert.throws(() => capturarSaldoInicial(DB, "1", { saldo: 50000, fecha: "2026-12-01" }, usuario), {
    message: "Ya hay depósitos o movimientos de esta cuenta del 2026-12-01. "
      + "Captura la cifra con que cerró el banco el 2026-11-30 (día anterior), sacada del estado de cuenta: "
      + "no la de hoy con otra fecha, porque lo de este día se suma solo.",
  });
  assert.equal(JSON.stringify(DB.cuenta_comun), antes);
  capturarSaldoInicial(DB, 1, { saldo: 50000, fecha: "2026-11-30" }, usuario);
  assert.equal(saldoCalculado(DB, 1, HASTA), 58000);
});

test("depósito cancelado y operaciones de otra cuenta no bloquean el saldo inicial", async () => {
  const DB = prepararDB();
  const dep = await deposito(DB, 8000, 1, "2026-12-01");
  cancelarDeposito(DB, dep.id, "Duplicado", usuario, todas);
  await deposito(DB, 200, 2, "2026-12-01");
  await movimiento(DB, { cuenta_id: 2, tipo: "RETIRO", monto: 100 }, "2026-12-01");
  capturarSaldoInicial(DB, 1, { saldo: 50000, fecha: "2026-12-01" }, usuario);
  assert.equal(saldoCalculado(DB, 1, HASTA), 50000);
});

test("movimiento propio y traspaso entrante del mismo día bloquean incluso una corrección", async () => {
  for (const datos of [
    { cuenta_id: 1, tipo: "RETIRO", monto: 20000 },
    { cuenta_id: 2, cuenta_destino_id: 1, tipo: "TRASPASO", monto: 20000 },
  ]) {
    const DB = prepararDB();
    capturarSaldoInicial(DB, 1, { saldo: 50000, fecha: "2026-11-30" }, usuario);
    const mov = await movimiento(DB, datos, "2026-12-01");
    mov.cuenta_id = String(mov.cuenta_id);
    if (mov.cuenta_destino_id != null) mov.cuenta_destino_id = String(mov.cuenta_destino_id);
    const antes = JSON.stringify(DB.cuenta_comun);
    const captura = { saldo: 30000, fecha: "2026-12-01", motivo: "Corrección" };
    assert.throws(() => capturarSaldoInicial(DB, 1, captura, usuario), {
      message: "Ya hay depósitos o movimientos de esta cuenta del 2026-12-01. "
        + "Captura la cifra con que cerró el banco el 2026-11-30 (día anterior), sacada del estado de cuenta: "
        + "no la de hoy con otra fecha, porque lo de este día se suma solo.",
    });
    assert.equal(JSON.stringify(DB.cuenta_comun), antes);
    cancelarMovimientoCuenta(DB, mov.id, "Duplicado", usuario);
    capturarSaldoInicial(DB, 1, captura, usuario);
    assert.equal(saldoCalculado(DB, 1, HASTA), 30000);
  }
});

test("el aviso de saldo inicial muestra el cierre del año anterior", async () => {
  const DB = prepararDB();
  await deposito(DB, 8000, 1, "2026-01-01");
  const antes = JSON.stringify(DB.cuenta_comun);
  assert.throws(() => capturarSaldoInicial(DB, 1, { saldo: 50000, fecha: "2026-01-01" }, usuario), {
    message: "Ya hay depósitos o movimientos de esta cuenta del 2026-01-01. "
      + "Captura la cifra con que cerró el banco el 2025-12-31 (día anterior), sacada del estado de cuenta: "
      + "no la de hoy con otra fecha, porque lo de este día se suma solo.",
  });
  assert.equal(JSON.stringify(DB.cuenta_comun), antes);
});

function prepararDB() {
  const DB = construirDBPrueba();
  DB.cuenta_comun = {
    depositos: [], deposito_movimientos: [], ultimo_id: 0,
    cuentas: [], movimientos_cuenta: [], saldos_banco: [], bitacora_cuentas: [],
    ultimo_id_cuenta: 0, ultimo_id_movimiento_cuenta: 0, ultimo_id_saldo_banco: 0,
  };
  for (const nombre of ["Principal", "Segunda"]) {
    crearCuenta(DB, { nombre, banco: "BBVA", ultimos4: "1234" }, usuario);
  }
  return DB;
}

async function movimiento(DB, datos, fecha) {
  const m = await crearMovimientoCuenta(DB, { descripcion: "Prueba", archivo, ...datos }, usuario, drive);
  m.fecha = fecha;
  return m;
}

async function deposito(DB, monto, cuenta_id, fecha) {
  const d = await crearDeposito(DB, { monto, forma_pago: "EFECTIVO", cuenta_id }, 1, usuario, drive);
  d.fecha = fecha;
  return d;
}

// Escenario del plan: inicial 1000.00 al 2026-11-30; depósito 250.10, salida 0.20 y traspaso 100.
async function escenario() {
  const DB = prepararDB();
  capturarSaldoInicial(DB, 1, { saldo: "1000.00", fecha: "2026-11-30" }, usuario);
  capturarSaldoInicial(DB, 2, { saldo: 0, fecha: "2026-11-30" }, usuario);
  const dep = await deposito(DB, "250.10", "1", "2026-12-01");
  const salida = await movimiento(DB, { cuenta_id: 1, tipo: "COMISION_BANCARIA", monto: "0.20" }, "2026-12-01");
  const traspaso = await movimiento(DB, { cuenta_id: 1, tipo: "TRASPASO", cuenta_destino_id: 2, monto: 100 }, "2026-12-01");
  return { DB, dep, salida, traspaso };
}

test("una cuenta sin saldo inicial da null, nunca 0", async () => {
  const DB = prepararDB();
  await movimiento(DB, { cuenta_id: 1, tipo: "OTRA_ENTRADA", monto: 50 }, "2026-12-01");
  assert.strictEqual(saldoCalculado(DB, 1, HASTA), null);
  const resumen = resumenCuentas(DB, HASTA).find((c) => c.id === 1);
  assert.strictEqual(resumen.saldo_calculado, null);
  assert.strictEqual(resumen.ultimo_saldo_real, null);
  assert.strictEqual(resumen.calculado_a_esa_fecha, null);
  assert.strictEqual(resumen.diferencia, null);
});

test("suma en centavos: 1000.00 + 250.10 - 0.20 - 100 = 1149.90 exacto", async () => {
  const { DB } = await escenario();
  assert.strictEqual(saldoCalculado(DB, 1, HASTA), 1149.9);
  assert.strictEqual(saldoCalculado(DB, "1", HASTA), 1149.9);
  assert.strictEqual(saldoCalculado(DB, 2, HASTA), 100);
});

test("lo fechado el mismo día del saldo inicial, o después del corte, no cuenta", async () => {
  const { DB } = await escenario();
  await movimiento(DB, { cuenta_id: 1, tipo: "OTRA_ENTRADA", monto: 500 }, "2026-11-30");
  await deposito(DB, 70, 1, "2026-11-29");
  assert.strictEqual(saldoCalculado(DB, 1, HASTA), 1149.9);
  await movimiento(DB, { cuenta_id: 1, tipo: "RETIRO", monto: 9 }, "2026-12-05");
  assert.strictEqual(saldoCalculado(DB, 1, "2026-12-04"), 1149.9);
  assert.strictEqual(saldoCalculado(DB, 1, HASTA), 1140.9);
});

test("solo los depósitos activos con esa cuenta suman", async () => {
  const { DB, dep } = await escenario();
  await deposito(DB, 33, 2, "2026-12-01");
  cancelarDeposito(DB, dep.id, "Ficha equivocada", usuario, todas);
  assert.strictEqual(saldoCalculado(DB, 1, HASTA), 899.8);
  assert.strictEqual(saldoCalculado(DB, 2, HASTA), 133);
});

test("un depósito viejo sin cuenta no suma hasta que se le asigna", async () => {
  const DB = prepararDB();
  DB.cuenta_comun.cuentas.forEach((c) => { c.activa = false; });
  const viejo = await deposito(DB, 40, null, "2026-12-01");
  DB.cuenta_comun.cuentas.forEach((c) => { c.activa = true; });
  capturarSaldoInicial(DB, 1, { saldo: 10, fecha: "2026-11-30" }, usuario);
  assert.strictEqual(saldoCalculado(DB, 1, HASTA), 10);
  asignarCuentaDeposito(DB, viejo.id, 1, usuario);
  assert.strictEqual(saldoCalculado(DB, 1, HASTA), 50);
});

test("movimientos y traspasos cancelados dejan de contar", async () => {
  const { DB, salida, traspaso } = await escenario();
  cancelarMovimientoCuenta(DB, salida.id, "Duplicado", usuario);
  assert.strictEqual(saldoCalculado(DB, 1, HASTA), 1150.1);
  cancelarMovimientoCuenta(DB, traspaso.id, "No se hizo", usuario);
  assert.strictEqual(saldoCalculado(DB, 1, HASTA), 1250.1);
  assert.strictEqual(saldoCalculado(DB, 2, HASTA), 0);
});

test("saldo real: diferencia contra lo calculado a esa fecha y se recalcula al cancelar", async () => {
  const { DB, dep } = await escenario();
  await capturarSaldoBanco(DB, 1, { saldo: "1150.00", fecha: "2026-12-01" }, usuario, drive);
  let r = resumenCuentas(DB, HASTA).find((c) => c.id === 1);
  assert.deepStrictEqual(r.ultimo_saldo_real, { fecha: "2026-12-01", saldo: 1150, capturado_por: "Contador" });
  assert.strictEqual(r.calculado_a_esa_fecha, 1149.9);
  assert.strictEqual(r.diferencia, 0.1);
  cancelarDeposito(DB, dep.id, "Ficha equivocada", usuario, todas);
  r = resumenCuentas(DB, HASTA).find((c) => c.id === 1);
  assert.strictEqual(r.calculado_a_esa_fecha, 899.8);
  assert.strictEqual(r.diferencia, 250.2);
});

test("corregir el inicial a una fecha posterior al saldo del banco deja la diferencia en null", async () => {
  const DB = prepararDB();
  capturarSaldoInicial(DB, 1, { saldo: 1000, fecha: "2026-11-30" }, usuario);
  await capturarSaldoBanco(DB, 1, { saldo: 1000, fecha: "2026-12-01" }, usuario, drive);
  assert.strictEqual(resumenCuentas(DB, HASTA).find((c) => c.id === 1).diferencia, 0);

  capturarSaldoInicial(DB, 1, {
    saldo: 1500, fecha: "2026-12-02", motivo: "Corregir importe y fecha del cierre inicial",
  }, usuario);
  const resumen = resumenCuentas(DB, HASTA).find((c) => c.id === 1);
  assert.strictEqual(resumen.diferencia, null);
  assert.strictEqual(resumen.calculado_a_esa_fecha, null);
  assert.strictEqual(saldoCalculado(DB, 1, "2026-12-01"), null);
  assert.strictEqual(saldoCalculado(DB, 1, "2026-12-02"), 1500);
  assert.strictEqual(resumen.saldo_calculado, 1500);
  assert.deepStrictEqual(resumen.ultimo_saldo_real, {
    fecha: "2026-12-01", saldo: 1000, capturado_por: "Contador",
  });
  const detalle = detalleCuenta(DB, 1, { fecha_inicio: "2026-11-30", fecha_fin: "2026-12-01" });
  assert.strictEqual(detalle.cuenta.id, 1);
  assert.deepStrictEqual(detalle.renglones, []);
});

test("la diferencia se mide a la fecha del saldo real, no a hoy", async () => {
  const { DB } = await escenario();
  await capturarSaldoBanco(DB, 1, { saldo: 1149.9, fecha: "2026-12-01" }, usuario, drive);
  await movimiento(DB, { cuenta_id: 1, tipo: "RETIRO", monto: 49.9 }, "2026-12-02");
  const r = resumenCuentas(DB, HASTA).find((c) => c.id === 1);
  assert.strictEqual(r.saldo_calculado, 1100);
  assert.strictEqual(r.calculado_a_esa_fecha, 1149.9);
  assert.strictEqual(r.diferencia, 0);
});

test("cuenta la captura más reciente activa; al cancelarla vuelve a la anterior o a null", async () => {
  const { DB } = await escenario();
  const primera = await capturarSaldoBanco(DB, 1, { saldo: 1000, fecha: "2026-11-30" }, usuario, drive);
  const segunda = await capturarSaldoBanco(DB, 1, { saldo: 1150, fecha: "2026-12-01" }, usuario, drive);
  const misma = await capturarSaldoBanco(DB, 1, { saldo: 1149.9, fecha: "2026-12-01", nota: "Corrección" }, usuario, drive);
  assert.notEqual(primera.id, segunda.id);
  let r = resumenCuentas(DB, HASTA).find((c) => c.id === 1);
  assert.strictEqual(r.ultimo_saldo_real.saldo, 1149.9);
  assert.strictEqual(r.diferencia, 0);
  cancelarSaldoBanco(DB, misma.id, "Capturé mal", usuario);
  cancelarSaldoBanco(DB, segunda.id, "Capturé mal", usuario);
  r = resumenCuentas(DB, HASTA).find((c) => c.id === 1);
  assert.deepStrictEqual(r.ultimo_saldo_real, { fecha: "2026-11-30", saldo: 1000, capturado_por: "Contador" });
  assert.strictEqual(r.diferencia, 0);
  cancelarSaldoBanco(DB, String(primera.id), "Capturé mal", usuario);
  r = resumenCuentas(DB, HASTA).find((c) => c.id === 1);
  assert.strictEqual(r.ultimo_saldo_real, null);
  assert.strictEqual(r.diferencia, null);
  assert.strictEqual(DB.cuenta_comun.saldos_banco.length, 3);
});

test("cancelar un saldo real exige motivo y no se cancela dos veces", async () => {
  const { DB } = await escenario();
  const s = await capturarSaldoBanco(DB, 1, { saldo: 1, fecha: "2026-12-01" }, usuario, drive);
  assert.throws(() => cancelarSaldoBanco(DB, s.id, "  ", usuario), /motivo/i);
  cancelarSaldoBanco(DB, s.id, "Mal", usuario);
  assert.throws(() => cancelarSaldoBanco(DB, s.id, "Otra vez", usuario), /cancelad/i);
  assert.throws(() => cancelarSaldoBanco(DB, 999, "Mal", usuario), /no encontrad/i);
  assert.ok(DB.cuenta_comun.bitacora_cuentas.some((b) => b.entidad === "saldo_banco" && b.tipo === "cancelacion"));
});

test("capturar saldo real: validaciones", async () => {
  const DB = prepararDB();
  await assert.rejects(() => capturarSaldoBanco(DB, 1, { saldo: 1, fecha: "2026-12-01" }, usuario, drive), /saldo inicial/i);
  capturarSaldoInicial(DB, 1, { saldo: 10, fecha: "2026-11-30" }, usuario);
  const casos = [
    [{ saldo: 1, fecha: "2026-11-29" }, /anterior|saldo inicial/i],
    [{ saldo: 1, fecha: "2999-01-01" }, /futura/i],
    [{ saldo: 1, fecha: "2026-02-30" }, /fecha/i],
    [{ saldo: "", fecha: "2026-12-01" }, /saldo|importe/i],
    [{ saldo: "abc", fecha: "2026-12-01" }, /saldo|importe/i],
    [{ saldo: 1, fecha: "2026-12-01", archivo: { ...archivo, tipo_mime: "text/plain" } }, /PDF|JPG|PNG/],
  ];
  for (const [datos, error] of casos) {
    await assert.rejects(() => capturarSaldoBanco(DB, 1, datos, usuario, drive), error);
  }
  await assert.rejects(() => capturarSaldoBanco(DB, 99, { saldo: 1, fecha: "2026-12-01" }, usuario, drive), /no encontrada/i);
  assert.equal(DB.cuenta_comun.saldos_banco.length, 0);
  const sobregiro = await capturarSaldoBanco(DB, "1", { saldo: "-5.5", fecha: "2026-11-30" }, usuario, drive);
  assert.strictEqual(sobregiro.saldo, -5.5);
  assert.strictEqual(sobregiro.cuenta_id, 1);
});

test("saldo real: guarda quién lo capturó y el comprobante es opcional", async () => {
  const { DB } = await escenario();
  const sin = await capturarSaldoBanco(DB, 1, { saldo: 5, fecha: "2026-12-01" }, usuario, {
    asegurarCarpetaCuentaBanco: () => assert.fail("Sin archivo no se llama a Drive"),
  });
  assert.strictEqual(sin.drive_link, null);
  assert.strictEqual(sin.usuario_nombre, "Contador");
  assert.strictEqual(sin.estatus, "activo");
  const con = await capturarSaldoBanco(DB, 1, { saldo: 5, fecha: "2026-12-01", archivo }, usuario, drive);
  assert.strictEqual(con.drive_link, "https://drive.google.com/archivo");
  assert.strictEqual(con.nombre_archivo, "ficha.pdf");
});

test("si Drive falla, el saldo real queda registrado sin enlace", async () => {
  const { DB } = await escenario();
  const s = await capturarSaldoBanco(DB, 1, { saldo: 1150, fecha: "2026-12-01", archivo }, usuario, driveCaido);
  assert.strictEqual(s.drive_link, null);
  assert.strictEqual(s.drive_file_id, null);
  assert.strictEqual(DB.cuenta_comun.saldos_banco.length, 1);
  assert.strictEqual(resumenCuentas(DB, HASTA).find((c) => c.id === 1).diferencia, 0.1);
});

test("el resumen no trae ningún campo que nombre a un responsable de la diferencia", async () => {
  const { DB } = await escenario();
  await capturarSaldoBanco(DB, 1, { saldo: 1150, fecha: "2026-12-01" }, usuario, drive);
  const r = resumenCuentas(DB, HASTA).find((c) => c.id === 1);
  const llaves = Object.keys(r).sort();
  const esperadas = [...Object.keys(DB.cuenta_comun.cuentas[0]),
    "saldo_calculado", "ultimo_saldo_real", "calculado_a_esa_fecha", "diferencia"].sort();
  assert.deepStrictEqual(llaves, esperadas);
  assert.deepStrictEqual(Object.keys(r.ultimo_saldo_real).sort(), ["capturado_por", "fecha", "saldo"]);
  assert.ok(!/responsable|culpable|faltante/i.test(JSON.stringify(r)));
});

test("resumen usa hoy por omisión e incluye cuentas inactivas", async () => {
  const { DB } = await escenario();
  DB.cuenta_comun.cuentas[1].activa = false;
  const resumen = resumenCuentas(DB);
  assert.equal(resumen.length, 2);
  assert.ok(fechaLocal() >= "2026-12-01");
  assert.strictEqual(resumen[0].saldo_calculado, 1149.9);
  assert.strictEqual(resumen[1].activa, false);
});

test("detalle: une depósitos y movimientos con signo, muestra cancelados sin sumar", async () => {
  const { DB, dep, salida } = await escenario();
  cancelarMovimientoCuenta(DB, salida.id, "Duplicado", usuario);
  const { cuenta, renglones } = detalleCuenta(DB, "1", { fecha_inicio: "2026-12-01", fecha_fin: "2026-12-31" });
  assert.equal(cuenta.id, 1);
  assert.equal(renglones.length, 3);
  const ordenados = [...renglones].sort((a, b) => a.fecha_hora.localeCompare(b.fecha_hora));
  assert.deepStrictEqual(renglones.map((r) => r.folio), ordenados.map((r) => r.folio));
  const porFolio = Object.fromEntries(renglones.map((r) => [r.folio, r]));
  assert.equal(porFolio[dep.folio].signo, "+");
  assert.equal(porFolio[dep.folio].origen, "deposito");
  assert.equal(porFolio[salida.folio].signo, "-");
  assert.equal(porFolio[salida.folio].estatus, "cancelado");
  assert.equal(porFolio[salida.folio].suma_al_saldo, false);
  assert.equal(porFolio["MCB-0002"].signo, "-");
  assert.equal(porFolio["MCB-0002"].usuario_nombre, "Contador");
  assert.equal(porFolio[dep.folio].suma_al_saldo, true);

  const destino = detalleCuenta(DB, 2, {}).renglones;
  assert.equal(destino.length, 1);
  assert.equal(destino[0].folio, "MCB-0002");
  assert.equal(destino[0].signo, "+");

  assert.equal(detalleCuenta(DB, 1, { fecha_inicio: "2026-12-02" }).renglones.length, 0);
  assert.throws(() => detalleCuenta(DB, 99, {}), /no encontrada/i);
});
