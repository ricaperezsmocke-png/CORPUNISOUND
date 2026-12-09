/**
 * Valuación exacta del inventario a costo con IVA y estados de cobertura (plan 2026-12-04, tarea 3).
 * Regla fiscal sicar4-sin-iva-v1: costo SICAR (sin IVA) × (1 + suma de tasas trasladadas vigentes tipo Tasa / 100).
 * Decisión de Victor: costo cero = costo faltante; nunca suma $0.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizarCostoConIva, valuarArticulo, resumirInventario, CRITERIO_SICAR4 } = require('./tableroInventario');

const IVA = { imp_id: '1', tasa: '16.000000', tras: 1, status: 1, tipo_factor: 'Tasa' };
const CONFIRMADO = '2026-12-04T15:00:00.000Z';
const AHORA = new Date('2026-12-04T18:00:00.000Z');
function fila(extra = {}) {
  return { sucursal_id: 1, art_id: '7', existencia_diezmilesimas: 10000, actualizado_en: CONFIRMADO,
    clave: 'GT', descripcion: 'Guitarra', departamento: 'GUITARRAS', en_catalogo: true,
    costo_estado: 'disponible', pre_compra_prom: '100', precio_compra: '90', impuestos: [IVA],
    costo_capturado_en: CONFIRMADO, costo_recibido_en: CONFIRMADO,
    confirmado_capturado_en: CONFIRMADO, confirmado_recibido_en: CONFIRMADO, ...extra };
}
const valor = (extra, criterio = CRITERIO_SICAR4) => valuarArticulo(fila(extra), criterio);

test('el criterio productivo es la regla confirmada en SICAR 4 de Innotec', () => {
  assert.deepEqual(CRITERIO_SICAR4, { version: 'sicar4-sin-iva-v1', base: 'sin_iva' });
});

test('dinero exacto: 0.1, cantidades fraccionarias, medio centavo y redondeo una sola vez por artículo', () => {
  assert.equal(valor({ pre_compra_prom: '0.1', existencia_diezmilesimas: 30000 }).valor_centavos, '35'); // 0.348
  assert.equal(valor({ pre_compra_prom: '100', existencia_diezmilesimas: 5000 }).valor_centavos, '5800');
  const tasaCero = [{ ...IVA, tasa: '0.000000' }];
  assert.equal(valor({ pre_compra_prom: '0.125', impuestos: tasaCero }).valor_centavos, '13', 'medio centavo hacia arriba');
  assert.equal(valor({ pre_compra_prom: '0.124', impuestos: tasaCero }).valor_centavos, '12');
  // 0.333 × 3 = 0.999: redondear cada pieza daría 99; el artículo completo da 100.
  assert.equal(valor({ pre_compra_prom: '0.333', impuestos: tasaCero, existencia_diezmilesimas: 30000 }).valor_centavos, '100');
  assert.equal(valor({ pre_compra_prom: '150.123', existencia_diezmilesimas: 12345 }).valor_centavos, '21498');
});

test('importes enormes no se desbordan: todo es BigInt sobre el texto', () => {
  const r = valor({ pre_compra_prom: '12345678901234567.890', existencia_diezmilesimas: 10000000, impuestos: [{ ...IVA, tasa: '0' }] });
  assert.equal(r.valor_centavos, '1234567890123456789000');
  assert.equal(typeof r.valor_centavos, 'string');
});

test('promedio positivo manda; si es cero o nulo se usa la última compra', () => {
  assert.deepEqual([valor({}).fuente, valor({}).valor_centavos], ['preCompraProm', '11600']);
  assert.deepEqual([valor({ pre_compra_prom: '0.000' }).fuente, valor({ pre_compra_prom: '0.000' }).valor_centavos], ['precioCompra', '10440']);
  assert.deepEqual([valor({ pre_compra_prom: null }).fuente, valor({ pre_compra_prom: null }).valor_centavos], ['precioCompra', '10440']);
});

test('costo cero y costo ausente cuentan ambos como sin costo y nunca suman $0', () => {
  const cero = valor({ pre_compra_prom: '0.000', precio_compra: '0' });
  assert.equal(cero.estado, 'sin_costo');
  assert.equal(cero.valor_centavos, null);
  assert.equal(cero.cero, true, 'el cero recibido se conserva como evidencia');
  const nulo = valor({ pre_compra_prom: null, precio_compra: null });
  assert.deepEqual([nulo.estado, nulo.valor_centavos, nulo.cero], ['sin_costo', null, false]);
  for (const estado of ['sin_columnas', 'invalido']) {
    assert.equal(valor({ costo_estado: estado, pre_compra_prom: null, precio_compra: null }).estado, 'sin_costo');
  }
  assert.equal(valor({ costo_estado: null, pre_compra_prom: null, precio_compra: null, impuestos: null }).estado, 'sin_costo',
    'agente viejo: sin fila de costo');
});

test('negativos y ceros no suman piezas ni dinero', () => {
  assert.deepEqual([valor({ existencia_diezmilesimas: -10000 }).estado, valor({ existencia_diezmilesimas: -10000 }).valor_centavos],
    ['negativo', null]);
  assert.deepEqual([valor({ existencia_diezmilesimas: 0 }).estado, valor({ existencia_diezmilesimas: 0 }).valor_centavos], ['cero', null]);
});

test('IVA desconocido nunca produce 116 ni 100: queda pendiente', () => {
  for (const extra of [{ impuestos: null }, { impuestos: [] }, { impuestos: [{ ...IVA, status: -1 }] },
    { impuestos: [{ ...IVA, tras: 0 }] }, { impuestos: [{ ...IVA, tipo_factor: 'Cuota' }] },
    { impuestos: [IVA, { ...IVA, imp_id: '9', tipo_factor: null }] }]) {
    const r = valor(extra);
    assert.equal(r.estado, 'iva_pendiente', JSON.stringify(extra));
    assert.equal(r.valor_centavos, null);
  }
  const sinCriterio = valor({}, null);
  assert.deepEqual([sinCriterio.estado, sinCriterio.valor_centavos], ['iva_pendiente', null]);
  assert.deepEqual(normalizarCostoConIva({ estado: 'disponible', pre_compra_prom: '100', precio_compra: null, impuestos: null },
    CRITERIO_SICAR4).estado, 'iva_pendiente');
});

test('confirmado ya con IVA no se vuelve a gravar; sin IVA aplica solo la tasa verificada', () => {
  assert.equal(valor({}, { version: 'prueba-con-iva', base: 'con_iva' }).valor_centavos, '10000');
  assert.equal(valor({ impuestos: [{ ...IVA, tasa: '8.000000' }] }).valor_centavos, '10800');
  assert.equal(valor({ impuestos: [{ ...IVA, tipo_factor: 'Exento', tasa: '0' }] }).valor_centavos, '10000');
  assert.equal(valor({ impuestos: [IVA, { imp_id: '4', tasa: '8', tras: 1, status: 1, tipo_factor: 'Tasa' }] }).valor_centavos, '12400');
  // Retenidos y borrados se ignoran si hay un vigente trasladado.
  assert.equal(valor({ impuestos: [IVA, { ...IVA, imp_id: '2', status: -1 }, { ...IVA, imp_id: '3', tras: 0 }] }).valor_centavos, '11600');
  assert.equal(valor({}, { version: 'otra', base: 'desconocida' }).estado, 'iva_pendiente');
  const unitario = normalizarCostoConIva({ estado: 'disponible', pre_compra_prom: '150.125', precio_compra: null, impuestos: [IVA] },
    CRITERIO_SICAR4);
  assert.equal(unitario.unitario_centavos, '17415', 'informativo: 174.145 redondeado');
});

const SUCURSALES = [{ id: 1, nombre: 'Ocosingo' }, { id: 2, nombre: 'Yajalón' }, { id: 5, nombre: 'MercadoLibre' },
  { id: 6, nombre: 'CEDIS' }];
// Vuelta completa declarada por el agente a las 14:00, una hora antes de la confirmación de las filas de prueba.
const RECORRIDO = { recorrido_iniciado_en: '2026-12-04T14:00:00.000Z', recorrido_articulos: 1, recorrido_recibido_en: CONFIRMADO };
const AGENTES = [{ sucursal_id: 1, version: '1.1.0', ...RECORRIDO }, { sucursal_id: 6, version: '1.1.0', ...RECORRIDO }];
const resumir = (filas, extra = {}) => resumirInventario({ sucursales: SUCURSALES, filas, agentes: AGENTES, ahora: AHORA,
  criterioConfirmado: CRITERIO_SICAR4, ...extra });
const tienda = (r, id) => r.tiendas.find(t => t.sucursal_id === id);

test('tienda sin agente da null y no 0; CEDIS se incluye una vez y MercadoLibre es informativa', () => {
  const r = resumir([fila(), fila({ sucursal_id: 6, art_id: '7', existencia_diezmilesimas: 20000 }),
    fila({ sucursal_id: 5, art_id: '7' })]);
  assert.equal(r.fecha, '2026-12-04');
  assert.deepEqual(r.tiendas.map(t => [t.sucursal_id, t.tipo]), [[1, 'fisica'], [2, 'fisica'], [6, 'cedis']]);
  assert.deepEqual(r.virtuales.map(t => [t.sucursal_id, t.tipo]), [[5, 'virtual']]);
  const yajalon = tienda(r, 2);
  assert.equal(yajalon.estado, 'sin_datos');
  assert.deepEqual([yajalon.piezas_diezmilesimas, yajalon.subtotal_centavos, yajalon.total_centavos], [null, null, null]);
  assert.equal(tienda(r, 1).total_centavos, '11600');
  assert.equal(tienda(r, 6).total_centavos, '23200');
  assert.equal(r.total.total_centavos, null, 'una tienda sin datos deja el total pendiente');
  assert.equal(r.total.subtotal_centavos, '34800');
  assert.deepEqual(r.total.pendientes, [2]);
  const completo = resumirInventario({ sucursales: SUCURSALES.filter(s => s.id !== 2), filas: [fila(), fila({ sucursal_id: 6 })],
    agentes: AGENTES, ahora: AHORA, criterioConfirmado: CRITERIO_SICAR4 });
  assert.equal(completo.total.total_centavos, '23200');
  assert.equal(completo.total.piezas_diezmilesimas, '20000');
});

test('el mismo art_id en dos tiendas se valúa por separado; artículo sin catálogo va a Sin departamento', () => {
  const r = resumir([fila(), fila({ sucursal_id: 6, pre_compra_prom: '50' }),
    fila({ art_id: '8', departamento: null, clave: null, descripcion: null, en_catalogo: false })]);
  assert.equal(tienda(r, 1).subtotal_centavos, '23200');
  assert.equal(tienda(r, 6).subtotal_centavos, '5800');
  assert.equal(tienda(r, 1).sin_catalogo, 1);
  assert.deepEqual(tienda(r, 1).departamentos.map(d => [d.departamento, d.articulos_positivos, d.subtotal_centavos]),
    [['GUITARRAS', 1, '11600'], [null, 1, '11600']]);
});

test('total incompleto conserva subtotal y contadores, sin sumar los faltantes', () => {
  const r = resumir([fila(), fila({ art_id: '8', pre_compra_prom: '0', precio_compra: '0.000' }),
    fila({ art_id: '9', impuestos: null }), fila({ art_id: '10', existencia_diezmilesimas: -20000 }),
    fila({ art_id: '11', existencia_diezmilesimas: 0 })]);
  const t = tienda(r, 1);
  assert.equal(t.estado, 'pendiente');
  assert.equal(t.total_centavos, null);
  assert.equal(t.subtotal_centavos, '11600');
  assert.deepEqual([t.articulos_positivos, t.sin_costo, t.costo_cero, t.iva_pendiente, t.negativos], [3, 1, 1, 1, 1]);
  assert.equal(t.piezas_diezmilesimas, '30000');
  assert.ok(t.motivos.includes('sin_costo') && t.motivos.includes('iva_pendiente'));
});

test('agente viejo: cantidades visibles, costos sin recibir y aviso de actualización', () => {
  const r = resumir([fila({ costo_estado: null, pre_compra_prom: null, precio_compra: null, impuestos: null })], { agentes: [] });
  const t = tienda(r, 1);
  assert.equal(t.piezas_diezmilesimas, '10000');
  assert.equal(t.agente.version, null);
  assert.ok(t.motivos.includes('agente_sin_costos'));
  assert.equal(t.total_centavos, null);
  assert.equal(t.subtotal_centavos, '0');
});

test('frescura: cantidad fresca con costo viejo, contacto reciente con existencia vieja y migración sin confirmar', () => {
  const viejo = '2026-12-02T15:00:00.000Z';
  const costoViejo = tienda(resumir([fila({ costo_capturado_en: viejo, costo_recibido_en: viejo })]), 1);
  assert.equal(costoViejo.frescura.vieja, true);
  assert.equal(costoViejo.frescura.costo_desde, viejo);
  assert.equal(costoViejo.total_centavos, null);
  // El agente reportó hace un minuto (costos_recibidos_en reciente), pero esta existencia se confirmó hace dos días.
  const existenciaVieja = tienda(resumir([fila({ confirmado_capturado_en: viejo, confirmado_recibido_en: viejo })],
    { agentes: [{ sucursal_id: 1, version: '1.1.0', costos_recibidos_en: '2026-12-04T17:59:00.000Z' }] }), 1);
  assert.equal(existenciaVieja.frescura.vieja, true);
  assert.equal(existenciaVieja.frescura.capturado_desde, viejo);
  // Fila de antes de la migración: solo se sabe cuándo llegó; nunca se presenta como recién capturada.
  const migrada = tienda(resumir([fila({ confirmado_capturado_en: null, confirmado_recibido_en: null,
    actualizado_en: '2026-12-04T17:00:00.000Z' })]), 1);
  assert.equal(migrada.frescura.sin_confirmar, 1);
  assert.equal(migrada.frescura.capturado_desde, null);
  assert.equal(migrada.frescura.recibido_hasta, '2026-12-04T17:00:00.000Z');
  assert.equal(migrada.total_centavos, null);
  assert.ok(migrada.motivos.includes('sin_confirmar'));
});

test('una captura con reloj adelantado no rejuvenece: cuenta la recepción', () => {
  const t = tienda(resumir([fila({ confirmado_capturado_en: '2026-12-09T00:00:00.000Z', confirmado_recibido_en: CONFIRMADO })]), 1);
  assert.equal(t.frescura.capturado_desde, CONFIRMADO);
  const anterior = tienda(resumir([fila({ confirmado_capturado_en: '2026-12-04T14:00:00.000Z' })]), 1);
  assert.equal(anterior.frescura.capturado_desde, '2026-12-04T14:00:00.000Z');
});

test('la fecha de negocio es la de Chiapas, no la UTC', () => {
  const r = resumirInventario({ sucursales: SUCURSALES, filas: [], agentes: [], ahora: new Date('2026-12-05T03:00:00.000Z'),
    criterioConfirmado: CRITERIO_SICAR4 });
  assert.equal(r.fecha, '2026-12-04');
  assert.equal(r.total.total_centavos, null);
  assert.equal(r.total.subtotal_centavos, null, 'sin datos de ninguna tienda no hay subtotal cero');
});

// Recorrido completo (revisión 2026-12-09): lo que llegó no es todo lo que hay. Sin una vuelta completa declarada
// por el agente, reciente, y con cada fila confirmada dentro de ella, no hay total definitivo.
const conRecorrido = (extra = {}) => [{ sucursal_id: 1, version: '1.1.0', ...RECORRIDO, ...extra }];

test('recorrido: sin vuelta completa declarada la tienda queda pendiente aunque cada fila llegada esté al día', () => {
  for (const agentes of [[], [{ sucursal_id: 1, version: '1.1.0' }], [{ sucursal_id: 1, version: '1.0.0', costos_recibidos_en: CONFIRMADO }]]) {
    const t = tienda(resumir([fila()], { agentes }), 1);
    assert.equal(t.estado, 'pendiente', JSON.stringify(agentes));
    assert.equal(t.total_centavos, null);
    assert.equal(t.subtotal_centavos, '11600', 'lo conocido se sigue mostrando como parcial');
    assert.ok(t.motivos.includes('recorrido_incompleto'));
    assert.equal(t.frescura.recorrido_desde, null);
  }
  const ok = tienda(resumir([fila()], { agentes: conRecorrido() }), 1);
  assert.deepEqual([ok.estado, ok.total_centavos], ['valuado', '11600']);
  assert.equal(ok.frescura.recorrido_desde, '2026-12-04T14:00:00.000Z');
  assert.ok(!ok.motivos.includes('recorrido_incompleto'));
});

test('recorrido: una vuelta de hace más de 36 h deja la tienda vencida aunque las filas sean recientes', () => {
  const viejo = '2026-12-03T05:59:59.000Z'; // 36 h y 1 s antes de AHORA
  const t = tienda(resumir([fila({ confirmado_capturado_en: CONFIRMADO })],
    { agentes: conRecorrido({ recorrido_iniciado_en: viejo, recorrido_recibido_en: '2026-12-03T07:00:00.000Z' }) }), 1);
  assert.equal(t.estado, 'pendiente');
  assert.equal(t.total_centavos, null);
  assert.equal(t.frescura.vieja, true);
  assert.equal(t.frescura.recorrido_desde, viejo);
  assert.ok(t.motivos.includes('vieja'));
});

test('recorrido: una fila confirmada antes de que empezara la última vuelta cuenta como sin confirmar', () => {
  const antes = '2026-12-04T13:59:59.000Z';
  const t = tienda(resumir([fila(), fila({ art_id: '8', confirmado_capturado_en: antes, confirmado_recibido_en: antes })],
    { agentes: conRecorrido() }), 1);
  assert.equal(t.estado, 'pendiente');
  assert.equal(t.total_centavos, null);
  assert.equal(t.frescura.fuera_del_recorrido, 1);
  assert.equal(t.frescura.sin_confirmar, 1);
  assert.ok(t.motivos.includes('sin_confirmar'));
  // Revisión 2026-12-09 (Code Reviewer): también una fila en 0 o negativa que no se reconfirmó en la vuelta. Su cantidad
  // real puede ser positiva hoy; si no llegó, la vuelta no la cubrió (el contrato cuenta ceros y negativos en articulos).
  for (const existencia_diezmilesimas of [0, -10000]) {
    const t = tienda(resumir([fila(), fila({ art_id: '8', existencia_diezmilesimas, confirmado_capturado_en: antes })],
      { agentes: conRecorrido() }), 1);
    assert.equal(t.estado, 'pendiente', String(existencia_diezmilesimas));
    assert.equal(t.total_centavos, null);
    assert.equal(t.frescura.fuera_del_recorrido, 1);
  }
});

test('recorrido: marcador con 0 artículos más reenvío solo de positivos no da total definitivo con ceros sin reconfirmar', () => {
  const antes = '2026-12-04T13:00:00.000Z';
  const t = tienda(resumir([fila(), fila({ art_id: '8', existencia_diezmilesimas: 0, confirmado_capturado_en: antes }),
    fila({ art_id: '9', existencia_diezmilesimas: -20000, confirmado_capturado_en: antes })],
  { agentes: conRecorrido({ recorrido_articulos: 0 }) }), 1);
  assert.equal(t.estado, 'pendiente');
  assert.equal(t.total_centavos, null);
  assert.equal(t.frescura.fuera_del_recorrido, 2);
});

test('recorrido: si llegaron menos artículos de los que el agente dice haber mandado, la vuelta no está completa', () => {
  const t = tienda(resumir([fila(), fila({ art_id: '8' })], { agentes: conRecorrido({ recorrido_articulos: 3 }) }), 1);
  assert.equal(t.estado, 'pendiente');
  assert.ok(t.motivos.includes('recorrido_incompleto'));
  assert.equal(t.frescura.recorrido_articulos, 3);
  const exacto = tienda(resumir([fila(), fila({ art_id: '8' })], { agentes: conRecorrido({ recorrido_articulos: 2 }) }), 1);
  assert.equal(exacto.estado, 'valuado');
});

test('recorrido: un reloj de tienda adelantado no rejuvenece la vuelta, pero tampoco descarta sus propias filas', () => {
  // La PC marca una hora más: la vuelta "empieza" a las 15:00 de su reloj, la fila se captura a las 15:30 de su reloj,
  // y el servidor recibe todo a las 14:40 reales.
  const t = tienda(resumir([fila({ confirmado_capturado_en: '2026-12-04T15:30:00.000Z', confirmado_recibido_en: '2026-12-04T14:40:00.000Z' })],
    { agentes: conRecorrido({ recorrido_iniciado_en: '2026-12-04T15:00:00.000Z', recorrido_recibido_en: '2026-12-04T14:40:00.000Z' }) }), 1);
  assert.equal(t.estado, 'valuado');
  assert.equal(t.frescura.recorrido_desde, '2026-12-04T14:40:00.000Z', 'cuenta la recepción, no el reloj de la tienda');
});
