const { XMLParser, XMLBuilder, XMLValidator } = require('fast-xml-parser');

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

// Texto mezclado con CDATA o con nodos: este parser no conserva su orden, así que reescribirlo lo alteraría.
function tieneMezcla(nodo) {
  if (Array.isArray(nodo)) return nodo.some(tieneMezcla);
  if (!nodo || typeof nodo !== 'object') return false;
  const hijos = Object.keys(nodo).filter(k => !k.startsWith('@_'));
  if ((hijos.includes('#text') || hijos.includes('#cdata')) && hijos.length > 1) return true;
  if (Array.isArray(nodo['#cdata']) || Array.isArray(nodo['#text'])) return true;
  return hijos.some(k => tieneMezcla(nodo[k]));
}

/** Devuelve el XML original con `cambios` (solo texto, solo campos sencillos que ya existen) y sin los campos `quitar`.
 *  Falla cerrando (PS_RESPUESTA) con XML mal formado, con otro recurso que el esperado, o con texto mezclado. */
// XML válido con UNA sola raíz, <prestashop> (el validador acepta dos raíces seguidas: `...</prestashop><errors/>`).
function arbolUnico(texto) {
  if (typeof texto !== 'string' || XMLValidator.validate(texto) !== true) throw new Error('PS_RESPUESTA');
  let arbol;
  try { arbol = parserCrudo.parse(texto); } catch { throw new Error('PS_RESPUESTA'); }
  if (!arbol || Object.keys(arbol).length !== 1 || !Object.hasOwn(arbol, 'prestashop')) throw new Error('PS_RESPUESTA');
  return arbol;
}

function cambiarXml(texto, cambios, { quitar = [], recurso: esperado } = {}) {
  const arbol = arbolUnico(texto);
  const raiz = arbol.prestashop;
  const recursos = raiz && typeof raiz === 'object' && !Array.isArray(raiz) ? Object.keys(raiz).filter(k => !k.startsWith('@_')) : [];
  if (recursos.length !== 1 || (esperado && recursos[0] !== esperado)) throw new Error('PS_RESPUESTA');
  const nodo = raiz[recursos[0]];
  if (!nodo || typeof nodo !== 'object' || Array.isArray(nodo) || tieneMezcla(nodo)) throw new Error('PS_RESPUESTA');
  for (const campo of quitar) delete nodo[campo];
  for (const [campo, valor] of Object.entries(cambios)) {
    if (typeof valor !== 'string' || !Object.hasOwn(nodo, campo) || !esSencillo(nodo[campo])) throw new Error('PS_CAMBIO');
    const previo = nodo[campo];
    const atributos = previo && typeof previo === 'object' ? Object.fromEntries(Object.entries(previo).filter(([k]) => k.startsWith('@_'))) : {};
    nodo[campo] = { ...atributos, '#cdata': valor };
  }
  return builderCrudo.build(arbol);
}

/** Respuesta de una escritura: XML completo y válido con UN solo recurso, el esperado. Si no, PS_RESPUESTA. */
function confirmacionXml(texto, esperado) {
  const raiz = arbolUnico(texto).prestashop;
  const recursos = raiz && typeof raiz === 'object' && !Array.isArray(raiz) ? Object.keys(raiz).filter(k => !k.startsWith('@_')) : [];
  if (recursos.length !== 1 || recursos[0] !== esperado) throw new Error('PS_RESPUESTA');
  return desdeXml(texto).datos;
}

module.exports = { desdeXml, aXml, cambiarXml, confirmacionXml };
