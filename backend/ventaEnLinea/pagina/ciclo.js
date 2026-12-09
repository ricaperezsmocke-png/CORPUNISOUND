const crypto = require('node:crypto');
const { construirCatalogo } = require('../catalogo');
const { darDeAltaPendientes } = require('./alta');
const { leerProductos, leerExistencias, tieneFoto, apagar, ponerExistencia } = require('./escribir');
const { registrarAviso, resolverAviso, ErrorPagina } = require('./registro');

// Ciclo de la página (Entrega 2). Parte 2a: da de alta lo autorizado (apagado), lee si ya tiene foto y APAGA todo lo que
// esté prendido —lo nuestro y lo ajeno—, porque en 2a nada se vende todavía (G2 de la revisión). La Parte 2b cambia el
// último paso por la decisión por producto.
const INTERVALO_MS = 5 * 60000;
const PRIMERA_MS = 60000;

function guardarUltimo(sqlite, resumen) {
  sqlite.prepare("INSERT OR REPLACE INTO venta_web_config (clave, valor_json) VALUES ('ultimo_ciclo', ?)").run(JSON.stringify(resumen));
}

/** Apaga uno sin cortar el ciclo: un error en un producto no deja prendidos a los demás (revisión 3-dic). */
async function apagarSinCortar(cliente, sqlite, objetivo, cicloId, ahora) {
  // Un ajeno no tiene clave: su aviso va por id (ps:<id>) para poder reintentarlo y cerrarlo después.
  const claveAviso = objetivo.clave ?? `ps:${objetivo.idProduct}`;
  try {
    await apagar(cliente, sqlite, objetivo, cicloId, ahora);
    resolverAviso(sqlite, 'ERROR_AL_APAGAR', claveAviso);
    return 'apagado';
  } catch (e) {
    if (e?.codigo === 'MANTENIMIENTO') throw e;
    const codigo = typeof e?.codigo === 'string' ? e.codigo : 'ERROR_INTERNO';
    registrarAviso(sqlite, 'ERROR_AL_APAGAR', claveAviso, { id_product: objetivo.idProduct, codigo }, ahora);
    return 'error';
  }
}

async function revisarMapeados(cliente, sqlite, cicloId, ahora) {
  const mapeados = sqlite.prepare('SELECT clave, id_product, id_stock_available FROM venta_web_ps_productos ORDER BY clave').all();
  const pagina = await leerProductos(cliente, mapeados.map(m => m.id_product));
  let apagados = 0;
  for (const m of mapeados) {
    const p = pagina.get(m.id_product);
    if (!p) { registrarAviso(sqlite, 'PRODUCTO_BORRADO_EN_PAGINA', m.clave, { id_product: m.id_product }, ahora); continue; }
    const estado = { activo: String(p.active) === '1', tiene_foto: tieneFoto(p), precio: p.price ?? null,
      id_category_default: p.id_category_default ?? null };
    if (estado.activo) {
      registrarAviso(sqlite, 'PRENDIDO_A_MANO', m.clave, { id_product: m.id_product }, ahora);
      const ok = await apagarSinCortar(cliente, sqlite, { clave: m.clave, idProduct: m.id_product, idStock: m.id_stock_available },
        cicloId, ahora);
      estado.activo = ok !== 'apagado';
      apagados++;
    }
    sqlite.prepare('UPDATE venta_web_ps_productos SET ultimo_estado_json = ?, revisado_en = ? WHERE clave = ?')
      .run(JSON.stringify(estado), ahora.toISOString(), m.clave);
  }
  return { revisados: mapeados.length, apagados, ids: new Set(mapeados.map(m => m.id_product)) };
}

/** G1 en cada ciclo: en 2a toda existencia publicada es 0 y nunca se vende fuera de existencia. Lo que alguien cambie
 *  en el panel (piezas a mano, «permitir pedidos sin existencia») se regresa y se avisa, aunque el producto esté apagado. */
