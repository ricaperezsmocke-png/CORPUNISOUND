const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { randomUUID } = require('node:crypto');
const { crearRepositorioSicar, leerAvisoVida } = require('./sicarRepositorio');
const { validarLoteSicar } = require('./sicarIngesta');

// Aviso de vida de existencias (Venta en línea E2, Tarea 1): el agente dice cuándo terminó de comparar TODAS las
// existencias, aunque no haya cambios. Sin esto el servidor no distingue «sin cambios» de «computadora apagada».
function prepararDB(t) {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  return { sqlite, repo: crearRepositorioSicar(sqlite) };
}

function sobre(sequence = '1', extra = {}) {
  return {
    schema_version: 1, mapping_version: 'ocosingo-f0-v1', batch_id: randomUUID(), sequence,
    captured_at: '2026-12-01T16:05:00.000Z', mode: 'incremental',
    window: { from: '2026-11-29T16:05:00.000Z', to: '2026-12-01T16:05:00.000Z' }, clientes: [], ventas: [], ...extra,
  };
}

const aplicar = (repo, lote, sucursalId = 6) => repo.aplicarLote({ sucursalId, lote, hash: `h-${lote.batch_id}` });

test('lote sin cambios con solo existencias_comparadas_en se acepta y guarda el aviso', t => {
  const { sqlite, repo } = prepararDB(t);
  const lote = sobre('1', { existencias_comparadas_en: '2026-12-01T16:04:59.000Z' });
  assert.deepEqual(validarLoteSicar(lote), lote);
  const recibo = aplicar(repo, lote);
  const aviso = leerAvisoVida(sqlite, 6);
  assert.equal(aviso.comparadas_en, '2026-12-01T16:04:59.000Z');
  assert.equal(aviso.recibido_en, recibo.received_at);
  assert.equal(sqlite.prepare('SELECT ultima_recepcion FROM sicar_tiendas WHERE sucursal_id = 6').get().ultima_recepcion,
    recibo.received_at);
});

test('un aviso mas viejo no pisa uno mas nuevo', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, sobre('1', { existencias_comparadas_en: '2026-12-01T16:05:00.000Z' }));
  aplicar(repo, sobre('2', { existencias_comparadas_en: '2026-12-01T16:00:00.000Z' }));
  assert.equal(leerAvisoVida(sqlite, 6).comparadas_en, '2026-12-01T16:05:00.000Z');
});

// Auditoría 3-dic: recortar a la hora del servidor dejaba a CEDIS «al día» con un reloj adelantado horas.
test('un reloj adelantado en la tienda no cuenta como aviso de vida', t => {
  const { sqlite, repo } = prepararDB(t);
  const futuro = new Date(Date.now() + 3 * 3600000).toISOString();
  const recibo = aplicar(repo, sobre('1', { captured_at: futuro, existencias_comparadas_en: futuro }));
  assert.equal(leerAvisoVida(sqlite, 6), null);
  assert.equal(recibo.aviso_vida, 'RELOJ_ADELANTADO');
});

test('un desfase de reloj de segundos se recorta a la hora del servidor', t => {
  const { sqlite, repo } = prepararDB(t);
  const poco = new Date(Date.now() + 30000).toISOString();
  const recibo = aplicar(repo, sobre('1', { captured_at: poco, existencias_comparadas_en: poco }));
  assert.equal(leerAvisoVida(sqlite, 6).comparadas_en, recibo.received_at);
});

test('fecha invalida o posterior a captured_at se rechaza', () => {
  for (const valor of ['ayer', '2026-02-30T10:00:00.000Z', 1733068800000, '2026-12-01T16:05:01.000Z']) {
    assert.throws(() => validarLoteSicar(sobre('1', { existencias_comparadas_en: valor })),
      e => e.codigo === 'FECHA_INVALIDA', String(valor));
  }
});

test('lote viejo sin el campo sigue igual y no crea aviso', t => {
  const { sqlite, repo } = prepararDB(t);
  const lote = sobre('1');
  assert.deepEqual(validarLoteSicar(lote), lote);
  aplicar(repo, lote, 1);
  assert.equal(leerAvisoVida(sqlite, 1), null);
});

test('cada tienda guarda su propio aviso', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, sobre('1', { existencias_comparadas_en: '2026-12-01T16:00:00.000Z' }), 6);
  aplicar(repo, sobre('1', { existencias_comparadas_en: '2026-12-01T15:00:00.000Z' }), 1);
  assert.equal(leerAvisoVida(sqlite, 6).comparadas_en, '2026-12-01T16:00:00.000Z');
  assert.equal(leerAvisoVida(sqlite, 1).comparadas_en, '2026-12-01T15:00:00.000Z');
});

test('omitidas: viajan con el aviso, se reemplazan en cada aviso y se leen como lista', t => {
  const { sqlite, repo } = prepararDB(t);
  const lote = sobre('1', { existencias_comparadas_en: '2026-12-01T16:00:00.000Z', existencias_omitidas: ['7', '9007199254740993'] });
  assert.deepEqual(validarLoteSicar(lote), lote);
  aplicar(repo, lote);
  assert.deepEqual(leerAvisoVida(sqlite, 6).omitidas, ['7', '9007199254740993']);
  aplicar(repo, sobre('2', { existencias_comparadas_en: '2026-12-01T16:05:00.000Z', existencias_omitidas: [] }));
  assert.deepEqual(leerAvisoVida(sqlite, 6).omitidas, []);
});

test('omitidas: sin aviso, repetidas, no texto o mas de 500 se rechazan', () => {
  const casos = [
    [{ existencias_omitidas: ['7'] }, 'DATOS_INVALIDOS'],
    [{ existencias_comparadas_en: '2026-12-01T16:00:00.000Z', existencias_omitidas: ['7', '7'] }, 'ID_DUPLICADO'],
    [{ existencias_comparadas_en: '2026-12-01T16:00:00.000Z', existencias_omitidas: [7] }, 'ID_INVALIDO'],
    [{ existencias_comparadas_en: '2026-12-01T16:00:00.000Z',
      existencias_omitidas: Array.from({ length: 501 }, (_, i) => String(i + 1)) }, 'LIMITE_ENTIDADES'],
  ];
  for (const [extra, codigo] of casos) {
    assert.throws(() => validarLoteSicar(sobre('1', extra)), e => e.codigo === codigo, codigo);
  }
});

test('omitidas: un aviso sin la lista deja la lista vacia', t => {
  const { sqlite, repo } = prepararDB(t);
  aplicar(repo, sobre('1', { existencias_comparadas_en: '2026-12-01T16:00:00.000Z', existencias_omitidas: ['7'] }));
  aplicar(repo, sobre('2', { existencias_comparadas_en: '2026-12-01T16:05:00.000Z' }));
  assert.deepEqual(leerAvisoVida(sqlite, 6).omitidas, []);
});
