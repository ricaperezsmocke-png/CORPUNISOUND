/**
 * Tablero de ventas y utilidad (plan 2026-12-10, tareas 5 y 6): ventas oficiales, comparaciones, serie y utilidad.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('./sicarRepositorio');
const { ventaSicarDelMes } = require('./objetivosAvance');
const { periodosVentas, consultarVentasMes, consultarSerieVentas } = require('./tableroVentas');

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
  assert.deepEqual([innotec.venta_centavos, innotec.estado], ['0', 'con_datos'], 'solo canceladas: cero observado');
  const octubre = mesDe(sqlite, '2026-10');
  assert.deepEqual([tiendaDe(octubre, 1).venta_centavos, tiendaDe(octubre, 1).estado], [null, 'sin_datos']);
  for (const tienda of [oco, cedis, innotec]) assert.equal(typeof tienda.venta_centavos, 'string');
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
  assert.deepEqual([tiendaDe(r, 6).numero_ventas, tiendaDe(r, 6).ticket_promedio_centavos], [0, null], 'sin ventas: 0 y ticket null');
  // Redondeo medio hacia arriba: 10001 / 2 = 5000.5 → 5001.
  s.venta(2, { cli: '7', centavos: 10000 });
  s.venta(2, { cli: '7', centavos: 1 });
  assert.equal(tiendaDe(mesDe(sqlite, '2026-11'), 2).ticket_promedio_centavos, '5001');
});

test('comparacion parcial e historia', t => {
  const { sqlite, s } = prepararDB(t);
  s.venta(1, { cli: '7', fecha: '2025-11-15T12:00:00', centavos: 1000 });
  s.venta(1, { cli: '7', fecha: '2025-12-05T12:00:00', centavos: 8000 });
  s.venta(1, { cli: '7', fecha: '2025-12-20T12:00:00', centavos: 50000 });
  s.venta(1, { cli: '7', fecha: '2026-11-05T12:00:00', centavos: 10000 });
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
  // Primera fecha 31 de octubre habilita noviembre (aunque sea una cancelada); 1 de noviembre a las 00:00 no.
  s.venta(2, { cli: '7', fecha: '2026-10-31T23:59:59', estado: 'cancelada', centavos: 500 });
  s.venta(2, { cli: '7', fecha: '2026-12-02T12:00:00', centavos: 3000 });
  s.venta(6, { cli: '7', fecha: '2026-11-01T00:00:00', estado: 'cancelada', centavos: 500 });
  s.venta(6, { cli: '7', fecha: '2026-12-02T12:00:00', centavos: 3000 });
  const dic = mesDe(sqlite, '2026-12');
  assert.equal(tiendaDe(dic, 2).comparaciones.anterior.estado, 'referencia_cero');
  assert.equal(tiendaDe(dic, 2).comparaciones.anterior.referencia_centavos, '0');
  assert.equal(tiendaDe(dic, 6).comparaciones.anterior.estado, 'sin_historia');
});

test('numero de ventas y ticket llevan sus comparaciones con las mismas reglas', t => {
  const { sqlite, s } = prepararDB(t);
  s.venta(1, { cli: '7', fecha: '2026-10-15T12:00:00', centavos: 1000 });
  s.venta(1, { cli: '7', fecha: '2026-11-02T12:00:00', centavos: 4000 });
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
  s.venta(1, { cli: '7', fecha: '2026-10-15T12:00:00', centavos: 10000 });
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
  s.venta(1, { cli: '7', fecha: '2026-10-15T12:00:00', centavos: 1000 });
  s.venta(1, { cli: '7', fecha: '2026-12-02T12:00:00', centavos: 10000 });
  s.venta(1, { cli: '7', fecha: '2026-11-02T12:00:00', centavos: 8000 });
  s.venta(6, { cli: '7', fecha: '2026-12-02T12:00:00', centavos: 5000 });
  s.venta(6, { cli: '7', fecha: '2026-03-02T12:00:00', estado: 'cancelada', centavos: 5000 });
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
  assert.equal(soloConDatos.total.comparaciones.anual.estado, 'sin_historia', 'una tienda sin historia anula la global');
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
  s.venta(1, { cli: '7', fecha: '2026-12-02T12:00:00', centavos: 2500 });
  const serie = consultarSerieVentas(sqlite, { desde: '2026-01', hasta: '2026-12', ahora: DIC_10, sucursales: SUCURSALES });
  assert.equal(serie.meses.length, 12);
  assert.deepEqual(serie.tiendas.map(x => x.sucursal_id), [1, 7]);
  const oco = serie.series.find(x => x.sucursal_id === 1).puntos;
  assert.equal(oco.length, 12);
  assert.deepEqual(oco[0], { mes: '2026-01', venta_centavos: null, estado: 'sin_datos', parcial: false });
  assert.deepEqual(oco[2], { mes: '2026-03', venta_centavos: '1000', estado: 'con_datos', parcial: false });
  assert.deepEqual(oco[4], { mes: '2026-05', venta_centavos: '0', estado: 'con_datos', parcial: false });
  assert.deepEqual(oco[11], { mes: '2026-12', venta_centavos: '2500', estado: 'con_datos', parcial: true });
  assert.ok(serie.series.find(x => x.sucursal_id === 7).puntos.every(p => p.venta_centavos === null));
});
