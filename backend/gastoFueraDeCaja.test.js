const { test } = require('node:test');
const assert = require('node:assert/strict');
const { construirDBPrueba } = require('./testHelpers');
const { listarCategorias } = require('./gastosCategorias');
const { crearGasto, corregirOrigenGasto, gastosEfectivoDelTurno, gastosEfectivoDelTurnoLista } = require('./gastos');
const { calcularCorteEnCurso } = require('./cortes');
const { sembrarCajas } = require('./cajas');
const { cerrarGastosMes } = require('./tableroGastosCierres');

const ahora = new Date('2026-12-15T02:00:00.000Z'); // En México todavía es 14.
const usuario = { id: 1, nombre: 'Victor' };
function preparar() {
  const DB = construirDBPrueba();
  DB.pos.ventas = [];
  sembrarCajas(DB);
  const llamadas = [];
  const drive = {
    asegurarCarpetaGastosSucursal: async () => { llamadas.push('carpeta'); return 'carpeta'; },
    subirArchivoADrive: async () => { llamadas.push('archivo'); return { id: 'archivo', webViewLink: 'https://example.test/ticket' }; },
  };
  const datos = {
    categoria_id: listarCategorias(DB, {}).find(c => c.nombre === 'Combustible').id,
    concepto: 'Gasolina', monto: 500, forma_pago: 'EFECTIVO', origen: 'CAJON',
    archivo: { nombre_archivo: 'ticket.jpg', tipo_mime: 'image/jpeg', contenido_base64: 'eA==' },
  };
  const crear = (fecha = '2026-11-15', sucursal = '1', extra = {}) =>
    crearGasto(DB, { ...datos, ...extra }, sucursal, usuario, drive, 999, { fueraDeCaja: { fecha }, ahora });
  return { DB, datos, drive, llamadas, crear };
}

test('fuera de caja no entra al corte abierto y el normal sigue restando', async () => {
  const { DB, datos, drive, crear } = preparar();
  const fuera = await crear();
  const caja = DB.pos.cajas.find(c => c.sucursal_id === 1 && c.predeterminada);
  assert.equal(gastosEfectivoDelTurno(DB, 1, null, caja), 0);
  assert.deepEqual(gastosEfectivoDelTurnoLista(DB, 1, null, caja), []);
  const corte = calcularCorteEnCurso(DB, 1, caja.id, true);
  assert.equal(corte.calculado.EFECTIVO, 0);
  assert.deepEqual(corte.movimientos_incluidos.gastos, []);
  const normal = await crearGasto(DB, { ...datos, monto: 100 }, 1, usuario, drive, caja.id, { ahora });
  assert.equal(normal.folio, 'GA-0002');
  assert.equal(normal.fuera_de_corte, undefined);
  assert.equal(gastosEfectivoDelTurno(DB, 1, null, caja), 100);
  assert.equal(calcularCorteEnCurso(DB, 1, caja.id).calculado.EFECTIVO, -100);
  assert.equal(fuera.corte_id, null);
});

test('guarda fecha elegida, marca, origen nulo y bitácora', async () => {
  const { DB, crear } = preparar();
  const g = await crear('2026-11-15', '1', { origen: 'INVALIDO', caja_id: 999 });
  assert.equal(g.fecha, '2026-11-15');
  assert.equal(g.fecha_hora, ahora.toISOString());
  assert.equal(g.caja_id, null);
  assert.equal(g.origen, null);
  assert.equal(g.sucursal_id, 1);
  assert.equal(g.fuera_de_corte, true);
  assert.equal(g.folio, 'GA-0001');
  assert.equal(DB.gastos.gasto_movimientos[0].descripcion,
    'Registrado fuera de caja con fecha 2026-11-15 por Victor; no entra a ningún corte');
});

for (const fecha of ['2026-12-15', '2024-11-30', '2024-12-13', '2026-02-30', '2026-2-03', '', null, undefined]) {
  test(`fecha inválida o fuera de ventana: ${fecha}`, async () => {
    const { DB, datos, drive, llamadas } = preparar();
    await assert.rejects(crearGasto(DB, datos, 1, usuario, drive, null, { fueraDeCaja: { fecha }, ahora }), /fecha/i);
    assert.equal(DB.gastos.ultimo_id, 0);
    assert.deepEqual(llamadas, []);
    assert.deepEqual(DB.gastos.gastos, []);
  });
}

for (const fecha of ['2024-12-14', '2026-12-14']) {
  test(`acepta límite local inclusivo ${fecha}`, async () => {
    const { crear } = preparar();
    assert.equal((await crear(fecha)).fecha, fecha);
  });
}

for (const sucursal of [5, 99, 1.5, null, '', 0, -1, 'no']) {
  test(`rechaza sucursal inválida o virtual ${sucursal}`, async () => {
    const { DB, crear, llamadas } = preparar();
    await assert.rejects(crear('2026-11-15', sucursal), /sucursal/i);
    assert.equal(DB.gastos.ultimo_id, 0);
    assert.deepEqual(llamadas, []);
  });
}

for (const forma_pago of ['EFECTIVO', 'TRANSFERENCIA', 'TARJETA']) {
  test(`CEDIS acepta ${forma_pago} sin caja`, async () => {
    const { crear } = preparar();
    const g = await crear('2026-11-15', '6', { forma_pago, origen: 'CAJA_FUERTE' });
    assert.equal(g.sucursal_id, 6);
    assert.equal(g.caja_id, null);
    assert.equal(g.origen, null);
  });
}

test('mes elegido cerrado rechaza antes de folio y Drive', async () => {
  const { DB, crear, llamadas } = preparar();
  cerrarGastosMes(DB, { sucursal_id: 1, mes: '2026-11', confirmar_sin_gastos: true }, usuario, ahora);
  await assert.rejects(crear(), /2026-11.*ya están cerrados/);
  assert.equal(DB.gastos.ultimo_id, 0);
  assert.deepEqual(llamadas, []);
});

test('comprobante obligatorio también fuera de caja', async () => {
  const { DB, crear, llamadas } = preparar();
  await assert.rejects(crear('2026-11-15', 1, { archivo: null }), /comprobante es obligatorio/);
  assert.equal(DB.gastos.ultimo_id, 0);
  assert.deepEqual(llamadas, []);
});

test('origen no se corrige', async () => {
  const { DB, crear } = preparar();
  const g = await crear();
  const antes = JSON.stringify(DB.gastos);
  assert.throws(() => corregirOrigenGasto(DB, g.id, { origen: 'CAJON' }, usuario, { verTodas: true }),
    /Este gasto se registró fuera de caja: no tiene origen de caja que corregir/);
  assert.equal(JSON.stringify(DB.gastos), antes);
});
