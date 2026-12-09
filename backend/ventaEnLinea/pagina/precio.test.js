const test = require('node:test');
const assert = require('node:assert/strict');
const { precioSinIva, mismoPrecio } = require('./precio');

// El precio web se captura con IVA en centavos (E1); PrestaShop guarda el precio sin IVA con 6 decimales y le suma el
// 16% del grupo de impuestos al mostrarlo. Lo que ve el cliente debe ser exactamente el precio web.
test('precio sin IVA con 6 decimales', () => {
  assert.equal(precioSinIva(99900), '861.206897');
  assert.equal(precioSinIva(11600), '100.000000');
  assert.equal(precioSinIva(1), '0.008621');
});

test('lo que muestra la pagina con IVA es el precio web, centavo a centavo', () => {
  const casos = [1, 99, 100, 1234, 99900, 500000, 500001, 1234567, 99999999, 100000000];
  for (let c = 1; c <= 20000; c += 7) casos.push(c);
  for (const c of casos) assert.equal(Math.round(Number(precioSinIva(c)) * 1.16 * 100), c, String(c));
});

test('precios invalidos se rechazan', () => {
  for (const malo of [0, -5, 1.5, '100', null, 100000001]) assert.throws(() => precioSinIva(malo), /PRECIO_INVALIDO/, String(malo));
});

test('mismoPrecio tolera la diferencia de redondeo de PrestaShop y nada mas', () => {
  assert.equal(mismoPrecio('861.206897', 99900), true);
  assert.equal(mismoPrecio('861.206896', 99900), true);
  assert.equal(mismoPrecio('861.200000', 99900), false);
  assert.equal(mismoPrecio('1.000000', 99900), false);
  assert.equal(mismoPrecio('basura', 99900), false);
});
