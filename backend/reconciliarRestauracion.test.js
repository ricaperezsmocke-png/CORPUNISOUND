const { test } = require("node:test");
const assert = require("node:assert");
const { construirDBPrueba } = require("./testHelpers");
const { reconciliarTrasRestaurar, validarAntesDeRestaurar } = require("./reconciliarRestauracion");
const { sembrarCajas } = require("./cajas");
const { esDeLaEraSellada } = require("./corteEpoca");
const { opcionesDeCuenta, crearCuenta } = require("./cuentasBanco");

const listasCuentas = ["cuentas", "movimientos_cuenta", "saldos_banco", "bitacora_cuentas"];
const contadoresCuentas = ["ultimo_id_cuenta", "ultimo_id_movimiento_cuenta", "ultimo_id_saldo_banco"];

test('restaurar respaldo sin cierres los completa', () => {
  const DB = fotoVieja();
  delete DB.gastos.cierres;
  delete DB.gastos.ultimo_id_cierre;
  reconciliarTrasRestaurar(DB);
  assert.deepStrictEqual(DB.gastos.cierres, []);
  assert.strictEqual(DB.gastos.ultimo_id_cierre, 0);
});

test('restaurar conserva cierres existentes e ida y vuelta del respaldo', async () => {
  const { cerrarGastosMes, reabrirGastosMes } = require('./tableroGastosCierres');
  const { crearRespaldo, leerRespaldo, nuevoEstadoRespaldos, COLECCIONES_RESPALDADAS } = require('./respaldos');
  const DB = fotoVieja();
  DB.respaldos = nuevoEstadoRespaldos();
  for (const clave of COLECCIONES_RESPALDADAS) if (DB[clave] === undefined) DB[clave] = {};
  const datos = { sucursal_id: 1, mes: '2026-11', confirmar_sin_gastos: true };
  const usuario = { id: 9, nombre: 'Victor' };
  const ahora = new Date('2026-12-11T18:00:00Z');
  cerrarGastosMes(DB, datos, usuario, ahora);
  reabrirGastosMes(DB, { ...datos, motivo: 'Faltó la renta' }, usuario, ahora);
  const antes = JSON.stringify(DB.gastos);
  const lista = DB.gastos.cierres;
  reconciliarTrasRestaurar(DB);
  assert.strictEqual(DB.gastos.cierres, lista);
  assert.strictEqual(JSON.stringify(DB.gastos), antes);
  let contenido;
  const drive = {
    asegurarCarpetaRespaldos: async () => 'carpeta-local',
    subirArchivoADrive: async (_db, args) => {
      contenido = args.contenidoBuffer;
      return { id: 'copia-local', webViewLink: 'local' };
    },
    descargarArchivoDeDrive: async () => contenido,
    eliminarArchivoDeDrive: async () => {},
  };
  const llave = Buffer.alloc(32, 1);
  const copia = await crearRespaldo(DB, drive, { tipo: 'dia', llave });
  const { foto } = await leerRespaldo(DB, drive, copia.id, llave);
  const restaurada = reconciliarTrasRestaurar(foto.datos).db;
  assert.strictEqual(JSON.stringify(restaurada.gastos), antes);
  assert.strictEqual(restaurada.gastos.cierres.length, 2);
  assert.strictEqual(restaurada.gastos.ultimo_id_cierre, 2);
});

test("restaurar cuentas ausentes o inválidas permite listar y crear sin reiniciar", () => {
  for (const valor of [undefined, null, "inválido", {}]) {
    const DB = fotoVieja();
    DB.cuenta_comun = {};
    for (const clave of [...listasCuentas, ...contadoresCuentas]) DB.cuenta_comun[clave] = valor;
    reconciliarTrasRestaurar(DB);
    for (const clave of listasCuentas) assert.deepStrictEqual(DB.cuenta_comun[clave], []);
    for (const clave of contadoresCuentas) assert.strictEqual(DB.cuenta_comun[clave], 0);
    assert.deepStrictEqual(opcionesDeCuenta(DB), []);
    const cuenta = crearCuenta(DB, { nombre: "Principal", banco: "BBVA", ultimos4: "1234" }, { nombre: "Contador" });
    assert.strictEqual(cuenta.id, 1);
    assert.strictEqual(opcionesDeCuenta(DB)[0].id, cuenta.id);
  }
});

