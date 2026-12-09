/**
 * Contrato opcional de inventario a costo (plan 2026-12-04, tarea 1): el costo de SICAR viaja SIN IVA y tal cual,
 * con las dos columnas del artículo y la lista de impuestos asignados. El servidor decide; el agente solo transporta.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { validarLoteSicar, validarCostoInventario, validarImpuestoOriginal } = require('./sicarIngesta');

const IVA = { imp_id: '1', tasa: '16.000000', tras: 1, status: 1, tipo_factor: 'Tasa' };
const costo = (extra = {}) => ({ estado: 'disponible', pre_compra_prom: '150.123', precio_compra: '149.900', impuestos: [IVA], ...extra });

function lote(existencias, extra = {}) {
  return {
    schema_version: 1, mapping_version: 'ocosingo-f0-v1', batch_id: randomUUID(), sequence: '1',
    captured_at: '2026-12-04T15:00:00.000Z', mode: 'incremental',
    window: { from: '2026-12-03T12:00:00-06:00', to: '2026-12-04T09:00:00-06:00' },
    clientes: [], ventas: [], existencias, ...extra,
  };
}
const rechaza = (entrada, status, codigo) => {
  const antes = structuredClone(entrada);
  assert.throws(() => validarLoteSicar(entrada), e => e.status === status && (!codigo || e.codigo === codigo));
  assert.deepEqual(entrada, antes);
};

test('el lote viejo, sin costo ni versión de agente, sigue aceptado igual que antes', () => {
  const entrada = lote([{ art_id: '7', existencia: '2.0000' }, { art_id: '8', existencia: null }]);
  assert.deepEqual(validarLoteSicar(entrada), entrada);
});

test('el lote nuevo conserva el texto decimal exacto, ambas columnas y los impuestos sin convertirlos', () => {
  const entrada = lote([
    { art_id: '9007199254740993', existencia: '2.0000', costo: costo({ pre_compra_prom: '123456789012345678.123456789012' }) },
    { art_id: '8', existencia: '1.0000', costo: costo({ pre_compra_prom: '0.000', precio_compra: '0' }) },
    { art_id: '9', existencia: '1.0000', costo: costo({ pre_compra_prom: null, precio_compra: null, impuestos: null }) },
    { art_id: '10', existencia: '1.0000', costo: costo({ impuestos: [] }) },
    { art_id: '11', existencia: '1.0000', costo: { estado: 'sin_columnas', pre_compra_prom: null, precio_compra: null, impuestos: null } },
    { art_id: '12', existencia: '1.0000', costo: { estado: 'invalido', pre_compra_prom: null, precio_compra: null, impuestos: [IVA] } },
  ], { inventario_agente: { version: '1.1.0' } });
  const copia = structuredClone(entrada);
  assert.deepEqual(validarLoteSicar(entrada), copia);
  assert.equal(entrada.existencias[1].costo.pre_compra_prom, '0.000', 'el cero se conserva como evidencia');
  assert.equal(typeof entrada.existencias[0].costo.pre_compra_prom, 'string');
});

test('importes de costo malformados se rechazan sin coerción', () => {
  for (const valor of ['-1.000', '1e2', 'NaN', 'Infinity', '1,000.00', ' 1.0', '1.', '.5', '01.5', '1.1234567890123',
    '123456789012345678901.0', 150, 0, true, '']) {
    rechaza(lote([{ art_id: '7', existencia: '1.0000', costo: costo({ pre_compra_prom: valor }) }]), 422, 'IMPORTE_INVALIDO');
    rechaza(lote([{ art_id: '7', existencia: '1.0000', costo: costo({ precio_compra: valor }) }]), 422, 'IMPORTE_INVALIDO');
  }
});

test('costo null explícito no se confunde con el campo omitido: se rechaza', () => {
  rechaza(lote([{ art_id: '7', existencia: '1.0000', costo: null }]), 422, 'COSTO_INVALIDO');
});

test('estados, columnas y propiedades del costo se validan cerrando', () => {
  rechaza(lote([{ art_id: '7', existencia: '1.0000', costo: costo({ estado: 'otro' }) }]), 422, 'ESTADO_INVALIDO');
  rechaza(lote([{ art_id: '7', existencia: '1.0000', costo: costo({ estado: 'DISPONIBLE' }) }]), 422, 'ESTADO_INVALIDO');
  rechaza(lote([{ art_id: '7', existencia: '1.0000', costo: costo({ moneda: 'MXN' }) }]), 400, 'PROPIEDAD_NO_DECLARADA');
  rechaza(lote([{ art_id: '7', existencia: '1.0000', costo: costo({ iva_incluido: true }) }]), 400, 'PROPIEDAD_NO_DECLARADA');
  const sinCampo = costo();
  delete sinCampo.impuestos;
  rechaza(lote([{ art_id: '7', existencia: '1.0000', costo: sinCampo }]), 422, 'COSTO_INVALIDO');
  const sinPromedio = costo();
  delete sinPromedio.pre_compra_prom;
  rechaza(lote([{ art_id: '7', existencia: '1.0000', costo: sinPromedio }]), 422, 'COSTO_INVALIDO');
  // Un estado sin columnas o inválido no puede traer importes: serían un costo vigente disfrazado.
  rechaza(lote([{ art_id: '7', existencia: '1.0000', costo: costo({ estado: 'sin_columnas' }) }]), 422, 'COSTO_INVALIDO');
  rechaza(lote([{ art_id: '7', existencia: '1.0000', costo: costo({ estado: 'invalido', precio_compra: null }) }]), 422, 'COSTO_INVALIDO');
  rechaza(lote([{ art_id: '7', existencia: '1.0000', costo: [] }]), 422);
  rechaza(lote([{ art_id: '7', existencia: '1.0000', costo: 'disponible' }]), 422);
});

test('impuestos: lista acotada, ids canónicos, sin duplicados ni objetos anidados', () => {
  const con = impuestos => lote([{ art_id: '7', existencia: '1.0000', costo: costo({ impuestos }) }]);
  rechaza(con(Array.from({ length: 9 }, (_, i) => ({ ...IVA, imp_id: String(i + 1) }))), 422, 'LIMITE_ENTIDADES');
  rechaza(con([IVA, IVA]), 422, 'ID_DUPLICADO');
  rechaza(con([{ ...IVA, imp_id: '01' }]), 422, 'ID_INVALIDO');
  rechaza(con([{ ...IVA, imp_id: 1 }]), 422, 'ID_INVALIDO');
  rechaza(con([{ ...IVA, extra: { sql: 'SELECT 1' } }]), 400, 'PROPIEDAD_NO_DECLARADA');
  for (const tasa of ['-16.000000', '16.0000001', '1e1', '1000.000000', 16, 'NaN', '016.0']) {
    rechaza(con([{ ...IVA, tasa }]), 422, 'IMPORTE_INVALIDO');
  }
  for (const tras of [2, '1', true, null]) rechaza(con([{ ...IVA, tras }]), 422);
  for (const status of ['1', 1.5, 1000, null]) rechaza(con([{ ...IVA, status }]), 422);
  rechaza(con([{ ...IVA, tipo_factor: 'T'.repeat(21) }]), 422);
  rechaza(con([{ ...IVA, tipo_factor: 'Tasa\u0000' }]), 422);
  rechaza(con('IVA'), 422);
  assert.doesNotThrow(() => validarLoteSicar(con([{ ...IVA, tipo_factor: null }, { imp_id: '6', tasa: '8', tras: 1, status: -1,
    tipo_factor: 'Exento' }])));
});

test('una baja (existencia null) con costo es contradictoria y se rechaza', () => {
  rechaza(lote([{ art_id: '7', existencia: null, costo: costo() }]), 422, 'COSTO_CONTRADICTORIO');
});

test('ids no canónicos o duplicados entre existencias siguen rechazados aunque traigan costo', () => {
  rechaza(lote([{ art_id: '07', existencia: '1.0000', costo: costo() }]), 422, 'ID_INVALIDO');
  rechaza(lote([{ art_id: '7', existencia: '1.0000', costo: costo() }, { art_id: '7', existencia: '2.0000' }]), 422, 'ID_DUPLICADO');
  rechaza(lote(Array.from({ length: 501 }, (_, i) => ({ art_id: String(i + 1), existencia: '1.0000', costo: costo() }))), 422,
    'LIMITE_ENTIDADES');
});

test('la versión del agente es opcional, estricta y no permite campos extra; la tienda nunca viaja en el cuerpo', () => {
  rechaza(lote([], { inventario_agente: { version: '1.1' } }), 422);
  rechaza(lote([], { inventario_agente: { version: 110 } }), 422);
  rechaza(lote([], { inventario_agente: { version: '1.1.0', sucursal_id: 2 } }), 400, 'PROPIEDAD_NO_DECLARADA');
  rechaza(lote([], { inventario_agente: null }), 422);
  rechaza(lote([], { sucursal_id: 2 }), 400, 'PROPIEDAD_NO_DECLARADA');
  rechaza(lote([{ art_id: '7', existencia: '1.0000', sucursal_id: 2, costo: costo() }]), 400, 'PROPIEDAD_NO_DECLARADA');
});

test('los validadores sueltos aceptan lo bien formado y fallan cerrando', () => {
  assert.doesNotThrow(() => validarCostoInventario(costo()));
  assert.doesNotThrow(() => validarImpuestoOriginal(IVA));
  assert.throws(() => validarCostoInventario(undefined), e => e.status === 422);
  assert.throws(() => validarImpuestoOriginal({ ...IVA, tasa: '16%' }), e => e.status === 422);
});

// Recorrido completo (hallazgo de revisión 2026-12-09): el último lote de una vuelta completa de existencias lo declara.
// Sin ese marcador el servidor nunca supone que llegó todo el inventario de la tienda.
const recorrido = (extra = {}) => ({ version: '1.1.0', recorrido_completo: { iniciado_en: '2026-12-04T14:00:00.000Z', articulos: 2,
  ...extra } });

test('recorrido completo: el marcador bien formado se acepta tal cual en el último lote de la vuelta', () => {
  const entrada = lote([{ art_id: '8', existencia: '1.0000', costo: costo() }], { inventario_agente: recorrido() });
  const copia = structuredClone(entrada);
  assert.deepEqual(validarLoteSicar(entrada), copia);
  // Una vuelta cuyo total es múltiplo exacto de la página cierra con un lote sin renglones.
  assert.doesNotThrow(() => validarLoteSicar(lote([], { inventario_agente: recorrido({ articulos: 0 }) })));
  // Inicio igual al captured_at (vuelta instantánea) y con zona horaria explícita.
  assert.doesNotThrow(() => validarLoteSicar(lote([], { inventario_agente: recorrido({ iniciado_en: '2026-12-04T15:00:00.000Z' }) })));
  assert.doesNotThrow(() => validarLoteSicar(lote([], { inventario_agente: recorrido({ iniciado_en: '2026-12-04T08:00:00-06:00' }) })));
});

test('recorrido completo: fechas, conteo y propiedades se validan cerrando y el lote no se toca', () => {
  for (const iniciado_en of ['2026-12-04', '2026-12-04T14:00:00', 'ayer', '', null, 1733320800000, '2026-02-30T10:00:00.000Z']) {
    rechaza(lote([], { inventario_agente: recorrido({ iniciado_en }) }), 422);
  }
  // Inicio posterior al captured_at del lote que lo cierra: imposible.
  rechaza(lote([], { inventario_agente: recorrido({ iniciado_en: '2026-12-04T15:00:01.000Z' }) }), 422, 'RECORRIDO_INVALIDO');
  // Una "vuelta" de más de 24 h no es una vuelta: es un rejunte de lotes viejos.
  rechaza(lote([], { inventario_agente: recorrido({ iniciado_en: '2026-12-03T14:59:59.000Z' }) }), 422, 'RECORRIDO_INVALIDO');
  for (const articulos of [-1, 1.5, '2', null, Number.MAX_SAFE_INTEGER, 10000001, NaN]) {
    rechaza(lote([], { inventario_agente: recorrido({ articulos }) }), 422);
  }
  rechaza(lote([], { inventario_agente: recorrido({ sucursal_id: 2 }) }), 400, 'PROPIEDAD_NO_DECLARADA');
  rechaza(lote([], { inventario_agente: { version: '1.1.0', recorrido_completo: null } }), 422);
  rechaza(lote([], { inventario_agente: { version: '1.1.0', recorrido_completo: [] } }), 422);
  rechaza(lote([], { inventario_agente: { version: '1.1.0', recorrido_completo: { articulos: 2 } } }), 422);
  rechaza(lote([], { inventario_agente: { version: '1.1.0', recorrido_completo: { iniciado_en: '2026-12-04T14:00:00.000Z' } } }), 422);
  // Sin versión de agente no hay contrato nuevo; sin colección de existencias el marcador no cierra ninguna vuelta.
  rechaza(lote([], { inventario_agente: { recorrido_completo: recorrido().recorrido_completo } }), 422);
  const sinExistencias = lote([], { inventario_agente: recorrido() });
  delete sinExistencias.existencias;
  rechaza(sinExistencias, 422, 'RECORRIDO_INVALIDO');
});

test('recorrido completo: el lote viejo del agente 1.0.0, sin marcador, se sigue aceptando igual', () => {
  const entrada = lote([{ art_id: '7', existencia: '2.0000' }], { inventario_agente: { version: '1.0.0' } });
  assert.deepEqual(validarLoteSicar(entrada), structuredClone(entrada));
});
