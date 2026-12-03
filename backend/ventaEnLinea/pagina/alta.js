const { asegurarCategoria, nombreDe } = require('./categorias');
const { precioSinIva } = require('./precio');
const { ErrorPagina, registrarEscritura, registrarAviso, resolverAviso, ajusteEntero } = require('./registro');

// Alta APAGADA de productos autorizados (Entrega 2, Tarea 7). El nombre (descripción de SICAR) se pone solo aquí; después
// es de la administradora (decisión 3). Antes de crear se busca por referencia: un alta que se cortó por tiempo se adopta
// en el siguiente ciclo en vez de duplicarse. Existencia 0 y sin venta fuera de existencia desde el primer momento.
const MAXIMO_DEFAULT = 50;
const LANG_DEFAULT = 1;
const RECHAZO_MS = 24 * 3600000;
// Signos que rompen el filtro del webservice (filter[reference]=[a|b]), que no se pueden buscar exacto, o que PrestaShop
// rechaza en una referencia (<>;={}).
const clavePublicable = clave => typeof clave === 'string' && clave.length > 0 && clave.length <= 64
  && !/[|[\],%\s<>;={}]/.test(clave);
// Lo que, si cambia, puede hacer que la página ya acepte un alta que antes rechazó.
const firmaAlta = p => JSON.stringify([p.descripcion ?? null, p.departamento ?? null, p.categoria ?? null, p.precio_centavos]);

/** Un alta que la página rechazó (4XX) no se reintenta cada vuelta: solo si cambió su firma o pasaron 24 h. */
function rechazoVigente(sqlite, p, ahora) {
  const fila = sqlite.prepare(`SELECT detalle_json, ultima_vez FROM venta_web_ps_avisos
    WHERE codigo = 'ALTA_RECHAZADA' AND clave = ? AND atendido = 0`).get(p.clave);
  if (!fila) return false;
  let firma = null;
  try { firma = JSON.parse(fila.detalle_json)?.firma ?? null; } catch { /* aviso ilegible: se reintenta */ }
  return firma === firmaAlta(p) && ahora.getTime() - Date.parse(fila.ultima_vez) < RECHAZO_MS;
}

function slug(texto) {
  const s = String(texto).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120);
  return s || 'producto';
}

function candidatos(productos, sqlite) {
  const mapeados = new Set(sqlite.prepare('SELECT clave FROM venta_web_ps_productos').all().map(f => f.clave));
  return productos.filter(p => p.clave && p.autorizacion?.efectiva === true && Number.isSafeInteger(p.precio_centavos)
    && !mapeados.has(p.clave));
}

async function prepararExistencia(cliente, sqlite, clave, idProduct, cicloId, ahora) {
  const stocks = await cliente.lista('stock_availables', { 'filter[id_product]': `[${idProduct}]`, display: 'full' });
  const stock = stocks.find(s => String(s.id_product_attribute ?? '0') === '0');
  if (!stock) throw new ErrorPagina('SIN_STOCK_AVAILABLE');
  const despues = { quantity: '0', out_of_stock: '0', depends_on_stock: '0' };
  await cliente.cambiar('stock_availables', stock.id, despues);
  registrarEscritura(sqlite, { cicloId, clave, recurso: 'stock_availables', idExterno: Number(stock.id), accion: 'existencia_inicial',
    antes: { quantity: stock.quantity, out_of_stock: stock.out_of_stock, depends_on_stock: stock.depends_on_stock }, despues }, ahora);
  return Number(stock.id);
}

