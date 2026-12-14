const test = require('node:test');
const assert = require('node:assert/strict');
const { cerrarGastosMes, reabrirGastosMes } = require('./tableroGastosCierres');
const calculo = () => require('./tableroGastosNeta');
const mes = '2026-11';
const ahora = new Date('2026-12-14T18:00:00Z');
const usuario = { id: 1, nombre: 'Victor' };

function prepararDB(montos = [[1, '1250.50'], [6, '1000.01']]) {
  const DB = {
    pos: { sucursales: [1, 2, 3, 4, 5, 6, 7].map(id => ({ id, nombre: `Tienda ${id}` })) },
    gastos: { categorias: [], cierres: [], ultimo_id_cierre: 0, gastos: montos.map(([sucursal_id, monto], i) => ({
      id: i + 1, sucursal_id, monto, fecha: `${mes}-15`, estatus: 'activo',
    })) },
  };
  for (const sucursal_id of [1, 2, 3, 4, 6, 7]) {
    cerrarGastosMes(DB, { sucursal_id, mes, confirmar_sin_gastos: true }, usuario, ahora);
  }
  return DB;
}

function ventas(id = 1, estado = 'completa', utilidad_centavos = '500000') {
  return { mes, tiendas: [{ sucursal_id: id, estado: 'con_datos', utilidad: { estado, utilidad_centavos } }],
    total: { utilidad: { estado: 'completa', utilidad_centavos: '2000000' } } };
}

function combinar(DB, v = ventas(), reloj = ahora) {
  const { consultarGastosMes, agregarUtilidadNeta } = calculo();
  return agregarUtilidadNeta(v, consultarGastosMes(DB, { mes, ahora: reloj }));
}

test('neta completa con todo cerrado', () => {
  const DB = prepararDB();
  const v = ventas();
  const antes = structuredClone({ DB, v });
  const r = combinar(DB, v);
  assert.deepEqual(r.tiendas[0].neta, {
    estado: 'completa', utilidad_neta_centavos: '349949', rotulo: 'Utilidad neta (con IVA en ventas y costo)',
  });
  assert.equal(calculo().AVISO_GASTOS, 'Los gastos van tal como se capturaron (con o sin IVA según el comprobante).');
  assert.equal(calculo().ROTULO_NETA, r.tiendas[0].neta.rotulo);
  assert.deepEqual(r.gastos.tiendas[0].cierre, { estado: 'cerrado', por: 'Victor', en: ahora.toISOString(), motivo: null });
  assert.deepEqual({ DB, v }, antes);
  assert.doesNotThrow(() => JSON.stringify(r));
});

test('neta pendiente si tienda o cedis abiertos', () => {
  for (const sucursal_id of [1, 6]) {
    const DB = prepararDB();
    reabrirGastosMes(DB, { sucursal_id, mes, motivo: 'Falta renta' }, usuario, ahora);
    const r = combinar(DB, ventas(1, 'incompleta', '300000'));
    assert.equal(r.tiendas[0].neta.estado, 'pendiente_gastos');
    assert.equal(r.tiendas[0].neta.utilidad_neta_centavos, null);
    assert.equal(r.total.neta.utilidad_neta_centavos, null);
  }
});

test('innotec no depende del cedis', () => {
  const DB = prepararDB();
  reabrirGastosMes(DB, { sucursal_id: 6, mes, motivo: 'Falta renta' }, usuario, ahora);
  const r = combinar(DB, ventas(7));
  assert.equal(r.tiendas[0].neta.estado, 'completa');
  assert.equal(r.tiendas[0].neta.utilidad_neta_centavos, '500000');
  assert.equal(r.gastos.tiendas.find(t => t.sucursal_id === 7).parte_cedis_centavos, '0');
});

test('neta pendiente de costos con bruta incompleta', () => {
  for (const estado of ['incompleta', 'sin_costos', 'sin_detalle', 'desconocido']) {
    const v = ventas(1, estado, '300000');
    v.total.utilidad.estado = estado;
    const r = combinar(prepararDB(), v);
    for (const neta of [r.tiendas[0].neta, r.total.neta]) {
      assert.equal(neta.estado, 'pendiente_costos');
      assert.equal(neta.utilidad_neta_centavos, null);
    }
  }
});

test('mes en curso siempre pendiente y usa fecha local', () => {
  // Aún es noviembre en México, aunque UTC ya marca diciembre; cierres restaurados no habilitan cifra.
  const r = combinar(prepararDB(), ventas(), new Date('2026-12-01T02:00:00Z'));
  assert.equal(r.gastos.cierre_permitido, false);
  assert.equal(r.gastos.parcial, true);
  assert.equal(r.tiendas[0].neta.estado, 'pendiente_gastos');
  assert.equal(r.total.neta.utilidad_neta_centavos, null);
  assert.equal(combinar(prepararDB(), ventas(), new Date('2026-12-01T06:00:00Z')).gastos.cierre_permitido, true);
  assert.equal(combinar(prepararDB(), ventas(), new Date('2026-10-15T18:00:00Z')).gastos.cierre_permitido, false);
});

