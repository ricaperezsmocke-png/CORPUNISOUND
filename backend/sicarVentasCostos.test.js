const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('./sicarRepositorio');
const { evaluarCostoVenta } = require('./sicarVentasCostos');

const costoActual = (cambios = {}) => ({
  estado: 'disponible', pre_compra_prom: '100.000', precio_compra: '80.000',
  impuestos: [{ tasa: '16', tras: 1, status: 1, tipo_factor: 'Tasa' }],
  capturado_en: '2026-12-10T18:00:00Z', ...cambios,
});
const evaluar = (cambios = {}) => evaluarCostoVenta({
  fechaLocalVenta: '2026-12-10T12:00:00', costo: costoActual(), agenteConCostos: true,
  recibidoEn: '2026-12-12T18:00:00Z', ahora: new Date('2026-12-13T18:00:00Z'), ...cambios,
});
function esperarMotivo(resultado, motivo, captura = '2026-12-10T18:00:00Z') {
  assert.deepEqual(resultado, {
    costo_unitario_centavos: null, fuente: null, criterio: null,
    costo_capturado_en: captura, congelado_en: null, motivo,
  });
}

test('T2: normaliza con IVA y motivos', () => {
  assert.deepEqual(evaluar(), {
    costo_unitario_centavos: '11600', fuente: 'promedio', criterio: 'sicar4-sin-iva-v1',
    costo_capturado_en: '2026-12-10T18:00:00Z', congelado_en: '2026-12-13T18:00:00.000Z', motivo: null,
  });
  const ultima = evaluar({ costo: costoActual({ pre_compra_prom: '0.000' }) });
  assert.equal(ultima.costo_unitario_centavos, '9280');
  assert.equal(ultima.fuente, 'ultima');
  esperarMotivo(evaluar({ costo: costoActual({ pre_compra_prom: '0', precio_compra: '0' }) }), 'articulo_sin_costo');
  esperarMotivo(evaluar({ costo: costoActual({ impuestos: null }) }), 'iva_pendiente');
  esperarMotivo(evaluar({ costo: null, agenteConCostos: false }), 'sin_costo_agente', null);
  esperarMotivo(evaluar({ costo: null }), 'articulo_sin_costo', null);
  esperarMotivo(evaluar({ costo: costoActual({ estado: 'sin_costo', capturado_en: null }) }), 'articulo_sin_costo', null);
});

test('T2: ventana exacta inclusiva y venta vieja', () => {
  for (const capturado_en of ['2026-12-09T06:00:00Z', '2026-12-11T18:00:00Z']) {
    assert.equal(evaluar({ costo: costoActual({ capturado_en }) }).costo_unitario_centavos, '11600');
  }
  for (const capturado_en of ['2026-12-09T05:59:59.999Z', '2026-12-11T18:00:00.001Z']) {
    esperarMotivo(evaluar({ costo: costoActual({ capturado_en }) }), 'costo_no_es_del_dia', capturado_en);
  }
  esperarMotivo(evaluar({ fechaLocalVenta: '2026-11-10T12:00:00' }), 'costo_no_es_del_dia');
});

test('T2: fechas no utilizables fallan cerrando sin recurrir a hoy', () => {
  for (const capturado_en of [null, '', 'invalida', '2026-12-10T18:00:00', '2026-02-30T18:00:00Z']) {
    esperarMotivo(evaluar({ costo: costoActual({ capturado_en }) }), 'costo_no_es_del_dia', capturado_en);
  }
  for (const fechaLocalVenta of [null, '', 'invalida', '2026-02-30T12:00:00', '2026-12-10T24:00:00']) {
    esperarMotivo(evaluar({ fechaLocalVenta }), 'costo_no_es_del_dia');
  }
  for (const recibidoEn of [null, 'invalida', '2026-12-10T18:00:00']) {
    esperarMotivo(evaluar({ recibidoEn }), 'costo_no_es_del_dia');
  }
});

