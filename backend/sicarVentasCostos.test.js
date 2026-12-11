const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('./sicarRepositorio');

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
