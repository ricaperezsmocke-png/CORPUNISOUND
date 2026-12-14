const test = require('node:test');
const assert = require('node:assert/strict');

// Cargar dentro de cada prueba permite observar los cinco casos rojos antes de crear el módulo.
const calculo = () => require('./tableroGastos');

test('centavos de monto sin error de flotante', () => {
  const { centavosDeMonto } = calculo();
  assert.equal(centavosDeMonto(Number((0.1 + 0.2).toFixed(2))), 30n);
  assert.equal(centavosDeMonto(19999.99), 1999999n);
  assert.equal(centavosDeMonto('1500.5'), 150050n);
  assert.equal(centavosDeMonto('1.2300'), 123n);
  assert.equal(centavosDeMonto('1.23e2'), 12300n);
  assert.equal(centavosDeMonto(1e21), 100000000000000000000000n);
  assert.equal(centavosDeMonto('9007199254740993.01'), 900719925474099301n);
  assert.equal(centavosDeMonto(0), 0n);
  // El contrato acepta hasta dos decimales efectivos; no se redondean fracciones de centavo.
  for (const monto of [1.005, '1.005', '2.675', 0.1 + 0.2, NaN, Infinity, -1, null, true, '', 'abc', '1e309']) {
    assert.throws(() => centavosDeMonto(monto), /monto/i, String(monto));
  }
});

function prepararDB() {
  const categorias = [
    { id: 10, nombre: 'Rentas', categoria_padre_id: null, activa: true },
    { id: 11, nombre: 'Renta', categoria_padre_id: 10, activa: true },
    { id: 20, nombre: 'Servicios', categoria_padre_id: null, activa: false },
    { id: 21, nombre: 'Luz', categoria_padre_id: 20, activa: false },
  ];
  const gasto = (id, fecha, monto, categoria_id, extra = {}) => (
    { id, fecha, monto, categoria_id, sucursal_id: 1, estatus: 'activo', ...extra }
  );
  return { gastos: { categorias, gastos: [
    gasto(1, '2026-11-03', 1000, 11),
    gasto(2, '2026-11-30', 250.50, '21'),
    gasto(3, '2026-11-15', 999, 11, { estatus: 'cancelado' }),
    gasto(4, '2026-12-01', 500, 11),
    gasto(5, '2026-11-01', 10, 999, { sucursal_id: '2' }),
    gasto(6, '2026-11-20', 20, 10, { sucursal_id: 2 }),
    gasto(7, '2026-10-31', 500, 11),
    gasto(8, '2026-11-20', 50, 11, { estatus: 'pendiente' }),
  ] } };
}

test('suma solo activos del mes por sucursal y grupo', () => {
  const { gastosDelMes, rangoDelMes } = calculo();
  const DB = prepararDB();
  const antes = structuredClone(DB);
  const resumen = gastosDelMes(DB, '2026-11');
  assert.deepEqual(resumen.get(1), {
    propios: 125050n, numero: 2, ids: [1, 2], grupos: [
      { grupo_id: 10, nombre: 'Rentas', centavos: 100000n },
      { grupo_id: 20, nombre: 'Servicios', centavos: 25050n },
    ],
  });
  assert.deepEqual(resumen.get(2), {
    propios: 3000n, numero: 2, ids: [5, 6],
    grupos: [{ grupo_id: null, nombre: 'Sin grupo', centavos: 3000n }],
  });
  assert.equal(resumen.size, 2);
  assert.deepEqual(gastosDelMes(DB, '2026-09'), new Map());
  assert.deepEqual(DB, antes);
  for (const [mes, ultimo] of [['2026-11', '30'], ['2026-12', '31'], ['2024-02', '29'], ['2100-02', '28']]) {
    assert.deepEqual(rangoDelMes(mes), { desde: `${mes}-01`, hasta: `${mes}-${ultimo}` });
  }
  for (const mes of ['2026-00', '2026-13', '2026-2', '2026-11-01', null]) {
    assert.throws(() => rangoDelMes(mes), /mes/i);
  }
});

test('tiendas con reparto excluye innotec cedis y virtual', () => {
  const { tiendasConReparto, SUCURSAL_CEDIS, SUCURSALES_SIN_REPARTO } = calculo();
  const sucursales = [7, 6, 5, 4, 3, 2, 1].map(id => ({ id: String(id) }));
  const antes = structuredClone(sucursales);
  assert.equal(SUCURSAL_CEDIS, 6);
  assert.deepEqual(SUCURSALES_SIN_REPARTO, [7]);
  assert.deepEqual(tiendasConReparto(sucursales, '2026-11'), [1, 2, 3, 4]);
  assert.deepEqual(sucursales, antes);
});

test('tienda nueva entra el mes de su alta', () => {
  const { tiendasConReparto } = calculo();
  const sucursales = [{ id: 1 }, { id: 8, fecha_alta: '2026-11-20' }];
  assert.deepEqual(tiendasConReparto(sucursales, '2026-10'), [1]);
  assert.deepEqual(tiendasConReparto(sucursales, '2026-11'), [1, 8]);
  assert.deepEqual(tiendasConReparto([
    ...sucursales, { id: 9, fecha_alta: '2026-11-30' }, { id: 10, fecha_alta: '2026-12-01' },
  ], '2026-11'), [1, 8, 9]);
});

test('reparto exacto con centavos a la primera tienda', () => {
  const { repartirCedis } = calculo();
  const ids = Object.freeze([1, 2, 3, 4]);
  const reparto = repartirCedis(100001n, ids);
  assert.deepEqual([...reparto], [[1, 25001n], [2, 25000n], [3, 25000n], [4, 25000n]]);
  assert.equal([...reparto.values()].reduce((suma, valor) => suma + valor, 0n), 100001n);
  assert.deepEqual([...repartirCedis(0n, ids).values()], [0n, 0n, 0n, 0n]);
  assert.deepEqual([...repartirCedis(3n, ids).values()], [3n, 0n, 0n, 0n]);
  assert.deepEqual([...repartirCedis(5n, [4, 1])], [[4, 3n], [1, 2n]]);
  assert.deepEqual(repartirCedis(0n, []), new Map());
  assert.throws(() => repartirCedis(1n, []), /tiendas/i);
  assert.throws(() => repartirCedis(-1n, ids), /total/i);
  assert.throws(() => repartirCedis(1, ids), /total/i);
});

test('un monto con más de dos decimales dice qué gasto es', () => {
  const { gastosDelMes } = calculo();
  const DB = { gastos: { gastos: [{ id: 9, folio: 'GA-0009', sucursal_id: 1, fecha: '2026-11-10', monto: 10.005, estatus: 'activo' }],
    categorias: [] } };
  assert.throws(() => gastosDelMes(DB, '2026-11'), e => /GA-0009/.test(e.message) && /10\.005/.test(e.message)
    && /dos decimales/.test(e.message));
});
