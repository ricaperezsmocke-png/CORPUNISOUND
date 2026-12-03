const crypto = require('node:crypto');
const { construirCatalogo } = require('../catalogo');
const { darDeAltaPendientes } = require('./alta');
const { leerProductos, tieneFoto, apagar } = require('./escribir');
const { registrarAviso } = require('./registro');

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
  try {
    await apagar(cliente, sqlite, objetivo, cicloId, ahora);
    return 'apagado';
  } catch (e) {
    const codigo = typeof e?.codigo === 'string' ? e.codigo : 'ERROR_INTERNO';
    registrarAviso(sqlite, 'ERROR_AL_APAGAR', objetivo.clave ?? null, { id_product: objetivo.idProduct, codigo }, ahora);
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

async function apagarAjenos(cliente, sqlite, nuestros, cicloId, ahora) {
  const prendidos = await cliente.lista('products', { 'filter[active]': '[1]', display: '[id,reference]' });
  let apagados = 0;
  for (const p of prendidos) {
    const id = Number(p.id);
    if (nuestros.has(id)) continue;
    registrarAviso(sqlite, 'PRODUCTO_AJENO_PRENDIDO', null, { id_product: id, reference: p.reference ?? null }, ahora);
    await apagarSinCortar(cliente, sqlite, { idProduct: id }, cicloId, ahora);
    apagados++;
  }
  return apagados;
}

/** Una vuelta. Nunca lanza: el resultado (y el error, solo su código) queda en venta_web_config.ultimo_ciclo. */
async function correrCiclo({ sqlite, cliente, ahora = new Date(), cicloId = crypto.randomUUID(), leerCatalogo = construirCatalogo }) {
  const resumen = { ciclo_id: cicloId, inicio: ahora.toISOString(), conexion: cliente ? 'ok' : 'sin_llave', altas: null,
    revisados: 0, apagados: 0, error: null, fin: null };
  if (cliente) {
    // Primero APAGAR (lo nuestro y lo ajeno), después dar de alta: un error en un paso no impide los demás.
    const paso = async (fn) => {
      try { return await fn(); } catch (e) {
        resumen.error ??= typeof e?.codigo === 'string' ? e.codigo : 'ERROR_INTERNO';
        if (!e?.codigo) console.error('[venta-en-linea] ciclo de la página:', e?.message);
        return null;
      }
    };
    const revision = await paso(() => revisarMapeados(cliente, sqlite, cicloId, ahora));
    if (revision) { resumen.revisados = revision.revisados; resumen.apagados = revision.apagados; }
    const nuestros = revision?.ids
      ?? new Set(sqlite.prepare('SELECT id_product FROM venta_web_ps_productos').all().map(f => Number(f.id_product)));
    const ajenos = await paso(() => apagarAjenos(cliente, sqlite, nuestros, cicloId, ahora));
    resumen.apagados += ajenos ?? 0;
    resumen.altas = await paso(() => darDeAltaPendientes(cliente, sqlite, leerCatalogo(sqlite, ahora).productos, cicloId, ahora));
  }
  resumen.fin = new Date().toISOString();
  guardarUltimo(sqlite, resumen);
  return resumen;
}

/** Programa el ciclo cada 5 minutos. Nunca dos a la vez y nunca en mantenimiento (restauración en curso). */
function iniciarCiclo({ sqlite, obtenerCliente, mantenimiento, intervaloMs = INTERVALO_MS, primeraMs = PRIMERA_MS,
  correr = () => correrCiclo({ sqlite, cliente: obtenerCliente() }) }) {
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
