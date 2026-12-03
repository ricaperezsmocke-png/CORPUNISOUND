const { desdeXml, aXml, cambiarXml } = require('./xml');

// Cliente del webservice de PrestaShop (Entrega 2). La llave viaja SOLO en la cabecera Authorization (nunca como ws_key en
// la URL, que acabaría en registros). Ningún error lleva la URL, la llave ni el cuerpo: solo un código.
// Lecturas en JSON (output_format=JSON); escrituras en XML, que es lo que el webservice acepta.
const CODIGOS = Object.freeze(['PS_TIEMPO', 'PS_RED', 'PS_HTTP_401', 'PS_HTTP_4XX', 'PS_HTTP_5XX', 'PS_RESPUESTA']);

class ErrorPrestaShop extends Error {
  constructor(codigo, status = null) {
    super(codigo);
    this.name = 'ErrorPrestaShop';
    this.codigo = codigo;
    this.status = status;
    // Sin causa ni pila del fetch original: podrían traer la URL.
    this.stack = `ErrorPrestaShop: ${codigo}`;
  }
}

const RECURSO = /^[a-z_]+(\/[1-9]\d{0,9})?$/;
// Nodo que debe traer el documento de cada recurso que se escribe con cambiar().
const SINGULAR = Object.freeze({ products: 'product', stock_availables: 'stock_available', categories: 'category' });

function crearCliente({ url, llave, fetchImpl = fetch, timeoutMs = 15000 }) {
  // La llave viaja en cada petición: solo https. http únicamente para la página falsa en esta misma máquina.
  const segura = typeof url === 'string' && (/^https:\/\/[^\s/?#]+/.test(url) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(url));
  if (!segura || typeof llave !== 'string' || !llave) {
    throw new ErrorPrestaShop('PS_CONFIGURACION');
  }
  const base = `${url.replace(/\/+$/, '')}/api/`;
  const autorizacion = `Basic ${Buffer.from(`${llave}:`).toString('base64')}`;

  async function pedir(metodo, recurso, query, cuerpo) {
    if (!RECURSO.test(recurso)) throw new ErrorPrestaShop('PS_RECURSO');
    const params = new URLSearchParams(query || {});
    const destino = `${base}${recurso}${params.size ? `?${params}` : ''}`;
    const control = new AbortController();
    const reloj = setTimeout(() => control.abort(), timeoutMs);
    let respuesta, texto;
    try {
      respuesta = await fetchImpl(destino, { method: metodo, redirect: 'error', signal: control.signal, headers: {
        Authorization: autorizacion, ...(cuerpo ? { 'Content-Type': 'application/xml' } : {}) }, body: cuerpo });
      texto = await respuesta.text();
    } catch (e) {
      throw new ErrorPrestaShop(e?.name === 'AbortError' ? 'PS_TIEMPO' : 'PS_RED');
    } finally {
      clearTimeout(reloj);
    }
    if (respuesta.status === 401) throw new ErrorPrestaShop('PS_HTTP_401', 401);
    if (respuesta.status >= 500) throw new ErrorPrestaShop('PS_HTTP_5XX', respuesta.status);
    if (respuesta.status >= 400) throw new ErrorPrestaShop('PS_HTTP_4XX', respuesta.status);
    return texto;
  }

  async function leerJson(recurso, query) {
    const texto = await pedir('GET', recurso, { ...query, output_format: 'JSON' });
    let datos;
    try { datos = JSON.parse(texto); } catch { throw new ErrorPrestaShop('PS_RESPUESTA'); }
    if (!datos || typeof datos !== 'object') throw new ErrorPrestaShop('PS_RESPUESTA');
    return datos;
  }

  return {
    /** GET en JSON. PrestaShop responde `[]` cuando una lista viene vacía: se devuelve `{}`. */
    async get(recurso, query = {}) {
      const datos = await leerJson(recurso, query);
      return Array.isArray(datos) ? {} : datos;
    },
    /** Lista de un recurso. Solo `[]` (vacía) o `{recurso: [...]}` valen: cualquier otra forma (p. ej. un 200 con
     *  `errors`) falla CERRANDO, porque tomarla como «no existe» permitiría dar de alta un duplicado. */
    async lista(recurso, query = {}) {
      const datos = await leerJson(recurso, query);
      if (Array.isArray(datos)) {
        if (datos.length) throw new ErrorPrestaShop('PS_RESPUESTA');
        return [];
      }
      const filas = datos[recurso];
      if (!Array.isArray(filas)) throw new ErrorPrestaShop('PS_RESPUESTA');
      return filas;
    },
    /** GET en XML, ya convertido: para leer-modificar-escribir devolviendo el mismo documento. */
    async getXml(recurso) {
      const texto = await pedir('GET', recurso, {});
      try { return { ...desdeXml(texto), texto }; } catch { throw new ErrorPrestaShop('PS_RESPUESTA'); }
    },
    /** Leer-modificar-escribir sobre el MISMO documento (M5): GET en XML, cambia solo `cambios`, quita `quitar`, PUT.
     *  Devuelve los datos de antes (convertidos) para la bitácora. */
    async cambiar(recurso, id, cambios, { quitar = [], antesDeEscribir = null } = {}) {
      if (!Number.isSafeInteger(Number(id)) || Number(id) < 1) throw new ErrorPrestaShop('PS_RECURSO');
      const { datos, texto } = await this.getXml(`${recurso}/${Number(id)}`);
      if (String(datos.id) !== String(Number(id))) throw new ErrorPrestaShop('PS_RESPUESTA');
      let cuerpo;
      const singular = SINGULAR[recurso];
      if (!singular) throw new ErrorPrestaShop('PS_RECURSO');
      try { cuerpo = cambiarXml(texto, cambios, { quitar, recurso: singular }); } catch (e) {
        throw new ErrorPrestaShop(e?.message === 'PS_CAMBIO' ? 'PS_CAMBIO' : 'PS_RESPUESTA');
      }
      if (antesDeEscribir) antesDeEscribir();
      const respuesta = await pedir('PUT', `${recurso}/${Number(id)}`, {}, cuerpo);
      // Un 200 con <errors> (u otra cosa) no es una escritura confirmada: se exige el mismo recurso con el mismo id.
      let confirmado;
      try { confirmado = desdeXml(respuesta); } catch { throw new ErrorPrestaShop('PS_RESPUESTA'); }
      if (confirmado.recurso !== singular || String(confirmado.datos?.id) !== String(Number(id))) throw new ErrorPrestaShop('PS_RESPUESTA');
      return datos;
    },
    /** POST de un recurso nuevo: `singular` es product, category… Devuelve los datos creados (con id). */
    async post(recurso, singular, datos) {
      const texto = await pedir('POST', recurso, {}, aXml(singular, datos));
      try { return desdeXml(texto).datos; } catch { throw new ErrorPrestaShop('PS_RESPUESTA'); }
    },
  };
}

/** Cliente con PRESTASHOP_URL y PRESTASHOP_LLAVE; null si falta alguna (la página queda «sin llave»). */
function clienteDesdeEntorno(entorno = process.env, opciones = {}) {
  const url = entorno.PRESTASHOP_URL, llave = entorno.PRESTASHOP_LLAVE;
  if (!url || !llave) return null;
  return crearCliente({ url, llave, ...opciones });
}

module.exports = { crearCliente, clienteDesdeEntorno, ErrorPrestaShop, CODIGOS };