test("restaurar conserva idénticas las listas y contadores de cuentas existentes", () => {
  const DB = fotoVieja();
  DB.cuenta_comun = {};
  for (const clave of listasCuentas) DB.cuenta_comun[clave] = [{ id: 7, nombre: "Conservar" }];
  for (const clave of contadoresCuentas) DB.cuenta_comun[clave] = 7;
  const referencias = { ...DB.cuenta_comun };
  const antes = JSON.stringify(DB.cuenta_comun);
  reconciliarTrasRestaurar(DB);
  assert.strictEqual(JSON.stringify(DB.cuenta_comun), antes);
  for (const clave of listasCuentas) assert.strictEqual(DB.cuenta_comun[clave], referencias[clave]);
});

/**
 * Restaurar reemplaza colecciones enteras con una foto vieja. Estas pruebas
 * cuidan el caso que la auditoria encontro: una foto anterior a las cajas
 * dejaba el sistema sin catalogo y sin marca de agua hasta el siguiente
 * reinicio — con el corte bloqueado, las ventas guardandose sin caja, y la
 * regla vieja de tiempo de vuelta, que es la que deja movimientos que ningun
 * corte reclama.
 */
function fotoVieja() {
  const DB = construirDBPrueba();
  delete DB.pos.cajas;        // el respaldo es anterior a las cajas
  delete DB.pos.corte_epoca;  // y anterior al sellado
  return DB;
}

test("restaurar una foto anterior a las cajas deja las cajas sembradas", () => {
  const { db: DB } = reconciliarTrasRestaurar(fotoVieja());

  assert.ok(Array.isArray(DB.pos.cajas) && DB.pos.cajas.length > 0);
  for (const sucursal of DB.pos.sucursales) {
    const suyas = DB.pos.cajas.filter((c) => c.sucursal_id === sucursal.id);
    assert.strictEqual(suyas.length, 2, `${sucursal.nombre} debe quedar con sus dos cajas`);
    assert.strictEqual(suyas.filter((c) => c.predeterminada).length, 1);
  }
});

test("restaurar una foto sin marca de agua le pone una, para no volver a la regla del reloj", () => {
  const { db: DB } = reconciliarTrasRestaurar(fotoVieja());
  assert.ok(DB.pos.corte_epoca, "sin epoca vuelve la ventana de tiempo y con ella los huecos");
  assert.ok(DB.pos.corte_epoca <= new Date().toISOString());
});

test("restaurar conserva una marca de agua vieja y coherente", () => {
  const DB = fotoVieja();
  const original = "2026-09-01T09:00:00.000Z";
  DB.pos.corte_epoca = original;

  reconciliarTrasRestaurar(DB);

  assert.strictEqual(
    DB.pos.corte_epoca, original,
    "mover la epoca hacia atras volveria a tratar como historicos movimientos ya sellados"
  );
});

test("restaurar reemplaza una marca de agua futura y los movimientos nuevos se rigen por sello", () => {
  const DB = fotoVieja();
  DB.pos.corte_epoca = "2999-01-01T00:00:00.000Z";
  const antes = new Date().toISOString();

  reconciliarTrasRestaurar(DB);

  const despues = new Date().toISOString();
  assert.ok(DB.pos.corte_epoca >= antes, "la epoca corregida debe nacer al restaurar");
  assert.ok(DB.pos.corte_epoca <= despues, "la epoca corregida no puede quedar en el futuro");
  assert.strictEqual(
    esDeLaEraSellada(despues, DB), true,
    "un movimiento nuevo debe entrar a la rama que se rige por corte_id"
  );
});

