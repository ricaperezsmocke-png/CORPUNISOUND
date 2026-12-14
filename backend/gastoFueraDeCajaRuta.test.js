const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gasto-fuera-')), 'datos.sqlite');
process.env.JWT_SECRET = 'gastos-fuera-prueba';
const app = require('./server');
const { crearRol } = require('./roles');
const { sembrarCuentas } = require('./testHelpers');
const { firmarToken } = require('./auth');
const { listarCategorias } = require('./gastosCategorias');
const { fechaLocal } = require('./fechas');
const drive = require('./drive');
let servidor, base, originales;
const tokens = {};
let llamadas = 0;

before(async () => {
  const vecinos = ['ver_gastos', 'registrar_gastos', 'registrar_gasto_caja_fuerte'];
  const propio = 'registrar_gasto_fuera_de_caja';
  const global = 'ver_todas_las_sucursales';
  for (const [nombre, permisos] of Object.entries({
    sinPermiso: [...vecinos, global], sinAlcance: [...vecinos, propio], autorizado: [...vecinos, propio, global],
  })) {
    const rol = crearRol(app.DB, { nombre, permisos, modulos: ['gastos'] });
    const cuenta = { id: 900 + rol.id, rol_id: rol.id, sucursal_id: 3, nombre: 'Victor' };
    sembrarCuentas(app, [cuenta]);
    tokens[nombre] = firmarToken(cuenta);
  }
  originales = [drive.asegurarCarpetaGastosSucursal, drive.subirArchivoADrive];
  drive.asegurarCarpetaGastosSucursal = async () => { llamadas++; return 'carpeta'; };
  drive.subirArchivoADrive = async () => { llamadas++; return { id: 'archivo', webViewLink: 'https://example.test/ticket' }; };
  await new Promise(resolve => { servidor = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${servidor.address().port}`;
});

after(async () => {
  [drive.asegurarCarpetaGastosSucursal, drive.subirArchivoADrive] = originales;
  if (servidor) await new Promise(resolve => servidor.close(resolve));
});

async function enviar(token = tokens.autorizado, ruta = '/fuera-de-caja', extra = {}) {
  const respuesta = await fetch(`${base}/api/gastos${ruta}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({
      categoria_id: listarCategorias(app.DB, {}).find(c => c.nombre === 'Combustible').id,
      concepto: 'Gasolina', monto: 500, forma_pago: 'EFECTIVO', sucursal_id: '1', fecha: '2026-11-15',
      archivo: { nombre_archivo: 'ticket.jpg', tipo_mime: 'image/jpeg', contenido_base64: 'eA==' }, ...extra,
    }),
  });
  const texto = await respuesta.text();
  let cuerpo;
  try { cuerpo = JSON.parse(texto); } catch { cuerpo = texto; }
  return { status: respuesta.status, cuerpo };
}

for (const nombre of ['sinPermiso', 'sinAlcance']) {
  test(`exige permiso propio y alcance global: ${nombre}`, async () => {
    const antes = app.DB.gastos.ultimo_id;
    const llamadasAntes = llamadas;
    const r = await enviar(tokens[nombre]);
    assert.equal(r.status, 403, JSON.stringify(r.cuerpo));
    assert.equal(app.DB.gastos.ultimo_id, antes);
    assert.equal(llamadas, llamadasAntes);
  });
}

test('exige login', async () => {
  assert.equal((await enviar(null)).status, 401);
});

test('con permiso crea en sucursal elegida e ignora origen y caja', async () => {
  const r = await enviar(tokens.autorizado, '/fuera-de-caja', { origen: 'INVALIDO', caja_id: 999 });
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.equal(r.cuerpo.sucursal_id, 1);
  assert.equal(r.cuerpo.fecha, '2026-11-15');
  assert.equal(r.cuerpo.fuera_de_corte, true);
  assert.equal(r.cuerpo.caja_id, null);
  assert.equal(r.cuerpo.origen, null);
});

test('POST normal conserva sucursal del token y fecha de hoy', async () => {
  const hoy = fechaLocal();
  const r = await enviar(tokens.autorizado, '', { fecha: '2026-11-01', fuera_de_corte: true });
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.equal(r.cuerpo.sucursal_id, 3);
  assert.equal(r.cuerpo.fecha, hoy);
  assert.equal(r.cuerpo.fuera_de_corte, undefined);
});

test('pantalla apagada bloquea la ruta', async () => {
  const previo = app.DB.pos.pantallas_caja;
  app.DB.pos.pantallas_caja = { estado: { gastos_caja: false }, historial: [] };
  try {
    const r = await enviar();
    assert.equal(r.status, 409, JSON.stringify(r.cuerpo));
    assert.equal(r.cuerpo.codigo, 'PANTALLA_APAGADA');
  } finally { app.DB.pos.pantallas_caja = previo; }
});

// B2: solo entero positivo como número o texto de solo dígitos; Number() no debe convertir lo demás.
for (const sucursal_id of [true, [3], '0x3', 1.5, '1a']) {
  test(`sucursal no válida rechaza sin guardar: ${JSON.stringify(sucursal_id)}`, async () => {
    const antes = structuredClone(app.DB.gastos);
    const llamadasAntes = llamadas;
    const r = await enviar(tokens.autorizado, '/fuera-de-caja', { sucursal_id });
    assert.equal(r.status, 400, JSON.stringify(r.cuerpo));
    assert.deepEqual(app.DB.gastos, antes);
    assert.equal(llamadas, llamadasAntes);
  });
}

for (const sucursal_id of [1, '1']) {
  test(`sucursal válida se acepta: ${JSON.stringify(sucursal_id)}`, async () => {
    const r = await enviar(tokens.autorizado, '/fuera-de-caja', { sucursal_id });
    assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
    assert.equal(r.cuerpo.sucursal_id, 1);
  });
}
