const { MAX_PRECIO_WEB_CENTAVOS } = require('../constantes');

// Precio web con IVA (centavos enteros, E1) → precio sin IVA de PrestaShop (6 decimales). Aritmética entera: centavos/116
// redondeado a la millonésima. El error máximo (5e-7 pesos × 1.16) nunca cambia el centavo que muestra la página.
function precioSinIva(centavos) {
  if (!Number.isSafeInteger(centavos) || centavos < 1 || centavos > MAX_PRECIO_WEB_CENTAVOS) throw new Error('PRECIO_INVALIDO');
  const millonesimas = (BigInt(centavos) * 2000000n + 116n) / 232n;
  const texto = millonesimas.toString().padStart(7, '0');
  return `${texto.slice(0, -6)}.${texto.slice(-6)}`;
}

/** ¿El precio sin IVA que tiene la página corresponde al precio web? Tolera una millonésima (redondeo de PrestaShop). */
function mismoPrecio(precioPagina, centavos) {
  const n = Number(precioPagina);
  if (typeof precioPagina !== 'string' || !Number.isFinite(n)) return false;
  return Math.abs(n - Number(precioSinIva(centavos))) <= 0.0000015;
}

module.exports = { precioSinIva, mismoPrecio };