test("restaurar sigue reconciliando lo que ya reconciliaba", () => {
  const DB = fotoVieja();
  delete DB.pos.tareas_venta;
  const administrador = DB.admin.roles.find((r) => r.nombre === "Administrador");
  administrador.permisos = administrador.permisos.filter((p) => p !== "restaurar_respaldo");

  reconciliarTrasRestaurar(DB);

  assert.ok(Array.isArray(DB.pos.tareas_venta?.tareas), "las tareas de venta se reconstruyen");
  assert.ok(DB.pos.sucursales.some((s) => s.nombre === "CEDIS"), "CEDIS se reconcilia");
  assert.ok(administrador.permisos.includes("restaurar_respaldo"), "los roles se reconcilian");
});

/**
 * Restaurar es la PUERTA DE EMERGENCIA. El arranque puede permitirse morir ante
 * un catalogo de cajas torcido porque existe esta salida; la salida no puede
 * morir por lo mismo, o un solo booleano mal puesto deja la tienda sin sistema
 * y sin manera de recuperarlo. Decision de Victor, 2026-09-04.
 */
test("una foto con dos predeterminadas se repara al restaurar, no se rechaza", () => {
  const DB = construirDBPrueba();
  DB.pos.cajas = sembrarCajas(DB);
  // La foto viene torcida: las dos cajas de Ocosingo marcadas como la de por defecto.
  for (const caja of DB.pos.cajas.filter((c) => c.sucursal_id === 1)) caja.predeterminada = true;

  // No debe lanzar: restaurar es la puerta de emergencia y no se puede cerrar.
  assert.doesNotThrow(() => validarAntesDeRestaurar(DB));

  const { reparaciones } = reconciliarTrasRestaurar(DB);
  const deOcosingo = DB.pos.cajas.filter((c) => c.sucursal_id === 1);
  assert.strictEqual(deOcosingo.filter((c) => c.predeterminada).length, 1);
  assert.strictEqual(deOcosingo.find((c) => c.predeterminada).nombre, "Administrativa");
  assert.ok(reparaciones.some((r) => r.includes("Ocosingo")), `reparaciones: ${reparaciones}`);
});

test("una foto sin ninguna predeterminada tambien se repara", () => {
  const DB = construirDBPrueba();
  DB.pos.cajas = sembrarCajas(DB);
  for (const caja of DB.pos.cajas.filter((c) => c.sucursal_id === 1)) caja.predeterminada = false;

  reconciliarTrasRestaurar(DB);
  const deOcosingo = DB.pos.cajas.filter((c) => c.sucursal_id === 1);
  assert.strictEqual(deOcosingo.filter((c) => c.predeterminada).length, 1);
  assert.strictEqual(deOcosingo.find((c) => c.predeterminada).nombre, "Administrativa");
});

/**
 * Los ids de caja NO se pueden renumerar: las ventas, los abonos, los gastos y
 * los cortes los referencian. Reparar la marca de "predeterminada" es seguro;
 * reasignar ids convertiria el dinero de una caja en dinero de otra.
 */
test("reparar no cambia los ids de las cajas existentes", () => {
  const DB = construirDBPrueba();
  DB.pos.cajas = sembrarCajas(DB);
  const idsAntes = DB.pos.cajas.map((c) => c.id).sort((a, b) => a - b);
  for (const caja of DB.pos.cajas.filter((c) => c.sucursal_id === 1)) caja.predeterminada = true;

  reconciliarTrasRestaurar(DB);

  assert.deepStrictEqual(DB.pos.cajas.map((c) => c.id).sort((a, b) => a - b), idsAntes);
});

test("una foto sana no reporta reparaciones que nadie hizo", () => {
  const DB = construirDBPrueba();
  DB.pos.cajas = sembrarCajas(DB);

  const { reparaciones } = reconciliarTrasRestaurar(DB);

  assert.deepStrictEqual(reparaciones, []);
});

