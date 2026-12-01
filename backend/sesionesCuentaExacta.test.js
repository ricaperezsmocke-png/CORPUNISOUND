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
// Base temporal propia: la prueba de "reiniciar" guarda y vuelve a cargar de verdad, no copia en memoria.
const BASE = require("node:path").join(require("node:os").tmpdir(), `cuenta-exacta-${process.pid}-${Date.now()}.sqlite`);
process.env.DB_PATH = BASE;

const { test } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const { firmarToken, requiereLogin, configurarRevisionDeCuenta, configurarControlDeSesiones, revisarSesion } = require("./auth");
const { crearUsuario, actualizarUsuario, eliminarUsuario, prepararControlCuentas, cuentaParaSesion } = require("./usuarios");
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
  configurarRevisionDeCuenta((id) => cuentaParaSesion(DB, id));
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

test("cuentas antiguas sin fecha de alta reciben sello al arrancar; otra cuenta antigua en ese número no pasa", () => {
  const DB = nuevoDB();
  DB.admin.usuarios.push({ id: 1, usuario: "victor", rol_id: 1, activo: true });
  instalarRevision(DB);
  const token = firmarToken(DB.admin.usuarios[0]);
  assert.equal(typeof jwt.decode(token).sello, "string");
  assert.equal(pasar(token).siguio, true);
  // Otra cuenta antigua (también sin fecha) queda con el número 1, p. ej. por una restauración: recibe otro sello.
  DB.admin.usuarios[0] = { id: 1, usuario: "otra", rol_id: 1, activo: true };
  prepararControlCuentas(DB);
  assert.equal(pasar(token).siguio, false);
});