async function revisarExistencias(cliente, sqlite, cicloId, ahora) {
  const mapeados = sqlite.prepare('SELECT clave, id_stock_available FROM venta_web_ps_productos WHERE id_stock_available IS NOT NULL')
    .all();
  const stocks = await leerExistencias(cliente, mapeados.map(m => Number(m.id_stock_available)));
  let corregidos = 0;
  for (const m of mapeados) {
    const s = stocks.get(Number(m.id_stock_available));
    if (!s) continue;
    const bien = String(s.quantity) === '0' && String(s.out_of_stock) === '0' && String(s.depends_on_stock) === '0';
    if (bien) continue;
    registrarAviso(sqlite, 'VENTA_SIN_EXISTENCIA_PERMITIDA', m.clave,
      { quantity: s.quantity, out_of_stock: s.out_of_stock, depends_on_stock: s.depends_on_stock }, ahora);
    try {
      await ponerExistencia(cliente, sqlite, { clave: m.clave, idStock: Number(m.id_stock_available) }, 0, cicloId, ahora,
        'corregir_existencia');
      corregidos++;
    } catch (e) {
      if (e?.codigo === 'MANTENIMIENTO') throw e;
      registrarAviso(sqlite, 'ERROR_AL_APAGAR', m.clave, { codigo: typeof e?.codigo === 'string' ? e.codigo : 'ERROR_INTERNO' }, ahora);
    }
  }
  return corregidos;
}

const PENDIENTES_POR_VUELTA = 50;

/** Solo un 404 del producto mismo cuenta como borrado; faltar en una lista (que pudo venir incompleta) no basta. */
async function borradoEnPagina(cliente, id) {
  try {
    await cliente.get(`products/${id}`, { display: '[id]' });
    return false;
  } catch (e) {
    if (e?.codigo === 'MANTENIMIENTO') throw e;
    return e?.status === 404;
  }
}

/** Barrido de todo lo prendido en la página. `revisados`: los nuestros que revisarMapeados ya atendió en esta vuelta; si esa
 *  lectura falló, los nuestros prendidos se apagan aquí (re-revisión de Codex 3-dic). También reintenta los ajenos que
 *  quedaron apagados pero con la existencia sin corregir (ya no salen entre los prendidos). */
async function apagarAjenos(cliente, sqlite, revisados, cicloId, ahora) {
  const locales = new Map(sqlite.prepare('SELECT clave, id_product, id_stock_available FROM venta_web_ps_productos').all()
    .map(f => [Number(f.id_product), f]));
  const prendidos = await cliente.lista('products', { 'filter[active]': '[1]', display: '[id,reference]' });
  const vistos = new Set();
  let apagados = 0;
  for (const p of prendidos) {
    const id = Number(p.id);
    vistos.add(id);
    if (revisados.has(id)) continue;
    const local = locales.get(id);
    if (local) {
      registrarAviso(sqlite, 'PRENDIDO_A_MANO', local.clave, { id_product: id }, ahora);
      await apagarSinCortar(cliente, sqlite, { clave: local.clave, idProduct: id, idStock: local.id_stock_available }, cicloId, ahora);
    } else {
      registrarAviso(sqlite, 'PRODUCTO_AJENO_PRENDIDO', `ps:${id}`, { id_product: id, reference: p.reference ?? null }, ahora);
      await apagarSinCortar(cliente, sqlite, { idProduct: id }, cicloId, ahora);
    }
    apagados++;
  }
  // Lote acotado por vuelta (URL corta); los más viejos primero: un reintento fallido vuelve a la cola por su ultima_vez.
  // Lo que no se reintenta (clave no canónica, producto nuestro) se filtra ANTES del LIMIT: si no, taparía la cola.
  const pendientes = sqlite.prepare(`SELECT clave FROM venta_web_ps_avisos
    WHERE codigo = 'ERROR_AL_APAGAR' AND atendido = 0 AND clave GLOB 'ps:[1-9]*' AND substr(clave, 4) NOT GLOB '*[^0-9]*'
      AND length(clave) <= 13
      AND CAST(substr(clave, 4) AS INTEGER) NOT IN (SELECT id_product FROM venta_web_ps_productos)
    ORDER BY ultima_vez, id LIMIT ?`).all(PENDIENTES_POR_VUELTA);
  // Solo claves canónicas (ps:<id> sin ceros a la izquierda): otra forma nunca se cerraría y se reescribiría cada vuelta.
  const ids = pendientes.filter(f => /^ps:[1-9]\d{0,9}$/.test(f.clave)).map(f => Number(f.clave.slice(3)))
    .filter(id => !vistos.has(id) && !locales.has(id));
  if (ids.length) {
    const existen = new Set((await cliente.lista('products', { 'filter[id]': `[${ids.join('|')}]`, display: '[id]' }))
      .map(p => Number(p.id)));
    for (const id of ids) {
      if (!existen.has(id) && await borradoEnPagina(cliente, id)) {
        // Borrado de la página (404 confirmado uno por uno): nada que apagar ni corregir; el aviso se cierra.
        resolverAviso(sqlite, 'ERROR_AL_APAGAR', `ps:${id}`);
        continue;
      }
      await apagarSinCortar(cliente, sqlite, { idProduct: id }, cicloId, ahora);
    }
  }
  return apagados;
}

