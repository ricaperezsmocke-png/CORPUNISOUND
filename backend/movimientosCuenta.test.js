const { test } = require("node:test");
const assert = require("node:assert/strict");
const { construirDBPrueba } = require("./testHelpers");
const { fechaLocal } = require("./fechas");
const { TOPE_IMPORTE } = require("./importes");
const {
  crearCuenta, crearMovimientoCuenta, cancelarMovimientoCuenta, listarMovimientosCuenta,
} = require("./cuentasBanco");
const { asegurarCarpetaCuentaBanco } = require("./drive");

const usuario = { id: 7, nombre: "Contador" };
const archivo = { nombre_archivo: "ticket.pdf", tipo_mime: "application/pdf", contenido_base64: "cHJ1ZWJh" };
const datos = { cuenta_id: "1", tipo: "RETIRO", monto: "123.45", descripcion: " Retiro de banco ", archivo };
const drive = {
  asegurarCarpetaCuentaBanco: async () => "carpeta",
  subirArchivoADrive: async () => ({ id: "comprobante", webViewLink: "https://drive.google.com/comprobante" }),
};

function prepararDB() {
  const DB = construirDBPrueba();
  DB.cuenta_comun = {
    ...DB.cuenta_comun, cuentas: [], bitacora_cuentas: [], movimientos_cuenta: [],
    ultimo_id_cuenta: 0, ultimo_id_movimiento_cuenta: 0,
  };
  for (const nombre of ["Principal", "Segunda"]) {
    crearCuenta(DB, { nombre, banco: "BBVA", ultimos4: "1234" }, usuario);
  }
  return DB;
}

test("rechazos síncronos no consumen folio ni llaman a Drive", async () => {
  const casos = [
    [{ tipo: "SALIDA_LIBRE" }, /tipo/i],
    [{ tipo: "toString" }, /tipo/i],
    [{ cuenta_id: null }, /cuenta/i],
    [{ cuenta_id: false }, /cuenta/i],
    [{ cuenta_id: "" }, /cuenta/i],
    [{ cuenta_id: 99 }, /cuenta/i],
    [{ tipo: "TRASPASO", cuenta_destino_id: "1" }, /distinta|misma/i],
    [{ tipo: "TRASPASO", cuenta_destino_id: null }, /cuenta/i],
    [{ archivo: null }, /comprobante/i],
    [{ archivo: { ...archivo, tipo_mime: "text/plain" } }, /PDF|JPG|PNG/],
    [{ archivo: { ...archivo, contenido_base64: "" } }, /comprobante/i],
    [{ archivo: { ...archivo, contenido_base64: "!!!!" } }, /comprobante/i],
    [{ archivo: { ...archivo, contenido_base64: Buffer.alloc(10 * 1024 * 1024 + 1).toString("base64") } }, /10 MB/],
    [{ descripcion: " " }, /descripción/i],
    ...[0, -1, null, true, [], "", "abc", Infinity, TOPE_IMPORTE + 1].map((monto) => [{ monto }, /monto|importe/i]),
  ];
  for (const [cambio, error] of casos) {
    const DB = prepararDB();
    await assert.rejects(() => crearMovimientoCuenta(DB, { ...datos, ...cambio }, usuario, {
      asegurarCarpetaCuentaBanco: () => assert.fail("No debe llamar a Drive"),
    }), error);
    assert.equal(DB.cuenta_comun.ultimo_id_movimiento_cuenta, 0);
    assert.equal(DB.cuenta_comun.movimientos_cuenta.length, 0);
    assert.equal((await crearMovimientoCuenta(DB, datos, usuario, drive)).folio, "MCB-0001");
  }
});

test("rechaza origen o destino inactivos antes de reservar", async () => {
  for (const id of [1, 2]) {
    const DB = prepararDB();
    DB.cuenta_comun.cuentas[id - 1].activa = false;
    await assert.rejects(() => crearMovimientoCuenta(DB, {
      ...datos, tipo: "TRASPASO", cuenta_destino_id: "2",
    }, usuario, drive), /activa/i);
    assert.equal(DB.cuenta_comun.ultimo_id_movimiento_cuenta, 0);
  }
});

