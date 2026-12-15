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

test('plan de consulta usa indices', t => {
  const { sqlite } = prepararDB(t);
  const plan = sqlite.prepare(`EXPLAIN QUERY PLAN ${SQL_MOVIMIENTOS}`).all({ suc: 1 }).map(r => r.detail);
  const escaneos = plan.filter(d => /^SCAN (d|dm|cd|td|v|vm|c|t)\b/.test(d));
  assert.deepEqual(escaneos, [], plan.join('\n'));
  const texto = plan.join('\n');
  for (const indice of ['sicar_detalles_articulo', 'sicar_detalles_mostrador_articulo', 'sicar_compras_articulo',
    'sicar_traspasos_detalle_articulo']) {
    assert.match(texto, new RegExp(`\\b${indice}\\b`), `${indice}\n${texto}`);
  }
});
