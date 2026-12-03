const { registrarEscritura } = require('./registro');

// Escrituras a la página (Entrega 2). Leer-modificar-escribir sobre el MISMO documento XML que devuelve PrestaShop
// (M5 de la revisión): así no se pierden el nombre, las fotos ni las categorías que puso la administradora.
// Campos que el webservice entrega pero rechaza o ignora al escribir.
const SOLO_LECTURA = Object.freeze(['manufacturer_name', 'quantity', 'position_in_category']);
const LOTE = 50;

/** Productos de la página por id (en lotes); Map id → producto en JSON. */
async function leerProductos(cliente, ids) {
  const mapa = new Map();
  for (let i = 0; i < ids.length; i += LOTE) {
    const tramo = ids.slice(i, i + LOTE);
    const filas = await cliente.lista('products', { 'filter[id]': `[${tramo.join('|')}]`, display: 'full' });
    for (const p of filas) mapa.set(Number(p.id), p);
  }
  return mapa;
}

/** Existencias de la página por id de stock_available (en lotes); Map id → { quantity, out_of_stock, depends_on_stock }. */
async function leerExistencias(cliente, ids) {
  const mapa = new Map();
  for (let i = 0; i < ids.length; i += LOTE) {
    const tramo = ids.slice(i, i + LOTE);
    const filas = await cliente.lista('stock_availables', { 'filter[id]': `[${tramo.join('|')}]`,
      display: '[id,quantity,out_of_stock,depends_on_stock]' });
    for (const s of filas) mapa.set(Number(s.id), s);
  }
  return mapa;
}

const tieneFoto = p => Array.isArray(p?.associations?.images) && p.associations.images.some(i => i && i.id);

/** Cambia campos de un producto. `reference` siempre vuelve a ser la clave (M2). Devuelve los valores anteriores. */
async function cambiarProducto(cliente, sqlite, { clave, idProduct }, cambios, cicloId, ahora, accion) {
  let antes = null;
  try {
    const datos = await cliente.cambiar('products', idProduct, { ...cambios, ...(clave ? { reference: clave } : {}) },
      { quitar: SOLO_LECTURA });
    antes = Object.fromEntries(Object.keys(cambios).map(k => [k, datos[k]]));
  } catch (e) {
    if (e?.codigo === 'MANTENIMIENTO') throw e;
    registrarEscritura(sqlite, { cicloId, clave, recurso: 'products', idExterno: idProduct, accion, antes, despues: cambios,
      resultado: 'error' }, ahora);
    throw e;
  }
  registrarEscritura(sqlite, { cicloId, clave, recurso: 'products', idExterno: idProduct, accion, antes, despues: cambios }, ahora);
  return antes;
}

/** Pone la existencia publicable; siempre sin venta fuera de existencia (G1). */
async function ponerExistencia(cliente, sqlite, { clave, idStock }, cantidad, cicloId, ahora, accion = 'existencia') {
  const despues = { quantity: String(cantidad), out_of_stock: '0', depends_on_stock: '0' };
  let antes = null;
  try {
    const datos = await cliente.cambiar('stock_availables', idStock, despues);
    antes = { quantity: datos.quantity, out_of_stock: datos.out_of_stock, depends_on_stock: datos.depends_on_stock };
  } catch (e) {
    if (e?.codigo === 'MANTENIMIENTO') throw e;
    registrarEscritura(sqlite, { cicloId, clave, recurso: 'stock_availables', idExterno: idStock, accion, antes, despues,
      resultado: 'error' }, ahora);
    throw e;
  }
  registrarEscritura(sqlite, { cicloId, clave, recurso: 'stock_availables', idExterno: idStock, accion, antes, despues }, ahora);
}

async function idStockDe(cliente, idProduct) {
  const stocks = await cliente.lista('stock_availables', { 'filter[id_product]': `[${idProduct}]`, display: '[id,id_product_attribute]' });
  const base = stocks.find(s => String(s.id_product_attribute ?? '0') === '0');
  return base ? Number(base.id) : null;
}

/** Apagar = primero existencia 0, después producto apagado: nunca queda prendido con piezas que no hay. */
// Si falla la existencia, igual se intenta apagar el producto (apagado no se vende) y después se reporta el error.
async function apagar(cliente, sqlite, { clave = null, idProduct, idStock = null }, cicloId, ahora) {
  let errorExistencia = null;
  try {
    const stock = idStock ?? await idStockDe(cliente, idProduct);
    if (stock) await ponerExistencia(cliente, sqlite, { clave, idStock: stock }, 0, cicloId, ahora, 'apagar_existencia');
  } catch (e) { errorExistencia = e; }
  await cambiarProducto(cliente, sqlite, { clave, idProduct }, { active: '0' }, cicloId, ahora, 'apagar');
  if (errorExistencia) throw errorExistencia;
}

module.exports = { leerProductos, leerExistencias, tieneFoto, cambiarProducto, ponerExistencia, apagar, idStockDe };
