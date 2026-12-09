const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { randomUUID } = require('node:crypto');
const { crearRepositorioSicar } = require('../sicarRepositorio');
const { migrarVentaEnLinea } = require('./migracion');
const { frescuraCedis, HORARIO_DEFAULT } = require('./frescura');

// Frescura de CEDIS para internet (E2, Tarea 3). Horas locales de Ciudad de México (UTC-6, sin horario de verano).
// 2026-12-01 es martes; 2026-12-05 sábado; 2026-12-06 domingo.
function prepararDB(t) {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  const repo = crearRepositorioSicar(sqlite);
  migrarVentaEnLinea(sqlite);
  return { sqlite, repo };
}
const local = texto => new Date(`${texto}-06:00`);
function conAviso(sqlite, texto) {
  const en = local(texto).toISOString();
  sqlite.prepare('INSERT OR REPLACE INTO sicar_avisos_vida (sucursal_id, comparadas_en, recibido_en) VALUES (6, ?, ?)')
    .run(en, en);
}
const motivo = (sqlite, ahora) => frescuraCedis(sqlite, local(ahora));

test('el horario por omision es lunes a sabado de 9 a 18 con 30 minutos', () => {
  assert.deepEqual(HORARIO_DEFAULT, { dias: [1, 2, 3, 4, 5, 6], inicio: '09:00', fin: '18:00', umbral_min: 30 });
});

test('en horario: al dia hasta 30 minutos, vencida despues', t => {
  const { sqlite } = prepararDB(t);
  conAviso(sqlite, '2026-12-01T10:45:00');
  assert.deepEqual(motivo(sqlite, '2026-12-01T11:00:00'),
    { fresca: true, motivo: 'AL_DIA', comparadas_en: local('2026-12-01T10:45:00').toISOString() });
  conAviso(sqlite, '2026-12-01T10:29:00');
  assert.equal(motivo(sqlite, '2026-12-01T11:00:00').motivo, 'VENCIDA');
  assert.equal(motivo(sqlite, '2026-12-01T11:00:00').fresca, false);
});

test('de noche vale la lectura de cierre y no una anterior', t => {
  const { sqlite } = prepararDB(t);
  conAviso(sqlite, '2026-12-01T17:50:00');
  assert.equal(motivo(sqlite, '2026-12-01T22:00:00').motivo, 'CIERRE_VALIDO');
  assert.equal(motivo(sqlite, '2026-12-02T08:30:00').motivo, 'CIERRE_VALIDO', 'antes de abrir');
  conAviso(sqlite, '2026-12-01T17:00:00');
  assert.equal(motivo(sqlite, '2026-12-01T22:00:00').motivo, 'VENCIDA');
});

test('domingo vale la lectura de cierre del sabado', t => {
  const { sqlite } = prepararDB(t);
  conAviso(sqlite, '2026-12-05T17:40:00');
  assert.equal(motivo(sqlite, '2026-12-06T14:00:00').motivo, 'CIERRE_VALIDO');
  assert.equal(motivo(sqlite, '2026-12-07T09:20:00').motivo, 'CIERRE_VALIDO', 'lunes en la gracia de apertura');
  assert.equal(motivo(sqlite, '2026-12-07T09:31:00').motivo, 'VENCIDA', 'lunes pasada la gracia');
});

test('gracia de apertura: los primeros 30 minutos vale la lectura de cierre', t => {
  const { sqlite } = prepararDB(t);
  conAviso(sqlite, '2026-11-30T17:45:00');
  assert.equal(motivo(sqlite, '2026-12-01T09:20:00').motivo, 'CIERRE_VALIDO');
  assert.equal(motivo(sqlite, '2026-12-01T09:31:00').motivo, 'VENCIDA');
});

test('computadora prendida de noche: un aviso reciente esta al dia', t => {
  const { sqlite } = prepararDB(t);
  conAviso(sqlite, '2026-12-01T23:50:00');
  assert.equal(motivo(sqlite, '2026-12-02T00:05:00').motivo, 'AL_DIA');
});

test('sin aviso o con horario ilegible no esta fresca', t => {
  const { sqlite } = prepararDB(t);
  assert.deepEqual(motivo(sqlite, '2026-12-01T11:00:00'), { fresca: false, motivo: 'SIN_AVISO', comparadas_en: null });
  conAviso(sqlite, '2026-12-01T10:59:00');
  for (const valor of ['{roto', JSON.stringify({ ...HORARIO_DEFAULT, inicio: '19:00' }),
    JSON.stringify({ ...HORARIO_DEFAULT, dias: [7] }), JSON.stringify({ ...HORARIO_DEFAULT, umbral_min: '30' })]) {
    sqlite.prepare("INSERT OR REPLACE INTO venta_web_config (clave, valor_json) VALUES ('horario_cedis', ?)").run(valor);
    assert.equal(motivo(sqlite, '2026-12-01T11:00:00').fresca, false, valor);
    assert.equal(motivo(sqlite, '2026-12-01T11:00:00').motivo, 'CONFIG_INVALIDA', valor);
  }
});

test('un horario configurado manda sobre el de omision', t => {
  const { sqlite } = prepararDB(t);
  sqlite.prepare("INSERT INTO venta_web_config (clave, valor_json) VALUES ('horario_cedis', ?)")
    .run(JSON.stringify({ dias: [1, 2, 3, 4, 5], inicio: '08:00', fin: '17:00', umbral_min: 15 }));
  conAviso(sqlite, '2026-12-01T16:50:00');
  assert.equal(motivo(sqlite, '2026-12-01T20:00:00').motivo, 'CIERRE_VALIDO');
  assert.equal(motivo(sqlite, '2026-12-05T12:00:00').motivo, 'VENCIDA', 'sabado ya no es laboral: vale el cierre del viernes');
});

test('el aviso de otra tienda no cuenta para CEDIS', t => {
  const { sqlite, repo } = prepararDB(t);
  const en = local('2026-12-01T10:59:00').toISOString();
  repo.aplicarLote({ sucursalId: 1, hash: 'h', lote: { schema_version: 1, mapping_version: 'ocosingo-f0-v1', batch_id: randomUUID(),
    sequence: '1', captured_at: en, mode: 'incremental', window: { from: en, to: en }, clientes: [], ventas: [],
    existencias_comparadas_en: en } });
  assert.equal(motivo(sqlite, '2026-12-01T11:00:00').motivo, 'SIN_AVISO');
});

// Revisión de Codex 3-dic, hallazgo 5: un aviso con hora futura no puede declarar fresca a CEDIS (fallaría abriendo).
test('un aviso con hora en el futuro no esta fresco', t => {
  const { sqlite } = prepararDB(t);
  conAviso(sqlite, '2026-12-02T17:50:00');
  const r = motivo(sqlite, '2026-12-02T08:20:00');
  assert.equal(r.fresca, false);
  assert.equal(r.motivo, 'VENCIDA');
});