test("sesiones emitidas antes del cambio NO valen: no hay forma de saber de qué cuenta son", () => {
  const DB = nuevoDB();
  DB.admin.usuarios.push({ id: 5, usuario: "cajera", rol_id: 3, activo: true, creado_en: "2026-11-01T10:00:00.000Z" },
    { id: 1, usuario: "victor", rol_id: 1, activo: true });
  instalarRevision(DB);
  const firmar = (datos) => jwt.sign(datos, process.env.JWT_SECRET, { expiresIn: "12h" });
  for (const legado of [firmar({ id: 5, nombre: "cajera", rol_id: 3, sucursal_id: 1 }), firmar({ id: 1, nombre: "V", rol_id: 1 }),
    firmar({ id: 5, rol_id: 3, gen: 0 }), firmar({ id: 1, rol_id: 1, sello: null })]) {
    const r = pasar(legado);
    assert.equal(r.siguio, false);
    assert.equal(r.status, 401);
  }
  assert.equal(pasar(firmarToken(DB.admin.usuarios[0])).siguio, true, "Entrando de nuevo, la cajera sí pasa");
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

test("un número reciclado ANTES de publicar tampoco deja pasar la sesión vieja de la cuenta borrada", () => {
  const DB = nuevoDB();
  // La cuenta 2 se borró antes del cambio y otra quedó con su número: al arrancar, la nueva ya está en la lista.
  DB.admin.usuarios.push({ id: 1, usuario: "victor", rol_id: 1, activo: true },
    { id: 2, usuario: "sustituta", rol_id: 1, activo: true, creado_en: "2026-11-30T09:00:00.000Z" });
  instalarRevision(DB);
  const deLaBorrada = jwt.sign({ id: 2, nombre: "borrada", rol_id: 3, sucursal_id: 1 }, process.env.JWT_SECRET, { expiresIn: "12h" });
  assert.equal(pasar(deLaBorrada).siguio, false);
});

test("el contador de la versión anterior de este arreglo se suma y no se pierde", async () => {
  const DB = nuevoDB();
  DB.admin.usuarios.push({ id: 1, usuario: "victor", activo: true });
  DB.admin.ultimo_usuario_id = 40;
  prepararControlCuentas(DB);
  assert.equal(DB.admin.ultimo_usuario_id, undefined);
  assert.equal((await crearUsuario(DB, datosAlta("nueva"))).id, 41);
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
  // "Reiniciar": se guarda en la base real (SQLite) y se vuelve a cargar; el corte no vive en memoria.
  // persistencia imprime un aviso con emoji al cargarse; junto con otros archivos, Node 20 rompe el canal del
  // ejecutor de pruebas ("Unable to deserialize cloned data", lo mismo que tumba sicarRutas.test.js). Se calla aquí.
  const avisar = console.log;
  console.log = () => {};
  let persistencia;
  try { persistencia = require("./persistencia"); } finally { console.log = avisar; }
  persistencia.guardar(DB);
  const recargado = persistencia.cargar();
  assert.equal(recargado.admin.control_cuentas.generacion_sesiones, generacion + 1);
  // Los dos lectores del arranque se reconectan al estado RECARGADO, como en un reinicio real.
  configurarControlDeSesiones(() => recargado.admin.control_cuentas);
  configurarRevisionDeCuenta((id) => cuentaParaSesion(recargado, id));
  assert.equal(pasar(antes).siguio, false);
  assert.equal(pasar(firmarToken(recargado.admin.usuarios[0])).siguio, true, "Tras reiniciar, entrar de nuevo funciona");
  instalarRevision(DB);
  assert.equal(pasar(firmarToken(DB.admin.usuarios[0])).siguio, true, "Entrando de nuevo, la sesión vale");
});

test("cuentas con número guardado como texto se normalizan al arrancar si no chocan con otra", () => {
  const DB = nuevoDB();
  DB.admin.usuarios.push({ id: "40", usuario: "texto", rol_id: 1, activo: true }, { id: 3, usuario: "tres", activo: true },
    { id: "3", usuario: "choca", activo: true });
  prepararControlCuentas(DB);
  assert.equal(DB.admin.usuarios[0].id, 40);
  assert.equal(DB.admin.usuarios[2].id, "3", "Si chocara con otra cuenta no se toca");
  assert.equal(DB.admin.control_cuentas.ultimo_id, 40);
});

test("número ambiguo (texto que choca con otra cuenta): ni entra ni deja pasar a nadie con ese número", () => {
  const DB = nuevoDB();
  DB.admin.usuarios.push({ id: 3, usuario: "admin", rol_id: 1, activo: true },
    { id: "3", usuario: "cajera", rol_id: 3, activo: true });
  instalarRevision(DB);
  assert.equal(pasar(firmarToken(DB.admin.usuarios[1])).siguio, false, "La sesión de la cajera no pasa");
  assert.equal(pasar(firmarToken({ id: "3abc", rol_id: 1 })).siguio, false, "Un número que no es entero no pasa");
  const delAdmin = firmarToken(DB.admin.usuarios[0]);
  assert.equal(pasar(delAdmin).siguio, false, "Con dos cuentas en el número 3 no se sabe a cuál pertenece la sesión");
  DB.admin.usuarios.splice(1, 1);
  assert.equal(pasar(delAdmin).siguio, true, "Resuelto el choque, el administrador vuelve a entrar");
});

test("dos cuentas antiguas en el mismo número: borrar una no deja que su sesión pase como la otra", () => {
  const DB = nuevoDB();
  DB.admin.usuarios.push({ id: 3, usuario: "admin", rol_id: 1, activo: true }, { id: "3", usuario: "cajera", rol_id: 3, activo: true });
  instalarRevision(DB);
  const deLaCajera = firmarToken(DB.admin.usuarios[1]);
  const delAdmin = firmarToken(DB.admin.usuarios[0]);
  DB.admin.usuarios.splice(1, 1); // se borra la cajera
  prepararControlCuentas(DB); // "reinicio"
  assert.equal(pasar(deLaCajera).siguio, false, "La sesión de la cajera no hereda al administrador");
  assert.equal(pasar(delAdmin).siguio, true);
});

test("un inicio de sesión que firma con la cuenta de la base anterior a una restauración no pasa", () => {
  const DB = nuevoDB();
  DB.admin.usuarios.push({ id: 4, usuario: "antes", rol_id: 3, activo: true });
  instalarRevision(DB);
  const registroViejo = { ...DB.admin.usuarios[0] };
  // Mientras se verificaba la contraseña, se restauró una foto donde el número 4 es otra cuenta.
  DB.admin.usuarios[0] = { id: 4, usuario: "despues", rol_id: 1, activo: true };
  reconciliarTrasRestaurar(DB);
  const r = pasar(firmarToken(registroViejo));
  assert.equal(r.siguio, false, "Firmada con la generación nueva, pero el sello es de otra cuenta");
});

test("la lista de personal y el alta no exponen el sello", async () => {
  const DB = nuevoDB();
  const nueva = await crearUsuario(DB, datosAlta("ana"));
  assert.equal("sello" in nueva, false);
  assert.equal(typeof DB.admin.usuarios.at(-1).sello, "string");
  assert.equal(require("./usuarios").listarUsuarios(DB).some((u) => "sello" in u), false);
});

test("un alta que esperaba mientras se restauró un respaldo se rechaza y no queda firmada por otra persona", async () => {
  const DB = nuevoDB();
  DB.admin.usuarios.push({ id: 1, usuario: "ana", nombre: "Ana", rol_id: 1, activo: true });
  instalarRevision(DB);
  const { sello } = DB.admin.usuarios[0];
  const autor = { id: 1, nombre: "Ana", sello, gen: DB.admin.control_cuentas.generacion_sesiones };
  const pendiente = crearUsuario(DB, datosAlta("nueva"), autor);
  // Mientras se calcula la contraseña, se restaura una foto donde el número 1 es Beatriz.
  DB.admin.usuarios[0] = { id: 1, usuario: "beatriz", nombre: "Beatriz", rol_id: 1, activo: true };
  reconciliarTrasRestaurar(DB);
  await assert.rejects(pendiente, /se restauró/);
  assert.equal(DB.admin.usuarios.some((u) => u.usuario === "nueva"), false);
});

test("cambiar una contraseña mientras se restauró un respaldo no la escribe en otra cuenta", async () => {
  const DB = nuevoDB();
  DB.admin.usuarios.push({ id: 1, usuario: "victor", rol_id: 1, activo: true, password_hash: "h-victor" },
    { id: 5, usuario: "cajera", rol_id: 3, activo: true, password_hash: "h-cajera" });
  instalarRevision(DB);
  const v = DB.admin.usuarios[0];
  const autor = { id: 1, sello: v.sello, gen: DB.admin.control_cuentas.generacion_sesiones };
  const pendiente = actualizarUsuario(DB, 5, { password: "nueva123" }, autor);
  // La foto restaurada trae las cuentas en otro orden y una cuenta distinta donde estaba la cajera.
  DB.admin.usuarios = [{ id: 9, usuario: "otra", rol_id: 1, activo: true, password_hash: "h-otra" }, v,
    { id: 5, usuario: "cajera", rol_id: 3, activo: true, password_hash: "h-cajera" }];
  reconciliarTrasRestaurar(DB);
  await assert.rejects(pendiente, /se restauró/);
  assert.deepEqual(DB.admin.usuarios.map((u) => u.password_hash), ["h-otra", "h-victor", "h-cajera"]);
});

test("sin restauración, cambiar la contraseña la escribe en la cuenta correcta aunque la lista cambie de orden", async () => {
  const DB = nuevoDB();
  DB.admin.usuarios.push({ id: 1, usuario: "victor", rol_id: 1, activo: true, password_hash: "h1" },
    { id: 5, usuario: "cajera", rol_id: 3, activo: true, password_hash: "h5" });
  prepararControlCuentas(DB);
  assert.equal(typeof DB.admin.usuarios[1].sello, "string", "La cuenta sí tiene sello internamente");
  const pendiente = actualizarUsuario(DB, 5, { password: "nueva123" });
  DB.admin.usuarios.reverse();
  const r = await pendiente;
  assert.equal("sello" in r, false, "La respuesta de la edición no expone el sello");
  assert.equal(DB.admin.usuarios.find((u) => u.id === 1).password_hash, "h1");
  assert.notEqual(DB.admin.usuarios.find((u) => u.id === 5).password_hash, "h5");
});
