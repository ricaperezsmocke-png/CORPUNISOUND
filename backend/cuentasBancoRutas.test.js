/**
 * cuentasBancoRutas.test.js — Rutas REALES de cuentas bancarias: permiso propio de cada ruta,
 * alcance global, la cajera que ve la lista de cuentas sin saldos, y el usuario que siempre sale
 * del token. Patrón de gastoCajaFuertePermiso.test.js.
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cuentas-banco-")), "datos.sqlite");
process.env.JWT_SECRET = process.env.JWT_SECRET || "secreto-de-pruebas";

const app = require("./server");
const { sembrarCuentas } = require("./testHelpers");
const { firmarToken } = require("./auth");
const { fechaLocal } = require("./fechas");
const { crearRol } = require("./roles");
const drive = require("./drive");

const ARCHIVO = { nombre_archivo: "ficha.pdf", tipo_mime: "application/pdf", contenido_base64: "cHJ1ZWJh" };
const PERMISOS_MODULO = [
  "ver_tablero_negocio", "registrar_movimientos_cuenta", "cancelar_movimientos_cuenta",
  "capturar_saldo_banco", "administrar_cuentas",
];
const AYER = fechaLocal(new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString());

let servidor = null, base = "";
const originales = {};
const tokens = {};

function rol(nombre, permisos) {
  return crearRol(app.DB, { nombre, permisos, modulos: ["tablero_negocio", "cuenta_comun"] });
}

before(async () => {
  const roles = {
    admin: { id: 1 },
    cajera: rol("Cajera de prueba", ["ver_estado_cuenta", "registrar_depositos"]),
    adminTienda: rol("Administra cuentas sin alcance global", ["administrar_cuentas"]),
    sinGlobal: rol("Todo el módulo sin alcance global", [...PERMISOS_MODULO, "registrar_depositos"]),
    vecinoSinOpciones: rol("Módulo sin depósitos ni catálogo", PERMISOS_MODULO.filter((p) => p !== "administrar_cuentas")),
  };
  for (const permiso of PERMISOS_MODULO) {
    roles[`sin_${permiso}`] = rol(`Sin ${permiso}`, [
      ...PERMISOS_MODULO.filter((p) => p !== permiso), "ver_todas_las_sucursales", "registrar_depositos", "ver_estado_cuenta",
    ]);
  }
  let id = 300;
  const cuentas = [];
  for (const [clave, r] of Object.entries(roles)) {
    id += 1;
    cuentas.push({ id, rol_id: r.id, sucursal_id: 1 });
    tokens[clave] = firmarToken({ id, nombre: clave === "admin" ? "Contador" : `Usuario ${clave}`, rol_id: r.id, sucursal_id: 1 });
  }
  sembrarCuentas(app, cuentas);

  for (const f of ["asegurarCarpetaCuentaBanco", "asegurarCarpetaDepositosSucursal", "subirArchivoADrive"]) originales[f] = drive[f];
  drive.asegurarCarpetaCuentaBanco = async () => "carpeta";
  drive.asegurarCarpetaDepositosSucursal = async () => "carpeta";
  drive.subirArchivoADrive = async () => ({ id: "archivo", webViewLink: "https://drive.google.com/archivo" });
  await new Promise((listo) => { servidor = app.listen(0, listo); });
  base = `http://127.0.0.1:${servidor.address().port}`;

  // Dos cuentas con saldo inicial, creadas por la ruta real con el administrador.
  for (const nombre of ["BBVA Ocosingo", "Banorte CEDIS"]) {
    const r = await llamar("admin", "POST", "/api/cuentas-banco", { nombre, banco: "BBVA", ultimos4: "1234" });
    assert.equal(r.estado, 200, JSON.stringify(r.cuerpo));
    const s = await llamar("admin", "PUT", `/api/cuentas-banco/${r.cuerpo.id}/saldo-inicial`, { saldo: 1000, fecha: AYER });
    assert.equal(s.estado, 200, JSON.stringify(s.cuerpo));
  }
});

after(async () => {
  Object.assign(drive, originales);
  if (servidor) await new Promise((listo) => servidor.close(listo));
});

async function llamar(quien, metodo, ruta, cuerpo) {
  const r = await fetch(`${base}${ruta}`, {
    method: metodo,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokens[quien]}` },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  return { estado: r.status, cuerpo: await r.json() };
}

async function crearMovimiento(extra = {}) {
  const r = await llamar("admin", "POST", "/api/cuentas-banco/movimientos", {
    cuenta_id: 1, tipo: "RETIRO", monto: 10, descripcion: "Retiro", archivo: ARCHIVO, ...extra,
  });
  assert.equal(r.estado, 200, JSON.stringify(r.cuerpo));
  return r.cuerpo;
}

async function crearSaldo() {
  const r = await llamar("admin", "POST", "/api/cuentas-banco/1/saldos-banco", { saldo: 990, fecha: fechaLocal() });
  assert.equal(r.estado, 200, JSON.stringify(r.cuerpo));
  return r.cuerpo;
}

async function crearDepositoSinCuenta() {
  const d = await llamar("admin", "POST", "/api/depositos", { monto: 50, forma_pago: "EFECTIVO", cuenta_id: 1 });
  assert.equal(d.estado, 200, JSON.stringify(d.cuerpo));
  const deposito = app.DB.cuenta_comun.depositos.find((x) => x.id === d.cuerpo.id);
  deposito.cuenta_id = null; // como un depósito viejo, anterior a las cuentas
  return deposito;
}

// Cada ruta que escribe, con el permiso que le toca y un cuerpo válido.
const RUTAS_QUE_ESCRIBEN = [
  { permiso: "administrar_cuentas", metodo: "POST", ruta: async () => "/api/cuentas-banco",
    cuerpo: { nombre: "Nueva", banco: "HSBC", ultimos4: "9999" } },
  { permiso: "administrar_cuentas", metodo: "PUT", ruta: async () => "/api/cuentas-banco/1", cuerpo: { nota: "x" } },
  { permiso: "capturar_saldo_banco", metodo: "PUT", ruta: async () => "/api/cuentas-banco/2/saldo-inicial",
    cuerpo: { saldo: 1, fecha: AYER, motivo: "Corrección" } },
  { permiso: "capturar_saldo_banco", metodo: "POST", ruta: async () => "/api/cuentas-banco/1/saldos-banco",
    cuerpo: { saldo: 1, fecha: fechaLocal() } },
  { permiso: "capturar_saldo_banco", metodo: "PUT", ruta: async () => `/api/cuentas-banco/saldos-banco/${(await crearSaldo()).id}/cancelar`,
    cuerpo: { motivo: "Mal" } },
  { permiso: "registrar_movimientos_cuenta", metodo: "POST", ruta: async () => "/api/cuentas-banco/movimientos",
    cuerpo: { cuenta_id: 1, tipo: "RETIRO", monto: 1, descripcion: "x", archivo: ARCHIVO } },
  { permiso: "cancelar_movimientos_cuenta", metodo: "PUT",
    ruta: async () => `/api/cuentas-banco/movimientos/${(await crearMovimiento()).id}/cancelar`, cuerpo: { motivo: "Mal" } },
  { permiso: "administrar_cuentas", metodo: "PUT", ruta: async () => `/api/depositos/${(await crearDepositoSinCuenta()).id}/cuenta`,
    cuerpo: { cuenta_id: 1 } },
];

test("cada ruta que escribe exige SU permiso: los permisos vecinos del módulo no alcanzan", async () => {
  for (const r of RUTAS_QUE_ESCRIBEN) {
    const ruta = await r.ruta();
    const antes = JSON.stringify(app.DB.cuenta_comun);
    const sin = await llamar(`sin_${r.permiso}`, r.metodo, ruta, r.cuerpo);
    assert.equal(sin.estado, 403, `${r.metodo} ${ruta}`);
    assert.match(sin.cuerpo.error, new RegExp(r.permiso), `${r.metodo} ${ruta}`);
    assert.equal(JSON.stringify(app.DB.cuenta_comun), antes, `${r.metodo} ${ruta} no debe cambiar nada`);
    const con = await llamar("admin", r.metodo, ruta, r.cuerpo);
    assert.equal(con.estado, 200, `${r.metodo} ${ruta}: ${JSON.stringify(con.cuerpo)}`);
  }
});

test("las rutas de lectura exigen ver_tablero_negocio", async () => {
  for (const ruta of ["/api/cuentas-banco", "/api/cuentas-banco/1/detalle", "/api/cuentas-banco/movimientos"]) {
    const sin = await llamar("sin_ver_tablero_negocio", "GET", ruta);
    assert.equal(sin.estado, 403, ruta);
    assert.match(sin.cuerpo.error, /ver_tablero_negocio/, ruta);
    assert.equal((await llamar("admin", "GET", ruta)).estado, 200, ruta);
  }
});

test("todo salvo /opciones exige alcance global", async () => {
  for (const r of RUTAS_QUE_ESCRIBEN) {
    const ruta = await r.ruta();
    const sin = await llamar("sinGlobal", r.metodo, ruta, r.cuerpo);
    assert.equal(sin.estado, 403, `${r.metodo} ${ruta}`);
    assert.match(sin.cuerpo.error, /alcance global/, `${r.metodo} ${ruta}`);
  }
  for (const ruta of ["/api/cuentas-banco", "/api/cuentas-banco/1/detalle", "/api/cuentas-banco/movimientos"]) {
    assert.equal((await llamar("sinGlobal", "GET", ruta)).estado, 403, ruta);
  }
});

test("la cajera de tienda ve la lista de cuentas sin saldos, y no el tablero", async () => {
  const opciones = await llamar("cajera", "GET", "/api/cuentas-banco/opciones");
  assert.equal(opciones.estado, 200);
  assert.ok(Array.isArray(opciones.cuerpo), "no debe caer en la ruta /:id");
  assert.ok(opciones.cuerpo.length >= 2);
  for (const c of opciones.cuerpo) assert.deepEqual(Object.keys(c).sort(), ["banco", "id", "nombre", "ultimos4"]);
  const texto = JSON.stringify(opciones.cuerpo);
  assert.ok(!/saldo_inicial|saldo_calculado|diferencia/.test(texto));
  assert.equal((await llamar("cajera", "GET", "/api/cuentas-banco")).estado, 403);
  assert.equal((await llamar("cajera", "GET", "/api/cuentas-banco/1/detalle")).estado, 403);
});

test("/opciones: registrar_depositos o administrar_cuentas, y nadie más", async () => {
  assert.equal((await llamar("adminTienda", "GET", "/api/cuentas-banco/opciones")).estado, 200);
  const sin = await llamar("vecinoSinOpciones", "GET", "/api/cuentas-banco/opciones");
  assert.equal(sin.estado, 403);
});

test("el usuario sale del token, nunca del cuerpo", async () => {
  const m = await crearMovimiento({ usuario_nombre: "Otra persona", usuario_id: 999 });
  const guardado = app.DB.cuenta_comun.movimientos_cuenta.find((x) => x.id === m.id);
  assert.equal(guardado.usuario_nombre, "Contador");
  assert.equal(guardado.usuario_id, 301);
  const s = await llamar("admin", "POST", "/api/cuentas-banco/1/saldos-banco", {
    saldo: 5, fecha: fechaLocal(), usuario_nombre: "Otra persona",
  });
  assert.equal(s.cuerpo.usuario_nombre, "Contador");
});

test("el resumen y el detalle responden con el saldo calculado", async () => {
  const resumen = await llamar("admin", "GET", "/api/cuentas-banco");
  assert.equal(resumen.estado, 200);
  const c1 = resumen.cuerpo.find((c) => c.id === 1);
  assert.equal(typeof c1.saldo_calculado, "number");
  assert.ok("diferencia" in c1);
  const detalle = await llamar("admin", "GET", "/api/cuentas-banco/1/detalle");
  assert.equal(detalle.cuerpo.cuenta.id, 1);
  assert.ok(Array.isArray(detalle.cuerpo.renglones));
  assert.equal((await llamar("admin", "GET", "/api/cuentas-banco/999/detalle")).estado, 404);
  const movs = await llamar("admin", "GET", "/api/cuentas-banco/movimientos?cuenta_id=1");
  assert.ok(movs.cuerpo.every((m) => m.cuenta_id === 1 || m.cuenta_destino_id === 1));
});

test("asignar cuenta a un depósito viejo funciona una sola vez", async () => {
  const d = await crearDepositoSinCuenta();
  assert.equal((await llamar("admin", "PUT", `/api/depositos/${d.id}/cuenta`, { cuenta_id: "2" })).estado, 200);
  assert.equal(d.cuenta_id, 2);
  const otra = await llamar("admin", "PUT", `/api/depositos/${d.id}/cuenta`, { cuenta_id: 1 });
  assert.equal(otra.estado, 400);
  assert.match(otra.cuerpo.error, /ya tiene cuenta/);
  assert.equal(d.cuenta_id, 2);
});

test("errores de validación responden 400 sin guardar", async () => {
  const antes = app.DB.cuenta_comun.movimientos_cuenta.length;
  const r = await llamar("admin", "POST", "/api/cuentas-banco/movimientos", { cuenta_id: 1, tipo: "SALIDA_LIBRE", monto: 1 });
  assert.equal(r.estado, 400);
  assert.equal(app.DB.cuenta_comun.movimientos_cuenta.length, antes);
});

test("historial exige permiso propio y alcance global; admin ve datos y cuenta inexistente da 404", async () => {
  const ruta = "/api/cuentas-banco/1/historial";
  const sinPermiso = await llamar("sin_ver_tablero_negocio", "GET", ruta);
  assert.equal(sinPermiso.estado, 403);
  assert.match(sinPermiso.cuerpo.error, /ver_tablero_negocio/);
  const sinGlobal = await llamar("sinGlobal", "GET", ruta);
  assert.equal(sinGlobal.estado, 403);
  assert.match(sinGlobal.cuerpo.error, /alcance global/);
  const admin = await llamar("admin", "GET", ruta);
  assert.equal(admin.estado, 200);
  assert.ok(Array.isArray(admin.cuerpo));
  assert.ok(admin.cuerpo.some((r) => r.tipo === "saldo_inicial" && r.usuario === "Contador"));
  const inexistente = await llamar("admin", "GET", "/api/cuentas-banco/999/historial");
  assert.equal(inexistente.estado, 404);
  assert.equal(inexistente.cuerpo.error, "Cuenta no encontrada");
});