test("guarda campos permitidos, dirección del tipo, usuario recibido y fecha de captura", async () => {
  const DB = prepararDB();
  const movimiento = await crearMovimientoCuenta(DB, {
    ...datos, direccion: "ENTRADA", cuenta_destino_id: 99, usuario_id: 99, usuario_nombre: "Otra persona",
    fecha: "2000-01-01", estatus: "cancelado", folio: "FALSO", referencia: " REF ",
  }, usuario, {
    asegurarCarpetaCuentaBanco: async (db, cuenta) => {
      assert.equal(db, DB);
      assert.equal(cuenta.id, 1);
      return "origen";
    },
    subirArchivoADrive: async (db, carga) => {
      assert.equal(db, DB);
      assert.equal(carga.carpetaId, "origen");
      assert.equal(carga.mimeType, archivo.tipo_mime);
      assert.equal(carga.contenidoBuffer.toString(), "prueba");
      assert.match(carga.nombre, /MCB-0001/);
      return drive.subirArchivoADrive();
    },
  });
  assert.equal(movimiento.direccion, "SALIDA");
  assert.equal(movimiento.cuenta_id, 1);
  assert.equal(movimiento.cuenta_destino_id, null);
  assert.equal(movimiento.usuario_id, 7);
  assert.equal(movimiento.usuario_nombre, "Contador");
  assert.equal(movimiento.fecha, fechaLocal());
  assert.ok(Number.isFinite(Date.parse(movimiento.fecha_hora)));
  assert.equal(movimiento.monto, 123.45);
  assert.equal(movimiento.descripcion, "Retiro de banco");
  assert.equal(movimiento.referencia, "REF");
  assert.equal(movimiento.estatus, "activo");
  assert.equal(movimiento.nombre_archivo, "ticket.pdf");
  assert.equal(movimiento.drive_file_id, "comprobante");
  assert.equal(movimiento.drive_link, "https://drive.google.com/comprobante");
  assert.equal(DB.cuenta_comun.movimientos_cuenta[0], movimiento);
  assert.equal(DB.cuenta_comun.bitacora_cuentas.at(-1).tipo, "creacion");
});

test("falla o falta de confirmación de Drive explica el hueco y nunca reutiliza el folio", async () => {
  const fallos = [
    { asegurarCarpetaCuentaBanco: async () => { throw new Error("Drive desconectado"); } },
    { subirArchivoADrive: async () => { throw new Error("Subida fallida"); } },
    ...[null, {}, { id: "sin-link" }, { webViewLink: "sin-id" }].map((respuesta) => ({
      subirArchivoADrive: async () => respuesta,
    })),
  ];
  for (const fallo of fallos) {
    const DB = prepararDB();
    await assert.rejects(() => crearMovimientoCuenta(DB, datos, usuario, { ...drive, ...fallo }));
    assert.equal(DB.cuenta_comun.movimientos_cuenta.length, 0);
    const registro = DB.cuenta_comun.bitacora_cuentas.at(-1);
    assert.equal(registro.tipo, "folio_sin_usar");
    assert.equal(registro.entidad, "movimiento");
    assert.equal(registro.entidad_id, 1);
    assert.equal(registro.usuario, "Contador");
    assert.match(registro.descripcion, /MCB-0001.*Drive/);
    assert.equal((await crearMovimientoCuenta(DB, datos, usuario, drive)).folio, "MCB-0002");
  }
});

test("revalida ambas cuentas tras subir y explica el folio perdido por desactivación", async () => {
  for (const id of [1, 2]) {
    const DB = prepararDB();
    await assert.rejects(() => crearMovimientoCuenta(DB, {
      ...datos, tipo: "TRASPASO", cuenta_destino_id: "2",
    }, usuario, {
      ...drive,
      subirArchivoADrive: async () => {
        DB.cuenta_comun.cuentas[id - 1].activa = false;
        return drive.subirArchivoADrive();
      },
    }), /activa/i);
    assert.equal(DB.cuenta_comun.movimientos_cuenta.length, 0);
    const registro = DB.cuenta_comun.bitacora_cuentas.at(-1);
    assert.equal(registro.tipo, "folio_sin_usar");
    assert.equal(registro.entidad, "movimiento");
    assert.equal(registro.entidad_id, 1);
    assert.equal(registro.usuario, "Contador");
    assert.match(registro.descripcion, /MCB-0001.*desactivada/i);
    DB.cuenta_comun.cuentas[id - 1].activa = true;
    assert.equal((await crearMovimientoCuenta(DB, datos, usuario, drive)).folio, "MCB-0002");
  }
});

test("capturas paralelas reservan folios distintos antes del primer await", async () => {
  const DB = prepararDB();
  let liberar;
  const espera = new Promise((resolve) => { liberar = resolve; });
  const lento = { ...drive, asegurarCarpetaCuentaBanco: async () => { await espera; return "carpeta"; } };
  const primero = crearMovimientoCuenta(DB, datos, usuario, lento);
  const segundo = crearMovimientoCuenta(DB, datos, usuario, lento);
  assert.equal(DB.cuenta_comun.ultimo_id_movimiento_cuenta, 2);
  assert.equal(DB.cuenta_comun.movimientos_cuenta.length, 0);
  liberar();
  assert.deepEqual((await Promise.all([primero, segundo])).map((m) => m.folio), ["MCB-0001", "MCB-0002"]);
});

