const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { listarPermisos, listarModulosSistema } = require("./permisosCatalogo");
const { validarSistemaDePermisos } = require("./validarPermisos");

const claves = [
  "ver_tablero_negocio", "registrar_movimientos_cuenta", "cancelar_movimientos_cuenta",
  "capturar_saldo_banco", "administrar_cuentas",
];
// Tablero de gastos, Tarea 1: lo asigna solo Victor, así que el Administrador no lo recibe automáticamente.
const clavesSinAltaAutomatica = ["cerrar_gastos_mes"];

test("tablero_negocio tiene exactamente los seis permisos implementados", () => {
  assert.ok(listarModulosSistema().some((m) => m.id === "tablero_negocio"));
  const permisos = listarPermisos().filter((p) => p.modulo === "tablero_negocio");
  assert.deepEqual(permisos.map((p) => p.clave).sort(), [...claves, ...clavesSinAltaAutomatica].sort());
  assert.ok(permisos.every((p) => p.implementado === true));
});

test("el guardia de permisos acepta el catálogo", () => {
  assert.doesNotThrow(() => validarSistemaDePermisos());
});

test("el servidor inicializa cuentas y reconcilia los permisos del Administrador", () => {
  process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cuentas-permisos-")), "datos.sqlite");
  process.env.JWT_SECRET = process.env.JWT_SECRET || "secreto-de-pruebas";
  const app = require("./server");
  const admin = app.DB.admin.roles.find((r) => r.nombre === "Administrador");
  for (const clave of claves) assert.ok(admin.permisos.includes(clave), `falta ${clave}`);
  assert.ok(admin.modulos.includes("tablero_negocio"));
  for (const campo of ["cuentas", "movimientos_cuenta", "saldos_banco", "bitacora_cuentas"]) {
    assert.deepEqual(app.DB.cuenta_comun[campo], []);
  }
  for (const campo of ["ultimo_id_cuenta", "ultimo_id_movimiento_cuenta", "ultimo_id_saldo_banco"]) {
    assert.equal(app.DB.cuenta_comun[campo], 0);
  }
});
