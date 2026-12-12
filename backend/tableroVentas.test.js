/**
 * Tablero de ventas y utilidad (plan 2026-12-10, tareas 5 y 6): ventas oficiales, comparaciones, serie y utilidad.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('./sicarRepositorio');
const { ventaSicarDelMes } = require('./objetivosAvance');
const { periodosVentas, consultarVentasMes, consultarSerieVentas, consultarUtilidadTienda } = require('./tableroVentas');

const DIC_10 = new Date('2026-12-10T18:00:00.000Z'); // 10 de diciembre, 12:00 en la tienda
const SUCURSALES = [{ id: 1, nombre: 'Ocosingo' }, { id: 2, nombre: 'Yajalón' }, { id: 5, nombre: 'MercadoLibre' },
  { id: 6, nombre: 'CEDIS' }, { id: 7, nombre: 'Innotec' }];

function prepararDB(t) {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  crearRepositorioSicar(sqlite);
  let siguiente = 0;
  const s = {
    tienda: suc => sqlite.prepare('INSERT OR IGNORE INTO sicar_tiendas(sucursal_id) VALUES (?)').run(suc),
    interna(suc, cli) {
      s.cliente(suc, cli);
      sqlite.prepare(`INSERT INTO sicar_internas (sucursal_id, cli_id, motivo, usuario_id, fecha_hora)
        VALUES (?, ?, 'traspaso', 1, 'x')`).run(suc, cli);
    },
    cliente: (suc, cli) => sqlite.prepare('INSERT OR IGNORE INTO sicar_clientes(sucursal_id, cli_id, nombre) VALUES (?, ?, ?)')
      .run(suc, cli, `Cliente ${cli}`),
    // Venta a cliente (cli) o de mostrador (sin cli). detalles: [{ art, cantidad, importe, descuento }].
    venta(suc, { cli = null, fecha = '2026-11-15T12:00:00', estado = 'vigente', centavos = 10000, ven, detalles = [] } = {}) {
      s.tienda(suc);
      const id = ven ?? String(++siguiente);
      if (cli || estado === 'excluida') {
        if (cli) s.cliente(suc, cli);
        sqlite.prepare(`INSERT INTO sicar_ventas (sucursal_id, ven_id, cli_id, fecha_local, estado, total_centavos, revision, hash)
          VALUES (?, ?, ?, ?, ?, ?, '1', 'h')`).run(suc, id, cli, fecha, estado, centavos);
      } else {
        sqlite.prepare(`INSERT INTO sicar_ventas_mostrador (sucursal_id, ven_id, fecha_local, estado, total_centavos, actualizado_en)
          VALUES (?, ?, ?, ?, ?, 'x')`).run(suc, id, fecha, estado, centavos);
      }
      detalles.forEach((d, renglon) => {
        if (cli || estado === 'excluida') {
          sqlite.prepare(`INSERT INTO sicar_detalles (sucursal_id, ven_id, art_id, renglon, descripcion, cantidad, precio_con, precio_sin,
            importe_centavos, descuento_centavos) VALUES (?, ?, ?, ?, 'Artículo', ?, '0', '0', ?, ?)`)
            .run(suc, id, d.art, renglon, d.cantidad ?? '1.0000', d.importe, d.descuento ?? 0);
        } else {
          sqlite.prepare(`INSERT INTO sicar_detalles_mostrador (sucursal_id, ven_id, renglon, art_id, cantidad, importe_centavos,
            descuento_centavos) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(suc, id, renglon, d.art, d.cantidad ?? '1.0000', d.importe, d.descuento ?? 0);
        }
      });
      return id;
    },
    costo(suc, ven, art, unitario) {
      sqlite.prepare(`INSERT INTO sicar_ventas_costos (sucursal_id, ven_id, art_id, costo_unitario_centavos, fuente, criterio,
        costo_capturado_en, congelado_en, motivo) VALUES (?, ?, ?, ?, 'promedio', 'sicar4-sin-iva-v1', 'c', 'c', NULL)`)
        .run(suc, ven, art, unitario);
    },
    motivo(suc, ven, art, motivo) {
      sqlite.prepare(`INSERT INTO sicar_ventas_costos (sucursal_id, ven_id, art_id, motivo) VALUES (?, ?, ?, ?)`).run(suc, ven, art, motivo);
    },
  };
  return { sqlite, s };
}
const mesDe = (sqlite, mes, ahora = DIC_10) => consultarVentasMes(sqlite, { mes, ahora, sucursales: SUCURSALES });
const tiendaDe = (resumen, id) => resumen.tiendas.find(t => t.sucursal_id === id);

const recepcion = (sqlite, id, fecha) => sqlite.prepare('UPDATE sicar_tiendas SET ultima_recepcion=? WHERE sucursal_id=?').run(fecha, id);

test('cero real: CEDIS vivo permite total definitivo, comparaciones y utilidad completa sin cortes', t => {
  const { sqlite, s } = prepararDB(t);
  for (const id of [1, 6]) {
    s.venta(id, { fecha: '2025-10-01T12:00:00' });
    recepcion(sqlite, id, '2026-12-10T16:00:00Z');
  }
  const v = s.venta(1, { cli: '7', fecha: '2026-12-03T12:00:00', detalles: [{ art: '7', importe: 10000 }] });
  s.costo(1, v, '7', '6000');
  const r = mesDe(sqlite, '2026-12');
  const cedis = tiendaDe(r, 6);
  assert.deepEqual([cedis.estado, cedis.venta_centavos, cedis.numero_ventas, cedis.utilidad.estado], ['con_datos', '0', 0, 'sin_ventas']);
  assert.equal(cedis.pagos.estado, 'sin_datos');
  assert.equal(r.total.venta_centavos, '10000');
  assert.deepEqual(r.total.tiendas_sin_datos, []);
  assert.equal(r.total.utilidad.estado, 'completa');
  for (const clave of ['anterior', 'anual']) {
    assert.equal(r.total.comparaciones[clave].estado, 'referencia_cero');
    assert.equal(r.total.comparaciones[clave].cambio_centavos, '10000');
  }
  const serie = consultarSerieVentas(sqlite, { desde: '2026-01', hasta: '2026-12', ahora: DIC_10, sucursales: SUCURSALES });
  assert.ok(serie.series.find(x => x.sucursal_id === 6).puntos.every(p => p.estado === 'con_datos' && p.venta_centavos === '0'));
});

for (const [horas, observado] of [[2, true], [36, true], [36.001, false], [40, false]]) {
  test(`cero real: mes actual con recepción hace ${horas} horas`, t => {
    const { sqlite, s } = prepararDB(t);
    s.venta(6, { fecha: '2026-09-01T12:00:00' });
    recepcion(sqlite, 6, new Date(DIC_10.getTime() - horas * 3600000).toISOString());
    const r = mesDe(sqlite, '2026-12');
    assert.equal(r.tiendas[0].venta_centavos, observado ? '0' : null);
    assert.equal(r.total.venta_centavos, observado ? '0' : null);
    assert.deepEqual(r.total.tiendas_sin_datos, observado ? [] : [6]);
  });
}

for (const [fecha, observado] of [['2026-12-01T06:00:00Z', true], ['2026-12-01T05:59:59Z', false], [null, false], ['inválida', false]]) {
  test(`cero real: mes cerrado comprueba fin local con recepción ${fecha}`, t => {
    const { sqlite, s } = prepararDB(t);
    s.venta(6, { fecha: '2026-09-01T12:00:00' });
    recepcion(sqlite, 6, fecha);
    const r = mesDe(sqlite, '2026-11');
    assert.equal(r.tiendas[0].venta_centavos, observado ? '0' : null);
    s.venta(6, { cli: '7', fecha: '2026-12-03T12:00:00' });
    const c = mesDe(sqlite, '2026-12').tiendas[0].comparaciones.anterior;
    // La referencia parcial termina el 11 de noviembre, antes que el mes completo.
    assert.equal(c.estado, fecha && fecha !== 'inválida' ? 'referencia_cero' : 'sin_datos');
  });
}

test('cero real: historia posterior o justo al inicio no habilita cero, ni un agente ausente', t => {
  const { sqlite, s } = prepararDB(t);
  for (const [id, fecha] of [[1, '2026-12-02T12:00:00'], [6, '2026-12-01T00:00:00']]) {
    s.venta(id, { fecha, estado: 'cancelada' });
    recepcion(sqlite, id, '2026-12-10T16:00:00Z');
  }
  const r = mesDe(sqlite, '2026-12');
  assert.ok(r.tiendas.every(x => x.estado === 'sin_datos' && x.venta_centavos === null));
  assert.ok(!r.tiendas.some(x => x.sucursal_id === 2));
});

test('mostrador por fecha: referencia vacía antigua y mes mostrado antiguo no comparan', t => {
  const { sqlite, s } = prepararDB(t);
  s.venta(1, { cli: '7', fecha: '2023-01-01T12:00:00' });
  s.venta(1, { fecha: '2025-01-05T12:00:00' });
  s.venta(1, { cli: '7', fecha: '2025-03-05T12:00:00' });
  recepcion(sqlite, 1, '2026-12-10T16:00:00Z');
  assert.equal(mesDe(sqlite, '2025-03').tiendas[0].comparaciones.anual.estado, 'sin_referencia');
  s.venta(1, { cli: '7', fecha: '2024-03-05T12:00:00' });
  const antigua = mesDe(sqlite, '2024-03').tiendas[0];
  assert.deepEqual(antigua.avisos, ['sin_mostrador']);
  assert.ok(Object.values(antigua.comparaciones).every(c => c.estado === 'sin_referencia'));
  const serie = consultarSerieVentas(sqlite, { desde: '2024-02', hasta: '2024-03', ahora: DIC_10, sucursales: SUCURSALES });
  assert.ok(serie.series[0].puntos.every(p => p.estado === 'sin_mostrador'));
});

test('mostrador por fecha: CEDIS con cero mostrador posterior compara y conserva aviso del mes', t => {
  const { sqlite, s } = prepararDB(t);
  for (const id of [1, 6]) {
    s.venta(id, { fecha: '2025-01-01T12:00:00' });
    s.venta(id, { cli: '7', fecha: '2026-11-05T12:00:00', centavos: 1000 });
    s.venta(id, { cli: '7', fecha: '2026-12-05T12:00:00', centavos: 2000 });
  }
  const r = mesDe(sqlite, '2026-12');
  assert.deepEqual(tiendaDe(r, 6).avisos, ['sin_mostrador']);
  assert.equal(r.total.comparaciones.anterior.porcentaje, '100.00');
  const serie = consultarSerieVentas(sqlite, { desde: '2026-11', hasta: '2026-12', ahora: DIC_10, sucursales: SUCURSALES });
  assert.ok(serie.series.every(x => x.puntos.every(p => p.estado === 'con_datos')));
});

for (const [mes, referencia, clave] of [['2025-03', '2024-03', 'anual'], ['2025-01', '2024-12', 'anterior']]) {
  test(`arreglo2: ${mes} no compara contra ${referencia} sin mostrador, tienda y total`, t => {
    const { sqlite, s } = prepararDB(t);
    for (const id of [1, 2]) {
      s.venta(id, { cli: id === 1 ? '7' : null, fecha: '2023-01-01T12:00:00', centavos: 100 });
      s.venta(id, { cli: '7', fecha: `${referencia}-05T12:00:00`, centavos: 10000,
        detalles: [{ art: '7', importe: 10000, descuento: 100 }] });
      s.venta(id, { cli: '7', fecha: `${mes}-05T12:00:00`, centavos: 10000,
        detalles: [{ art: '7', importe: 10000, descuento: 100 }] });
      s.venta(id, { fecha: `${mes}-05T12:00:00`, centavos: 90000,
        detalles: [{ art: '8', importe: 90000, descuento: 900 }] });
    }
    // Solo una tienda carece de mostrador en la referencia: basta para invalidar el total.
    s.venta(2, { fecha: `${referencia}-05T12:00:00`, centavos: 5000 });
    const r = mesDe(sqlite, mes);
    assert.equal(r.tiendas[0].venta_centavos, '100000');
    assert.equal(r.tiendas[1].comparaciones[clave].estado, 'comparable');
    for (const fila of [r.tiendas[0], r.total]) {
      for (const campo of ['comparaciones', 'comparaciones_numero_ventas', 'comparaciones_ticket', 'comparaciones_descuento']) {
        const c = fila[campo][clave];
        assert.equal(c.estado, 'sin_referencia', campo);
        for (const k of Object.keys(c).filter(k => /^(referencia|cambio|porcentaje)/.test(k))) assert.equal(c[k], null, k);
      }
    }
    const historico = mesDe(sqlite, referencia).tiendas[0];
    assert.equal(historico.venta_centavos, '10000');
    assert.deepEqual(historico.avisos, ['sin_mostrador']);
    const serie = consultarSerieVentas(sqlite, { desde: referencia, hasta: referencia, ahora: DIC_10, sucursales: SUCURSALES });
    assert.equal(serie.series[0].puntos[0].estado, 'sin_mostrador');
  });
}

test('arreglo2: solo ventas invalidas no son datos; referencia vacia conserva antes cero', t => {
  const { sqlite, s } = prepararDB(t);
  const casos = [{ cli: '7', estado: 'cancelada' }, { cli: '7', estado: 'excluida' }, { cli: '9' }, { estado: 'cancelada' }];
  for (const [i, caso] of casos.entries()) {
    const id = i + 1;
    s.tienda(id);
    s.interna(id, '9');
    s.venta(id, { fecha: '2026-09-01T12:00:00' });
    s.venta(id, { ...caso, fecha: '2026-11-05T12:00:00' });
    s.venta(id, { fecha: '2026-12-05T12:00:00' });
  }
  for (const fila of mesDe(sqlite, '2026-11').tiendas) {
    assert.deepEqual([fila.estado, fila.venta_centavos, fila.numero_ventas], ['sin_datos', null, null]);
  }
  const serie = consultarSerieVentas(sqlite, { desde: '2026-11', hasta: '2026-11', ahora: DIC_10, sucursales: SUCURSALES });
  assert.ok(serie.series.every(s => s.puntos[0].estado === 'sin_datos' && s.puntos[0].venta_centavos === null));
  // La recepción posterior certifica el vacío tanto en referencias como en el mes mostrado.
  for (const id of [1, 2, 3, 4]) recepcion(sqlite, id, '2026-12-10T16:00:00Z');
  const dic = mesDe(sqlite, '2026-12');
  for (const fila of [...dic.tiendas, dic.total]) {
    assert.equal(fila.comparaciones.anterior.estado, 'referencia_cero');
    assert.equal(fila.comparaciones.anterior.referencia_centavos, '0');
  }
  assert.ok(mesDe(sqlite, '2026-11').tiendas.every(x => x.venta_centavos === '0' && x.numero_ventas === 0));
  s.venta(1, { fecha: '2026-11-06T12:00:00', centavos: 0 });
  assert.deepEqual([mesDe(sqlite, '2026-11').tiendas[0].estado, mesDe(sqlite, '2026-11').tiendas[0].venta_centavos], ['con_datos', '0']);
});

test('auditoria: EXPLAIN de observado primera y consultas mensuales en memoria', t => {
  const { sqlite, s } = prepararDB(t);
  s.venta(1, { cli: '7', detalles: [{ art: '7', importe: 10000 }] });
  s.venta(1, { detalles: [{ art: '7', importe: 10000 }] });
  sqlite.exec(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<2000)
    INSERT INTO sicar_ventas(sucursal_id, ven_id, cli_id, fecha_local, estado, total_centavos, revision, hash)
    SELECT 1, 'vieja-'||x, '7', '2025-01-01T12:00:00', 'vigente', 100, '1', 'h' FROM n;
    INSERT INTO sicar_ventas_mostrador(sucursal_id, ven_id, fecha_local, estado, total_centavos, actualizado_en)
    SELECT sucursal_id, 'm-'||ven_id, fecha_local, estado, total_centavos, 'x' FROM sicar_ventas WHERE ven_id LIKE 'vieja-%';
    INSERT INTO sicar_cortes(sucursal_id, cor_id, caj_id, fecha_local, contado_centavos, calculado_centavos,
      diferencia_centavos, retiro_centavos, actualizado_en)
    SELECT sucursal_id, ven_id, '1', fecha_local, 100, 100, 0, 0, 'x' FROM sicar_ventas;
    INSERT INTO sicar_cortes_pagos(sucursal_id, cor_id, tpa_id, contado_centavos, calculado_centavos, diferencia_centavos, retiro_centavos)
    SELECT sucursal_id, cor_id, '1', 100, 100, 0, 0 FROM sicar_cortes;`);
  const planes = new Map();
  const observado = { prepare(sql) {
    const stmt = sqlite.prepare(sql);
    return Object.fromEntries(['get', 'all'].map(metodo => [metodo, (...args) => {
      if (!planes.has(sql)) planes.set(sql, sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map(p => p.detail));
      return stmt[metodo](...args);
    }]));
  } };
  mesDe(observado, '2026-11');
  for (const [sql, plan] of planes) t.diagnostic(`${sql.trim().split('\n')[0]}\n${plan.join('\n')}`);
  assert.ok([...planes.keys()].some(sql => sql.includes('AS primera')));
  assert.ok([...planes.keys()].some(sql => sql.includes('AS hay')));
});

test('ventas iguales a Objetivos: internas, canceladas y excluidas no cuentan', t => {
  const { sqlite, s } = prepararDB(t);
  s.venta(1, { cli: '7', centavos: 10000 });
  s.venta(1, { centavos: 5000 });
  s.interna(1, '9');
  s.venta(1, { cli: '9', centavos: 9000 });
  s.venta(1, { cli: '7', estado: 'cancelada', centavos: 7000 });
  s.venta(1, { estado: 'excluida', centavos: 3000 });
  s.venta(6, { cli: '7', centavos: 10000 });
  s.venta(7, { cli: '7', estado: 'cancelada', centavos: 4000 });
  const r = mesDe(sqlite, '2026-11');
  assert.equal(r.leyenda, 'sin restar devoluciones');
  const oco = tiendaDe(r, 1);
  assert.equal(oco.venta_centavos, '15000');
  assert.equal(oco.venta_centavos, String(ventaSicarDelMes(sqlite, { mes: '2026-11', sucursal_id: 1 }).venta_centavos));
  assert.deepEqual([oco.cliente_centavos, oco.mostrador_centavos, oco.estado, oco.avisos], ['10000', '5000', 'con_datos', []]);
  const cedis = tiendaDe(r, 6);
  assert.deepEqual([cedis.venta_centavos, cedis.estado, cedis.avisos], ['10000', 'con_datos', ['sin_mostrador']]);
  assert.equal(cedis.venta_centavos, String(ventaSicarDelMes(sqlite, { mes: '2026-11', sucursal_id: 6 }).venta_centavos));
  const innotec = tiendaDe(r, 7);
  assert.deepEqual([innotec.venta_centavos, innotec.estado], [null, 'sin_datos'], 'solo canceladas: sin datos');
  const octubre = mesDe(sqlite, '2026-10');
  assert.deepEqual([tiendaDe(octubre, 1).venta_centavos, tiendaDe(octubre, 1).estado], [null, 'sin_datos']);
  for (const tienda of [oco, cedis]) assert.equal(typeof tienda.venta_centavos, 'string');
});

test('numero de ventas y ticket', t => {
  const { sqlite, s } = prepararDB(t);
  s.venta(1, { cli: '7', centavos: 10000 });
  s.venta(1, { cli: '7', centavos: 5000 });
  s.venta(1, { centavos: 3000 });
  s.interna(1, '9');
  s.venta(1, { cli: '9', centavos: 9000 });
  s.venta(1, { cli: '7', estado: 'cancelada', centavos: 7000 });
  s.venta(6, { cli: '7', estado: 'cancelada', centavos: 7000 });
  const r = mesDe(sqlite, '2026-11');
  assert.deepEqual([tiendaDe(r, 1).numero_ventas, tiendaDe(r, 1).ticket_promedio_centavos], [3, '6000']);
  assert.deepEqual([tiendaDe(r, 6).numero_ventas, tiendaDe(r, 6).ticket_promedio_centavos], [null, null], 'solo canceladas: sin datos');
  // Redondeo medio hacia arriba: 10001 / 2 = 5000.5 → 5001.
  s.venta(2, { cli: '7', centavos: 10000 });
  s.venta(2, { cli: '7', centavos: 1 });
  assert.equal(tiendaDe(mesDe(sqlite, '2026-11'), 2).ticket_promedio_centavos, '5001');
});

test('comparacion parcial e historia', t => {
  const { sqlite, s } = prepararDB(t);
  s.venta(1, { fecha: '2025-11-15T12:00:00', centavos: 1000 });
  recepcion(sqlite, 1, '2026-12-10T16:00:00Z');
  s.venta(1, { fecha: '2025-12-05T12:00:00', centavos: 8000 });
  s.venta(1, { cli: '7', fecha: '2025-12-20T12:00:00', centavos: 50000 });
  s.venta(1, { fecha: '2026-11-05T12:00:00', centavos: 10000 });
  s.venta(1, { cli: '7', fecha: '2026-11-11T00:00:00', centavos: 90000 });
  s.venta(1, { cli: '7', fecha: '2026-12-03T12:00:00', centavos: 12000 });
  const r = mesDe(sqlite, '2026-12');
  assert.deepEqual([r.mes, r.desde, r.hasta, r.parcial, r.dia_corte], ['2026-12', '2026-12-01', '2027-01-01', true, 10]);
  const oco = tiendaDe(r, 1);
  assert.equal(oco.venta_centavos, '12000');
  assert.equal(oco.primera_fecha, '2025-11-15T12:00:00');
  assert.deepEqual(oco.comparaciones.anterior, { desde: '2026-11-01', hasta: '2026-11-11', estado: 'comparable',
    referencia_centavos: '10000', cambio_centavos: '2000', porcentaje: '20.00' });
  assert.deepEqual(oco.comparaciones.anual, { desde: '2025-12-01', hasta: '2025-12-11', estado: 'comparable',
    referencia_centavos: '8000', cambio_centavos: '4000', porcentaje: '50.00' });
  // Mes cerrado: compara meses completos. Octubre vacío con historia previa = "antes $0"; noviembre 2025 sin historia.
  const nov = tiendaDe(mesDe(sqlite, '2026-11'), 1);
  assert.equal(nov.venta_centavos, '100000');
  assert.deepEqual(nov.comparaciones.anterior, { desde: '2026-10-01', hasta: '2026-11-01', estado: 'referencia_cero',
    referencia_centavos: '0', cambio_centavos: '100000', porcentaje: null });
  assert.deepEqual(nov.comparaciones.anual, { desde: '2025-11-01', hasta: '2025-12-01', estado: 'sin_historia',
    referencia_centavos: null, cambio_centavos: null, porcentaje: null });
  // Primera fecha 31 de octubre habilita noviembre; 1 de noviembre a las 00:00 no.
  s.venta(2, { fecha: '2026-10-31T23:59:59', centavos: 500 });
  recepcion(sqlite, 2, '2026-12-10T16:00:00Z');
  s.venta(2, { cli: '7', fecha: '2026-12-02T12:00:00', centavos: 3000 });
  s.venta(6, { fecha: '2026-11-01T00:00:00', estado: 'cancelada', centavos: 500 });
  s.venta(6, { cli: '7', fecha: '2026-12-02T12:00:00', centavos: 3000 });
  const dic = mesDe(sqlite, '2026-12');
  assert.equal(tiendaDe(dic, 2).comparaciones.anterior.estado, 'referencia_cero');
  assert.equal(tiendaDe(dic, 2).comparaciones.anterior.referencia_centavos, '0');
  assert.equal(tiendaDe(dic, 6).comparaciones.anterior.estado, 'sin_historia');
});

test('numero de ventas y ticket llevan sus comparaciones con las mismas reglas', t => {
  const { sqlite, s } = prepararDB(t);
  s.venta(1, { fecha: '2026-10-15T12:00:00', centavos: 1000 });
  s.venta(1, { fecha: '2026-11-02T12:00:00', centavos: 4000 });
  s.venta(1, { cli: '7', fecha: '2026-11-03T12:00:00', centavos: 6000 });
  s.venta(1, { cli: '7', fecha: '2026-11-20T12:00:00', centavos: 99000 });
  for (const centavos of [3000, 3000, 6000]) s.venta(1, { cli: '7', fecha: '2026-12-04T12:00:00', centavos });
  const oco = tiendaDe(mesDe(sqlite, '2026-12'), 1);
  assert.deepEqual([oco.numero_ventas, oco.ticket_promedio_centavos], [3, '4000']);
  assert.deepEqual(oco.comparaciones_numero_ventas.anterior, { desde: '2026-11-01', hasta: '2026-11-11', estado: 'comparable',
    referencia: 2, cambio: 1, porcentaje: '50.00' });
  assert.deepEqual(oco.comparaciones_ticket.anterior, { desde: '2026-11-01', hasta: '2026-11-11', estado: 'comparable',
    referencia_centavos: '5000', cambio_centavos: '-1000', porcentaje: '-20.00' });
  assert.equal(oco.comparaciones_numero_ventas.anual.estado, 'sin_historia');
  assert.equal(oco.comparaciones_ticket.anual.estado, 'sin_historia');
});

test('referencia cero y calendario', t => {
  const { sqlite, s } = prepararDB(t);
  s.venta(1, { fecha: '2026-10-15T12:00:00', centavos: 10000 });
  recepcion(sqlite, 1, '2026-12-10T16:00:00Z');
  s.venta(1, { cli: '7', fecha: '2026-12-03T12:00:00', centavos: 12000 });
  const oco = tiendaDe(mesDe(sqlite, '2026-12'), 1);
  assert.deepEqual(oco.comparaciones.anterior, { desde: '2026-11-01', hasta: '2026-11-11', estado: 'referencia_cero',
    referencia_centavos: '0', cambio_centavos: '12000', porcentaje: null });
  assert.equal(oco.comparaciones_ticket.anterior.estado, 'sin_referencia');
  const bisiesto = periodosVentas('2028-03', new Date('2028-03-31T18:00:00.000Z'));
  assert.deepEqual([bisiesto.parcial, bisiesto.dia_corte], [true, 31]);
  assert.deepEqual(bisiesto.actual, { desde: '2028-03-01', hasta: '2028-04-01' });
  assert.deepEqual(bisiesto.anterior, { desde: '2028-02-01', hasta: '2028-03-01' }, 'febrero hasta el 29 inclusive');
  assert.deepEqual(bisiesto.anual, { desde: '2027-03-01', hasta: '2027-04-01' });
  assert.deepEqual(periodosVentas('2027-03', new Date('2027-03-31T18:00:00.000Z')).anterior, { desde: '2027-02-01', hasta: '2027-03-01' });
  assert.deepEqual(periodosVentas('2028-02', new Date('2028-02-29T18:00:00.000Z')).anual, { desde: '2027-02-01', hasta: '2027-03-01' });
  const enero = periodosVentas('2027-01', new Date('2027-01-15T18:00:00.000Z'));
  assert.deepEqual(enero.anterior, { desde: '2026-12-01', hasta: '2026-12-16' });
  assert.deepEqual(enero.anual, { desde: '2026-01-01', hasta: '2026-01-16' });
  const cerrado = periodosVentas('2026-11', DIC_10);
  assert.deepEqual([cerrado.parcial, cerrado.dia_corte, cerrado.actual, cerrado.anterior],
    [false, null, { desde: '2026-11-01', hasta: '2026-12-01' }, { desde: '2026-10-01', hasta: '2026-11-01' }]);
  // 1 de enero a las 02:00 UTC todavía es 31 de diciembre en la tienda.
  const noche = new Date('2027-01-01T02:00:00.000Z');
  const porDefecto = consultarVentasMes(sqlite, { ahora: noche, sucursales: SUCURSALES });
  assert.deepEqual([porDefecto.mes, porDefecto.parcial, porDefecto.dia_corte], ['2026-12', true, 31]);
});

test('tiendas y huecos', t => {
  const { sqlite, s } = prepararDB(t);
  s.tienda(5);
  s.venta(5, { centavos: 70000 });
  s.tienda(7);
  s.tienda(8);
  s.venta(1, { fecha: '2026-10-15T12:00:00', centavos: 1000 });
  s.venta(1, { cli: '7', fecha: '2026-12-02T12:00:00', centavos: 10000 });
  s.venta(1, { fecha: '2026-11-02T12:00:00', centavos: 8000 });
  s.venta(6, { cli: '7', fecha: '2026-12-02T12:00:00', centavos: 5000 });
  s.venta(6, { fecha: '2026-03-02T12:00:00', centavos: 5000 });
  recepcion(sqlite, 6, '2026-12-10T16:00:00Z');
  const r = mesDe(sqlite, '2026-12');
  assert.deepEqual(r.tiendas.map(x => [x.sucursal_id, x.nombre]), [[1, 'Ocosingo'], [6, 'CEDIS'], [7, 'Innotec'], [8, null]]);
  assert.deepEqual([tiendaDe(r, 7).estado, tiendaDe(r, 7).venta_centavos, tiendaDe(r, 7).numero_ventas], ['sin_datos', null, null]);
  assert.equal(r.total.subtotal_centavos, '15000');
  assert.equal(r.total.venta_centavos, null);
  assert.deepEqual(r.total.tiendas_sin_datos, [7, 8]);
  assert.equal(r.total.comparaciones.anterior.estado, 'sin_datos');
  // Sin tiendas vacías: 1 y 6 con datos; 6 tiene historia (marzo), así que la global de noviembre es comparable.
  sqlite.exec('DELETE FROM sicar_tiendas WHERE sucursal_id IN (7, 8)');
  const soloConDatos = mesDe(sqlite, '2026-12');
  assert.equal(soloConDatos.total.venta_centavos, '15000');
  assert.deepEqual(soloConDatos.total.tiendas_sin_datos, []);
  assert.deepEqual(soloConDatos.total.comparaciones.anterior, { desde: '2026-11-01', hasta: '2026-11-11', estado: 'comparable',
    referencia_centavos: '8000', cambio_centavos: '7000', porcentaje: '87.50' });
  assert.equal(soloConDatos.total.comparaciones.anual.estado, 'sin_historia', 'conserva la falta de historia en la global');
  const vacio = new Database(':memory:');
  t.after(() => vacio.close());
  crearRepositorioSicar(vacio);
  assert.equal(consultarVentasMes(vacio, { mes: '2026-12', ahora: DIC_10, sucursales: SUCURSALES }).total, null);
});

test('serie de doce meses con huecos y ceros observados', t => {
  const { sqlite, s } = prepararDB(t);
  s.tienda(7);
  s.venta(1, { cli: '7', fecha: '2026-03-02T12:00:00', centavos: 1000 });
  s.venta(1, { cli: '7', fecha: '2026-05-02T12:00:00', estado: 'cancelada', centavos: 1000 });
  s.venta(1, { fecha: '2026-06-01T00:00:00', centavos: 0 });
  s.venta(1, { cli: '7', fecha: '2026-12-02T12:00:00', centavos: 2500 });
  const serie = consultarSerieVentas(sqlite, { desde: '2026-01', hasta: '2026-12', ahora: DIC_10, sucursales: SUCURSALES });
  assert.equal(serie.meses.length, 12);
  assert.deepEqual(serie.tiendas.map(x => x.sucursal_id), [1, 7]);
  const oco = serie.series.find(x => x.sucursal_id === 1).puntos;
  assert.equal(oco.length, 12);
  assert.deepEqual(oco[0], { mes: '2026-01', venta_centavos: null, estado: 'sin_mostrador', parcial: false });
  assert.deepEqual(oco[2], { mes: '2026-03', venta_centavos: '1000', estado: 'sin_mostrador', parcial: false });
  assert.deepEqual(oco[4], { mes: '2026-05', venta_centavos: null, estado: 'sin_mostrador', parcial: false });
  assert.deepEqual(oco[5], { mes: '2026-06', venta_centavos: '0', estado: 'con_datos', parcial: false });
  assert.deepEqual(oco[11], { mes: '2026-12', venta_centavos: '2500', estado: 'con_datos', parcial: true });
  assert.ok(serie.series.find(x => x.sucursal_id === 7).puntos.every(p => p.venta_centavos === null));
});

// ── Tarea 6: utilidad, margen, cobertura y descuentos ─────────────────────────────────────────────────────────
const NOV = { sucursal_id: 1, desde: '2026-11-01', hasta: '2026-12-01' };
const utilidadDe = (sqlite, rango = NOV) => consultarUtilidadTienda(sqlite, rango);

test('auditoria: total sin ninguna venta cargada propaga sin datos', t => {
  const { sqlite, s } = prepararDB(t);
  s.tienda(1);
  s.tienda(2);
  const r = mesDe(sqlite, '2026-11');
  assert.equal(r.total.utilidad.estado, 'sin_datos');
  assert.equal(r.total.utilidad.utilidad_centavos, null);
});

test('auditoria: cabeceras sin detalle bajo la tolerancia impiden utilidad completa', t => {
  const { sqlite, s } = prepararDB(t);
  const v = s.venta(1, { cli: '7', detalles: [{ art: '7', importe: 10000 }] });
  s.costo(1, v, '7', '6000');
  for (const cli of ['7', null]) for (const centavos of [0, 1, 100]) s.venta(1, { cli, centavos });
  const u = utilidadDe(sqlite);
  assert.equal(u.estado, 'incompleta');
  assert.equal(u.utilidad_centavos, '4000');
  assert.deepEqual(u.diferencias, []);
  assert.deepEqual(u.motivos.find(m => m.motivo === 'sin_detalle'),
    { motivo: 'sin_detalle', renglones: 0, ventas: 6, vendido_centavos: '202' });
  assert.equal(mesDe(sqlite, '2026-11').total.utilidad.estado, 'incompleta');
});

test('utilidad incompleta no resta descuento dos veces', t => {
  const { sqlite, s } = prepararDB(t);
  const v = s.venta(1, { cli: '7', centavos: 25000, detalles: [{ art: '7', cantidad: '1.5000', importe: 20000, descuento: 400 },
    { art: '8', importe: 5000 }] });
  s.costo(1, v, '7', '11600');
  s.motivo(1, v, '8', 'articulo_sin_costo');
  const u = utilidadDe(sqlite);
  assert.deepEqual(u, {
    estado: 'incompleta', utilidad_centavos: '2600', costo_centavos: '17400', vendido_con_costo_centavos: '20000',
    vendido_sin_costo_centavos: '5000', renglones_con_costo: 1, renglones_sin_costo: 1, margen_porcentaje: '13.00',
    cobertura_porcentaje: '80.00', motivos: [{ motivo: 'articulo_sin_costo', renglones: 1, vendido_centavos: '5000' }],
    diferencias: [], descuento_centavos: '400', descuento_porcentaje: '1.57',
  });
});

test('articulo repetido conserva renglones y nunca usa el costo actual', t => {
  const { sqlite, s } = prepararDB(t);
  const v = s.venta(1, { cli: '7', centavos: 23000, detalles: [{ art: '7', cantidad: '1.0000', importe: 15000 },
    { art: '7', cantidad: '0.5000', importe: 8000 }] });
  s.costo(1, v, '7', '11600');
  const antes = utilidadDe(sqlite);
  assert.deepEqual([antes.costo_centavos, antes.utilidad_centavos, antes.renglones_con_costo, antes.estado], ['17400', '5600', 2, 'completa']);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_ventas_costos').get().n, 1);
  sqlite.prepare(`INSERT INTO sicar_inventario_costos (sucursal_id, art_id, estado, pre_compra_prom, precio_compra, impuestos,
    capturado_en, recibido_en) VALUES (1, '7', 'disponible', '172.414', '172.414', ?, 'x', 'x')`)
    .run(JSON.stringify([{ imp_id: '1', tasa: '16.000000', tras: 1, status: 1, tipo_factor: 'Tasa' }]));
  assert.deepEqual(utilidadDe(sqlite), antes);
  // 0.5 × 101 = 50.5 → 51 (medio hacia arriba, por renglón).
  const w = s.venta(2, { cli: '7', centavos: 100, detalles: [{ art: '9', cantidad: '0.5000', importe: 100 }] });
  s.costo(2, w, '9', '101');
  assert.equal(utilidadDe(sqlite, { ...NOV, sucursal_id: 2 }).costo_centavos, '51');
});

test('sin costos no es utilidad cero', t => {
  const { sqlite, s } = prepararDB(t);
  const v = s.venta(1, { cli: '7', centavos: 25000, detalles: [{ art: '7', importe: 20000 }, { art: '8', importe: 5000 }] });
  s.motivo(1, v, '7', 'sin_costo_agente');
  s.motivo(1, v, '8', 'iva_pendiente');
  const u = utilidadDe(sqlite);
  assert.deepEqual([u.estado, u.utilidad_centavos, u.margen_porcentaje, u.costo_centavos, u.vendido_sin_costo_centavos, u.cobertura_porcentaje],
    ['sin_costos', null, null, null, '25000', '0.00']);
  assert.deepEqual(u.motivos.map(m => m.motivo), ['iva_pendiente', 'sin_costo_agente']);
  const vacio = utilidadDe(sqlite, { ...NOV, sucursal_id: 9 });
  assert.deepEqual([vacio.estado, vacio.cobertura_porcentaje, vacio.utilidad_centavos, vacio.descuento_porcentaje],
    ['sin_ventas', null, null, null]);
  // Importe cero observado con costo 100: utilidad -100, margen sin base.
  const cero = s.venta(2, { cli: '7', centavos: 0, detalles: [{ art: '7', importe: 0 }] });
  s.costo(2, cero, '7', '100');
  const negativa = utilidadDe(sqlite, { ...NOV, sucursal_id: 2 });
  assert.deepEqual([negativa.utilidad_centavos, negativa.margen_porcentaje, negativa.cobertura_porcentaje], ['-100', null, null]);
  // Canceladas, excluidas e internas no aportan; un congelado huérfano tampoco.
  const c = s.venta(3, { cli: '7', estado: 'cancelada', centavos: 5000, detalles: [{ art: '7', importe: 5000 }] });
  s.motivo(3, c, '7', 'iva_pendiente');
  s.venta(3, { estado: 'excluida', centavos: 5000, detalles: [{ art: '7', importe: 5000 }] });
  s.interna(3, '9');
  const i = s.venta(3, { cli: '9', centavos: 5000, detalles: [{ art: '7', importe: 5000 }] });
  s.costo(3, i, '7', '100');
  s.costo(3, 'huerfana', '7', '100');
  const nada = utilidadDe(sqlite, { ...NOV, sucursal_id: 3 });
  assert.deepEqual([nada.estado, nada.renglones_con_costo, nada.renglones_sin_costo, nada.motivos], ['sin_ventas', 0, 0, []]);
});

test('renglon sin fila de costo se reporta anterior_a_costos sin escribir', t => {
  const { sqlite, s } = prepararDB(t);
  s.venta(1, { cli: '7', centavos: 5000, detalles: [{ art: '7', importe: 5000 }] });
  s.venta(1, { centavos: 3000, detalles: [{ art: '8', importe: 3000 }] });
  const u = utilidadDe(sqlite);
  assert.deepEqual(u.motivos, [{ motivo: 'anterior_a_costos', renglones: 2, vendido_centavos: '8000' }]);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM sicar_ventas_costos').get().n, 0);
});

test('diferencias y total', t => {
  let { sqlite, s } = prepararDB(t);
  const a = s.venta(1, { cli: '7', ven: 'a', centavos: 10100, detalles: [{ art: '7', importe: 10000 }] });
  const b = s.venta(1, { cli: '7', ven: 'b', centavos: 10101, detalles: [{ art: '7', importe: 10000 }] });
  const m1 = s.venta(1, { ven: 'm1', centavos: 9900, detalles: [{ art: '7', importe: 10000 }] });
  const m2 = s.venta(1, { ven: 'm2', centavos: 9899, detalles: [{ art: '7', importe: 10000 }] });
  for (const v of [a, b, m1, m2]) s.costo(1, v, '7', '5000');
  const u = utilidadDe(sqlite);
  assert.deepEqual(u.diferencias, [
    { ven_id: 'b', origen: 'cliente', total_centavos: '10101', detalles_centavos: '10000', diferencia_centavos: '101', cuadra: false },
    { ven_id: 'm2', origen: 'mostrador', total_centavos: '9899', detalles_centavos: '10000', diferencia_centavos: '-101', cuadra: null },
  ]);
  assert.equal(u.estado, 'incompleta', 'una diferencia mayor a $1 no deja la utilidad como completa');
  // Cabecera con importe y sin detalles: no hay base de utilidad, ni completa ni margen cero.
  s.venta(2, { cli: '7', ven: 'h', centavos: 5000 });
  const sinBase = utilidadDe(sqlite, { ...NOV, sucursal_id: 2 });
  assert.deepEqual([sinBase.estado, sinBase.utilidad_centavos, sinBase.margen_porcentaje, sinBase.cobertura_porcentaje],
    ['sin_detalle', null, null, '0.00']);
  assert.deepEqual(sinBase.diferencias.map(d => [d.ven_id, d.diferencia_centavos]), [['h', '5000']]);
  // Total: tienda 6 completa + tienda 7 incompleta → total incompleto; margen global sobre sumas.
  ({ sqlite, s } = prepararDB(t));
  const c = s.venta(6, { cli: '7', centavos: 10000, detalles: [{ art: '7', importe: 10000 }] });
  s.costo(6, c, '7', '6000');
  const d = s.venta(7, { cli: '7', centavos: 30000, detalles: [{ art: '7', importe: 20000 }, { art: '8', importe: 10000 }] });
  s.costo(7, d, '7', '18000');
  s.motivo(7, d, '8', 'sin_costo_agente');
  const r = mesDe(sqlite, '2026-11');
  assert.equal(tiendaDe(r, 6).utilidad.estado, 'completa');
  assert.equal(tiendaDe(r, 7).utilidad.estado, 'incompleta');
  assert.deepEqual(r.total.utilidad, { estado: 'incompleta', utilidad_centavos: '6000', costo_centavos: '24000',
    vendido_con_costo_centavos: '30000', vendido_sin_costo_centavos: '10000', renglones_con_costo: 2, renglones_sin_costo: 1,
    margen_porcentaje: '20.00', cobertura_porcentaje: '75.00', descuento_centavos: '0', descuento_porcentaje: '0.00' });
});

test('peso del descuento', t => {
  const { sqlite, s } = prepararDB(t);
  s.venta(1, { cli: '7', centavos: 9600, detalles: [{ art: '7', importe: 9600, descuento: 400 }] });
  s.venta(1, { centavos: 10000, detalles: [{ art: '8', importe: 10000, descuento: 0 }] });
  s.interna(1, '9');
  s.venta(1, { cli: '9', centavos: 5000, detalles: [{ art: '7', importe: 5000, descuento: 5000 }] });
  s.venta(1, { cli: '7', estado: 'cancelada', centavos: 5000, detalles: [{ art: '7', importe: 5000, descuento: 5000 }] });
  const u = utilidadDe(sqlite);
  assert.deepEqual([u.descuento_centavos, u.descuento_porcentaje, u.estado], ['400', '2.00', 'sin_costos']);
  const r = mesDe(sqlite, '2026-11');
  assert.deepEqual([tiendaDe(r, 1).utilidad.descuento_centavos, r.total.utilidad.descuento_porcentaje], ['400', '2.00']);
});

test('el peso del descuento se compara en puntos con los mismos periodos', t => {
  const { sqlite, s } = prepararDB(t);
  s.venta(1, { fecha: '2026-09-15T12:00:00', centavos: 500 });
  s.venta(1, { fecha: '2026-10-15T12:00:00', centavos: 1000, detalles: [{ art: '7', importe: 1000 }] });
  s.venta(1, { fecha: '2026-11-05T12:00:00', centavos: 9750, detalles: [{ art: '7', importe: 9750, descuento: 250 }] });
  s.venta(1, { cli: '7', fecha: '2026-11-20T12:00:00', centavos: 10000, detalles: [{ art: '7', importe: 10000, descuento: 9000 }] });
  s.venta(1, { cli: '7', fecha: '2026-12-03T12:00:00', centavos: 9600, detalles: [{ art: '7', importe: 9600, descuento: 400 }] });
  const r = mesDe(sqlite, '2026-12');
  const oco = tiendaDe(r, 1);
  assert.equal(oco.utilidad.descuento_porcentaje, '4.00');
  assert.deepEqual(oco.comparaciones_descuento.anterior, { desde: '2026-11-01', hasta: '2026-11-11', estado: 'comparable',
    referencia_porcentaje: '2.50', cambio_puntos: '1.50' });
  assert.deepEqual(oco.comparaciones_descuento.anual, { desde: '2025-12-01', hasta: '2025-12-11', estado: 'sin_historia',
    referencia_porcentaje: null, cambio_puntos: null });
  assert.deepEqual(r.total.comparaciones_descuento.anterior, oco.comparaciones_descuento.anterior);
  // Mes cerrado: noviembre completo (9250 / 29000 = 31.90 %) contra octubre sin descuento.
  const nov = tiendaDe(mesDe(sqlite, '2026-11'), 1);
  assert.deepEqual([nov.comparaciones_descuento.anterior.estado, nov.comparaciones_descuento.anterior.referencia_porcentaje,
    nov.comparaciones_descuento.anterior.cambio_puntos], ['comparable', '0.00', '31.90']);
  // Referencia con historia pero sin ventas: sin_referencia y sin cambio. Tienda sin datos: sin_datos.
  s.venta(2, { fecha: '2026-10-20T12:00:00', centavos: 500 });
  recepcion(sqlite, 2, '2026-12-10T16:00:00Z');
  s.venta(2, { cli: '7', fecha: '2026-12-02T12:00:00', centavos: 5000, detalles: [{ art: '7', importe: 5000 }] });
  s.tienda(7);
  const dic = mesDe(sqlite, '2026-12');
  assert.deepEqual(tiendaDe(dic, 2).comparaciones_descuento.anterior, { desde: '2026-11-01', hasta: '2026-11-11',
    estado: 'sin_referencia', referencia_porcentaje: null, cambio_puntos: null });
  assert.equal(tiendaDe(dic, 7).comparaciones_descuento.anterior.estado, 'sin_datos');
  assert.equal(dic.total.comparaciones_descuento.anterior.estado, 'sin_datos');
  // Total sobre sumas (sin la tienda vacía): dic 400/(15000) = 2.67 %, nov 250/10000 = 2.50 % → 0.17 puntos.
  sqlite.exec('DELETE FROM sicar_tiendas WHERE sucursal_id = 7');
  assert.deepEqual(mesDe(sqlite, '2026-12').total.comparaciones_descuento.anterior, { desde: '2026-11-01', hasta: '2026-11-11',
    estado: 'comparable', referencia_porcentaje: '2.50', cambio_puntos: '0.17' });
});

for (const escenario of ['1 referencia', '1b mes mostrado', '1c serie']) {
  test(`revision cero falso: escenario ${escenario}`, t => {
    const { sqlite, s } = prepararDB(t);
    s.venta(1, { cli: '9', fecha: '2023-06-10T10:00:00' });
    s.venta(1, { fecha: '2025-01-05T10:00:00' });
    s.venta(1, { fecha: '2025-02-10T10:00:00', centavos: 500000 });
    recepcion(sqlite, 1, '2026-12-10T16:00:00Z');
    if (escenario === '1 referencia') {
      const c = mesDe(sqlite, '2025-02').tiendas[0].comparaciones.anual;
      assert.equal(c.estado, 'sin_referencia');
      assert.equal(c.referencia_centavos, null);
    } else if (escenario === '1b mes mostrado') {
      const r = mesDe(sqlite, '2024-02');
      assert.equal(r.tiendas[0].estado, 'sin_datos');
      assert.equal(r.tiendas[0].venta_centavos, null);
      assert.equal(r.total.venta_centavos, null);
      assert.deepEqual(r.total.tiendas_sin_datos, [1]);
    } else {
      const r = consultarSerieVentas(sqlite, { desde: '2024-01', hasta: '2024-03', ahora: DIC_10, sucursales: SUCURSALES });
      assert.deepEqual(r.series[0].puntos.map(p => [p.venta_centavos, p.estado]),
        [[null, 'sin_mostrador'], [null, 'sin_mostrador'], [null, 'sin_mostrador']]);
    }
  });
}

test('revision cero falso: sin mostrador nunca no certifica cero', t => {
  const { sqlite, s } = prepararDB(t);
  s.venta(1, { cli: '7', fecha: '2023-06-10T10:00:00' });
  recepcion(sqlite, 1, '2026-12-10T16:00:00Z');
  assert.equal(mesDe(sqlite, '2026-12').tiendas[0].venta_centavos, null);
});

for (const caso of [{ cli: '7', estado: 'cancelada' }, { cli: '7', estado: 'excluida' }, { cli: '9' }, { estado: 'cancelada' }]) {
  test(`revision historia valida: ${JSON.stringify(caso)}`, t => {
    const { sqlite, s } = prepararDB(t);
    s.tienda(1);
    s.interna(1, '9');
    s.venta(1, { ...caso, fecha: '2026-09-10T10:00:00' });
    recepcion(sqlite, 1, '2026-12-10T16:00:00Z');
    const vacio = mesDe(sqlite, '2026-11').tiendas[0];
    assert.equal(vacio.primera_fecha, null);
    assert.equal(vacio.venta_centavos, null);
    s.venta(1, { fecha: '2026-12-03T10:00:00' });
    assert.equal(mesDe(sqlite, '2026-12').tiendas[0].comparaciones.anterior.estado, 'sin_historia');
  });
}

for (const mes of ['2026-11', '2026-12']) {
  test(`revision reloj futuro: ${mes}`, t => {
    const { sqlite, s } = prepararDB(t);
    s.venta(1, { fecha: '2026-09-10T10:00:00' });
    recepcion(sqlite, 1, '2027-03-01T00:00:00Z');
    assert.equal(mesDe(sqlite, mes).tiendas[0].venta_centavos, null);
  });
}

test('revision sin historia: conserva estado sin consultar ventas ni utilidad de referencias', t => {
  const { sqlite, s } = prepararDB(t);
  s.venta(1, { fecha: '2026-12-03T10:00:00' });
  const referencias = [];
  const vigilado = { prepare(sql) {
    const stmt = sqlite.prepare(sql);
    return Object.fromEntries(['get', 'all'].map(metodo => [metodo, (...args) => {
      const desde = args[0]?.desde;
      if (desde && desde < '2026-12-01') referencias.push(desde);
      return stmt[metodo](...args);
    }]));
  } };
  const r = mesDe(vigilado, '2026-12');
  assert.ok(Object.values(r.tiendas[0].comparaciones).every(c => c.estado === 'sin_historia'));
  assert.deepEqual(referencias, []);
});