test("cancelación exige motivo, conserva el registro y comprobante y no se repite", async () => {
  const DB = prepararDB();
  const movimiento = await crearMovimientoCuenta(DB, datos, usuario, drive);
  assert.throws(() => cancelarMovimientoCuenta(DB, 1, " ", usuario), /motivo/i);
  assert.equal(movimiento.estatus, "activo");
  assert.equal(cancelarMovimientoCuenta(DB, "1", " Error de captura ", usuario), movimiento);
  assert.equal(movimiento.estatus, "cancelado");
  assert.equal(movimiento.motivo_cancelacion, "Error de captura");
  assert.equal(movimiento.drive_file_id, "comprobante");
  assert.equal(DB.cuenta_comun.movimientos_cuenta.length, 1);
  assert.equal(DB.cuenta_comun.bitacora_cuentas.at(-1).tipo, "cancelacion");
  assert.match(DB.cuenta_comun.bitacora_cuentas.at(-1).descripcion, /Error de captura/);
  assert.throws(() => cancelarMovimientoCuenta(DB, 1, "Otra vez", usuario), /cancelado/i);
  assert.throws(() => cancelarMovimientoCuenta(DB, null, "Error", usuario), /encontrado/i);
});

test("listado incluye traspaso único en ambas cuentas y filtra fechas y estatus", async () => {
  const DB = prepararDB();
  const traspaso = await crearMovimientoCuenta(DB, { ...datos, tipo: "TRASPASO", cuenta_destino_id: "2" }, usuario, drive);
  const entrada = await crearMovimientoCuenta(DB, { ...datos, tipo: "TERMINAL_TARJETA" }, usuario, drive);
  assert.equal(traspaso.cuenta_destino_id, 2);
  assert.equal(traspaso.direccion, "TRASPASO");
  assert.equal(entrada.direccion, "ENTRADA");
  assert.equal(listarMovimientosCuenta(DB, { cuenta_id: "1" }).length, 2);
  assert.deepEqual(listarMovimientosCuenta(DB, { cuenta_id: "2" }), [traspaso]);
  assert.deepEqual(listarMovimientosCuenta(DB, { cuenta_id: 99 }), []);
  assert.equal(listarMovimientosCuenta(DB, { fecha_inicio: traspaso.fecha, fecha_fin: traspaso.fecha }).length, 2);
  assert.deepEqual(listarMovimientosCuenta(DB, { fecha_inicio: "9999-01-01" }), []);
  assert.deepEqual(listarMovimientosCuenta(DB, { fecha_fin: "2000-01-01" }), []);
  cancelarMovimientoCuenta(DB, entrada.id, "Duplicado", usuario);
  assert.deepEqual(listarMovimientosCuenta(DB, { estatus: "activo" }), [traspaso]);
  assert.deepEqual(listarMovimientosCuenta(DB, { estatus: "cancelado" }), [entrada]);
  assert.equal(listarMovimientosCuenta(DB, {}).length, 2);
});

test("Drive crea raíz y subcarpeta de cuenta y reutiliza sus ids", async (t) => {
  const DB = prepararDB();
  DB.drive = { cuenta: { access_token: "AT", expires_at: Date.now() + 3600000 } };
  const creadas = [];
  t.mock.method(globalThis, "fetch", async (url, opciones) => {
    if (opciones?.method === "POST") {
      creadas.push(JSON.parse(opciones.body));
      return { ok: true, json: async () => ({ id: creadas.length === 1 ? "raiz" : "cuenta" }) };
    }
    if (String(url).includes("q=")) return { ok: true, json: async () => ({ files: [] }) };
    return { ok: true, status: 200, json: async () => ({ id: "cuenta", trashed: false }) };
  });
  const cuenta = DB.cuenta_comun.cuentas[0];
  assert.equal(await asegurarCarpetaCuentaBanco(DB, cuenta), "cuenta");
  assert.equal(DB.drive.carpeta_cuentas_banco_id, "raiz");
  assert.equal(cuenta.drive_folder_id, "cuenta");
  assert.equal(creadas[0].name, "Comprobantes de Cuentas Bancarias");
  assert.equal(creadas[1].name, "Principal");
  assert.deepEqual(creadas[1].parents, ["raiz"]);
  assert.equal(await asegurarCarpetaCuentaBanco(DB, cuenta), "cuenta");
  assert.equal(creadas.length, 2);
});

test("folio sin usar conserva cuenta origen y destino solo si es traspaso", async () => {
  for (const extra of [{}, { tipo: "TRASPASO", cuenta_destino_id: "2" }]) {
    const DB = prepararDB();
    await assert.rejects(crearMovimientoCuenta(DB, { ...datos, ...extra }, usuario, {
      asegurarCarpetaCuentaBanco: async () => { throw new Error("Drive caído"); },
    }), /Drive caído/);
    const r = DB.cuenta_comun.bitacora_cuentas.at(-1);
    assert.equal(r.cuenta_id, 1);
    assert.equal(r.cuenta_destino_id, extra.tipo ? 2 : undefined);
    assert.equal(r.tipo, "folio_sin_usar");
  }
});
