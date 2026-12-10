const { test } = require('node:test');
const assert = require('node:assert/strict');
const { crearFuente } = require('./mapeo');
const { validarSQL } = require('./seguridad');
const columnas = {
  cliente: 'cli_id nombre telefono celular mail rfc status clave',
  venta: 'ven_id fecha status total tic_id not_id rem_id',
  ticket: 'tic_id cli_id', nota: 'not_id cli_id', remision: 'rem_id cli_id',
  detallev: 'linea_id ven_id art_id clave descripcion cantidad precioCon precioSin importeCon descTotal',
  historial: 'his_id tabla movimiento referencia_real',
};
for (const conFactor of [true, false]) {
  test(`compras: factor opcional ${conFactor ? 'presente' : 'ausente'} en pagina y relectura pasa seguridad`, async () => {
    const consultas = [];
    const tablas = { ...columnas, compra: 'com_id fecha pro_id folio comentario status',
      detallec: 'com_id art_id cantidad precioSin precioCon importeCon' + (conFactor ? ' factor' : '') };
    const leer = async (sql, parametros) => {
      validarSQL(sql);
      consultas.push({ sql, parametros });
      if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) return Object.entries(tablas).flatMap(([TABLE_NAME, campos]) =>
        campos.split(' ').map(COLUMN_NAME => ({ TABLE_NAME, COLUMN_NAME })));
      if (sql.startsWith('SHOW INDEX')) return [{ Key_name: 'PRIMARY', Seq_in_index: 1, Column_name: 'linea_id' }];
      if (sql.includes('COUNT(*)')) return [{ total: '1' }];
      if (sql.includes('FROM `compra`')) return [{ com_id: '41' }];
      if (sql.includes('FROM `detallec`')) return [{ com_id: '41', art_id: '8', cantidad: '2',
        precioSin: '500', precioCon: '580', importeCon: '1160', ...(conFactor ? { factor: '36' } : {}) }];
      return [];
    };
    const fuente = crearFuente({ pagina: fn => fn(leer), tamano: 100 });
    await fuente.validar();
    assert.equal(fuente.comprasDisponibles, true);
    const info = await fuente.verificar();
    assert.deepEqual(info.compras.faltantes, []);
    assert.equal(info.compras.columnas.includes('detallec.factor'), conFactor);
    for (const desde of [null, '2026-11-01']) {
      const pagina = await fuente.compras('40', 100, desde);
      const q = consultas.filter(q => q.sql.includes('FROM `detallec`')).at(-1);
      assert.equal(q.sql.includes('d.`factor`'), conFactor);
      assert.deepEqual(q.parametros, ['41']);
      const { compraSegura } = require('./formato');
      const r = compraSegura({ compra: { com_id: '41', pro_id: '7', fecha: '2026-11-03 12:00:00', status: 1 },
        detalles: pagina.detalles, cancelaciones: [] });
      assert.equal(r.omitida, null);
      assert.equal(r.compra.detalle[0].factor, conFactor ? '36.0000' : '1.0000');
    }
  });
}

function preparar({ falta, config = {} } = {}) {
  const consultas = [];
  const leer = async (sql, parametros) => {
    validarSQL(sql);
    consultas.push({ sql, parametros });
    if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) {
      return Object.entries(columnas).flatMap(([TABLE_NAME, campos]) => campos.split(' ')
        .filter(c => `${TABLE_NAME}.${c}` !== falta).map(COLUMN_NAME => ({ TABLE_NAME, COLUMN_NAME })));
    }
    if (sql.startsWith('SHOW INDEX')) return [{ Key_name: 'PRIMARY', Seq_in_index: 1, Column_name: 'linea_id' }];
    if (sql.includes('MAX(')) return [{ tope: '700' }];
    if (sql.includes('FROM `historial`')) return [{ his_id: '80', tabla: 'Venta', movimiento: 2, referencia: '9' }];
    if (sql.includes('FROM `venta`')) return [{ ven_id: '9', cli_id: '42', fecha: '2015-01-01 10:00:00', status: -1, total: '10' }];
    if (sql.includes('FROM `cliente`')) return [{ cli_id: '42', nombre: 'José' }];
    if (sql.includes('FROM `detallev`')) return [{ ven_id: '9', art_id: '8', descripcion: 'Primero' },
      { ven_id: '9', art_id: '8', descripcion: 'Segundo' }];
    return [];
  };
  const fuente = crearFuente({ pagina: fn => fn(leer), tamano: 100 }, config);
  return { fuente, consultas };
}
test('mostrador usa solo los públicos de esta tienda en sus parámetros', async () => {
  const { fuente, consultas } = preparar({ config: { publicos: ['1'] } });
  await fuente.validar();
  await fuente.verificar();
  const q = consultas.find(q => q.sql.includes('COUNT(*)') && q.sql.includes('COALESCE'));
  assert.deepEqual(q.parametros, ['2025-01-01 00:00:00', '1']);
  assert.match(q.sql, /IN \(0, \?\)/);
});

test('ventas de clientes une ticket, nota y remisión y no filtra canceladas ni fechas', async () => {
  const { fuente, consultas } = preparar();
  await fuente.validar();
  const pagina = await fuente.ventasClientes(['2', '3'], '0', 100);
  const q = consultas.findLast(q => q.sql.includes('FROM `venta`'));
  assert.match(q.sql, /WHERE COALESCE\(t\.`cli_id`, n\.`cli_id`, r\.`cli_id`\) IN \(\?, \?\)/);
  assert.deepEqual(q.parametros, ['2', '3', '0', 100]);
  assert.doesNotMatch(q.sql.split('WHERE')[1], /status|fecha/);
  assert.equal(pagina.detalles.length, 2);
});
test('falta de columna para detalle detiene indicando cuál', async () => {
  await assert.rejects(preparar({ falta: 'detallev.precioSin' }).fuente.validar(), /detallev.precioSin/);
});
test('referencia de historial inexistente detiene; sin configurar historial no se consulta', async () => {
  await assert.rejects(preparar({ config: { historial: { columna_referencia: 'inventada' } } }).fuente.validar(), /historial.inventada/);
  const { fuente, consultas } = preparar();
  await fuente.validar();
  assert.deepEqual(await fuente.historial('0', 100), []);
  assert.equal(consultas.some(q => q.sql.includes('FROM `historial`')), false);
});
test('referencia configurada recupera cancelación vieja por his_id sin filtrar fecha', async () => {
  const { fuente, consultas } = preparar({ config: { historial: { columna_referencia: 'referencia_real' } } });
  await fuente.validar();
  assert.deepEqual(await fuente.historial('79', 100), [{ his_id: '80', tabla: 'Venta', movimiento: 2, referencia: '9' }]);
  const q = consultas.at(-1);
  assert.match(q.sql, /`his_id` > \?/);
  assert.deepEqual(q.parametros, ['79', 100]);
  assert.match(q.sql, /`referencia_real` AS referencia/);
});
test('lee páginas por PK, documentos por COALESCE y detalles por su PK descubierta', async () => {
  const { fuente, consultas } = preparar();
  await fuente.validar();
  assert.equal(await fuente.tope(), '700');
  await fuente.clientes('5', 100);
  const pagina = await fuente.ventas('8', '700', 100);
  assert.deepEqual(pagina.detalles.map(d => d.descripcion), ['Primero', 'Segundo']);
  assert.equal(pagina.clientes[0].cli_id, '42');
  assert.match(consultas.findLast(q => q.sql.includes('FROM `venta`')).sql, /COALESCE/);
  assert.match(consultas.findLast(q => q.sql.includes('FROM `detallev`')).sql, /ORDER BY `linea_id`/);
  await fuente.porIds(['9']);
  assert.match(consultas.findLast(q => q.sql.includes('FROM `venta`')).sql, /`ven_id` IN \(\?\)/);
  for (const q of consultas) assert.doesNotMatch(q.sql, /\b(huella|muestra|foto|OFFSET)\b|WHERE.*fecha/i);
});

