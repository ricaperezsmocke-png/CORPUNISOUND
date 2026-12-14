const { test } = require("node:test");
const assert = require("node:assert");
const { PERMISOS, MODULOS_SISTEMA, PERMISOS_SIN_ALTA_AUTOMATICA } = require("./permisosCatalogo");
const { reconciliarRoles } = require("./roles");

// Simula un DB.admin.roles persistido en SQLite ANTES de que existieran
// el módulo "ml" y los permisos realizar_traspasos / recibir_compra:
// el Administrador quedó congelado con un snapshot viejo del catálogo.
function rolesLegacyPersistidos() {
  const clavesViejas = PERMISOS.map((p) => p.clave).filter(
    (c) => c !== "realizar_traspasos" && c !== "recibir_compra" &&
      c !== "gestionar_publicaciones_ml" && c !== "importar_ordenes_ml" && c !== "conectar_cuenta_ml"
  );
  return {
    admin: {
      roles: [
        { id: 1, nombre: "Administrador", permisos: clavesViejas, modulos: ["pos", "corte", "inventario", "crm", "admin"] },
        { id: 2, nombre: "Cajero", permisos: ["buscar_articulos", "cerrar_venta"], modulos: ["pos"] },
      ],
    },
  };
}

test("el Administrador persistido recupera TODOS los módulos y permisos actuales del catálogo", () => {
  const DB = rolesLegacyPersistidos();
  reconciliarRoles(DB);
  const admin = DB.admin.roles.find((r) => r.nombre === "Administrador");
  for (const m of MODULOS_SISTEMA) {
    assert.ok(admin.modulos.includes(m.id), `al Administrador le falta el módulo ${m.id}`);
  }
  for (const p of PERMISOS.filter((p) => !PERMISOS_SIN_ALTA_AUTOMATICA.includes(p.clave))) {
    assert.ok(admin.permisos.includes(p.clave), `al Administrador le falta el permiso ${p.clave}`);
  }
});

test("reconciliar no agrega permisos sin alta automatica", () => {
  const DB = rolesLegacyPersistidos();
  const admin = DB.admin.roles[0];
  const manuales = ["cerrar_gastos_mes", "registrar_gasto_fuera_de_caja"];
  admin.permisos = admin.permisos.filter((clave) => !manuales.includes(clave));
  assert.deepStrictEqual(PERMISOS_SIN_ALTA_AUTOMATICA, manuales);
  reconciliarRoles(DB);
  for (const clave of manuales) assert.ok(!admin.permisos.includes(clave));
  for (const { clave } of PERMISOS.filter((p) => !manuales.includes(p.clave))) {
    assert.ok(admin.permisos.includes(clave), clave);
  }
});

test("reconciliar conserva el permiso si ya lo tenia", () => {
  for (const clave of ["cerrar_gastos_mes", "registrar_gasto_fuera_de_caja"]) {
    const DB = rolesLegacyPersistidos();
    const admin = DB.admin.roles[0];
    admin.permisos.push(clave);
    reconciliarRoles(DB);
    const unaVez = [...admin.permisos];
    reconciliarRoles(DB);
    assert.ok(admin.permisos.includes(clave));
    assert.strictEqual(new Set(admin.permisos).size, admin.permisos.length);
    assert.deepStrictEqual(admin.permisos, unaVez);
  }
});

test("no duplica claves que el Administrador ya tenía", () => {
  const DB = rolesLegacyPersistidos();
  reconciliarRoles(DB);
  const admin = DB.admin.roles.find((r) => r.nombre === "Administrador");
  assert.strictEqual(new Set(admin.permisos).size, admin.permisos.length, "permisos sin duplicados");
  assert.strictEqual(new Set(admin.modulos).size, admin.modulos.length, "módulos sin duplicados");
});

test("un rol NO-Administrador con permisos recortados NO recibe permisos/módulos nuevos (sin escalación silenciosa)", () => {
  const DB = rolesLegacyPersistidos();
  const cajeroAntes = JSON.parse(JSON.stringify(DB.admin.roles.find((r) => r.nombre === "Cajero")));
  reconciliarRoles(DB);
  const cajeroDespues = DB.admin.roles.find((r) => r.nombre === "Cajero");
  assert.deepStrictEqual(cajeroDespues, cajeroAntes, "los roles que no son Administrador no deben cambiar");
});

test("es idempotente: correrla dos veces deja el mismo resultado", () => {
  const DB = rolesLegacyPersistidos();
  reconciliarRoles(DB);
  const unaVez = JSON.parse(JSON.stringify(DB.admin.roles));
  reconciliarRoles(DB);
  assert.deepStrictEqual(DB.admin.roles, unaVez);
});

test("si no existe un rol llamado Administrador, no truena y no toca nada", () => {
  const DB = { admin: { roles: [{ id: 2, nombre: "Cajero", permisos: ["cerrar_venta"], modulos: ["pos"] }] } };
  const antes = JSON.parse(JSON.stringify(DB.admin.roles));
  assert.doesNotThrow(() => reconciliarRoles(DB));
  assert.deepStrictEqual(DB.admin.roles, antes);
});

// Decision de Victor (2026-09-13): cerrar el mes de objetivos es un permiso
// PROPIO, para que quien fija la meta no sea quien declara si se cumplio. El
// Gerente de sucursal se siembra con "todos menos una lista", asi que sin
// excluirlo expresamente recibiria tambien el cierre y la separacion no
// existiria en ninguna instalacion nueva.
test("en una base nueva el Gerente de sucursal fija metas pero NO cierra el mes", () => {
  const { sembrarRolesIniciales } = require("./roles");
  const DB = { admin: { roles: [] } };
  sembrarRolesIniciales(DB);
  const gerente = DB.admin.roles.find((r) => r.nombre === "Gerente de sucursal");
  assert.ok(gerente, "el rol de gerente tiene que sembrarse");
  assert.ok(gerente.permisos.includes("editar_objetivos_venta"), "el gerente si fija metas");
  assert.ok(!gerente.permisos.includes("cerrar_mes_objetivos"),
    "el gerente que pone la meta no puede ser quien sella el mes");
});