/** Una vuelta. Nunca lanza: el resultado (y el error, solo su código) queda en venta_web_config.ultimo_ciclo. */
async function correrCiclo({ sqlite, cliente, ahora = new Date(), cicloId = crypto.randomUUID(), leerCatalogo = construirCatalogo }) {
  const resumen = { ciclo_id: cicloId, inicio: ahora.toISOString(), conexion: cliente ? 'ok' : 'sin_llave', altas: null,
    revisados: 0, apagados: 0, error: null, fin: null };
  let enMantenimiento = false;
  if (cliente) {
    // Primero APAGAR (lo nuestro y lo ajeno), después dar de alta: un error en un paso no impide los demás.
    // En mantenimiento no se da ningún paso más (ni avisos locales): la base se está restaurando.
    const paso = async (fn) => {
      if (enMantenimiento) return null;
      try { return await fn(); } catch (e) {
        if (e?.codigo === 'MANTENIMIENTO') enMantenimiento = true;
        resumen.error = enMantenimiento ? 'MANTENIMIENTO' : resumen.error ?? (typeof e?.codigo === 'string' ? e.codigo : 'ERROR_INTERNO');
        if (!e?.codigo) console.error('[venta-en-linea] ciclo de la página:', e?.message);
        return null;
      }
    };
    const revision = await paso(() => revisarMapeados(cliente, sqlite, cicloId, ahora));
    if (revision) { resumen.revisados = revision.revisados; resumen.apagados = revision.apagados; }
    const ajenos = await paso(() => apagarAjenos(cliente, sqlite, revision?.ids ?? new Set(), cicloId, ahora));
    resumen.existencias_corregidas = await paso(() => revisarExistencias(cliente, sqlite, cicloId, ahora)) ?? 0;
    resumen.apagados += ajenos ?? 0;
    resumen.altas = await paso(() => darDeAltaPendientes(cliente, sqlite, leerCatalogo(sqlite, ahora).productos, cicloId, ahora));
  }
  resumen.fin = new Date().toISOString();
  if (!enMantenimiento) guardarUltimo(sqlite, resumen);
  return resumen;
}

/** Programa el ciclo cada 5 minutos. Nunca dos a la vez y nunca en mantenimiento (restauración en curso). */
/** Cliente que se corta si empieza el mantenimiento (restauración) a media vuelta: revisa antes y DESPUÉS de cada petición,
 *  así ninguna respuesta que llegue tarde se escribe en la base que se está restaurando. */
function conMantenimiento(cliente, mantenimiento) {
  if (!cliente || !mantenimiento) return cliente;
  const revisar = () => { if (mantenimiento.estaActivo()) throw new ErrorPagina('MANTENIMIENTO'); };
  // También tras una petición FALLIDA: si la restauración empezó mientras tanto, el error es MANTENIMIENTO, no PS_RED.
  const envolver = nombre => async (...args) => {
    revisar();
    let r;
    try { r = await cliente[nombre](...args); } catch (e) { revisar(); throw e; }
    revisar();
    return r;
  };
  const cambiar = envolver('cambiar');
  return { lista: envolver('lista'), get: envolver('get'), getXml: envolver('getXml'), post: envolver('post'),
    // Entre el GET y el PUT internos de cambiar también se revisa: ningún PUT sale ya empezada la restauración.
    cambiar: (recurso, id, cambios, opciones = {}) => cambiar(recurso, id, cambios, { ...opciones, antesDeEscribir: revisar }) };
}

function iniciarCiclo({ sqlite, obtenerCliente, mantenimiento, intervaloMs = INTERVALO_MS, primeraMs = PRIMERA_MS,
  leerCatalogo = construirCatalogo,
  correr = () => correrCiclo({ sqlite, cliente: conMantenimiento(obtenerCliente(), mantenimiento), leerCatalogo }) }) {
  let enCurso = false;
  async function correrAhora() {
    if (mantenimiento?.estaActivo()) return 'MANTENIMIENTO';
    if (enCurso) return 'EN_CURSO';
    enCurso = true;
    try { return await correr(); } finally { enCurso = false; }
  }
  const primera = setTimeout(() => { correrAhora().catch(() => {}); }, primeraMs);
  const periodo = setInterval(() => { correrAhora().catch(() => {}); }, intervaloMs);
  primera.unref?.();
  periodo.unref?.();
  return { correrAhora, detener() { clearTimeout(primera); clearInterval(periodo); } };
}

module.exports = { correrCiclo, iniciarCiclo };
