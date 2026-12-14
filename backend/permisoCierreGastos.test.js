const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Aislar la base ANTES de cargar el servidor real.
process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "permisos-gastos-")), "datos.sqlite");
process.env.JWT_SECRET = "permisos-gastos-prueba";
const app = require("./server");
const { PERMISOS } = require("./permisosCatalogo");
const { validarSistemaDePermisos } = require("./validarPermisos");
const { sembrarRolesIniciales, crearRol } = require("./roles");
const { sembrarCuentas } = require("./testHelpers");
const { firmarToken } = require("./auth");

const manuales = ["cerrar_gastos_mes", "registrar_gasto_fuera_de_caja"];
let servidor, base, token;

before(async () => {
  const rol = crearRol(app.DB, {
    nombre: "Altas locales con permisos manuales",
    permisos: ["dar_alta_personal", "ver_gastos", "ver_tablero_negocio", ...manuales],
    modulos: ["admin", "gastos", "tablero_negocio"],
  });
  sembrarCuentas(app, [{ id: 901, rol_id: rol.id, sucursal_id: 1 }]);
  token = firmarToken({ id: 901, rol_id: rol.id, sucursal_id: 1 });
  await new Promise((resolve) => { servidor = app.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${servidor.address().port}`;
});

after(async () => {
  if (servidor) await new Promise((resolve) => servidor.close(resolve));
});

test("catalogo registra los permisos nuevos", () => {
  for (const [clave, modulo, etiqueta] of [
    [manuales[0], "tablero_negocio", "Cerrar y Reabrir Gastos del Mes"],
    [manuales[1], "gastos", "Registrar Gasto Fuera de Caja (otra tienda o fecha pasada)"],
  ]) {
    assert.deepEqual(PERMISOS.find((p) => p.clave === clave), { clave, modulo, etiqueta, implementado: true });
  }
  assert.doesNotThrow(() => validarSistemaDePermisos());
});

test("semilla fresca no los da a nadie", () => {
  const DB = { admin: { roles: [] } };
  sembrarRolesIniciales(DB);
  assert.ok(DB.admin.roles.length > 0);
  for (const rol of DB.admin.roles) {
    for (const clave of manuales) assert.ok(!rol.permisos.includes(clave), `${rol.nombre}: ${clave}`);
  }
});

for (const clave of manuales) {
  test(`alta sin alcance global no los reparte: ${clave}`, async () => {
    const rol = crearRol(app.DB, { nombre: `Destino ${clave}`, permisos: ["ver_gastos", clave], modulos: ["gastos", "tablero_negocio"] });
    const usuario = `alta_${clave}`;
    const respuesta = await fetch(`${base}/api/usuarios`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ nombre: "Cuenta de prueba", usuario, password: "secreta1", rol_id: rol.id, sucursal_id: 1 }),
    });
    const cuerpo = await respuesta.json();
    assert.equal(respuesta.status, 403, JSON.stringify(cuerpo));
    assert.deepEqual(cuerpo, { error: "No puedes dar de alta con ese rol" });
    assert.equal(app.DB.admin.usuarios.some((u) => u.usuario === usuario), false);
  });
}