test('T2: reloj adelantado no congela aunque la consulta sea posterior', () => {
  const recibidoEn = '2026-12-10T18:00:00Z';
  assert.equal(evaluar({ recibidoEn, costo: costoActual({ capturado_en: '2026-12-10T18:10:00Z' }) }).motivo, null);
  const capturado_en = '2026-12-10T18:10:00.001Z';
  esperarMotivo(evaluar({ recibidoEn, costo: costoActual({ capturado_en }) }), 'costo_no_es_del_dia', capturado_en);
});

test('T2: Z y offset equivalentes; venta nocturna pertenece al dia local', () => {
  for (const capturado_en of ['2026-12-11T05:30:00Z', '2026-12-10T23:30:00-06:00']) {
    const resultado = evaluar({ fechaLocalVenta: '2026-12-10T23:30:00', costo: costoActual({ capturado_en }) });
    assert.equal(resultado.costo_unitario_centavos, '11600');
    assert.equal(resultado.costo_capturado_en, capturado_en);
  }
});

test('T2: zona IANA respeta el horario historico y rechaza horas inexistentes', () => {
  const datos = { fechaLocalVenta: '2021-07-10T12:00:00', recibidoEn: '2021-07-12T18:00:00Z' };
  assert.equal(evaluar({ ...datos, costo: costoActual({ capturado_en: '2021-07-09T05:00:00Z' }) }).motivo, null);
  const capturado_en = '2021-07-11T17:00:00.001Z';
  esperarMotivo(evaluar({ ...datos, costo: costoActual({ capturado_en }) }), 'costo_no_es_del_dia', capturado_en);
  esperarMotivo(evaluar({ fechaLocalVenta: '2021-04-04T02:30:00', recibidoEn: '2021-04-04T18:00:00Z',
    costo: costoActual({ capturado_en: '2021-04-04T08:30:00Z' }) }), 'costo_no_es_del_dia', '2021-04-04T08:30:00Z');
});

test('T2: prioridad de ausencia, ventana y normalizacion fiscal', () => {
  esperarMotivo(evaluar({ costo: null, agenteConCostos: false, fechaLocalVenta: null }), 'sin_costo_agente', null);
  esperarMotivo(evaluar({ costo: costoActual({ estado: 'sin_costo', capturado_en: null }) }), 'articulo_sin_costo', null);
  esperarMotivo(evaluar({ costo: costoActual({ impuestos: null, capturado_en: null }) }), 'costo_no_es_del_dia', null);
});

test('T2: no infiere IVA, conserva precision y nunca congela cero redondeado', () => {
  const exento = [{ tras: 1, status: 1, tipo_factor: 'Exento' }];
  const costo = costoActual({ pre_compra_prom: '9007199254740993.005', impuestos: exento });
  const original = structuredClone(costo);
  assert.equal(evaluar({ costo }).costo_unitario_centavos, '900719925474099301');
  assert.deepEqual(costo, original);
  esperarMotivo(evaluar({ costo: costoActual({ impuestos: [] }) }), 'iva_pendiente');
  esperarMotivo(evaluar({ costo: costoActual({ pre_compra_prom: '0.001', impuestos: exento }) }), 'articulo_sin_costo');
});

