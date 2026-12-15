/**
 * Dinero parado en inventario (plan 2026-12-15, tarea 1): últimos movimientos por artículo, arranque de historia
 * y traspasos no ubicados. Solo lectura sobre las tablas SICAR.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('./sicarRepositorio');
const { SQL_MOVIMIENTOS, leerMovimientos, historiaDesde, traspasosNoUbicados } = require('./tableroParado');

const DIC_15 = new Date('2026-12-15T18:00:00.000Z'); // 15 de diciembre, 12:00 en la tienda
const IVA = { imp_id: '1', tasa: '16.000000', tras: 1, status: 1, tipo_factor: 'Tasa' };

function prepararDB(t) {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  crearRepositorioSicar(sqlite);
  let siguiente = 0;
  const id = () => String(++siguiente);
  const s = {
    tienda: suc => sqlite.prepare('INSERT OR IGNORE INTO sicar_tiendas(sucursal_id) VALUES (?)').run(suc),
    articulo(suc, art, { clave = `CL${art}`, descripcion = `Artículo ${art}`, departamento = 'GUITARRAS' } = {}) {
      s.tienda(suc);
      sqlite.prepare(`INSERT OR REPLACE INTO sicar_articulos (sucursal_id, art_id, clave, descripcion, departamento, actualizado_en)
        VALUES (?, ?, ?, ?, ?, 'x')`).run(suc, art, clave, descripcion, departamento);
    },
    existencia(suc, art, diezmilesimas) {
      s.tienda(suc);
      sqlite.prepare(`INSERT OR REPLACE INTO sicar_existencias (sucursal_id, art_id, existencia_diezmilesimas, actualizado_en)
        VALUES (?, ?, ?, 'x')`).run(suc, art, diezmilesimas);
    },
    costo(suc, art, prom, ultima = null, impuestos = [IVA]) {
      s.tienda(suc);
      sqlite.prepare(`INSERT OR REPLACE INTO sicar_inventario_costos (sucursal_id, art_id, estado, pre_compra_prom, precio_compra,
        impuestos, capturado_en, recibido_en) VALUES (?, ?, 'disponible', ?, ?, ?, 'x', 'x')`)
        .run(suc, art, prom, ultima, impuestos === null ? null : JSON.stringify(impuestos));
    },
    cliente: (suc, cli) => sqlite.prepare('INSERT OR IGNORE INTO sicar_clientes(sucursal_id, cli_id, nombre) VALUES (?, ?, ?)')
      .run(suc, cli, `Cliente ${cli}`),
    interna(suc, cli) {
      s.tienda(suc);
      s.cliente(suc, cli);
      sqlite.prepare(`INSERT INTO sicar_internas (sucursal_id, cli_id, motivo, usuario_id, fecha_hora)
        VALUES (?, ?, 'traspaso', 1, 'x')`).run(suc, cli);
    },
    // Venta a cliente. detalles: [{ art, cantidad }].
    venta(suc, { cli = '1', fecha = '2026-11-15T12:00:00', estado = 'vigente', detalles = [] } = {}) {
      s.tienda(suc);
      s.cliente(suc, cli);
      const ven = id();
      sqlite.prepare(`INSERT INTO sicar_ventas (sucursal_id, ven_id, cli_id, fecha_local, estado, total_centavos, revision, hash)
        VALUES (?, ?, ?, ?, ?, 10000, '1', 'h')`).run(suc, ven, cli, fecha, estado);
      detalles.forEach((d, renglon) => sqlite.prepare(`INSERT INTO sicar_detalles (sucursal_id, ven_id, art_id, renglon, descripcion,
        cantidad, precio_con, precio_sin, importe_centavos, descuento_centavos) VALUES (?, ?, ?, ?, 'Artículo', ?, '0', '0', 10000, 0)`)
        .run(suc, ven, d.art, renglon, d.cantidad ?? '1.0000'));
      return ven;
    },
    mostrador(suc, { fecha = '2026-11-15T12:00:00', estado = 'vigente', detalles = [] } = {}) {
      s.tienda(suc);
      const ven = id();
      sqlite.prepare(`INSERT INTO sicar_ventas_mostrador (sucursal_id, ven_id, fecha_local, estado, total_centavos, actualizado_en)
        VALUES (?, ?, ?, ?, 10000, 'x')`).run(suc, ven, fecha, estado);
      detalles.forEach((d, renglon) => sqlite.prepare(`INSERT INTO sicar_detalles_mostrador (sucursal_id, ven_id, renglon, art_id, cantidad,
        importe_centavos, descuento_centavos) VALUES (?, ?, ?, ?, ?, 10000, 0)`).run(suc, ven, renglon, d.art, d.cantidad ?? '1.0000'));
      return ven;
    },
    compra(suc, { fecha = '2026-11-15T12:00:00', estado = 'vigente', detalles = [] } = {}) {
      s.tienda(suc);
      const com = id();
      sqlite.prepare(`INSERT INTO sicar_compras (sucursal_id, com_id, fecha, pro_id, folio, comentario, estado, total_centavos,
        primera_vez, actualizado_en) VALUES (?, ?, ?, '1', ?, '', ?, 0, 'x', 'x')`).run(suc, com, fecha, `C${com}`, estado);
      detalles.forEach((d, renglon) => sqlite.prepare(`INSERT INTO sicar_compras_detalle (sucursal_id, com_id, renglon, art_id, cantidad,
        precio_sin_centavos, precio_con_centavos, importe_con_centavos) VALUES (?, ?, ?, ?, ?, 0, 0, 0)`)
        .run(suc, com, renglon, d.art, d.cantidad ?? '1.0000'));
      return com;
    },
    traspaso(suc, { tra = id(), folio = `F${tra}`, origen, destino, fecha = '2026-11-15', aplicado = null, estado = 'recibido',
      detalles = [] } = {}) {
      s.tienda(suc);
      sqlite.prepare(`INSERT INTO sicar_traspasos (sucursal_id, tra_id, folio, suc_origen, suc_destino, fecha, estado, fecha_aplicado,
        total_centavos, actualizado_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'x')`).run(suc, tra, folio, origen, destino, fecha, estado, aplicado);
      for (const d of detalles) {
        sqlite.prepare(`INSERT INTO sicar_traspasos_detalle (sucursal_id, tra_id, art_id, cantidad, precio_sin_centavos, precio_con_centavos)
          VALUES (?, ?, ?, ?, 0, 0)`).run(suc, tra, d.art, d.cantidad ?? '1.0000');
      }
      return tra;
    },
    mapa: (sicarSuc, sucursalId) => sqlite.prepare('INSERT OR REPLACE INTO sicar_sucursales_mapa (sicar_sucursal, sucursal_id) VALUES (?, ?)')
      .run(sicarSuc, sucursalId),
    // Deja la tienda con recorrido completo y cada existencia confirmada hace `horas` horas.
    fresca(suc, ahora, { horas = 0.5 } = {}) {
      s.tienda(suc);
      const antes = h => new Date(ahora.getTime() - h * 3600000).toISOString();
      const arts = sqlite.prepare('SELECT art_id FROM sicar_existencias WHERE sucursal_id=?').all(suc);
      sqlite.prepare(`INSERT OR REPLACE INTO sicar_inventario_agentes (sucursal_id, version, version_recibida_en, costos_recibidos_en,
        recorrido_iniciado_en, recorrido_articulos, recorrido_recibido_en) VALUES (?, '1.1.0', ?, ?, ?, ?, ?)`)
        .run(suc, antes(horas), antes(horas), antes(horas + 1), arts.length, antes(horas));
      for (const { art_id } of arts) {
        sqlite.prepare(`INSERT OR REPLACE INTO sicar_inventario_confirmaciones (sucursal_id, art_id, capturado_en, recibido_en)
          VALUES (?, ?, ?, ?)`).run(suc, art_id, antes(horas), antes(horas));
      }
    },
  };
  return { sqlite, s };
}

test('ultimos movimientos por fuente', t => {
  const { sqlite, s } = prepararDB(t);
  s.existencia(1, '1', 20000);
  s.existencia(1, '2', 0);
  s.existencia(1, '3', -10000);
  s.venta(1, { cli: '5', fecha: '2026-09-16T10:00:00', detalles: [{ art: '1' }] });
  s.venta(1, { cli: '5', fecha: '2026-12-10T10:00:00', estado: 'cancelada', detalles: [{ art: '1' }] });
  s.interna(1, '9');
  s.venta(1, { cli: '9', fecha: '2026-09-01T09:00:00', detalles: [{ art: '1' }] });
  s.mostrador(1, { fecha: '2026-10-01T12:00:00', detalles: [{ art: '1' }] });
  s.mostrador(1, { fecha: '2026-12-01T12:00:00', estado: 'cancelada', detalles: [{ art: '1' }] });
  s.compra(1, { fecha: '2026-11-02T08:00:00', detalles: [{ art: '1', cantidad: '2.0000' }] });
  s.compra(1, { fecha: '2026-12-01T08:00:00', estado: 'cancelada', detalles: [{ art: '1', cantidad: '3.0000' }] });
  s.compra(1, { fecha: '2026-12-05T08:00:00', detalles: [{ art: '1', cantidad: '0.0000' }] });
  // Movimientos de los artículos sin existencia positiva: no deben aparecer de todos modos.
  s.venta(1, { cli: '5', fecha: '2026-09-16T10:00:00', detalles: [{ art: '2' }, { art: '3' }] });
  // Otra tienda con el mismo art_id no se mezcla.
  s.existencia(2, '1', 10000);
  s.venta(2, { cli: '5', fecha: '2026-12-12T10:00:00', detalles: [{ art: '1' }] });

  const m = leerMovimientos(sqlite, 1);
  assert.deepEqual([...m.keys()], ['1']);
  assert.deepEqual(m.get('1'), {
    venta_cliente: '2026-09-16', venta_mostrador: '2026-10-01', interna: '2026-09-01', compra: '2026-11-02', traspaso: null,
  });
  assert.equal(leerMovimientos(sqlite, 2).get('1').venta_cliente, '2026-12-12');
});

test('traspaso solo de la fila del destino', t => {
  const { sqlite, s } = prepararDB(t);
  s.mapa('10', 1);
  s.mapa('20', 2);
  s.mapa('60', 6);
  for (const art of ['1', '2', '3', '4', '5', '9']) s.existencia(1, art, 10000);
  s.traspaso(1, { origen: '60', destino: '10', fecha: '2026-11-20', aplicado: '2026-11-21T09:00:00', detalles: [{ art: '1' }] });
  s.traspaso(1, { origen: '60', destino: '10', fecha: '2026-11-20', detalles: [{ art: '2' }] });
  s.traspaso(1, { origen: '60', destino: '10', fecha: '2026-11-20', estado: 'enviado', detalles: [{ art: '3' }] });
  s.traspaso(1, { origen: '60', destino: '10', fecha: '2026-11-20', estado: 'cancelado', detalles: [{ art: '4' }] });
  s.traspaso(1, { origen: '10', destino: '20', fecha: '2026-11-20', aplicado: '2026-11-21T09:00:00', detalles: [{ art: '5' }] });
  s.traspaso(6, { folio: 'F9', origen: '60', destino: '10', fecha: '2026-11-25', aplicado: '2026-11-26T09:00:00', detalles: [{ art: '9' }] });

  const m = leerMovimientos(sqlite, 1);
  assert.equal(m.get('1').traspaso, '2026-11-21', 'usa fecha_aplicado');
  assert.equal(m.get('2').traspaso, '2026-11-20', 'sin fecha_aplicado usa fecha');
  assert.equal(m.get('3').traspaso, null, 'enviado no cuenta');
  assert.equal(m.get('4').traspaso, null, 'cancelado no cuenta');
  assert.equal(m.get('5').traspaso, null, 'la tienda es origen');
  assert.equal(m.get('9').traspaso, null, 'la copia del origen no reinicia');
  assert.equal(traspasosNoUbicados(sqlite, 1), 1);
  assert.equal(traspasosNoUbicados(sqlite, 6), 0, 'el destino no es CEDIS');

  s.traspaso(1, { folio: 'F9', origen: '60', destino: '10', fecha: '2026-11-25', aplicado: '2026-11-26T09:00:00', detalles: [{ art: '9' }] });
  assert.equal(traspasosNoUbicados(sqlite, 1), 0);
  assert.equal(leerMovimientos(sqlite, 1).get('9').traspaso, '2026-11-26');
});

test('arranque de historia', t => {
  const { sqlite, s } = prepararDB(t);
  s.venta(1, { fecha: '2024-01-10T10:00:00' });
  s.compra(1, { fecha: '2023-05-02T10:00:00' });
  s.traspaso(1, { origen: '60', destino: '10', fecha: '2024-02-01' });
  s.mostrador(1, { fecha: '2025-01-03T11:00:00' });
  assert.equal(historiaDesde(sqlite, 1, DIC_15), '2025-01-01');

  s.mostrador(3, { fecha: '2026-05-10T11:00:00' });
  s.venta(3, { fecha: '2024-01-10T10:00:00' });
  s.compra(3, { fecha: '2023-05-02T10:00:00' });
  assert.equal(historiaDesde(sqlite, 3, DIC_15), '2026-05-01');

  s.venta(4, { fecha: '2024-03-05T10:00:00', estado: 'cancelada' });
  s.venta(4, { fecha: '2024-06-05T10:00:00' });
  assert.equal(historiaDesde(sqlite, 4, DIC_15), '2024-03-05', 'sin mostrador ni compras: arranque de ventas de cliente');

  s.tienda(5);
  assert.equal(historiaDesde(sqlite, 5, DIC_15), null);
});

// Ventas a cliente, compras y traspasos se cargan desde el primer registro de SICAR: su arranque es el primer evento,
// no un recorte. Solo el mostrador está recortado (2025-01-01). Una compra o traspaso reciente no debe acortar la historia.
test('compra o traspaso recientes no recortan la historia', t => {
  const { sqlite, s } = prepararDB(t);
  s.venta(1, { fecha: '2024-01-10T10:00:00' });
  s.compra(1, { fecha: '2026-12-01T10:00:00' });
  s.traspaso(1, { origen: '60', destino: '10', fecha: '2026-11-20' });
  s.mostrador(1, { fecha: '2025-01-03T11:00:00' });
  assert.equal(historiaDesde(sqlite, 1, DIC_15), '2025-01-01');

  s.venta(6, { fecha: '2024-03-05T10:00:00' });
  s.traspaso(6, { origen: '10', destino: '60', fecha: '2026-12-10' });
  assert.equal(historiaDesde(sqlite, 6, DIC_15), '2024-03-05', 'sin mostrador: el primer evento de las fuentes completas');
});

test('plan de consulta usa indices', t => {
  const { sqlite } = prepararDB(t);
  const plan = sqlite.prepare(`EXPLAIN QUERY PLAN ${SQL_MOVIMIENTOS}`).all({ suc: 1 }).map(r => r.detail);
  const escaneos = plan.filter(d => /^SCAN (d|dm|cd|td|v|vm|c|t|e)\b/.test(d));
  assert.deepEqual(escaneos, [], plan.join('\n'));
  const texto = plan.join('\n');
  // Una pasada por fuente: ventas por su índice de tienda y renglones por su llave (sucursal_id, ven_id).
  for (const indice of ['sicar_ventas_cliente', 'sqlite_autoindex_sicar_detalles_1', 'sicar_ventas_mostrador_fecha',
    'sqlite_autoindex_sicar_detalles_mostrador_1', 'sicar_compras_articulo', 'sicar_traspasos_detalle_articulo']) {
    assert.match(texto, new RegExp(`\\b${indice}\\b`), `${indice}\n${texto}`);
  }
});

// --- Tarea 2: reloj por artículo y detalle de una tienda ---

const { CRITERIO_SICAR4 } = require('./tableroInventario');
const { GRUPOS, grupoDe, diasEntre, relojArticulo, paradoDeTienda } = require('./tableroParado');

const TIENDA_1 = { id: 1, nombre: 'Ocosingo' };

// Fixture principal del plan (tienda 1). Historia como en la tarea 1 → '2025-01-01'. Costo 100.000 + IVA 16 % = '11600'.
function sembrarFixture(s) {
  s.mapa('10', 1);
  s.mapa('20', 2);
  s.venta(1, { fecha: '2024-01-10T10:00:00' });
  s.compra(1, { fecha: '2023-05-02T10:00:00' });
  s.traspaso(1, { origen: '60', destino: '10', fecha: '2024-02-01' });
  s.mostrador(1, { fecha: '2025-01-03T11:00:00' });
  const art = (a, piezas, { prom = '100.000', ultima = null } = {}) => {
    s.articulo(1, a);
    s.existencia(1, a, Math.round(piezas * 10000));
    s.costo(1, a, prom, ultima);
  };
  const venta = (a, dia) => s.venta(1, { fecha: `${dia}T10:00:00`, detalles: [{ art: a }] });
  art('A1', 3); venta('A1', '2026-09-16');
  art('A2', 1); venta('A2', '2026-09-17');
  art('A3', 2); venta('A3', '2026-06-18');
  s.compra(1, { fecha: '2026-12-01T08:00:00', detalles: [{ art: 'A3', cantidad: '0.0000' }] });
  art('A4', 1); venta('A4', '2026-06-19');
  s.traspaso(1, { origen: '10', destino: '20', fecha: '2026-12-01', aplicado: '2026-12-01T09:00:00', detalles: [{ art: 'A4' }] });
  art('A5', 1); venta('A5', '2025-12-15');
  s.venta(1, { fecha: '2026-12-10T10:00:00', estado: 'cancelada', detalles: [{ art: 'A5' }] });
  art('A6', 1); venta('A6', '2025-12-16');
  s.mostrador(1, { fecha: '2026-12-01T12:00:00', estado: 'cancelada', detalles: [{ art: 'A6' }] });
  art('A7', 5); venta('A7', '2025-03-01');
  s.compra(1, { fecha: '2026-12-01T08:00:00', detalles: [{ art: 'A7', cantidad: '5.0000' }] });
  art('A8', 1); venta('A8', '2025-03-01');
  s.traspaso(1, { origen: '60', destino: '10', fecha: '2026-11-20', aplicado: '2026-11-21T09:00:00', detalles: [{ art: 'A8' }] });
  art('A9', 1); venta('A9', '2026-03-01');
  s.interna(1, '9');
  s.venta(1, { cli: '9', fecha: '2026-09-01T10:00:00', detalles: [{ art: 'A9' }] });
  art('A10', 1, { prom: '0', ultima: '0.000' }); venta('A10', '2025-06-01');
  art('A11', 2);
  art('A12', 1.5, { prom: '150.125' }); venta('A12', '2026-01-01');
  art('A13', -1);
  art('A14', 0);
}

function paradoFixture(t, ahora = DIC_15) {
  const { sqlite, s } = prepararDB(t);
  sembrarFixture(s);
  const repo = crearRepositorioSicar(sqlite);
  return paradoDeTienda({ sqlite, filas: repo.inventario.leerBaseInventario(1), sucursal: TIENDA_1, ahora, criterio: CRITERIO_SICAR4 });
}
const porArt = r => new Map(r.articulos.map(a => [a.art_id, a]));

test('grupos, diasEntre y reloj puro', () => {
  assert.deepEqual(GRUPOS.map(g => g.clave), ['90', '180', '365']);
  assert.ok(Object.isFrozen(GRUPOS));
  assert.deepEqual([89, 90, 179, 180, 364, 365, 2000, null, -3].map(grupoDe), [null, '90', '90', '180', '180', '365', '365', null, null]);
  assert.equal(diasEntre('2025-01-01', '2026-12-15'), 713);
  assert.equal(diasEntre('2026-03-07', '2026-03-09'), 2, 'sin corrimiento por horario de verano');
  const sin = { venta_cliente: null, venta_mostrador: null, interna: null, compra: null, traspaso: null };
  assert.deepEqual(relojArticulo({ mov: sin, historiaDesde: null, hoy: '2026-12-15' }),
    { dias_parado: null, al_menos: true, ultima_venta: null, ultimo_movimiento: { tipo: null, fecha: null } });
  const empate = { ...sin, venta_mostrador: '2026-10-01', interna: '2026-10-01', compra: '2026-10-01', traspaso: '2026-10-01' };
  assert.deepEqual(relojArticulo({ mov: empate, historiaDesde: '2025-01-01', hoy: '2026-12-15' }),
    { dias_parado: 75, al_menos: false, ultima_venta: '2026-10-01', ultimo_movimiento: { tipo: 'venta', fecha: '2026-10-01' } });
  assert.deepEqual(relojArticulo({ mov: { ...sin, compra: '2026-10-01', traspaso: '2026-10-01' }, historiaDesde: null, hoy: '2026-12-15' })
    .ultimo_movimiento, { tipo: 'compra', fecha: '2026-10-01' });
});

test('grupos y fronteras exactas', t => {
  const r = paradoFixture(t);
  assert.equal(r.sucursal_id, 1);
  assert.equal(r.nombre, 'Ocosingo');
  assert.equal(r.historia_desde, '2025-01-01');
  assert.equal(r.historia_corta, false);
  assert.equal(r.traspasos_no_ubicados, 0);
  assert.deepEqual(r.grupos, {
    90: { articulos: 3, valor_centavos: '58000', articulos_sin_costo: 0 },
    180: { articulos: 3, valor_centavos: '60922', articulos_sin_costo: 0 },
    365: { articulos: 3, valor_centavos: '34800', articulos_sin_costo: 1 },
  });
  assert.deepEqual(r.total, { articulos: 9, valor_centavos: '153722', articulos_sin_costo: 1 });
  assert.equal(r.sin_costo, 1);
  assert.equal(r.iva_pendiente, 0);
  const a = porArt(r);
  assert.deepEqual(a.get('A1'), { art_id: 'A1', clave: 'CLA1', descripcion: 'Artículo A1', grupo: '90', existencia_diezmilesimas: '30000',
    costo_unitario_centavos: '11600', valor_centavos: '34800', dias_parado: 90, al_menos: false, ultima_venta: '2026-09-16',
    ultimo_movimiento: { tipo: 'venta', fecha: '2026-09-16' } });
  assert.equal(a.has('A2'), false, '89 días');
  assert.deepEqual([a.get('A5').grupo, a.get('A5').dias_parado, a.get('A5').valor_centavos], ['365', 365, '11600'], 'venta cancelada no cuenta');
  assert.deepEqual([a.get('A6').grupo, a.get('A6').dias_parado], ['180', 364], 'mostrador cancelado no cuenta');
  assert.deepEqual(a.get('A11'), { art_id: 'A11', clave: 'CLA11', descripcion: 'Artículo A11', grupo: '365', existencia_diezmilesimas: '20000',
    costo_unitario_centavos: '11600', valor_centavos: '23200', dias_parado: 713, al_menos: true, ultima_venta: null,
    ultimo_movimiento: { tipo: null, fecha: null } });
  assert.deepEqual([a.get('A12').grupo, a.get('A12').dias_parado, a.get('A12').costo_unitario_centavos, a.get('A12').valor_centavos],
    ['180', 348, '17415', '26122']);
  assert.equal(a.has('A13'), false);
  assert.equal(a.has('A14'), false);
});

test('compra y traspaso recibidos reinician el reloj', t => {
  const a = porArt(paradoFixture(t));
  assert.equal(a.has('A7'), false, 'compra reciente');
  assert.equal(a.has('A8'), false, 'traspaso recibido reciente');
  assert.deepEqual([a.get('A3').grupo, a.get('A3').dias_parado, a.get('A3').valor_centavos], ['180', 180, '23200'], 'compra en 0 no reinicia');
  assert.deepEqual([a.get('A4').grupo, a.get('A4').dias_parado, a.get('A4').valor_centavos], ['90', 179, '11600'], 'salida no reinicia');
  assert.deepEqual(a.get('A4').ultimo_movimiento, { tipo: 'venta', fecha: '2026-06-19' });
});

test('interna reinicia sin ser venta', t => {
  const a9 = porArt(paradoFixture(t)).get('A9');
  assert.deepEqual([a9.grupo, a9.dias_parado, a9.al_menos, a9.ultima_venta], ['90', 105, false, '2026-03-01']);
  assert.deepEqual(a9.ultimo_movimiento, { tipo: 'salida_interna', fecha: '2026-09-01' });
});

test('sin costo cuenta pero no suma', t => {
  const r = paradoFixture(t);
  const a10 = porArt(r).get('A10');
  assert.equal(a10.grupo, '365');
  assert.equal(a10.valor_centavos, null);
  assert.equal(a10.costo_unitario_centavos, null);
  assert.equal(r.grupos['365'].articulos_sin_costo, 1);
  assert.equal(r.grupos['365'].valor_centavos, '34800');
});

test('orden por valor con sin costo al final', t => {
  assert.deepEqual(paradoFixture(t).articulos.map(a => a.art_id), ['A1', 'A12', 'A11', 'A3', 'A5', 'A6', 'A4', 'A9', 'A10']);
});

test('historia corta no llega a 365', t => {
  const { sqlite, s } = prepararDB(t);
  s.mostrador(3, { fecha: '2026-05-10T11:00:00' });
  for (const art of ['B1', 'B2']) {
    s.articulo(3, art);
    s.existencia(3, art, 10000);
    s.costo(3, art, '100.000');
  }
  s.venta(3, { fecha: '2024-03-01T10:00:00', detalles: [{ art: 'B1' }] });
  const filas = crearRepositorioSicar(sqlite).inventario.leerBaseInventario(3);
  const r = paradoDeTienda({ sqlite, filas, sucursal: { id: 3, nombre: 'San Cristóbal' }, ahora: DIC_15, criterio: CRITERIO_SICAR4 });
  assert.equal(r.historia_desde, '2026-05-01');
  assert.equal(r.historia_corta, true);
  const a = porArt(r);
  assert.deepEqual([a.get('B1').al_menos, a.get('B1').dias_parado, a.get('B1').grupo, a.get('B1').ultima_venta], [true, 228, '180', '2024-03-01']);
  assert.deepEqual(a.get('B1').ultimo_movimiento, { tipo: 'venta', fecha: '2024-03-01' });
  assert.deepEqual([a.get('B2').al_menos, a.get('B2').dias_parado, a.get('B2').grupo], [true, 228, '180']);
  assert.deepEqual(r.grupos['365'], { articulos: 0, valor_centavos: '0', articulos_sin_costo: 0 });
});

test('reloj inyectable en zona de la tienda', t => {
  const base = paradoFixture(t);
  assert.deepEqual(paradoFixture(t, new Date('2026-12-16T05:30:00.000Z')), base, '23:30 del 15 en la tienda');
  const a2 = porArt(paradoFixture(t, new Date('2026-12-16T06:00:00.000Z'))).get('A2');
  assert.ok(a2, '00:00 del 16 en la tienda');
  assert.deepEqual([a2.grupo, a2.dias_parado], ['90', 90]);
});

// --- Tarea 3: resumen del negocio y estado provisional (opción B) ---

const { resumirInventario } = require('./tableroInventario');
const { resumirParado } = require('./tableroParado');

const SUCURSALES = [{ id: 1, nombre: 'Ocosingo' }, { id: 2, nombre: 'Yajalón' }, { id: 4, nombre: 'Palenque' },
  { id: 5, nombre: 'MercadoLibre' }, { id: 6, nombre: 'CEDIS' }];
const solo = (...ids) => SUCURSALES.filter(x => ids.includes(x.id));

// Tienda 2: C1 parado con costo (venta 2026-08-01 → 136 días, $116.00) y C2 sin costo vendido ayer (no parado).
function sembrarTienda2(s) {
  s.venta(2, { fecha: '2024-01-10T10:00:00' });
  s.articulo(2, 'C1');
  s.existencia(2, 'C1', 10000);
  s.costo(2, 'C1', '100.000');
  s.venta(2, { fecha: '2026-08-01T10:00:00', detalles: [{ art: 'C1' }] });
  s.articulo(2, 'C2');
  s.existencia(2, 'C2', 10000);
  s.costo(2, 'C2', '0', '0.000');
  s.venta(2, { fecha: '2026-12-14T10:00:00', detalles: [{ art: 'C2' }] });
}

function resumen(sqlite, sucursales, extra = {}) {
  const { inventario } = crearRepositorioSicar(sqlite);
  return resumirParado({ sqlite, inventario, sucursales, ahora: DIC_15, ...extra });
}
const tiendaDe = (r, id) => r.tiendas.find(x => x.sucursal_id === id);

test('sin costo no parado no vuelve provisional', t => {
  const { sqlite, s } = prepararDB(t);
  sembrarTienda2(s);
  s.fresca(2, DIC_15);
  const r = resumen(sqlite, solo(2));
  const t2 = tiendaDe(r, 2);
  assert.equal(t2.estado, 'definitivo');
  assert.deepEqual(t2.motivos, []);
  assert.deepEqual(t2.grupos['90'], { articulos: 1, valor_centavos: '11600', articulos_sin_costo: 0 });
  assert.equal(t2.sin_costo, 0);
  assert.equal(Object.hasOwn(t2, 'articulos'), false, 'sin detalle por omisión');
  assert.equal(r.fecha, '2026-12-15');
  assert.equal(r.calculado_en, DIC_15.toISOString());
  const { inventario } = crearRepositorioSicar(sqlite);
  const fase2 = resumirInventario({ sucursales: solo(2), filas: inventario.leerBaseInventario(), agentes: inventario.leerAgentes(),
    ahora: DIC_15, criterioConfirmado: CRITERIO_SICAR4 });
  assert.equal(fase2.tiendas[0].estado, 'pendiente', 'fase 2 sí la marca pendiente por el artículo sin costo');
  const conDetalle = tiendaDe(resumen(sqlite, solo(2), { conDetalle: true }), 2);
  assert.deepEqual(conDetalle.articulos.map(a => a.art_id), ['C1']);
});

test('datos viejos o recorrido incompleto son provisionales', t => {
  {
    const { sqlite, s } = prepararDB(t);
    sembrarTienda2(s);
    s.fresca(2, DIC_15, { horas: 40 });
    const t2 = tiendaDe(resumen(sqlite, solo(2)), 2);
    assert.equal(t2.estado, 'provisional');
    assert.deepEqual(t2.motivos, ['vieja']);
    assert.equal(t2.grupos['90'].valor_centavos, '11600', 'la cifra conocida se conserva');
  }
  {
    const { sqlite, s } = prepararDB(t);
    sembrarTienda2(s);
    const t2 = tiendaDe(resumen(sqlite, solo(2)), 2);
    assert.equal(t2.estado, 'provisional');
    assert.ok(t2.motivos.includes('recorrido_incompleto'), t2.motivos.join(','));
    assert.equal(t2.motivos[0], 'recorrido_incompleto');
  }
  {
    const { sqlite, s } = prepararDB(t);
    sembrarFixture(s);
    s.fresca(1, DIC_15);
    const t1 = tiendaDe(resumen(sqlite, solo(1)), 1);
    assert.equal(t1.estado, 'provisional');
    assert.deepEqual(t1.motivos, ['sin_costo']);
    assert.deepEqual(t1.total, { articulos: 9, valor_centavos: '153722', articulos_sin_costo: 1 });
  }
});

test('iva pendiente parado vuelve provisional', t => {
  const { sqlite, s } = prepararDB(t);
  sembrarTienda2(s);
  s.articulo(2, 'C3');
  s.existencia(2, 'C3', 10000);
  s.costo(2, 'C3', '100.000', null, null);
  s.venta(2, { fecha: '2026-05-01T10:00:00', detalles: [{ art: 'C3' }] });
  s.fresca(2, DIC_15);
  const t2 = tiendaDe(resumen(sqlite, solo(2)), 2);
  assert.equal(t2.iva_pendiente, 1);
  assert.equal(t2.estado, 'provisional');
  assert.deepEqual(t2.motivos, ['iva_pendiente']);
  assert.deepEqual(t2.grupos['180'], { articulos: 1, valor_centavos: '0', articulos_sin_costo: 1 });
});

test('total global provisional si una tienda lo es', t => {
  const { sqlite, s } = prepararDB(t);
  sembrarFixture(s);
  sembrarTienda2(s);
  s.fresca(2, DIC_15);
  s.articulo(5, 'M1');
  s.existencia(5, 'M1', 10000);
  s.costo(5, 'M1', '100.000');
  s.venta(5, { fecha: '2024-01-10T10:00:00' });
  const r = resumen(sqlite, solo(5, 2, 1));
  assert.deepEqual(r.tiendas.map(x => x.sucursal_id), [1, 2], 'MercadoLibre fuera, orden por id');
  assert.equal(tiendaDe(r, 1).estado, 'provisional');
  assert.equal(tiendaDe(r, 2).estado, 'definitivo');
  assert.deepEqual(r.total.grupos['90'], { articulos: 4, valor_centavos: '69600', articulos_sin_costo: 0 });
  assert.deepEqual(r.total.grupos['365'], { articulos: 3, valor_centavos: '34800', articulos_sin_costo: 1 });
  assert.equal(r.total.valor_centavos, '165322');
  assert.equal(r.total.articulos, 10);
  assert.equal(r.total.articulos_sin_costo, 1);
  assert.equal(r.total.estado, 'provisional');
  assert.deepEqual(r.total.pendientes, [1]);
  assert.deepEqual(r.tiendas.map(x => x.traspasos_no_ubicados), [0, 1], 'A4 salió de Ocosingo y Yajalón aún no manda su fila');
  assert.equal(r.total.traspasos_no_ubicados, 1);

  const r2 = resumen(sqlite, solo(2));
  assert.equal(r2.total.estado, 'definitivo');
  assert.deepEqual(r2.total.pendientes, []);
  assert.equal(r2.total.valor_centavos, '11600');

  const r4 = resumen(sqlite, solo(2, 4));
  const t4 = tiendaDe(r4, 4);
  assert.equal(t4.estado, 'sin_datos');
  assert.deepEqual(Object.values(t4.grupos).map(g => g.valor_centavos), [null, null, null]);
  assert.equal(t4.total.valor_centavos, null);
  assert.equal(r4.total.estado, 'provisional');
  assert.deepEqual(r4.total.pendientes, [4]);
  assert.equal(r4.total.valor_centavos, '11600', 'suma solo tiendas con datos');
});

test('CEDIS aparece y solo MercadoLibre queda fuera', t => {
  const { sqlite, s } = prepararDB(t);
  s.venta(6, { fecha: '2024-01-10T10:00:00' });
  s.articulo(6, 'D1');
  s.existencia(6, 'D1', 20000);
  s.costo(6, 'D1', '100.000');
  s.venta(6, { fecha: '2026-08-01T10:00:00', detalles: [{ art: 'D1' }] });
  s.fresca(6, DIC_15);
  s.existencia(5, 'M1', 10000);
  const r = resumen(sqlite, SUCURSALES);
  assert.deepEqual(r.tiendas.map(x => x.sucursal_id), [1, 2, 4, 6]);
  const cedis = tiendaDe(r, 6);
  assert.equal(cedis.nombre, 'CEDIS');
  assert.equal(cedis.estado, 'definitivo');
  assert.deepEqual(cedis.grupos['90'], { articulos: 1, valor_centavos: '23200', articulos_sin_costo: 0 });
  assert.deepEqual(r.total.pendientes, [1, 2, 4]);
});

test('sin historia con existencias no inventa grupos', t => {
  const { sqlite, s } = prepararDB(t);
  s.articulo(2, 'E1');
  s.existencia(2, 'E1', 10000);
  s.costo(2, 'E1', '100.000');
  s.fresca(2, DIC_15);
  const r = resumen(sqlite, solo(2));
  const t2 = tiendaDe(r, 2);
  assert.equal(t2.estado, 'sin_historia');
  assert.equal(t2.historia_desde, null);
  assert.equal(t2.grupos, null);
  assert.equal(r.total.estado, 'provisional');
  assert.deepEqual(r.total.pendientes, [2]);
  assert.equal(r.total.valor_centavos, null, 'ninguna tienda con datos: no se inventa $0');
});

test('consultar no escribe', t => {
  const { sqlite, s } = prepararDB(t);
  sembrarFixture(s);
  const { inventario } = crearRepositorioSicar(sqlite);
  const antes = sqlite.prepare('SELECT total_changes() AS n').get().n;
  resumirParado({ sqlite, inventario, sucursales: SUCURSALES, ahora: DIC_15, conDetalle: true });
  assert.equal(sqlite.prepare('SELECT total_changes() AS n').get().n, antes);
});

test('la version que cede el hilo da lo mismo y suelta entre tiendas', async t => {
  const { resumirParadoCediendo } = require('./tableroParado');
  const { sqlite, s } = prepararDB(t);
  sembrarFixture(s);
  sembrarTienda2(s);
  s.fresca(2, DIC_15);
  const { inventario } = crearRepositorioSicar(sqlite);
  for (const conDetalle of [false, true]) {
    let cesiones = 0;
    const r = await resumirParadoCediendo({ sqlite, inventario, sucursales: SUCURSALES, ahora: DIC_15, conDetalle,
      ceder: async () => { cesiones += 1; } });
    assert.deepEqual(r, resumen(sqlite, SUCURSALES, { conDetalle }));
    assert.equal(cesiones, 4, 'una cesión antes de cada tienda incluida (1, 2, 4 y 6)');
  }
  // Sin ceder inyectado usa setImmediate y el resultado es el mismo.
  assert.deepEqual(await resumirParadoCediendo({ sqlite, inventario, sucursales: SUCURSALES, ahora: DIC_15 }),
    resumen(sqlite, SUCURSALES));
});
test('un lote que llega mientras se cede no mezcla dos estados de una tienda', async t => {
  const { resumirParadoCediendo } = require('./tableroParado');
  const { sqlite, s } = prepararDB(t);
  sembrarFixture(s);
  sembrarTienda2(s);
  // C5: vendido en 2025 y otra vez ayer (no parado). El lote cancela la venta de ayer y deja su existencia en 0.
  s.articulo(2, 'C5');
  s.existencia(2, 'C5', 10000);
  s.costo(2, 'C5', '100.000');
  s.venta(2, { fecha: '2025-01-10T10:00:00', detalles: [{ art: 'C5' }] });
  const ayer = s.venta(2, { fecha: '2026-12-14T11:00:00', detalles: [{ art: 'C5' }] });
  s.fresca(2, DIC_15);
  const lote = () => {
    sqlite.prepare(`UPDATE sicar_ventas SET estado = 'cancelada' WHERE sucursal_id = 2 AND ven_id = ?`).run(ayer);
    sqlite.prepare(`UPDATE sicar_existencias SET existencia_diezmilesimas = 0 WHERE sucursal_id = 2 AND art_id = 'C5'`).run();
  };
  const antes = tiendaDe(resumen(sqlite, solo(2)), 2);
  let cesiones = 0;
  const { inventario } = crearRepositorioSicar(sqlite);
  const r = await resumirParadoCediendo({ sqlite, inventario, sucursales: solo(1, 2), ahora: DIC_15,
    ceder: async () => { cesiones += 1; if (cesiones === 2) lote(); } });
  const despues = tiendaDe(resumen(sqlite, solo(2)), 2);
  // Antes C5 no está parado (vendido ayer) y después no tiene existencia: en ningún estado real suma. Mezclados (existencia
  // de antes con movimientos de después) aparecería como parado desde 2025: una cifra que no corresponde a nada.
  const t2 = tiendaDe(r, 2);
  assert.ok([antes, despues].some(x => JSON.stringify(x) === JSON.stringify(t2)),
    `tienda 2 mezcla estados: ${JSON.stringify(t2.total)} (antes ${JSON.stringify(antes.total)}, después ${JSON.stringify(despues.total)})`);
});
test('el detalle manda la existencia como texto de diezmilesimas', t => {
  const { sqlite, s } = prepararDB(t);
  sembrarTienda2(s);
  s.existencia(2, 'C1', 30000);
  s.fresca(2, DIC_15);
  const c1 = tiendaDe(resumen(sqlite, solo(2), { conDetalle: true }), 2).articulos.find(a => a.art_id === 'C1');
  assert.equal(c1.existencia_diezmilesimas, '30000');
});