const columnasArticulos = { articulo: 'art_id clave descripcion cat_id precio', categoria: 'cat_id nombre dep_id', departamento: 'dep_id nombre' };
function prepararArticulos(sinColumna) {
  const consultas = [];
  const leer = async (sql, parametros) => {
    validarSQL(sql);
    consultas.push({ sql, parametros });
    if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) {
      return Object.entries({ ...columnas, ...columnasArticulos }).flatMap(([TABLE_NAME, campos]) => campos.split(' ')
        .filter(c => `${TABLE_NAME}.${c}` !== sinColumna).map(COLUMN_NAME => ({ TABLE_NAME, COLUMN_NAME })));
    }
    if (sql.startsWith('SHOW INDEX')) return [{ Key_name: 'PRIMARY', Seq_in_index: 1, Column_name: 'linea_id' }];
    if (sql.includes('COUNT(*)')) return [{ total: '2' }];
    if (sql.includes('FROM `articulo`')) return [{ art_id: '8', clave: 'JLX', descripcion: 'Bafle', categoria: 'Bafles', departamento: 'Audio' }];
    return [];
  };
  return { fuente: crearFuente({ pagina: fn => fn(leer), tamano: 100 }, {}), consultas };
}
test('articulos: lee departamento y categoria por art_id con consulta que pasa la guardia', async () => {
  const { fuente, consultas } = prepararArticulos();
  await fuente.validar();
  assert.equal(fuente.articulosDisponibles, true);
  assert.deepEqual(await fuente.articulos('5', 100), [{ art_id: '8', clave: 'JLX', descripcion: 'Bafle', categoria: 'Bafles', departamento: 'Audio' }]);
  const q = consultas.at(-1);
  assert.match(q.sql, /LEFT JOIN `categoria`.*LEFT JOIN `departamento`/);
  assert.match(q.sql, /`art_id` > \? ORDER BY a\.`art_id` LIMIT \?/);
  assert.deepEqual(q.parametros, ['5', 100]);
  const info = await fuente.verificar();
  assert.equal(info.articulos.total, '2');
  assert.ok(info.articulos.columnas.includes('categoria.dep_id'));
});
test('articulos: columna faltante no detiene la validacion y deja los articulos apagados', async () => {
  const { fuente, consultas } = prepararArticulos('categoria.dep_id');
  await fuente.validar();
  assert.equal(fuente.articulosDisponibles, false);
  await assert.rejects(fuente.articulos('0', 100), /ARTICULOS_NO_DISPONIBLES/);
  assert.equal(consultas.some(q => q.sql.includes('FROM `articulo`')), false);
  const info = await fuente.verificar();
  assert.deepEqual(info.articulos.faltantes, ['categoria.dep_id']);
  assert.equal(info.articulos.total, null);
});
test('articulos: sin tablas de articulos tambien sigue y no los consulta', async () => {
  const { fuente } = preparar();
  await fuente.validar();
  assert.equal(fuente.articulosDisponibles, false);
});

const indicePrimario = [{ Non_unique: 0, Key_name: 'PRIMARY', Seq_in_index: 1, Column_name: 'pro_id' }];
function prepararProveedores(sinColumna, indicesProveedor = indicePrimario) {
  const consultas = [];
  const leer = async (sql, parametros) => {
    validarSQL(sql);
    consultas.push({ sql, parametros });
    if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) {
      return Object.entries({ ...columnas, proveedor: 'pro_id nombre status rfc' }).flatMap(([TABLE_NAME, campos]) => campos.split(' ')
        .filter(c => `${TABLE_NAME}.${c}` !== sinColumna).map(COLUMN_NAME => ({ TABLE_NAME, COLUMN_NAME })));
    }
    if (sql === 'SHOW INDEX FROM `proveedor`') {
      if (indicesProveedor instanceof Error) throw indicesProveedor;
      return indicesProveedor;
    }
    if (sql.startsWith('SHOW INDEX')) return [{ Key_name: 'PRIMARY', Seq_in_index: 1, Column_name: 'linea_id' }];
    if (sql.includes('COUNT(*)')) return [{ total: '3' }];
    if (sql.includes('FROM `proveedor`')) return [{ prv_id: '7', nombre: 'Casa Veerkamp' }];
    return [];
  };
  return { fuente: crearFuente({ pagina: fn => fn(leer), tamano: 100 }, {}), consultas };
}
test('proveedores: lee id y nombre por pro_id, sin los borrados, con consulta que pasa la guardia', async () => {
  const { fuente, consultas } = prepararProveedores();
  await fuente.validar();
  assert.equal(fuente.proveedoresDisponibles, true);
  assert.deepEqual(await fuente.proveedores('5', 500), [{ prv_id: '7', nombre: 'Casa Veerkamp' }]);
  const q = consultas.at(-1);
  assert.match(q.sql, /FROM `proveedor`/);
  assert.match(q.sql, /^SELECT p\.`pro_id` AS prv_id, p\.`nombre` AS nombre, p\.`rfc` FROM `proveedor` p /);
  // status -1 es proveedor borrado en SICAR (69 de 157 en Ocosingo): no se ofrece al vendedor.
  assert.match(q.sql, /WHERE p\.`pro_id` > \? AND p\.`status` <> -1 ORDER BY p\.`pro_id` LIMIT \?$/);
  assert.deepEqual(q.parametros, ['5', 500]);
  const info = await fuente.verificar();
  assert.equal(info.proveedores.total, '3');
  assert.deepEqual(info.proveedores.columnas, ['proveedor.pro_id', 'proveedor.nombre', 'proveedor.status', 'proveedor.rfc']);
  assert.match(consultas.find(c => c.sql.includes('COUNT(*)')).sql, /FROM `proveedor` WHERE `status` <> -1$/);
  assert.deepEqual(info.proveedores.faltantes, []);
});
test('proveedores: columna faltante no detiene la validacion y deja los proveedores apagados', async () => {
  const { fuente, consultas } = prepararProveedores('proveedor.nombre');
  await fuente.validar();
  assert.equal(fuente.proveedoresDisponibles, false);
  await assert.rejects(fuente.proveedores('0', 500), /PROVEEDORES_NO_DISPONIBLES/);
  assert.equal(consultas.some(q => q.sql.includes('FROM `proveedor`')), false);
  const info = await fuente.verificar();
  assert.deepEqual(info.proveedores.faltantes, ['proveedor.nombre']);
  assert.equal(info.proveedores.total, null);
});
test('proveedores: sin la columna status se apagan (no se podrian separar los borrados)', async () => {
  const { fuente } = prepararProveedores('proveedor.status');
  await fuente.validar();
  assert.equal(fuente.proveedoresDisponibles, false);
  assert.deepEqual((await fuente.verificar()).proveedores.faltantes, ['proveedor.status']);
});
test('proveedores: sin la tabla tambien sigue y no la consulta', async () => {
  const { fuente } = preparar();
  await fuente.validar();
  assert.equal(fuente.proveedoresDisponibles, false);
});
test('proveedores: sin la tabla no se consulta su indice', async () => {
  const { fuente, consultas } = preparar();
  await fuente.validar();
  assert.equal(consultas.some(q => q.sql.includes('`proveedor`')), false);
});
test('proveedores: pro_id con indice UNIQUE de una sola columna tambien los habilita', async () => {
  const { fuente } = prepararProveedores(undefined, [{ Non_unique: 1, Key_name: 'otro', Seq_in_index: 1, Column_name: 'nombre' },
    { Non_unique: '0', Key_name: 'prv_unico', Seq_in_index: 1, Column_name: 'pro_id' }]);
  await fuente.validar();
  assert.equal(fuente.proveedoresDisponibles, true);
});
// Si pro_id se puede repetir, el servidor rechaza el lote entero (ID_DUPLICADO, 422) y el agente se detendria con todo y
// clientes y ventas. La lista es opcional: sin unicidad garantizada se apaga, igual que cuando falta una columna.
const indicesSinUnicidad = {
  'sin indices': [],
  'indice no unico': [{ Non_unique: 1, Key_name: 'por_prv', Seq_in_index: 1, Column_name: 'pro_id' }],
  'PRIMARY compuesta': [{ Non_unique: 0, Key_name: 'PRIMARY', Seq_in_index: 1, Column_name: 'pro_id' },
    { Non_unique: 0, Key_name: 'PRIMARY', Seq_in_index: 2, Column_name: 'suc_id' }],
  'UNIQUE compuesto': [{ Non_unique: 0, Key_name: 'u', Seq_in_index: 1, Column_name: 'pro_id' },
    { Non_unique: 0, Key_name: 'u', Seq_in_index: 2, Column_name: 'nombre' }],
  'UNIQUE de prefijo': [{ Non_unique: 0, Key_name: 'u', Seq_in_index: 1, Column_name: 'pro_id', Sub_part: 3 }],
  'PRIMARY en otra columna': [{ Non_unique: 0, Key_name: 'PRIMARY', Seq_in_index: 1, Column_name: 'rfc' }],
  'SHOW INDEX falla': new Error('ER_TABLEACCESS_DENIED_ERROR'),
};
for (const [caso, indices] of Object.entries(indicesSinUnicidad)) {
  test(`proveedores: ${caso} no detiene la validacion y deja los proveedores apagados`, async () => {
    const { fuente, consultas } = prepararProveedores(undefined, indices);
    await fuente.validar();
    assert.equal(fuente.proveedoresDisponibles, false);
    await assert.rejects(fuente.proveedores('0', 500), /PROVEEDORES_NO_DISPONIBLES/);
    assert.equal(consultas.some(q => q.sql.includes('FROM `proveedor` p')), false);
    const info = await fuente.verificar();
    assert.equal(info.proveedores.total, null);
    assert.ok(info.proveedores.faltantes.length > 0);
  });
}