function prepararDB(t) {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  crearRepositorioSicar(sqlite);
  assert.ok(sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name='sicar_ventas_costos'").get(), 'Falta la tabla de costos de ventas');
  sqlite.exec('INSERT INTO sicar_tiendas(sucursal_id) VALUES (1), (2)');
  return sqlite;
}

const congelado = () => ({ sucursal_id: 1, ven_id: '10', art_id: '9007199254740993', costo_unitario_centavos: '11600',
  fuente: 'promedio', criterio: 'sicar4-sin-iva-v1', costo_capturado_en: '2026-12-10T18:00:00.000Z',
  congelado_en: '2026-12-10T18:01:00.000Z', motivo: null });
function insertar(sqlite, fila) {
  const campos = Object.keys(fila);
  sqlite.prepare(`INSERT INTO sicar_ventas_costos (${campos.join(',')}) VALUES (${campos.map(c => `@${c}`).join(',')})`).run(fila);
}

test('T1: tabla aditiva conserva filas y esquema', t => {
  const sqlite = prepararDB(t);
  const { migrarCostosVentas, TABLAS_COSTOS_VENTAS } = require('./sicarVentasCostos');
  assert.deepEqual(TABLAS_COSTOS_VENTAS, ['sicar_ventas_costos']);
  const esquema = sqlite.prepare('SELECT * FROM sicar_esquema ORDER BY version').all();
  assert.deepEqual(esquema.map(f => f.version), [1, 2]);
  insertar(sqlite, congelado());
  migrarCostosVentas(sqlite);
  migrarCostosVentas(sqlite);
  assert.deepEqual(sqlite.prepare('SELECT * FROM sicar_ventas_costos').get(), congelado());
  assert.deepEqual(sqlite.prepare('SELECT * FROM sicar_esquema ORDER BY version').all(), esquema);
  assert.throws(() => insertar(sqlite, congelado()), /UNIQUE/);
  insertar(sqlite, { ...congelado(), sucursal_id: 2 });
  insertar(sqlite, { ...congelado(), ven_id: '11' });
  insertar(sqlite, { ...congelado(), art_id: '9007199254740994' });
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_ventas_costos').get().n, 4);
  sqlite.exec(`INSERT INTO sicar_ventas(sucursal_id,ven_id,fecha_local,estado,total_centavos,revision,hash)
    VALUES (1,'10','2026-12-10T12:00:00','excluida',0,'1','h');
    INSERT INTO sicar_detalles(sucursal_id,ven_id,art_id,renglon,descripcion,cantidad,precio_con,precio_sin,importe_centavos,descuento_centavos)
    VALUES (1,'10','9007199254740993',0,'Guitarra','1.0000','200','200',20000,0);
    DELETE FROM sicar_detalles;
    DELETE FROM sicar_ventas;`);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_ventas_costos').get().n, 4);
  assert.deepEqual(sqlite.pragma('foreign_key_check'), []);
});

test('T1: CHECK exige costo entero positivo completo o motivo permitido, sin estados ambiguos', t => {
  const sqlite = prepararDB(t);
  const invalidados = [
    ...['0', '-1', '1.5', '1e3', '', 'abc', '000', ' 12'].map(costo_unitario_centavos => ({ costo_unitario_centavos })),
    { fuente: null }, { fuente: 'otra' }, { criterio: null }, { costo_capturado_en: null }, { congelado_en: null },
    { motivo: 'iva_pendiente' }, { costo_unitario_centavos: null },
  ];
  for (const cambio of invalidados) assert.throws(() => insertar(sqlite, { ...congelado(), ...cambio }), /CHECK/, JSON.stringify(cambio));
  const pendiente = { ...congelado(), costo_unitario_centavos: null, fuente: null, criterio: null, congelado_en: null, motivo: 'iva_pendiente' };
  for (const cambio of [{ motivo: null }, { motivo: 'inventado' }, { fuente: 'promedio' }, { criterio: 'x' }, { congelado_en: 'hoy' }]) {
    assert.throws(() => insertar(sqlite, { ...pendiente, ...cambio }), /CHECK/, JSON.stringify(cambio));
  }
  for (const [i, motivo] of ['sin_costo_agente', 'articulo_sin_costo', 'iva_pendiente', 'costo_no_es_del_dia'].entries()) {
    insertar(sqlite, { ...pendiente, ven_id: String(i), motivo, costo_capturado_en: i % 2 ? null : pendiente.costo_capturado_en });
  }
  insertar(sqlite, { ...congelado(), fuente: 'ultima', costo_unitario_centavos: '900719925474099312345' });
  assert.equal(sqlite.prepare("SELECT costo_unitario_centavos FROM sicar_ventas_costos WHERE ven_id='10'").get().costo_unitario_centavos,
    '900719925474099312345');
  const indice = sqlite.pragma('index_list(sicar_ventas_costos)').find(i => i.partial === 1);
  assert.ok(indice);
  assert.deepEqual(sqlite.pragma(`index_info(${indice.name})`).map(c => c.name), ['sucursal_id', 'art_id', 'ven_id']);
  assert.match(sqlite.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(indice.name).sql, /WHERE motivo IS NOT NULL/i);
});
