const { XMLParser, XMLBuilder } = require('fast-xml-parser');

// Conversión entre el XML del webservice de PrestaShop y objetos JS, en la misma forma que su salida JSON:
// - campos por idioma: [{ id: '1', value: 'texto' }]
// - asociaciones: { categories: [{ id: '2' }], images: [...] }
// Todo valor llega como texto: quien lo use decide si es número.
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', parseTagValue: false,
  trimValues: false, cdataPropName: false, isArray: (nombre, ruta) => nombre === 'language' && !ruta.startsWith('prestashop.languages') });
const builder = new XMLBuilder({ ignoreAttributes: false, attributeNamePrefix: '@_', suppressEmptyNode: false,
  cdataPropName: '#cdata', format: false });

function valorDeNodo(nodo) {
  if (nodo === null || nodo === undefined) return '';
  if (typeof nodo !== 'object') return String(nodo);
  if (Array.isArray(nodo.language)) return nodo.language.map(l => ({ id: String(l['@_id']), value: textoDe(l) }));
  if (Object.hasOwn(nodo, '#text')) return String(nodo['#text']);
  const salida = {};
  for (const [k, v] of Object.entries(nodo)) if (!k.startsWith('@_')) salida[k] = valorDeNodo(v);
  return Object.keys(salida).length ? salida : '';
}
function textoDe(nodo) {
  if (nodo === null || nodo === undefined) return '';
  if (typeof nodo !== 'object') return String(nodo);
  return Object.hasOwn(nodo, '#text') ? String(nodo['#text']) : '';
}

function asociacionesDe(nodo) {
  const salida = {};
  for (const [nombre, contenido] of Object.entries(nodo || {})) {
    if (nombre.startsWith('@_')) continue;
    const hijos = contenido && typeof contenido === 'object'
      ? Object.entries(contenido).filter(([k]) => !k.startsWith('@_')).flatMap(([, v]) => (Array.isArray(v) ? v : [v])) : [];
    salida[nombre] = hijos.map(h => valorDeNodo(h));
  }
  return salida;
}

/** XML de PrestaShop → { recurso, datos } (el primer hijo de <prestashop>). */
function desdeXml(texto) {
  const raiz = parser.parse(texto)?.prestashop;
  if (!raiz || typeof raiz !== 'object') throw new Error('PS_RESPUESTA');
  const recurso = Object.keys(raiz).find(k => !k.startsWith('@_'));
  if (!recurso) throw new Error('PS_RESPUESTA');
  const nodo = raiz[recurso];
  const datos = {};
  for (const [k, v] of Object.entries(nodo || {})) {
    if (k.startsWith('@_')) continue;
    datos[k] = k === 'associations' ? asociacionesDe(v) : valorDeNodo(v);
  }
  return { recurso, datos };
}

function nodoDe(valor, singular) {
  if (Array.isArray(valor)) {
    if (valor.every(x => x && typeof x === 'object' && Object.hasOwn(x, 'value'))) {
      return { language: valor.map(l => ({ '@_id': String(l.id), '#cdata': String(l.value ?? '') })) };
    }
    return { [singular]: valor.map(x => nodoDe(x)) };
  }
  if (valor && typeof valor === 'object') {
    return Object.fromEntries(Object.entries(valor).map(([k, v]) => [k, nodoDe(v, singularDe(k))]));
  }
  return { '#cdata': valor === null || valor === undefined ? '' : String(valor) };
}
const singularDe = nombre => (nombre.endsWith('ies') ? `${nombre.slice(0, -3)}y` : nombre.replace(/s$/, ''));

/** Objeto JS → XML de PrestaShop para POST/PUT. `recurso` es el nombre en singular (product, category, stock_available). */
function aXml(recurso, datos) {
  const cuerpo = {};
  for (const [k, v] of Object.entries(datos)) {
    cuerpo[k] = k === 'associations'
      ? Object.fromEntries(Object.entries(v).map(([nombre, lista]) => [nombre, { [singularDe(nombre)]: lista.map(x => nodoDe(x)) }]))
      : nodoDe(v);
  }
  return builder.build({ prestashop: { '@_xmlns:xlink': 'http://www.w3.org/1999/xlink', [recurso]: cuerpo } });
}

// Leer-modificar-escribir (M5): el documento tal como lo mandó PrestaShop —con sus nombres de nodo, atributos e idiomas—
// y solo los campos sencillos que cambiamos. Nada se reconstruye adivinando (antes accessories/product salía «accessory»).
const parserCrudo = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', parseTagValue: false,
  trimValues: true, cdataPropName: '#cdata', ignoreDeclaration: true });
const builderCrudo = new XMLBuilder({ ignoreAttributes: false, attributeNamePrefix: '@_', suppressEmptyNode: false,
  cdataPropName: '#cdata', format: false });
const esSencillo = nodo => nodo === '' || typeof nodo === 'string'
  || (nodo && typeof nodo === 'object' && !Array.isArray(nodo) && Object.keys(nodo).every(k => k.startsWith('@_') || k === '#cdata'
    || k === '#text'));

/** Devuelve el XML original con `cambios` (solo texto, solo campos sencillos que ya existen) y sin los campos `quitar`. */
function cambiarXml(texto, cambios, { quitar = [] } = {}) {
  let arbol;
  try { arbol = parserCrudo.parse(texto); } catch { throw new Error('PS_RESPUESTA'); }
  const raiz = arbol?.prestashop;
  const recurso = raiz && typeof raiz === 'object' ? Object.keys(raiz).find(k => !k.startsWith('@_')) : null;
  const nodo = recurso ? raiz[recurso] : null;
  if (!nodo || typeof nodo !== 'object' || Array.isArray(nodo)) throw new Error('PS_RESPUESTA');
  for (const campo of quitar) delete nodo[campo];
  for (const [campo, valor] of Object.entries(cambios)) {
    if (typeof valor !== 'string' || !Object.hasOwn(nodo, campo) || !esSencillo(nodo[campo])) throw new Error('PS_CAMBIO');
    const previo = nodo[campo];
    const atributos = previo && typeof previo === 'object' ? Object.fromEntries(Object.entries(previo).filter(([k]) => k.startsWith('@_'))) : {};
    nodo[campo] = { ...atributos, '#cdata': valor };
  }
  return builderCrudo.build(arbol);
}

module.exports = { desdeXml, aXml, cambiarXml };