const consultaExistencias = 'SELECT a.`art_id`, a.`existencia` FROM `articulo` a WHERE a.`art_id` > ? AND a.`status` = 1 AND '
  + 'a.`servicio` = 0 ORDER BY a.`art_id` LIMIT ?';
function prepararExistencias(sinColumna, filas = [{ art_id: '8', existencia: '3.0000' }]) {
  const consultas = [];
  const leer = async (sql, parametros) => {
    validarSQL(sql);
    consultas.push({ sql, parametros });
    if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) {
      return Object.entries({ ...columnas, articulo: 'art_id clave existencia status servicio' }).flatMap(([TABLE_NAME, campos]) => campos
        .split(' ').filter(c => `${TABLE_NAME}.${c}` !== sinColumna).map(COLUMN_NAME => ({ TABLE_NAME, COLUMN_NAME })));
    }
    if (sql.startsWith('SHOW INDEX')) return [{ Key_name: 'PRIMARY', Seq_in_index: 1, Column_name: 'linea_id' }];
    if (sql.includes('COUNT(*)') && sql.includes('`servicio`')) return [{ total: String(filas.length) }];
    if (sql.includes('COUNT(*)')) return [{ total: '0' }];
    if (sql === consultaExistencias) return filas.filter(f => BigInt(f.art_id) > BigInt(parametros[0])).slice(0, parametros[1]);
    return [];
  };
  return { fuente: crearFuente({ pagina: fn => fn(leer), tamano: 100 }, {}), consultas };
}
test('existencias: lee art_id y existencia de los vigentes que no son servicio, con consulta que pasa la guardia', async () => {
  const { fuente, consultas } = prepararExistencias();
  await fuente.validar();
  assert.equal(fuente.existenciasDisponibles, true);
  assert.deepEqual(await fuente.existencias('5', 500), [{ art_id: '8', existencia: '3.0000' }]);
  const q = consultas.at(-1);
  assert.equal(q.sql, consultaExistencias);
  assert.deepEqual(q.parametros, ['5', 500]);
  await fuente.existencias('0', 9000);
  assert.deepEqual(consultas.at(-1).parametros, ['0', 500], 'no mas de cinco paginas normales');
});
test('existencias: verificar trae columnas, total con el mismo WHERE y cuanto tarda la lectura completa', async () => {
  const filas = Array.from({ length: 1200 }, (_, i) => ({ art_id: String(i + 1), existencia: '1.0000' }));
  const { fuente, consultas } = prepararExistencias(undefined, filas);
  await fuente.validar();
  const info = await fuente.verificar();
  assert.equal(info.existencias.total, '1200');
  assert.deepEqual(info.existencias.faltantes, []);
  assert.deepEqual(info.existencias.columnas, ['articulo.art_id', 'articulo.existencia', 'articulo.status', 'articulo.servicio']);
  assert.equal(typeof info.existencias.ms, 'number');
  assert.ok(info.existencias.ms >= 0);
  const conteo = consultas.find(c => c.sql.includes('COUNT(*)') && c.sql.includes('`servicio`')).sql;
  assert.equal(conteo, 'SELECT COUNT(*) AS total FROM `articulo` a WHERE a.`status` = 1 AND a.`servicio` = 0');
  assert.equal(consultas.filter(c => c.sql === consultaExistencias).length, 4, 'lee las 1200 en paginas de 500 hasta la vacia');
});
test('existencias: sin articulo.servicio quedan apagadas, no detiene la validacion y no consulta la tabla', async () => {
  const { fuente, consultas } = prepararExistencias('articulo.servicio');
  await fuente.validar();
  assert.equal(fuente.existenciasDisponibles, false);
  await assert.rejects(fuente.existencias('0', 500), /EXISTENCIAS_NO_DISPONIBLES/);
  const info = await fuente.verificar();
  assert.deepEqual(info.existencias.faltantes, ['articulo.servicio']);
  assert.equal(info.existencias.total, null);
  assert.equal(info.existencias.ms, null);
  assert.equal(consultas.some(q => q.sql.includes('`existencia`') || q.sql.includes('`servicio`')), false);
});
test('existencias: sin la tabla articulo tambien siguen apagadas', async () => {
  const { fuente } = preparar();
  await fuente.validar();
  assert.equal(fuente.existenciasDisponibles, false);
});

