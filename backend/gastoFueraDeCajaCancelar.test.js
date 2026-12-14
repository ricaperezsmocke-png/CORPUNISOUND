const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Revisión 2026-12-14 (decisión de Victor): cancelar un gasto registrado fuera de caja exige, además de cancelar_gastos,
// el permiso registrar_gasto_fuera_de_caja y alcance global, los dos resueltos del TOKEN. Los gastos normales, igual que antes.
process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gasto-fuera-cancelar-')), 'datos.sqlite');
process.env.JWT_SECRET = 'gastos-fuera-cancelar-prueba';
const app = require('./server');
const { crearRol } = require('./roles');
const { sembrarCuentas } = require('./testHelpers');
const { firmarToken } = require('./auth');
const { listarCategorias } = require('./gastosCategorias');
const drive = require('./drive');
let servidor, base, originales;
const tokens = {};
const MENSAJE = 'Este gasto se registró fuera de caja: solo quien tiene permiso de gastos fuera de caja y ve todas las sucursales puede cancelarlo.';

before(async () => {
  const vecinos = ['ver_gastos', 'registrar_gastos', 'cancelar_gastos', 'registrar_gasto_caja_fuerte'];
  const propio = 'registrar_gasto_fuera_de_caja';
  const global = 'ver_todas_las_sucursales';
  for (const [nombre, permisos] of Object.entries({
    gerente: vecinos, sinGlobal: [...vecinos, propio], sinCancelar: ['ver_gastos', propio, global],
    globalSinPropio: [...vecinos, global], autorizado: [...vecinos, propio, global],
  })) {
    const rol = crearRol(app.DB, { nombre, permisos, modulos: ['gastos'] });
    const cuenta = { id: 950 + rol.id, rol_id: rol.id, sucursal_id: 1, nombre: 'Prueba' };
    sembrarCuentas(app, [cuenta]);
    tokens[nombre] = firmarToken(cuenta);
  }
  originales = [drive.asegurarCarpetaGastosSucursal, drive.subirArchivoADrive];
  drive.asegurarCarpetaGastosSucursal = async () => 'carpeta';
  drive.subirArchivoADrive = async () => ({ id: 'archivo', webViewLink: 'https://example.test/ticket' });
  await new Promise(resolve => { servidor = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${servidor.address().port}`;
});

after(async () => {
  [drive.asegurarCarpetaGastosSucursal, drive.subirArchivoADrive] = originales;
  if (servidor) await new Promise(resolve => servidor.close(resolve));
});

async function pedir(metodo, ruta, token, cuerpo) {
  const respuesta = await fetch(`${base}/api/gastos${ruta}`, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(cuerpo),
  });
  const texto = await respuesta.text();
  let datos;
  try { datos = JSON.parse(texto); } catch { datos = texto; }
  return { status: respuesta.status, cuerpo: datos };
}

async function gastoFueraDeCaja() {
  const r = await pedir('POST', '/fuera-de-caja', tokens.autorizado, {
    categoria_id: listarCategorias(app.DB, {}).find(c => c.nombre === 'Combustible').id,
    concepto: 'Renta pasada', monto: 500, forma_pago: 'EFECTIVO', sucursal_id: 1, fecha: '2026-11-15',
    archivo: { nombre_archivo: 'ticket.jpg', tipo_mime: 'image/jpeg', contenido_base64: 'eA==' },
  });
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.equal(r.cuerpo.fuera_de_corte, true);
  return r.cuerpo.id;
}

// Gasto normal de la tienda 1: copia del anterior sin la marca fuera_de_corte.
function gastoNormal(idBase) {
  const original = app.DB.gastos.gastos.find(g => g.id === idBase);
  const id = Math.max(...app.DB.gastos.gastos.map(g => g.id)) + 1;
  const copia = { ...structuredClone(original), id, folio: `GAS-N${id}`, caja_id: 1, origen: 'CAJON', estatus: 'activo' };
  delete copia.fuera_de_corte;
  app.DB.gastos.gastos.push(copia);
  return id;
}

const cancelar = (id, token, extra = '') => pedir('PUT', `/${id}/cancelar${extra}`, token, { motivo: 'Capturado dos veces' });
const buscar = id => app.DB.gastos.gastos.find(g => g.id === id);

for (const nombre of ['gerente', 'sinGlobal', 'globalSinPropio']) {
  test(`fuera de caja: ${nombre} recibe 403 y el gasto sigue activo sin movimiento nuevo`, async () => {
    const id = await gastoFueraDeCaja();
    const antes = structuredClone(buscar(id));
    const movimientos = structuredClone(app.DB.gastos.gasto_movimientos);
    // Ni el cuerpo ni ?sucursal_id conceden alcance: solo el token cuenta.
    const r = await cancelar(id, tokens[nombre], '?sucursal_id=todas&ver_todas=1');
    assert.equal(r.status, 403, JSON.stringify(r.cuerpo));
    assert.equal(r.cuerpo.error, MENSAJE);
    assert.deepEqual(buscar(id), antes);
    assert.equal(buscar(id).estatus, 'activo');
    assert.deepEqual(app.DB.gastos.gasto_movimientos, movimientos);
  });
}

test('fuera de caja: sin cancelar_gastos sigue bloqueado por el permiso base', async () => {
  const id = await gastoFueraDeCaja();
  const r = await cancelar(id, tokens.sinCancelar);
  assert.equal(r.status, 403, JSON.stringify(r.cuerpo));
  assert.equal(buscar(id).estatus, 'activo');
});

test('fuera de caja: con cancelar_gastos, permiso especial y alcance global se cancela', async () => {
  const id = await gastoFueraDeCaja();
  const r = await cancelar(id, tokens.autorizado);
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.equal(buscar(id).estatus, 'cancelado');
  assert.equal(buscar(id).motivo_cancelacion, 'Capturado dos veces');
});

test('gasto normal: el gerente con solo cancelar_gastos lo cancela como antes', async () => {
  const id = gastoNormal(await gastoFueraDeCaja());
  const r = await cancelar(id, tokens.gerente);
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.equal(buscar(id).estatus, 'cancelado');
});

test('gasto normal: un motivo vacío sigue siendo 400', async () => {
  const id = gastoNormal(await gastoFueraDeCaja());
  const r = await pedir('PUT', `/${id}/cancelar`, tokens.gerente, { motivo: '  ' });
  assert.equal(r.status, 400, JSON.stringify(r.cuerpo));
  assert.equal(buscar(id).estatus, 'activo');
});