test('total resta todos los gastos y no cambia con el reparto', () => {
  const montos = [[1, 1000], [2, 1000], [3, 1000], [4, 1000], [6, '1000.01']];
  const r = combinar(prepararDB(montos));
  assert.equal(r.total.neta.estado, 'completa');
  assert.equal(r.total.neta.utilidad_neta_centavos, '1499999');
  assert.equal(r.gastos.tiendas.reduce((s, t) => s + BigInt(t.parte_cedis_centavos), 0n), 100001n);
  assert.deepEqual(r.gastos.cedis.repartido_entre, [1, 2, 3, 4]);
  const conVirtual = combinar(prepararDB([...montos, [5, 100], [7, 200]]));
  assert.equal(conVirtual.total.neta.utilidad_neta_centavos, '1469999');
  assert.equal(conVirtual.gastos.total.estado_cierres, 'completo');
});

test('cedis y virtuales no tienen neta propia', () => {
  for (const id of [6, 5]) {
    const r = combinar(prepararDB(), ventas(id));
    assert.equal(r.tiendas[0].neta.estado, 'no_aplica');
    assert.equal(r.tiendas[0].neta.utilidad_neta_centavos, null);
  }
});

test('sin ventas con datos resta gastos; sin datos nunca inventa cero', () => {
  const v = ventas(1, 'sin_ventas', null);
  assert.equal(combinar(prepararDB(), v).tiendas[0].neta.utilidad_neta_centavos, '-150051');
  v.tiendas[0].estado = 'sin_datos';
  v.total.utilidad.estado = 'sin_datos';
  const r = combinar(prepararDB(), v);
  for (const neta of [r.tiendas[0].neta, r.total.neta]) {
    assert.equal(neta.estado, 'sin_datos');
    assert.equal(neta.utilidad_neta_centavos, null);
  }
  assert.equal(combinar(prepararDB(), { mes, tiendas: [], total: null }).total, null);
});

test('cierre desfasado y cierre faltante mantienen pendiente', () => {
  const DB = prepararDB();
  DB.gastos.gastos[0].monto = 1300;
  const r = combinar(DB);
  assert.equal(r.gastos.tiendas[0].cierre.estado, 'desfasado');
  assert.deepEqual(r.gastos.total.pendientes, [1]);
  assert.equal(r.tiendas[0].neta.estado, 'pendiente_gastos');
  assert.equal(r.total.neta.utilidad_neta_centavos, null);
  const sinFila = combinar(prepararDB(), ventas(99));
  assert.equal(sinFila.tiendas[0].neta.estado, 'pendiente_gastos');
});

test('consulta incluye gastos virtuales y desconocidos y respeta altas', () => {
  const DB = prepararDB([[1, '9007199254740993.01'], [5, '0.01'], [99, '0.02']]);
  DB.pos.sucursales.push({ id: 8, fecha_alta: '2026-12-01' }, { id: 9, fecha_alta: '2026-11-30' });
  const r = combinar(DB);
  assert.deepEqual(r.gastos.tiendas.map(t => t.sucursal_id), [1, 2, 3, 4, 5, 6, 7, 9, 99]);
  assert.deepEqual(r.gastos.total.pendientes, [9, 99]);
  assert.equal(r.gastos.total.gastos_centavos, '900719925474099304');
  assert.deepEqual(r.gastos.tiendas[0].grupos, [{ grupo_id: null, nombre: 'Sin grupo', centavos: '900719925474099301' }]);
  assert.equal(r.gastos.tiendas[0].numero_gastos, 1);
  assert.equal(r.tiendas[0].neta.utilidad_neta_centavos, '-900719925473599301');
});

test('estado de gastos exige cierres explícitos', () => {
  const { estadoGastosTienda } = calculo();
  for (const cierreTienda of ['abierto', 'desfasado', undefined]) {
    assert.equal(estadoGastosTienda({ cierreTienda, cierreCedis: 'cerrado', recibeReparto: false }), 'pendiente');
  }
  assert.equal(estadoGastosTienda({ cierreTienda: 'cerrado', cierreCedis: 'abierto', recibeReparto: false }), 'cerrados');
  assert.equal(estadoGastosTienda({ cierreTienda: 'cerrado', cierreCedis: 'desfasado', recibeReparto: true }), 'pendiente');
});

// Revisión 2026-12-14: si a alguna tienda le faltan ventas SICAR, el total no es «pendiente de costos» sino «sin datos».
test('total con alguna tienda sin datos de ventas queda sin_datos, nunca cifra', () => {
  const v = ventas();
  v.total = { tiendas_sin_datos: [2], utilidad: { estado: 'incompleta', utilidad_centavos: '1500000' } };
  const r = combinar(prepararDB(), v);
  assert.equal(r.total.neta.estado, 'sin_datos');
  assert.equal(r.total.neta.utilidad_neta_centavos, null);
  v.total = { tiendas_sin_datos: [], utilidad: { estado: 'completa', utilidad_centavos: '2000000' } };
  assert.equal(combinar(prepararDB(), v).total.neta.estado, 'completa');
  // Mes en curso: aunque los gastos sigan abiertos, la falta de ventas se dice primero.
  v.total = { tiendas_sin_datos: ['3'], utilidad: { estado: 'completa', utilidad_centavos: '2000000' } };
  assert.equal(combinar(prepararDB(), v, new Date('2026-11-20T18:00:00Z')).total.neta.estado, 'sin_datos');
});