// Cortes de caja (plan E2, 2026-10-23). Consultas exactas: las tres de detalle reciben los ids del corte como parametros.
const CORTES_SQL = 'SELECT c.`cor_id`, c.`fecha`, c.`contado`, c.`calculado`, c.`diferencia`, c.`retiro`, c.`caj_id` FROM `cortecaja` c '
  + 'WHERE c.`cor_id` > ? ORDER BY c.`cor_id` LIMIT ?';
const PAGOS_SQL = 'SELECT p.`cor_id`, p.`tpa_id`, p.`contado`, p.`calculado`, p.`diferencia`, p.`retiro` FROM `cortetipopago` p '
  + 'WHERE p.`cor_id` IN (?, ?)';
const CAJEROS_SQL = 'SELECT h.`id`, h.`usu_id` FROM `historial` h WHERE h.`tabla` = ? AND h.`movimiento` = 0 AND h.`id` IN (?, ?)';
const RESUMENES_SQL = 'SELECT r.`cor_id`, r.`rcc_id` FROM `resumencortecaja` r WHERE r.`cor_id` IN (?, ?)';
const ULTIMOS_CORTES_SQL = 'SELECT c.`cor_id` FROM `cortecaja` c ORDER BY c.`cor_id` DESC LIMIT ?';
const VENTAS_CORTE_SQL = 'SELECT r.`cor_id`, v.`ven_id`, v.`total`, v.`status`, h.`usu_id` FROM `resumencortecaja` r '
  + 'JOIN `venta` v ON v.`rcc_id` = r.`rcc_id` LEFT JOIN `historial` h ON h.`id` = v.`ven_id` AND h.`tabla` = ? AND h.`movimiento` = 0 '
  + 'WHERE r.`cor_id` IN (?, ?)';
function prepararCortes(sinColumna, cortes = [{ cor_id: '8005' }, { cor_id: '8006' }]) {
  const consultas = [];
  const tablas = { ...columnas, venta: columnas.venta + ' rcc_id', historial: 'his_id tabla movimiento id usu_id',
    cortecaja: 'cor_id fecha contado calculado diferencia retiro caj_id', cortetipopago: 'cor_id tpa_id contado calculado diferencia retiro',
    resumencortecaja: 'rcc_id cor_id', usuario: 'usu_id nombre' };
  const leer = async (sql, parametros) => {
    validarSQL(sql);
    consultas.push({ sql, parametros });
    if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) {
      return Object.entries(tablas).flatMap(([TABLE_NAME, campos]) => campos.split(' ')
        .filter(c => `${TABLE_NAME}.${c}` !== sinColumna).map(COLUMN_NAME => ({ TABLE_NAME, COLUMN_NAME })));
    }
    if (sql.startsWith('SHOW INDEX')) return [{ Key_name: 'PRIMARY', Seq_in_index: 1, Column_name: 'linea_id' }];
    if (sql.includes('COUNT(*)') && sql.includes('`cortecaja`')) return [{ total: '8006' }];
    if (sql.includes('COUNT(*)')) return [{ total: '0' }];
    if (sql === CORTES_SQL) return cortes;
    if (sql === PAGOS_SQL) return [{ cor_id: '8006', tpa_id: '1' }];
    if (sql === CAJEROS_SQL) return [{ id: '8006', usu_id: '52' }];
    if (sql === RESUMENES_SQL) return [{ cor_id: '8006', rcc_id: '40' }];
    if (sql === ULTIMOS_CORTES_SQL) return [{ cor_id: '8006' }, { cor_id: '8005' }];
    if (sql === VENTAS_CORTE_SQL) return [{ cor_id: '8006', ven_id: '9', total: '100.00', status: '1', usu_id: '52' }];
    return [];
  };
  return { fuente: crearFuente({ pagina: fn => fn(leer), tamano: 100 }, {}), consultas };
}
test('cortes: una sola pagina lee cortes, pagos, cajero que cerro y ventas con consultas exactas que pasan la guardia', async () => {
  const { fuente, consultas } = prepararCortes();
  await fuente.validar();
  assert.equal(fuente.cortesDisponibles, true);
  const r = await fuente.cortes('8004', 500);
  assert.deepEqual(r, { cortes: [{ cor_id: '8005' }, { cor_id: '8006' }], pagos: [{ cor_id: '8006', tpa_id: '1' }],
    cajeros: [{ id: '8006', usu_id: '52' }], resumenes: [{ cor_id: '8006', rcc_id: '40' }], ventas: [{ cor_id: '8006', ven_id: '9', total: '100.00', status: '1', usu_id: '52' }] });
  const desde = consultas.findIndex(q => q.sql === CORTES_SQL);
  assert.deepEqual(consultas.slice(desde).map(q => q.sql), [CORTES_SQL, PAGOS_SQL, CAJEROS_SQL, RESUMENES_SQL, VENTAS_CORTE_SQL]);
  assert.deepEqual(consultas[desde].parametros, ['8004', 100], 'no mas de 100 por pagina');
  assert.deepEqual(consultas[desde + 1].parametros, ['8005', '8006']);
  assert.deepEqual(consultas[desde + 2].parametros, ['CorteCaja', '8005', '8006']);
  assert.deepEqual(consultas[desde + 3].parametros, ['8005', '8006']);
  assert.deepEqual(consultas[desde + 4].parametros, ['Venta', '8005', '8006']);
  assert.equal(consultas.slice(desde).some(q => /`usuario`|nombre/.test(q.sql)), false, 'nunca lee la tabla usuario ni nombres');
});
test('cortes: una pagina vacia no consulta los detalles', async () => {
  const { fuente, consultas } = prepararCortes(undefined, []);
  await fuente.validar();
  assert.deepEqual(await fuente.cortes('9000', 100), { cortes: [], pagos: [], cajeros: [], resumenes: [], ventas: [] });
  assert.deepEqual(consultas.filter(q => /`cortetipopago`|`resumencortecaja`|`historial` h/.test(q.sql)), []);
});
test('cortes: verificar trae columnas, faltantes, total y cuanto tarda leer las ventas de los ultimos 100 cortes', async () => {
  const { fuente, consultas } = prepararCortes();
  await fuente.validar();
  const info = await fuente.verificar();
  assert.deepEqual(info.cortes.faltantes, []);
  assert.equal(info.cortes.total, '8006');
  assert.equal(typeof info.cortes.ms, 'number');
  assert.ok(info.cortes.ms >= 0);
  const i = consultas.findIndex(q => q.sql === ULTIMOS_CORTES_SQL);
  assert.deepEqual(consultas[i].parametros, [100]);
  assert.equal(consultas[i + 1].sql, VENTAS_CORTE_SQL, 'mide la misma consulta de ventas de produccion');
  assert.deepEqual(consultas[i + 1].parametros, ['Venta', '8006', '8005']);
  assert.ok(info.cortes.columnas.includes('cortetipopago.tpa_id'));
  assert.ok(info.cortes.columnas.includes('historial.usu_id'));
  assert.equal(info.cortes.columnas.some(c => c.startsWith('usuario.')), false);
});
for (const falta of ['cortetipopago.tpa_id', 'historial.usu_id', 'venta.rcc_id', 'resumencortecaja.cor_id']) {
  test(`cortes: sin ${falta} quedan apagados, no detiene la validacion y no consulta nada de cortes`, async () => {
    const { fuente, consultas } = prepararCortes(falta);
    await fuente.validar();
    assert.equal(fuente.cortesDisponibles, false);
    await assert.rejects(fuente.cortes('0', 100), /CORTES_NO_DISPONIBLES/);
    const info = await fuente.verificar();
    assert.deepEqual(info.cortes.faltantes, [falta]);
    assert.equal(info.cortes.total, null);
    assert.equal(info.cortes.ms, null);
    assert.equal(consultas.some(q => /`cortecaja`|`cortetipopago`|`resumencortecaja`/.test(q.sql)), false);
  });
}
test('cortes: sin las tablas de cortes tambien siguen apagados', async () => {
  const { fuente } = preparar();
  await fuente.validar();
  assert.equal(fuente.cortesDisponibles, false);
});
test('mostrador: primera venta de 2025 por ven_id y conteo de publico por ids con consultas que pasan la guardia', async () => {
  const { PUBLICOS } = require('./formato');
  const consultas = [];
  const leer = async (sql, parametros) => {
    validarSQL(sql);
    consultas.push({ sql, parametros });
    if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) {
      return Object.entries(columnas).flatMap(([TABLE_NAME, campos]) => campos.split(' ').map(COLUMN_NAME => ({ TABLE_NAME, COLUMN_NAME })));
    }
    if (sql.startsWith('SHOW INDEX')) return [{ Key_name: 'PRIMARY', Seq_in_index: 1, Column_name: 'linea_id' }];
    if (sql.includes('AS desde')) return [{ desde: 120 }];
    if (sql.includes('COUNT(*)') && sql.includes('`venta`')) return [{ total: 4321 }];
    return [];
  };
  const fuente = crearFuente({ pagina: fn => fn(leer), tamano: 100 }, {});
  await fuente.validar();
  assert.equal(await fuente.mostradorDesde('2025-01-01 00:00:00'), '120');
  const q = consultas.at(-1);
  assert.equal(q.sql, 'SELECT v.`ven_id` AS desde FROM `venta` v WHERE v.`fecha` >= ? ORDER BY v.`ven_id` LIMIT 1');
  assert.deepEqual(q.parametros, ['2025-01-01 00:00:00']);
  const info = await fuente.verificar();
  assert.deepEqual(info.mostrador, { desde_ven_id: '120', total_publico_desde_2025: '4321' });
  const conteo = consultas.find(x => x.sql.includes('COUNT(*)') && x.sql.includes('`venta`'));
  assert.match(conteo.sql, /WHERE v\.`fecha` >= \? AND COALESCE\(t\.`cli_id`, n\.`cli_id`, r\.`cli_id`, 0\) IN \(0, \?(, \?){8}\)$/);
  assert.deepEqual(conteo.parametros, ['2025-01-01 00:00:00', ...PUBLICOS]);
  const sinVentas = crearFuente({ pagina: fn => fn(async (sql, p) => (sql.includes('AS desde') ? [] : leer(sql, p))), tamano: 100 }, {});
  await sinVentas.validar();
  assert.equal(await sinVentas.mostradorDesde('2025-01-01 00:00:00'), null);
});
test('mostrador: si el conteo de --verificar falla, el dato sale vacio y el resto de verificar sigue', async () => {
  const leer = async sql => {
    validarSQL(sql);
    if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) {
      return Object.entries(columnas).flatMap(([TABLE_NAME, campos]) => campos.split(' ').map(COLUMN_NAME => ({ TABLE_NAME, COLUMN_NAME })));
    }
    if (sql.startsWith('SHOW INDEX')) return [{ Key_name: 'PRIMARY', Seq_in_index: 1, Column_name: 'linea_id' }];
    if (sql.includes('AS desde') || (sql.includes('COUNT(*)') && sql.includes('`venta`'))) throw new Error('Query inactivity timeout');
    return [];
  };
  const fuente = crearFuente({ pagina: fn => fn(leer), tamano: 100 }, {});
  await fuente.validar();
  const info = await fuente.verificar();
  assert.equal(info.mostrador, null);
  assert.ok(Array.isArray(info.grants));
});