test("restaurar una foto anterior al manual de Cinco Caminos deja las 30 tacticas sembradas", () => {
  const DB = fotoVieja();
  DB.pos.cinco_caminos = { categorias: [], categorias_historial: [] }; // foto previa a P2: sin tacticas
  const { db } = reconciliarTrasRestaurar(DB);

  assert.ok(Array.isArray(db.pos.cinco_caminos.tacticas));
  assert.strictEqual(db.pos.cinco_caminos.tacticas.length, 30);
});

test("restaurar no toca un manual de Cinco Caminos que ya traia correcciones", () => {
  const DB = fotoVieja();
  const corregido = [{ id: 1, titulo: "Corregida a mano", etiquetas: {}, historial: [] }];
  DB.pos.cinco_caminos = { categorias: [], categorias_historial: [], tacticas: corregido };
  const { db } = reconciliarTrasRestaurar(DB);

  assert.deepStrictEqual(db.pos.cinco_caminos.tacticas, corregido);
});

test("el ensayo sobre copia tambien siembra el manual sin tocar la foto original", () => {
  const DB = fotoVieja();
  DB.pos.cinco_caminos = { categorias: [], categorias_historial: [] };
  assert.doesNotThrow(() => validarAntesDeRestaurar(DB));
  assert.strictEqual(DB.pos.cinco_caminos.tacticas, undefined);
});

test("restaurar una foto sin juntas ni compromisos de Cinco Caminos deja arreglos, y no pisa los que ya hay", () => {
  const DB = fotoVieja();
  DB.pos.cinco_caminos = { categorias: [], categorias_historial: [] };
  const { db } = reconciliarTrasRestaurar(DB);
  assert.deepStrictEqual(db.pos.cinco_caminos.juntas, []);
  assert.deepStrictEqual(db.pos.cinco_caminos.compromisos, []);

  const D2 = fotoVieja();
  const juntas = [{ sucursal_id: 1, lunes: "2026-10-19", por_id: 3, en: "x" }];
  D2.pos.cinco_caminos = { categorias: [], categorias_historial: [], juntas };
  assert.deepStrictEqual(reconciliarTrasRestaurar(D2).db.pos.cinco_caminos.juntas, juntas);
});

test("restaurar una foto sin planes del mes deja un arreglo, y no pisa los que ya hay", () => {
  const DB = fotoVieja();
  DB.pos.cinco_caminos = { categorias: [], categorias_historial: [] };
  assert.deepStrictEqual(reconciliarTrasRestaurar(DB).db.pos.cinco_caminos.planes_mes, []);
  const D2 = fotoVieja();
  const planes = [{ id: 1, sucursal_id: 1, mes: "2026-10" }];
  D2.pos.cinco_caminos = { categorias: [], categorias_historial: [], planes_mes: planes };
  assert.deepStrictEqual(reconciliarTrasRestaurar(D2).db.pos.cinco_caminos.planes_mes, planes);
});

test("restaurar una foto sin planes_ia la deja como arreglo vacio", () => {
  const DB = fotoVieja();
  delete DB.pos.planes_ia;
  const { db } = reconciliarTrasRestaurar(DB);
  assert.deepStrictEqual(db.pos.planes_ia, []);
});

test("restaurar una foto con un plan pendiente lo deja fallido y no deja la IA colgada", () => {
  const DB = fotoVieja();
  DB.pos.planes_ia = [{ id: 1, estado: "pendiente" }, { id: 2, estado: "borrador" }];
  const { db } = reconciliarTrasRestaurar(DB);
  assert.strictEqual(db.pos.planes_ia[0].estado, "fallido");
  assert.match(db.pos.planes_ia[0].error, /Interrumpido/);
  assert.strictEqual(db.pos.planes_ia[1].estado, "borrador");
});

test('restaurar una base sin colección de gastos no truena ni la inventa a medias', () => {
  const DB = fotoVieja();
  delete DB.gastos;
  assert.doesNotThrow(() => reconciliarTrasRestaurar(DB));
  assert.strictEqual(DB.gastos, undefined);
});
