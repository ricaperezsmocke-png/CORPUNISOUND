const crypto = require('node:crypto');
const { ErrorPagina, registrarEscritura, registrarAviso, ajusteEntero } = require('./registro');

// Secciones de la página desde SICAR (Entrega 2, decisión 2 de Victor): departamento > categoría.
// Cuelgan de `ps_id_categoria_raiz` (2 = Inicio en PrestaShop). El enlace (link_rewrite) es determinista, así una sección
// perdida del mapeo (por una restauración) se encuentra y se adopta en vez de duplicarse. Nunca se modifica ni se borra
// una sección que no esté en venta_web_ps_categorias.
const RAIZ_DEFAULT = 2;
const LANG_DEFAULT = 1;

const linkDe = selector => `cu-${crypto.createHash('sha256').update(selector).digest('hex').slice(0, 10)}`;
// PrestaShop rechaza estos signos en nombres de categoría.
const nombreDe = texto => String(texto).replace(/[<>;=#{}]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 128) || 'Sin nombre';

async function asegurarUna(cliente, sqlite, { selector, departamento, categoria, padre, nombre }, cicloId, ahora, lang) {
  const guardada = sqlite.prepare('SELECT id_category FROM venta_web_ps_categorias WHERE selector = ?').get(selector);
  if (guardada) return guardada.id_category;
  const link = linkDe(selector);
  const encontradas = await cliente.lista('categories', { 'filter[link_rewrite]': `[${link}]`, display: '[id]' });
  if (encontradas.length > 1) {
    registrarAviso(sqlite, 'CATEGORIA_AMBIGUA', null, { selector, ids: encontradas.map(c => Number(c.id)) }, ahora);
    throw new ErrorPagina('CATEGORIA_AMBIGUA');
  }
  let id, accion;
  if (encontradas.length === 1) {
    id = Number(encontradas[0].id);
    accion = 'adopcion';
  } else {
    const nueva = { id_parent: String(padre), active: '1', name: [{ id: String(lang), value: nombreDe(nombre) }],
      link_rewrite: [{ id: String(lang), value: link }] };
    try {
      id = Number((await cliente.post('categories', 'category', nueva)).id);
    } catch (e) {
      if (e?.codigo === 'MANTENIMIENTO') throw e;
      registrarEscritura(sqlite, { cicloId, recurso: 'categories', accion: 'alta', despues: { selector }, resultado: 'error' }, ahora);
      throw e;
    }
    accion = 'alta';
  }
  if (!Number.isSafeInteger(id) || id < 1) throw new ErrorPagina('PS_RESPUESTA');
  sqlite.transaction(() => {
    sqlite.prepare(`INSERT INTO venta_web_ps_categorias (selector, departamento, categoria, id_category, link_rewrite, creada_en)
      VALUES (?, ?, ?, ?, ?, ?)`).run(selector, departamento, categoria, id, link, ahora.toISOString());
    registrarEscritura(sqlite, { cicloId, recurso: 'categories', idExterno: id, accion, despues: { selector, id_parent: padre } }, ahora);
  })();
  return id;
}

/** id_category de la sección donde va un producto de ese departamento/categoría SICAR; la crea si falta. */
async function asegurarCategoria(cliente, sqlite, { departamento, categoria }, cicloId, ahora = new Date()) {
  if (!departamento) throw new ErrorPagina('SIN_SECCION');
  const raiz = ajusteEntero(sqlite, 'ps_id_categoria_raiz', RAIZ_DEFAULT);
  const lang = ajusteEntero(sqlite, 'ps_id_lang', LANG_DEFAULT);
  if (!raiz || !lang) throw new ErrorPagina('CONFIG_INVALIDA');
  const selectorDep = JSON.stringify([departamento, null]);
  const idDep = await asegurarUna(cliente, sqlite, { selector: selectorDep, departamento, categoria: null, padre: raiz,
    nombre: departamento }, cicloId, ahora, lang);
  if (!categoria) return idDep;
  return asegurarUna(cliente, sqlite, { selector: JSON.stringify([departamento, categoria]), departamento, categoria, padre: idDep,
    nombre: categoria }, cicloId, ahora, lang);
}

module.exports = { asegurarCategoria, linkDe, nombreDe };