// Traspasos (Seguimiento de facturas, 2026-10-25). Consultas exactas; nunca aliasOri/aliasDes ni sucCan.
const TRASPASO_SELECT = 'SELECT t.`tra_id`, t.`folio`, t.`sucOri`, t.`sucDes`, t.`fecha`, t.`total`, t.`status`, t.`fechaApl`, '
  + 't.`fechaCan` FROM `traspaso` t ';
const TRASPASOS_SQL = TRASPASO_SELECT + 'WHERE t.`tra_id` > ? ORDER BY t.`tra_id` LIMIT ?';
const RELEER_TRASPASOS_SQL = TRASPASO_SELECT + 'WHERE t.`tra_id` > ? AND t.`status` = 1 OR t.`tra_id` > ? AND t.`fecha` >= ? '
  + 'OR t.`tra_id` > ? AND t.`fechaApl` >= ? OR t.`tra_id` > ? AND t.`fechaCan` >= ? ORDER BY t.`tra_id` LIMIT ?';
const DETALLET_SQL = 'SELECT d.`tra_id`, d.`art_id`, d.`cantidad`, d.`precioSin`, d.`precioCon` FROM `detallet` d '
  + 'WHERE d.`tra_id` IN (?, ?) ORDER BY d.`tra_id`, d.`art_id`';
