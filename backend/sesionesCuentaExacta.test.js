/**
 * sesionesCuentaExacta.test.js — Una sesión vale solo para la cuenta EXACTA que entró.
 *
 * El hueco (encontrado 2026-11-30): el id de una cuenta nueva era "el más alto + 1". Si se borraba la cuenta más
 * reciente y se daba de alta otra, la nueva heredaba el mismo número, y la sesión abierta de la cuenta borrada
 * (hasta 12 h) entraba COMO la nueva, con sus permisos, y todo quedaba registrado a nombre de la nueva.
 * Se cierra por dos lados: los ids de cuenta ya no se reutilizan nunca, y la sesión lleva la fecha de alta de la
 * cuenta, que se compara contra la cuenta viva en cada petición.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || "secreto-de-pruebas-cuenta-exacta";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const { firmarToken, requiereLogin, configurarRevisionDeCuenta, configurarControlDeSesiones, revisarSesion } = require("./auth");
const { crearUsuario, eliminarUsuario, prepararControlCuentas } = require("./usuarios");
const { reconciliarTrasRestaurar } = require("./reconciliarRestauracion");
const { sembrarRolesIniciales } = require("./roles");

function nuevoDB() {
  const DB = { admin: { usuarios: [], roles: [] }, pos: { sucursales: [{ id: 1, nombre: "Ocosingo" }], vendedores: [] } };
  sembrarRolesIniciales(DB);
  return DB;
}
// La misma revisión que instala server.js: cuenta viva por id, y el control de cuentas del DB.
function instalarRevision(DB) {
  prepararControlCuentas(DB);
  configurarControlDeSesiones(() => DB.admin.control_cuentas);
  configurarRevisionDeCuenta((id) => {
    const cuenta = DB.admin.usuarios.find((u) => u.id === Number(id));
    if (!cuenta || cuenta.activo === false) return null;
    return { rol_id: cuenta.rol_id, creado_en: cuenta.creado_en ?? null };
  });
}
function pasar(token) {
  const req = { headers: { authorization: `Bearer ${token}` } };
  let status = null;
  let siguio = false;
  const res = { status(c) { status = c; return this; }, json() { return this; } };
  requiereLogin(req, res, () => { siguio = true; });
  return { siguio, status, usuarioToken: req.usuarioToken };
}
const datosAlta = (usuario, rol_id = 3) => ({ nombre: usuario, usuario, password: "prueba123", rol_id, sucursal_id: 1 });

test("borrar la cuenta más reciente y dar de alta otra NO reutiliza su número", async () => {
  const DB = nuevoDB();
  const a = await crearUsuario(DB, datosAlta("ana"));
  const b = await crearUsuario(DB, datosAlta("beto"));
  eliminarUsuario(DB, b.id);
  const c = await crearUsuario(DB, datosAlta("caro", 1));
  assert.notEqual(c.id, b.id, "La cuenta nueva no puede heredar el número de la borrada");
  assert.ok(c.id > b.id && b.id > a.id);
  eliminarUsuario(DB, c.id);
  eliminarUsuario(DB, a.id);
  const d = await crearUsuario(DB, datosAlta("dani"));
  assert.ok(d.id > c.id, "Ni borrando todas se recicla un número");
});

test("el contador respeta cuentas existentes con números más altos (base anterior al contador)", async () => {
  const DB = nuevoDB();
  DB.admin.usuarios.push({ id: 40, usuario: "vieja", activo: true });
  const n = await crearUsuario(DB, datosAlta("nueva"));
  assert.equal(n.id, 41);
});

test("la sesión de una cuenta borrada NO entra como la cuenta nueva con el mismo número", () => {
  const DB = nuevoDB();
  DB.admin.usuarios.push({ id: 7, usuario: "cajera", rol_id: 3, activo: true, creado_en: "2026-11-01T10:00:00.000Z" });
  instalarRevision(DB);
  const tokenViejo = firmarToken(DB.admin.usuarios[0]);
  assert.equal(pasar(tokenViejo).siguio, true);
  // Se borra y otra cuenta queda con el mismo número (como pasaba antes, o al restaurar una base vieja).
  DB.admin.usuarios.splice(0, 1, { id: 7, usuario: "gerente", rol_id: 1, activo: true, creado_en: "2026-11-30T09:00:00.000Z" });
  const r = pasar(tokenViejo);
  assert.equal(r.siguio, false);
  assert.equal(r.status, 401);
});

test("la cuenta histórica sin fecha de alta sigue entrando (Victor id 1)", () => {
  const DB = nuevoDB();
  DB.admin.usuarios.push({ id: 1, usuario: "victor", rol_id: 1, activo: true });
  instalarRevision(DB);
  const token = firmarToken(DB.admin.usuarios[0]);
  assert.equal(jwt.decode(token).cuenta_creada_en, null);
  assert.equal(pasar(token).siguio, true);
  DB.admin.usuarios[0] = { ...DB.admin.usuarios[0], creado_en: "2026-11-30T09:00:00.000Z" };
  assert.equal(pasar(token).siguio, false, "Si a ese número le aparece otra fecha de alta, ya es otra cuenta");
});

test("sesiones emitidas antes del cambio (sin fecha de alta en el token) siguen valiendo hasta que venzan", () => {
  const DB = nuevoDB();
  DB.admin.usuarios.push({ id: 5, usuario: "cajera", rol_id: 3, activo: true, creado_en: "2026-11-01T10:00:00.000Z" });
  instalarRevision(DB);
  const legado = jwt.sign({ id: 5, nombre: "cajera", rol_id: 3, sucursal_id: 1 }, process.env.JWT_SECRET, { expiresIn: "12h" });
  assert.equal(pasar(legado).siguio, true);
});

test("revisarSesion aplica las mismas reglas fuera de requiereLogin", () => {
  const DB = nuevoDB();
  DB.admin.usuarios.push({ id: 8, usuario: "admin2", rol_id: 3, activo: true, creado_en: "2026-11-01T10:00:00.000Z" });
  instalarRevision(DB);
  const token = firmarToken({ ...DB.admin.usuarios[0], rol_id: 1 });
  const ok = revisarSesion(token);
  assert.equal(ok.ok, true);
  assert.equal(ok.datos.rol_id, 3, "El rol sale de la cuenta viva, no del token");
  DB.admin.usuarios[0].activo = false;
  assert.equal(revisarSesion(token).ok, false);
  assert.equal(revisarSesion("basura").ok, false);
  assert.equal(revisarSesion(null).ok, false);
});

test("base existente sin contador: borrar primero la cuenta más alta y crear otra NO recicla el número", async () => {
  const DB = nuevoDB();
  DB.admin.usuarios.push({ id: 1, usuario: "victor", rol_id: 1, activo: true },
    { id: 2, usuario: "gerente", rol_id: 1, activo: true, creado_en: "2026-11-01T10:00:00.000Z" });
  instalarRevision(DB); // el arranque prepara el control antes de cualquier operación
  const tokenViejo = firmarToken(DB.admin.usuarios[1]);
  eliminarUsuario(DB, 2);
  const nueva = await crearUsuario(DB, datosAlta("nueva", 1));
  assert.equal(nueva.id, 3);
  assert.equal(pasar(tokenViejo).siguio, false);
});

test("eliminar una cuenta deja anotado su número aunque el arranque no haya preparado el control", async () => {
  const DB = nuevoDB();
  DB.admin.usuarios.push({ id: 1, usuario: "victor", activo: true }, { id: 2, usuario: "gerente", activo: true });
  eliminarUsuario(DB, 2);
  assert.equal((await crearUsuario(DB, datosAlta("nueva"))).id, 3);
});

test("sesión anterior al cambio de una cuenta cuyo número es más nuevo que el control: se rechaza", () => {
  const DB = nuevoDB();
  DB.admin.usuarios.push({ id: 1, usuario: "victor", rol_id: 1, activo: true });
  instalarRevision(DB); // ids_previos_hasta = 1
  // Una cuenta 2 se borró ANTES de publicar y su número se reutilizó (o llega por una restauración).
  DB.admin.usuarios.push({ id: 2, usuario: "otra", rol_id: 1, activo: true, creado_en: "2026-11-30T09:00:00.000Z" });
  const legado = (id) => jwt.sign({ id, nombre: "x", rol_id: 1, sucursal_id: 1 }, process.env.JWT_SECRET, { expiresIn: "12h" });
  assert.equal(pasar(legado(2)).siguio, false, "Sin fecha de alta y con número nuevo: no se puede saber de quién es");
  assert.equal(pasar(legado(1)).siguio, true, "Las cuentas que ya existían conservan su sesión hasta que venza");
});

test("el corte de sesiones vive en el DB: sube con cada restauración y no depende del segundo ni de reiniciar", () => {
  const DB = nuevoDB();
  DB.admin.usuarios.push({ id: 1, usuario: "victor", rol_id: 1, activo: true });
  instalarRevision(DB);
  const antes = firmarToken(DB.admin.usuarios[0]);
  assert.equal(pasar(antes).siguio, true);
  const generacion = DB.admin.control_cuentas.generacion_sesiones;
  reconciliarTrasRestaurar(DB);
  assert.equal(DB.admin.control_cuentas.generacion_sesiones, generacion + 1);
  const r = pasar(antes);
  assert.equal(r.siguio, false, "Una sesión del mismo segundo que la restauración tampoco pasa");
  assert.equal(r.status, 401);
  // "Reiniciar": el corte se lee del DB guardado, no de memoria.
  const recargado = JSON.parse(JSON.stringify(DB));
  configurarControlDeSesiones(() => recargado.admin.control_cuentas);
  assert.equal(pasar(antes).siguio, false);
  configurarControlDeSesiones(() => DB.admin.control_cuentas);
  assert.equal(pasar(firmarToken(DB.admin.usuarios[0])).siguio, true, "Entrando de nuevo, la sesión vale");
});

test("cuentas con número guardado como texto se normalizan al arrancar si no chocan con otra", () => {
  const DB = nuevoDB();
  DB.admin.usuarios.push({ id: "40", usuario: "texto", rol_id: 1, activo: true }, { id: 3, usuario: "tres", activo: true },
    { id: "3", usuario: "choca", activo: true });
  prepararControlCuentas(DB);
  assert.equal(DB.admin.usuarios[0].id, 40);
  assert.equal(DB.admin.usuarios[2].id, "3", "Si chocara con otra cuenta no se toca: sigue sin poder entrar");
  assert.equal(DB.admin.control_cuentas.ultimo_id, 40);
});