async function altaDeUno(cliente, sqlite, p, cicloId, ahora, { lang, impuestos }) {
  const encontrados = await cliente.lista('products', { 'filter[reference]': `[${p.clave}]`, display: '[id,reference]' });
  const exactos = encontrados.filter(e => e.reference === p.clave);
  if (exactos.length > 1) {
    registrarAviso(sqlite, 'REFERENCIA_REPETIDA', p.clave, { ids: exactos.map(e => Number(e.id)) }, ahora);
    return 'omitido';
  }
  let idProduct, origen;
  if (exactos.length === 1) {
    idProduct = Number(exactos[0].id);
    origen = 'adoptado';
  } else {
    const seccion = await asegurarCategoria(cliente, sqlite, p, cicloId, ahora);
    const nuevo = { reference: p.clave, name: [{ id: String(lang), value: nombreDe(p.descripcion || p.clave) }],
      link_rewrite: [{ id: String(lang), value: slug(p.descripcion || p.clave) }], price: precioSinIva(p.precio_centavos),
      id_tax_rules_group: String(impuestos), id_category_default: String(seccion), active: '0', state: '1',
      available_for_order: '1', show_price: '1', visibility: 'both', minimal_quantity: '1',
      associations: { categories: [{ id: String(seccion) }] } };
    try {
      idProduct = Number((await cliente.post('products', 'product', nuevo)).id);
    } catch (e) {
      if (e?.codigo === 'MANTENIMIENTO') throw e;
      registrarEscritura(sqlite, { cicloId, clave: p.clave, recurso: 'products', accion: 'alta', resultado: 'error',
        despues: { reference: p.clave, active: '0' } }, ahora);
      throw e;
    }
    origen = 'creado';
    registrarEscritura(sqlite, { cicloId, clave: p.clave, recurso: 'products', idExterno: idProduct, accion: 'alta',
      despues: { reference: p.clave, price: nuevo.price, id_category_default: nuevo.id_category_default, active: '0' } }, ahora);
  }
  if (!Number.isSafeInteger(idProduct) || idProduct < 1) throw new ErrorPagina('PS_RESPUESTA');
  const idStock = await prepararExistencia(cliente, sqlite, p.clave, idProduct, cicloId, ahora);
  sqlite.prepare(`INSERT INTO venta_web_ps_productos (clave, id_product, id_stock_available, creado_en, origen)
    VALUES (?, ?, ?, ?, ?)`).run(p.clave, idProduct, idStock, ahora.toISOString(), origen);
  resolverAviso(sqlite, 'ALTA_RECHAZADA', p.clave);
  if (origen === 'adoptado') registrarAviso(sqlite, 'PRODUCTO_ADOPTADO', p.clave, { id_product: idProduct }, ahora);
  return origen;
}

/** Da de alta (apagados) los autorizados con precio que todavía no están en la página. Un error en uno no frena a los demás. */
async function darDeAltaPendientes(cliente, sqlite, productos, cicloId, ahora = new Date(), { maximo = MAXIMO_DEFAULT } = {}) {
  const resultado = { creados: 0, adoptados: 0, omitidos: 0 };
  const lista = candidatos(productos, sqlite);
  const impuestos = ajusteEntero(sqlite, 'ps_id_tax_rules_group', null);
  const lang = ajusteEntero(sqlite, 'ps_id_lang', LANG_DEFAULT);
  if (impuestos && lang) {
    // Ya corregido: el aviso viejo no debe seguir diciendo «no se da de alta nada».
    resolverAviso(sqlite, 'FALTA_GRUPO_IMPUESTOS');
    resolverAviso(sqlite, 'CONFIG_INVALIDA');
  }
  if (!lista.length) return resultado;
  if (!impuestos || !lang) {
    registrarAviso(sqlite, impuestos ? 'CONFIG_INVALIDA' : 'FALTA_GRUPO_IMPUESTOS', null, null, ahora);
    return resultado;
  }
  let intentados = 0;
  for (const p of lista) {
    if (!clavePublicable(p.clave)) { registrarAviso(sqlite, 'CLAVE_NO_PUBLICABLE', p.clave, null, ahora); resultado.omitidos++; continue; }
    if (!p.departamento) { registrarAviso(sqlite, 'SIN_SECCION', p.clave, null, ahora); resultado.omitidos++; continue; }
    if (rechazoVigente(sqlite, p, ahora)) { resultado.omitidos++; continue; }
    if (intentados >= maximo) break;
    intentados++;
    try {
      const origen = await altaDeUno(cliente, sqlite, p, cicloId, ahora, { lang, impuestos });
      if (origen === 'creado') resultado.creados++;
      else if (origen === 'adoptado') resultado.adoptados++;
      else resultado.omitidos++;
    } catch (e) {
      if (e?.codigo === 'MANTENIMIENTO') throw e;
      if (e?.codigo === 'CATEGORIA_AMBIGUA') registrarAviso(sqlite, 'SIN_SECCION', p.clave, { motivo: e.codigo }, ahora);
      if (e?.codigo === 'PS_HTTP_4XX') registrarAviso(sqlite, 'ALTA_RECHAZADA', p.clave, { firma: firmaAlta(p) }, ahora);
      resultado.omitidos++;
    }
  }
  return resultado;
}

module.exports = { darDeAltaPendientes, clavePublicable, slug };