const ABIERTOS_TRASPASOS_SQL = TRASPASO_SELECT + 'WHERE t.`tra_id` > ? AND t.`status` = 1 ORDER BY t.`tra_id` LIMIT ?';
function prepararTraspasos(sinColumna, traspasos = [{ tra_id: '41' }, { tra_id: '42' }], abiertos = []) {
  const consultas = [];
  const tablas = { ...columnas, traspaso: 'tra_id folio sucOri sucDes aliasOri aliasDes fecha total status fechaApl fechaCan sucCan',
    detallet: 'tra_id art_id cantidad precioSin precioCon importeSin importeCon' };
  const leer = async (sql, parametros) => {
    validarSQL(sql);
    consultas.push({ sql, parametros });
    if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) {
      return Object.entries(tablas).flatMap(([TABLE_NAME, campos]) => campos.split(' ')
        .filter(c => `${TABLE_NAME}.${c}` !== sinColumna).map(COLUMN_NAME => ({ TABLE_NAME, COLUMN_NAME })));
    }
    if (sql.startsWith('SHOW INDEX')) return [{ Key_name: 'PRIMARY', Seq_in_index: 1, Column_name: 'linea_id' }];
    if (sql.includes('COUNT(*)') && sql.includes('`traspaso`') && sql.includes('`status` = 1')) return [{ total: '12' }];
    if (sql.includes('COUNT(*)') && sql.includes('`traspaso`')) return [{ total: '2500' }];
    if (sql.includes('COUNT(*)')) return [{ total: '0' }];
    if (sql === TRASPASOS_SQL || sql === RELEER_TRASPASOS_SQL) return traspasos;
    if (sql === ABIERTOS_TRASPASOS_SQL) return abiertos.filter(t => BigInt(t.tra_id) > BigInt(parametros[0])).slice(0, parametros[1]);
    if (sql === DETALLET_SQL) return [{ tra_id: '41', art_id: '7' }];
    return [];
  };
  return { fuente: crearFuente({ pagina: fn => fn(leer), tamano: 100 }, {}), consultas };
}
test('traspasos: una pagina lee traspasos y su detalle con consultas exactas que pasan la guardia, sin nombres', async () => {
  const { fuente, consultas } = prepararTraspasos();
  await fuente.validar();
  assert.equal(fuente.traspasosDisponibles, true);
  assert.deepEqual(await fuente.traspasos('40', 500), { traspasos: [{ tra_id: '41' }, { tra_id: '42' }], detalles: [{ tra_id: '41', art_id: '7' }] });
  const desde = consultas.findIndex(q => q.sql === TRASPASOS_SQL);
  assert.deepEqual(consultas.slice(desde).map(q => q.sql), [TRASPASOS_SQL, DETALLET_SQL]);
  assert.deepEqual(consultas[desde].parametros, ['40', 100], 'no mas de 100 por pagina');
  assert.deepEqual(consultas[desde + 1].parametros, ['41', '42']);
  assert.equal(consultas.some(q => /alias|sucCan/.test(q.sql)), false, 'nunca lee nombres de sucursal');
});
test('traspasos: la relectura trae los abiertos y los de los ultimos 30 dias por fecha, aplicado o cancelado', async () => {
  const { fuente, consultas } = prepararTraspasos();
  await fuente.validar();
  await fuente.traspasos('0', 100, '2026-09-25');
  const i = consultas.findIndex(q => q.sql === RELEER_TRASPASOS_SQL);
  assert.deepEqual(consultas[i].parametros, ['0', '0', '2026-09-25', '0', '2026-09-25', '0', '2026-09-25', 100]);
});
test('traspasos: una pagina vacia no consulta el detalle', async () => {
  const { fuente, consultas } = prepararTraspasos(undefined, []);
  await fuente.validar();
  assert.deepEqual(await fuente.traspasos('9000', 100), { traspasos: [], detalles: [] });
  assert.equal(consultas.some(q => q.sql === DETALLET_SQL), false);
});
test('traspasos: verificar trae columnas, faltantes, total y abiertos', async () => {
  const { fuente } = prepararTraspasos();
  await fuente.validar();
  const { traspasos } = await fuente.verificar();
  assert.deepEqual(traspasos.faltantes, []);
  assert.equal(traspasos.total, '2500');
  assert.equal(traspasos.abiertos, '12');
  assert.ok(traspasos.columnas.includes('traspaso.fechaCan'));
  assert.ok(traspasos.columnas.includes('detallet.precioCon'));
  assert.equal(traspasos.columnas.some(c => /alias|sucCan|importe/.test(c)), false);
});
for (const falta of ['traspaso.fechaCan', 'detallet.precioCon']) {
  test(`traspasos: sin ${falta} quedan apagados, no detienen la validacion y no se consultan`, async () => {
    const { fuente, consultas } = prepararTraspasos(falta);
    await fuente.validar();
    assert.equal(fuente.traspasosDisponibles, false);
    await assert.rejects(fuente.traspasos('0', 100), /TRASPASOS_NO_DISPONIBLES/);
    const { traspasos } = await fuente.verificar();
    assert.deepEqual(traspasos.faltantes, [falta]);
    assert.equal(traspasos.total, null);
    assert.equal(traspasos.abiertos, null);
    assert.equal(consultas.some(q => /FROM `traspaso`|FROM `detallet`/.test(q.sql)), false);
  });
}
test('traspasos: sin las tablas tambien siguen apagados', async () => {
  const { fuente } = preparar();
  await fuente.validar();
  assert.equal(fuente.traspasosDisponibles, false);
});

test('traspasos: verificar cuenta los enviados sin recibir que se omitirian por fecha invalida (fecha cero no reconocida)', async () => {
  const abierto = (tra_id, extra = {}) => ({ tra_id, folio: 'T', sucOri: '6', sucDes: '2', fecha: '2026-10-20', total: '1.00', status: 1,
    fechaApl: null, fechaCan: null, ...extra });
  const abiertos = [abierto('41'), abierto('42', { fechaApl: '0000-00-00 00:00:00' }), abierto('43', { fechaApl: '0000-00-00' }),
    abierto('44', { fechaCan: '2026-02-30 10:00:00' }), abierto('45', { fecha: '0000-00-00' }), abierto('46', { status: 1, total: 'x' })];
  const { fuente, consultas } = prepararTraspasos(undefined, undefined, abiertos);
  await fuente.validar();
  const { traspasos } = await fuente.verificar();
  assert.equal(traspasos.abiertos_fecha_invalida, '3', 'el 43, el 44 y el 45; la fecha cero completa y el importe raro no cuentan aqui');
  assert.ok(consultas.some(q => q.sql === ABIERTOS_TRASPASOS_SQL && q.parametros[0] === '0'));
  const vacio = prepararTraspasos();
  await vacio.fuente.validar();
  assert.equal((await vacio.fuente.verificar()).traspasos.abiertos_fecha_invalida, '0');
  const sin = prepararTraspasos('traspaso.fechaCan');
  await sin.fuente.validar();
  assert.equal((await sin.fuente.verificar()).traspasos.abiertos_fecha_invalida, null);
});

