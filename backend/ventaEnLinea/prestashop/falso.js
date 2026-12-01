const http = require('node:http');
const crypto = require('node:crypto');
const { desdeXml, aXml } = require('./xml');

// Doble de PrestaShop para pruebas y para probar la pantalla en el navegador. NUNCA se apunta a la tienda real.
// Implementa solo lo que usa la Entrega 2: GET de listas (display, filter[campo]=[a|b], limit), GET de uno (JSON o XML),
// POST y PUT en XML. Al crear un producto crea su stock_available, como PrestaShop.
const SINGULAR = Object.freeze({ products: 'product', stock_availables: 'stock_available', categories: 'category',
  orders: 'order', order_details: 'order_detail', order_states: 'order_state', specific_prices: 'specific_price',
  combinations: 'combination', images: 'image' });

function crearPrestaShopFalso({ llave = crypto.randomBytes(16).toString('hex') } = {}) {
  const datos = Object.fromEntries(Object.keys(SINGULAR).map(r => [r, []]));
  const peticiones = [];
  let siguienteFalla = null;
  let siguienteId = 1;

  const responder = (res, status, cuerpo, tipo = 'application/json') => {
    res.writeHead(status, { 'Content-Type': tipo });
    res.end(typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo));
  };
  const coincide = (fila, query) => {
    for (const [k, v] of query) {
      const m = /^filter\[([a-z_]+)\]$/.exec(k);
      if (!m) continue;
      const valores = /^\[(.*)\]$/.exec(v)?.[1].split('|') ?? [v];
      // Campo por idioma: coincide si alguno de sus textos coincide, como en PrestaShop.
      const campo = fila[m[1]];
      const textos = Array.isArray(campo) ? campo.map(l => String(l?.value ?? '')) : [String(campo ?? '')];
      if (!textos.some(x => valores.includes(x))) return false;
    }
    return true;
  };
  const recortar = (fila, display) => {
    if (display === 'full') return fila;
    const campos = /^\[(.*)\]$/.exec(display || '')?.[1].split(',') ?? ['id'];
    return Object.fromEntries(campos.filter(c => Object.hasOwn(fila, c)).map(c => [c, fila[c]]));
  };
  function crear(recurso, nuevo) {
    const fila = { ...nuevo, id: siguienteId++ };
    datos[recurso].push(fila);
    if (recurso === 'products') {
      const stock = { id: siguienteId++, id_product: fila.id, id_product_attribute: 0, quantity: '0',
        depends_on_stock: '0', out_of_stock: '2' };
      datos.stock_availables.push(stock);
      fila.associations = { ...(fila.associations || {}), stock_availables: [{ id: String(stock.id), id_product_attribute: '0' }] };
    }
    return fila;
  }

  const servidor = http.createServer((req, res) => {
    let cuerpo = '';
    req.on('data', d => { cuerpo += d; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://falso');
      peticiones.push({ metodo: req.method, url: req.url, autorizacion: req.headers.authorization || null, cuerpo });
      const esperada = `Basic ${Buffer.from(`${llave}:`).toString('base64')}`;
      if (req.headers.authorization !== esperada) return responder(res, 401, { errors: [{ code: 25 }] });
      const falla = siguienteFalla;
      siguienteFalla = null;
      if (falla?.status && !falla.despues) return responder(res, falla.status, { errors: [] });
      if (falla?.colgar && !falla.despues) return undefined;
      const [, recurso, idTexto] = /^\/api\/([a-z_]+)(?:\/(\d+))?$/.exec(url.pathname) || [];
      if (!recurso || !datos[recurso]) return responder(res, 404, { errors: [] });
      const id = idTexto ? Number(idTexto) : null;
      const terminar = (status, salida, tipo) => {
        if (falla?.despues && falla.colgar) return undefined;
        if (falla?.despues && falla.status) return responder(res, falla.status, { errors: [] });
        return responder(res, status, salida, tipo);
      };
      if (req.method === 'GET') {
        if (id !== null) {
          const fila = datos[recurso].find(f => f.id === id);
          if (!fila) return terminar(404, { errors: [] });
          return url.searchParams.get('output_format') === 'JSON'
            ? terminar(200, { [SINGULAR[recurso]]: fila })
            : terminar(200, aXml(SINGULAR[recurso], fila), 'application/xml');
        }
        let filas = datos[recurso].filter(f => coincide(f, url.searchParams));
        const limite = /^(?:(\d+),)?(\d+)$/.exec(url.searchParams.get('limit') || '');
        if (limite) filas = filas.slice(Number(limite[1] || 0), Number(limite[1] || 0) + Number(limite[2]));
        if (!filas.length) return terminar(200, []);
        return terminar(200, { [recurso]: filas.map(f => recortar(f, url.searchParams.get('display'))) });
      }
      let entrada;
      try { entrada = desdeXml(cuerpo).datos; } catch { return responder(res, 400, { errors: [] }); }
      if (req.method === 'POST' && id === null) {
        const { id: _ignorado, ...resto } = entrada;
        return terminar(201, aXml(SINGULAR[recurso], crear(recurso, resto)), 'application/xml');
      }
      if (req.method === 'PUT' && id !== null) {
        const fila = datos[recurso].find(f => f.id === id);
        if (!fila || Number(entrada.id) !== id) return terminar(400, { errors: [] });
        Object.assign(fila, entrada, { id });
        return terminar(200, aXml(SINGULAR[recurso], fila), 'application/xml');
      }
      return responder(res, 405, { errors: [] });
    });
  });

  return {
    llave, datos, peticiones,
    /** Falla la siguiente petición: { status } o { colgar: true }; con despues: true, primero la aplica. */
    fallarSiguiente(falla) { siguienteFalla = falla; },
    crear,
    async iniciar(puerto = 0) {
      await new Promise(resolve => servidor.listen(puerto, '127.0.0.1', resolve));
      this.url = `http://127.0.0.1:${servidor.address().port}`;
      return this;
    },
    cerrar: () => new Promise(resolve => { servidor.closeAllConnections?.(); servidor.close(() => resolve()); }),
  };
}

// Para la prueba en navegador: `node backend/ventaEnLinea/prestashop/falso.js --puerto 4500`.
if (require.main === module) {
  const i = process.argv.indexOf('--puerto');
  crearPrestaShopFalso().iniciar(i > 0 ? Number(process.argv[i + 1]) : 4500).then(f => {
    console.log(`PRESTASHOP_URL=${f.url}`);
    console.log(`PRESTASHOP_LLAVE=${f.llave}`);
  });
}

module.exports = { crearPrestaShopFalso, SINGULAR };
