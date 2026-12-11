/**
 * Tablero de ventas (plan 2026-12-10, tarea 7): dinero que entró por forma de pago según los cortes SICAR.
 * Suma `calculado`, nunca lo contado ni el retiro, y no toca la cifra oficial de ventas.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { crearRepositorioSicar } = require('./sicarRepositorio');
const { consultarPagosTienda, consultarVentasMes } = require('./tableroVentas');

const NOV = { sucursal_id: 1, desde: '2026-11-01', hasta: '2026-12-01' };
const SUCURSALES = [{ id: 1, nombre: 'Ocosingo' }, { id: 2, nombre: 'Yajalón' }, { id: 6, nombre: 'CEDIS' }];
function prepararDB(t) {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  const repo = crearRepositorioSicar(sqlite);
  const secuencias = new Map();
  const enviar = (sucursalId, extra) => {
    const sequence = repo.estado(sucursalId).siguiente_secuencia;
    const batch_id = `pagos-${sucursalId}-${sequence}`;
    secuencias.set(sucursalId, sequence);
    return repo.aplicarLote({ sucursalId, hash: `h-${batch_id}`, lote: { batch_id, sequence, mapping_version: 'v1',
      clientes: [{ cli_id: '7', nombre: 'Cliente real' }], ventas: [], ...extra } });
  };
  return { sqlite, repo, enviar };
}
const pesos = c => (Number(c) / 100).toFixed(2);

test('auditoria: reparto determinista de centesimas suma cien incluso con signos', t => {
  const { sqlite, enviar } = prepararDB(t);
  for (const [i, importes, esperado] of [
    [1, { 1: 100, 2: 100, 6: 100 }, ['33.34', '33.33', '33.33']],
    [2, { 1: -100, 2: 200, 6: 200 }, ['-33.33', '66.67', '66.66']],
  ]) {
    enviar(1, { cortes: [corte('1', '2026-11-02T20:00:00', importes)] });
    const r = consultarPagosTienda(sqlite, NOV);
    assert.deepEqual(r.formas.map(f => f.porcentaje), esperado, `caso ${i}`);
    assert.deepEqual(r.formas.map(f => f.calculado_centavos), Object.values(importes).map(String));
    const total = consultarVentasMes(sqlite, { mes: '2026-11', ahora: new Date('2026-12-10T18:00:00Z'), sucursales: SUCURSALES });
    assert.deepEqual(total.total.pagos.formas, r.formas);
  }
});
// pagos: { tpa_id: calculado_centavos }; lo contado y el retiro se ponen distintos a propósito.
const corte = (cor_id, fecha_local, pagos) => ({ cor_id, caj_id: '1', fecha_local, usu_id: null,
  contado: '999.99', calculado: pesos(Object.values(pagos).reduce((a, b) => a + b, 0)), diferencia: '0.00', retiro: '555.55',
  pagos: Object.entries(pagos).map(([tpa_id, calc]) => ({ tpa_id, contado: '777.77', calculado: pesos(calc), diferencia: '0.00',
    retiro: '333.33' })), cobros: [] });

test('suma calculado, no contado ni ventas', t => {
  const { sqlite, enviar } = prepararDB(t);
  enviar(1, { ventas: [{ ven_id: '1', cli_id: '7', estado: 'vigente', fecha_local: '2026-11-05T12:00:00', total: '150.00',
      detalle: [{ art_id: '7', descripcion: 'Guitarra', cantidad: '1.0000', precio_con: '150.0000', precio_sin: '129.3103',
        importe_con: '150.00', descuento_total: '0.00' }] }],
    cortes: [corte('10', '2026-11-05T20:00:00', { 1: 6000, 6: 2000 }), corte('11', '2026-11-30T23:59:59', { 1: 2000 }),
      corte('12', '2026-12-01T00:00:00', { 1: 50000 })] });
  enviar(2, { cortes: [corte('10', '2026-11-05T20:00:00', { 1: 70000 })] });
  assert.deepEqual(consultarPagosTienda(sqlite, NOV), { estado: 'con_datos', cortes: 2, total_centavos: '10000', formas: [
    { tpa_id: '1', calculado_centavos: '8000', porcentaje: '80.00' }, { tpa_id: '6', calculado_centavos: '2000', porcentaje: '20.00' }] });
  const r = consultarVentasMes(sqlite, { mes: '2026-11', ahora: new Date('2026-12-10T18:00:00Z'), sucursales: SUCURSALES });
  const oco = r.tiendas.find(x => x.sucursal_id === 1);
  assert.equal(oco.venta_centavos, '15000', 'la venta oficial no cambia por los cortes');
  assert.equal(oco.pagos.total_centavos, '10000');
  assert.deepEqual(r.total.pagos, { estado: 'completo', cortes: 3, total_centavos: '80000', tiendas_sin_cortes: [], formas: [
    { tpa_id: '1', calculado_centavos: '78000', porcentaje: '97.50' }, { tpa_id: '6', calculado_centavos: '2000', porcentaje: '2.50' }] });
});

test('ocho formas y sin cortes', t => {
  const { sqlite, enviar } = prepararDB(t);
  assert.deepEqual(consultarPagosTienda(sqlite, NOV), { estado: 'sin_datos', cortes: 0, total_centavos: null, formas: [] });
  enviar(1, { cortes: [corte('1', '2026-11-02T20:00:00', { 1: 100, 2: 200, 3: 300, 4: 400, 5: 500, 6: 600, 7: 700, 8: 800, 10: 400 })] });
  const ocho = consultarPagosTienda(sqlite, NOV);
  assert.deepEqual(ocho.formas.map(f => f.tpa_id), ['1', '2', '3', '4', '5', '6', '7', '8', '10'], 'Cheque (2) y formas nuevas no se pierden');
  assert.deepEqual(ocho.formas[1], { tpa_id: '2', calculado_centavos: '200', porcentaje: '5.00' });
  assert.equal(ocho.total_centavos, '4000');
  // Reenvío del corte: reemplaza los pagos, no los duplica.
  enviar(1, { cortes: [corte('1', '2026-11-02T20:00:00', { 1: 0, 6: 0 })] });
  assert.deepEqual(consultarPagosTienda(sqlite, NOV), { estado: 'con_datos', cortes: 1, total_centavos: '0', formas: [
    { tpa_id: '1', calculado_centavos: '0', porcentaje: null }, { tpa_id: '6', calculado_centavos: '0', porcentaje: null }] });
  // Importes con signo se conservan; total no positivo → sin porcentajes.
  enviar(1, { cortes: [corte('1', '2026-11-02T20:00:00', { 1: -500, 6: 200 })] });
  assert.deepEqual(consultarPagosTienda(sqlite, NOV), { estado: 'con_datos', cortes: 1, total_centavos: '-300', formas: [
    { tpa_id: '1', calculado_centavos: '-500', porcentaje: null }, { tpa_id: '6', calculado_centavos: '200', porcentaje: null }] });
});

test('total sin cortes de todas las tiendas se presenta parcial con las faltantes', t => {
  const { sqlite, enviar } = prepararDB(t);
  enviar(1, { cortes: [corte('1', '2026-11-02T20:00:00', { 1: 1000 })] });
  enviar(6, {});
  const ahora = new Date('2026-12-10T18:00:00Z');
  const r = consultarVentasMes(sqlite, { mes: '2026-11', ahora, sucursales: SUCURSALES });
  assert.deepEqual(r.tiendas.find(x => x.sucursal_id === 6).pagos, { estado: 'sin_datos', cortes: 0, total_centavos: null, formas: [] });
  assert.deepEqual(r.total.pagos, { estado: 'parcial', cortes: 1, total_centavos: '1000', tiendas_sin_cortes: [6],
    formas: [{ tpa_id: '1', calculado_centavos: '1000', porcentaje: '100.00' }] });
  const octubre = consultarVentasMes(sqlite, { mes: '2026-10', ahora, sucursales: SUCURSALES });
  assert.deepEqual(octubre.total.pagos, { estado: 'sin_datos', cortes: 0, total_centavos: null, tiendas_sin_cortes: [1, 6], formas: [] });
});