function prepararCompras(sinColumna, filas = [{ com_id: '41' }, { com_id: '42' }], tamano = 150) {
  const consultas = [];
  let paginas = 0;
  const tablas = { ...columnas, compra: 'com_id fecha pro_id folio comentario status',
    detallec: 'com_id art_id cantidad precioSin precioCon importeCon', proveedor: 'pro_id nombre status rfc',
    historial: columnas.historial + ' id fecha' };
  const leer = async (sql, parametros) => {
    validarSQL(sql);
    consultas.push({ sql, parametros, pagina: paginas });
    if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) return Object.entries(tablas).flatMap(([TABLE_NAME, campos]) => campos.split(' ')
      .filter(c => `${TABLE_NAME}.${c}` !== sinColumna).map(COLUMN_NAME => ({ TABLE_NAME, COLUMN_NAME })));
    if (sql === 'SHOW INDEX FROM `proveedor`') return [{ Key_name: 'PRIMARY', Non_unique: 0, Column_name: 'pro_id' }];
    if (sql.startsWith('SHOW INDEX')) return [{ Key_name: 'PRIMARY', Seq_in_index: 1, Column_name: 'linea_id' }];
    if (sql.includes('COUNT(*)')) return [{ total: '1399' }];
    if (sql.includes('FROM `compra`')) return filas;
    if (sql.includes('FROM `detallec`')) return [{ com_id: '41', art_id: '7' }];
    if (sql.includes('FROM `historial` h')) return [{ id: '41', fecha: '2026-11-03 12:00:00' }];
    return [];
  };
  return { fuente: crearFuente({ pagina: fn => { paginas++; return fn(leer); }, tamano }), consultas };
}
test('compras: pagina y relectura parametrizadas pasan guardia en una transaccion con tope 100', async () => {
  const { fuente, consultas } = prepararCompras();
  assert.equal(fuente.comprasDisponibles, false);
  await assert.rejects(fuente.compras('0', 100), /ESQUEMA_NO_VALIDADO/);
  await fuente.validar();
  assert.equal(fuente.comprasDisponibles, true);
  for (const desde of [null, '2026-09-04']) {
    const inicio = consultas.length;
    assert.deepEqual(await fuente.compras('40', 500, desde), { compras: [{ com_id: '41' }, { com_id: '42' }],
      detalles: [{ com_id: '41', art_id: '7' }], cancelaciones: [{ id: '41', fecha: '2026-11-03 12:00:00' }] });
    const qs = consultas.slice(inicio);
    assert.equal(qs.length, 3);
    assert.equal(new Set(qs.map(q => q.pagina)).size, 1);
    assert.match(qs[0].sql, /WHERE c\.`com_id` > \?/);
    assert.match(qs[0].sql, /ORDER BY c\.`com_id` LIMIT \?$/);
    assert.equal(qs[0].sql.includes('c.`fecha` >= ?'), desde !== null);
    assert.deepEqual(qs[0].parametros, desde === null ? ['40', 100] : ['40', desde, 100]);
    assert.deepEqual(qs[1].parametros, ['41', '42']);
    assert.match(qs[2].sql, /h\.`tabla` = \? AND h\.`movimiento` = 2/);
    assert.deepEqual(qs[2].parametros, ['Compra', '41', '42']);
  }
  const info = await fuente.verificar();
  assert.equal(info.compras.total, '1399');
  assert.deepEqual(info.compras.faltantes, []);
  assert.ok(info.compras.columnas.includes('detallec.importeCon'));
});
test('compras: pagina vacia evita detalle e historial y respeta tamano del lector', async () => {
  const { fuente, consultas } = prepararCompras(undefined, [], 20);
  await fuente.validar();
  const inicio = consultas.length;
  assert.deepEqual(await fuente.compras('0', 500), { compras: [], detalles: [], cancelaciones: [] });
  assert.equal(consultas.length - inicio, 1);
  assert.deepEqual(consultas.at(-1).parametros, ['0', 20]);
});
for (const falta of ['detallec.importeCon', 'compra.status']) {
  test(`compras: sin ${falta} se apagan sin detener otras colecciones`, async () => {
    const { fuente, consultas } = prepararCompras(falta);
    await fuente.validar();
    assert.equal(fuente.comprasDisponibles, false);
    await assert.rejects(fuente.compras('0', 100), /COMPRAS_NO_DISPONIBLES/);
    const info = await fuente.verificar();
    assert.deepEqual(info.compras.faltantes, [falta]);
    assert.equal(info.compras.total, null);
    assert.equal(consultas.some(q => /FROM `compra`|FROM `detallec`/.test(q.sql)), false);
    assert.equal(fuente.proveedoresDisponibles, true);
  });
}
test('proveedores: selecciona RFC solamente cuando existe la columna opcional', async () => {
  for (const falta of [undefined, 'proveedor.rfc']) {
    const { fuente, consultas } = prepararCompras(falta);
    await fuente.validar();
    await fuente.proveedores('0', 100);
    assert.equal(consultas.at(-1).sql.includes('p.`rfc`'), !falta);
    assert.equal(fuente.proveedoresDisponibles, true);
  }
});


test('compras: historial ordenado por fecha pasa seguridad SQL', async () => {
  const { fuente, consultas } = prepararCompras();
  await fuente.validar();
  await fuente.compras('0', 100);
  const consulta = consultas.at(-1);
  assert.match(consulta.sql, /ORDER BY h\.`fecha`$/);
  assert.doesNotThrow(() => validarSQL(consulta.sql));
});

// ---- Tarea 10 (plan 2026-12-04): costo original y su diagnostico ----
const consultaExistenciasCosto = 'SELECT a.`art_id`, a.`existencia`, a.`preCompraProm`, a.`precioCompra` FROM `articulo` a '
  + 'WHERE a.`art_id` > ? AND a.`status` = 1 AND a.`servicio` = 0 ORDER BY a.`art_id` LIMIT ?';
function prepararCostos({ sin = [], filas, impuestos, fallaImpuestos = false } = {}) {
  const consultas = [];
  filas ??= [{ art_id: '8', existencia: '3.0000', preCompraProm: '150.123', precioCompra: '170.000' },
    { art_id: '9', existencia: '1.0000', preCompraProm: '0.000', precioCompra: '0.000' }];
  impuestos ??= [{ art_id: '8', imp_id: '1', tasa: '16.000000', tras: 1, status: 1, tipoFactor: 'Tasa' }];
  const tablas = { ...columnas, articulo: 'art_id clave existencia status servicio preCompraProm precioCompra imp_id',
    articuloimpuesto: 'art_id imp_id', impuesto: 'imp_id nombre impuesto tras status tipoFactor aplicarIVA' };
  const leer = async (sql, parametros) => {
    validarSQL(sql);
    consultas.push({ sql, parametros });
    if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) {
      return Object.entries(tablas).flatMap(([TABLE_NAME, campos]) => campos.split(' ')
        .filter(c => !sin.includes(`${TABLE_NAME}.${c}`)).map(COLUMN_NAME => ({ TABLE_NAME, COLUMN_NAME })));
    }
    if (sql.startsWith('SHOW INDEX')) return [{ Key_name: 'PRIMARY', Seq_in_index: 1, Column_name: 'linea_id' }];
    if (sql.includes('FROM `articuloimpuesto`')) {
      if (fallaImpuestos) throw new Error('ER_NO_SUCH_TABLE');
      return impuestos.filter(i => parametros.includes(i.art_id));
    }
    if (sql.includes('MAX(')) return [{ tope: '0' }];
    if (sql.includes('FROM `articulo` a WHERE a.`art_id` > ?')) {
      // Como MySQL: solo las columnas pedidas.
      const pedidas = f => (sql.includes('preCompraProm') ? f : { art_id: f.art_id, existencia: f.existencia });
      return filas.filter(f => BigInt(f.art_id) > BigInt(parametros[0])).slice(0, parametros[1]).map(pedidas);
    }
    const solo = f => (sql.includes('preCompraProm') ? { art_id: f.art_id, preCompraProm: f.preCompraProm, precioCompra: f.precioCompra }
      : { art_id: f.art_id });
    if (sql.includes('FROM `articulo` a WHERE a.`status` = 1 AND a.`servicio` = 0 AND a.`existencia` > ?')) {
      return filas.slice(0, parametros[1]).map(solo);
    }
    if (sql.includes('FROM `articulo` a ORDER BY')) return filas.slice(0, parametros[0]).map(solo);
    return [];
  };
  return { fuente: crearFuente({ pagina: fn => fn(leer), tamano: 100 }, {}), consultas };
}
test('costos: INFORMATION_SCHEMA confirma columnas; solo con ellas y pedidas se leen costo e impuestos', async () => {
  const { fuente, consultas } = prepararCostos();
  await fuente.validar();
  assert.equal(fuente.costosDisponibles, true);
  assert.equal(fuente.impuestosDisponibles, true);
  assert.deepEqual(await fuente.existencias('0', 500), [{ art_id: '8', existencia: '3.0000' }, { art_id: '9', existencia: '1.0000' }],
    'sin pedir costos (servidor viejo) la lectura es la de siempre');
  assert.ok(consultas.filter(q => q.sql.includes('FROM `articulo` a WHERE a.`art_id`')).every(q => q.sql === consultaExistencias));
  assert.equal(consultas.some(q => q.sql.includes('articuloimpuesto')), false);
  const conCosto = await fuente.existencias('0', 500, { costos: true });
  assert.equal(consultas.filter(q => q.sql.includes('`articulo` a WHERE a.`art_id`')).at(-1).sql, consultaExistenciasCosto);
  const q = consultas.at(-1);
  assert.equal(q.sql, 'SELECT ai.`art_id`, i.`imp_id`, i.`impuesto` AS tasa, i.`tras`, i.`status`, i.`tipoFactor` '
    + 'FROM `articuloimpuesto` ai JOIN `impuesto` i ON i.`imp_id` = ai.`imp_id` WHERE ai.`art_id` IN (?, ?) ORDER BY ai.`art_id`, i.`imp_id`');
  assert.deepEqual(q.parametros, ['8', '9']);
  assert.deepEqual(conCosto, [
    { art_id: '8', existencia: '3.0000', preCompraProm: '150.123', precioCompra: '170.000',
      impuestos: [{ imp_id: '1', tasa: '16.000000', tras: 1, status: 1, tipoFactor: 'Tasa' }] },
    { art_id: '9', existencia: '1.0000', preCompraProm: '0.000', precioCompra: '0.000', impuestos: [] }]);
  assert.equal(consultas.some(q => /articulo`?\.?`?imp_id|a\.`imp_id`/.test(q.sql)), false, 'articulo.imp_id viene en NULL: no se usa');
});
for (const falta of ['articulo.preCompraProm', 'articulo.precioCompra']) {
  test(`costos: sin ${falta} no se piden columnas de costo y las existencias siguen vivas`, async () => {
    const { fuente, consultas } = prepararCostos({ sin: [falta] });
    await fuente.validar();
    assert.equal(fuente.existenciasDisponibles, true);
    assert.equal(fuente.costosDisponibles, false);
    const filas = await fuente.existencias('0', 500, { costos: true });
    assert.deepEqual(filas.map(f => f.art_id), ['8', '9']);
    assert.ok(filas.every(f => !Object.hasOwn(f, 'preCompraProm') && !Object.hasOwn(f, 'precioCompra')));
    assert.equal(consultas.some(q => q.sql.includes('preCompraProm') || q.sql.includes('precioCompra')), false);
  });
}
for (const falta of ['impuesto.tipoFactor', 'articuloimpuesto.imp_id', 'impuesto.impuesto']) {
  test(`costos: sin ${falta} los impuestos salen null y el costo sigue`, async () => {
    const { fuente, consultas } = prepararCostos({ sin: [falta] });
    await fuente.validar();
    assert.equal(fuente.costosDisponibles, true);
    assert.equal(fuente.impuestosDisponibles, false);
    const filas = await fuente.existencias('0', 500, { costos: true });
    assert.ok(filas.every(f => f.impuestos === null));
    assert.equal(consultas.some(q => q.sql.includes('articuloimpuesto')), false);
  });
}
test('costos: si la lectura de impuestos falla, la pagina sale con impuestos null y no tumba la fuente', async () => {
  const { fuente } = prepararCostos({ fallaImpuestos: true });
  await fuente.validar();
  const filas = await fuente.existencias('0', 500, { costos: true });
  assert.deepEqual(filas.map(f => [f.art_id, f.preCompraProm, f.impuestos]), [['8', '150.123', null], ['9', '0.000', null]]);
});
test('costos: la falta de columnas de costo no detiene validar ni las ventas', async () => {
  const { fuente } = prepararCostos({ sin: ['articulo.preCompraProm', 'articulo.precioCompra', 'impuesto.impuesto'] });
  await fuente.validar();
  assert.equal(await fuente.tope(), '0');
});
test('diagnosticoCostos: metadatos y a lo mas 20 articulos, sin historial ni ventas', async () => {
  const filas = Array.from({ length: 30 }, (_, i) => ({ art_id: String(i + 1), preCompraProm: '1.000', precioCompra: '1.000' }));
  const { fuente, consultas } = prepararCostos({ filas, impuestos: [] });
  await fuente.validar();
  const antes = consultas.length;
  const info = await fuente.diagnosticoCostos(500);
  const hechas = consultas.slice(antes);
  assert.deepEqual(info.costos.faltantes, []);
  assert.deepEqual(info.costos.columnas, ['articulo.preCompraProm', 'articulo.precioCompra']);
  assert.deepEqual(info.impuestos.faltantes, []);
  assert.equal(info.muestra.length, 20);
  assert.ok(hechas.every(q => !/historial|venta|detallev|compra`|cliente/.test(q.sql)), JSON.stringify(hechas.map(q => q.sql)));
  assert.ok(hechas.some(q => q.parametros?.includes(20)));
  const sin = prepararCostos({ sin: ['articulo.preCompraProm', 'impuesto.tras'] });
  await sin.fuente.validar();
  const pobre = await sin.fuente.diagnosticoCostos(20);
  assert.deepEqual(pobre.costos.faltantes, ['articulo.preCompraProm']);
  assert.deepEqual(pobre.impuestos.faltantes, ['impuesto.tras']);
  assert.ok(pobre.muestra.every(f => !Object.hasOwn(f, 'precioCompra') && f.impuestos === null));
});

// ---- Revisión 2026-12-10: recomprobación de bajas por id, solo lectura, paginada y con LIMIT ----
test('existenciasIds: vuelve a leer por id solo las vigentes, en paginas con LIMIT y consulta que pasa la guardia', async () => {
  const filas = Array.from({ length: 700 }, (_, i) => ({ art_id: String(i + 1), existencia: '1.0000' }));
  const consultas = [];
  const leer = async (sql, parametros) => {
    validarSQL(sql);
    consultas.push({ sql, parametros });
    if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) {
      return Object.entries({ ...columnas, articulo: 'art_id clave existencia status servicio' }).flatMap(([TABLE_NAME, campos]) =>
        campos.split(' ').map(COLUMN_NAME => ({ TABLE_NAME, COLUMN_NAME })));
    }
    if (sql.startsWith('SHOW INDEX')) return [{ Key_name: 'PRIMARY', Seq_in_index: 1, Column_name: 'linea_id' }];
    if (sql.includes('a.`art_id` IN (')) {
      const ids = parametros.slice(0, -1);
      return filas.filter(f => ids.includes(f.art_id) && Number(f.art_id) % 2 === 0).slice(0, parametros.at(-1));
    }
    return [];
  };
  const fuente = crearFuente({ pagina: fn => fn(leer), tamano: 100 }, {});
  await fuente.validar();
  const pedidos = filas.map(f => f.art_id);
  const vigentes = await fuente.existenciasIds(pedidos);
  assert.equal(vigentes.length, 350);
  const hechas = consultas.filter(q => q.sql.includes('a.`art_id` IN ('));
  assert.equal(hechas.length, 2, 'paginas de 500');
  assert.ok(hechas.every(q => /a\.`status` = 1 AND a\.`servicio` = 0 ORDER BY a\.`art_id` LIMIT \?$/.test(q.sql)), hechas[0].sql);
  assert.deepEqual(hechas.map(q => q.parametros.length - 1), [500, 200]);
  assert.deepEqual(await fuente.existenciasIds([]), []);
});
