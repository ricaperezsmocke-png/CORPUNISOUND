const { CEDIS } = require('./constantes');
const { diezmilesimasATexto, SIN_CONTACTO_HORAS } = require('../sicarExistencias');
const { normalizarClave, normalizarGrupo, normalizarFuente, huellaDe } = require('./identidad');

// Catálogo lógico de venta en línea (Entrega 1). Solo lee: ninguna consulta concede, cambia ni registra nada.
// La identidad web es la clave SICAR normalizada; el detalle conserva siempre (sucursal_id, art_id).
const HORA = 3600000;
const TAMANO_DEFAULT = 50;
const TAMANO_MAX = 100;
const Q_MAX = 120;
const ESTADOS = Object.freeze(['clave_vacia', 'clave_duplicada', 'clasificacion_en_conflicto', 'sin_dato_cedis',
  'cero_cedis', 'cedis_negativa', 'cantidad_con_decimales', 'cedis_duplicado', 'fecha_lectura_invalida', 'sin_precio',
  'falta_foto', 'autorizado', 'excluido', 'nuevo_por_aprobar', 'identidad_sin_observar']);
// Estados que impiden autorizar: la clave no identifica un solo artículo confiable.
const BLOQUEAN_AUTORIZACION = new Set(['clave_vacia', 'clave_duplicada']);

class ErrorCatalogo extends Error {
  constructor(mensaje) {
    super(mensaje);
    this.status = 400;
    this.codigo = 'FILTRO_INVALIDO';
  }
}

function paraBuscar(texto) {
  return String(texto ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function contactoCedis(sqlite, ahora) {
  const t = sqlite.prepare('SELECT ultima_recepcion FROM sicar_tiendas WHERE sucursal_id = ?').get(CEDIS);
  const ultimo = t?.ultima_recepcion ?? null;
  const ms = Date.parse(ultimo);
  return { ultimo_contacto: ultimo, sin_contacto: !Number.isFinite(ms) || ahora.getTime() - ms > SIN_CONTACTO_HORAS * HORA };
}

function leerFuentes(sqlite) {
  return sqlite.prepare(`SELECT a.sucursal_id, a.art_id, a.clave, a.descripcion, a.departamento, a.categoria,
      e.existencia_diezmilesimas AS cant, e.actualizado_en AS cambio
    FROM sicar_articulos a
    LEFT JOIN sicar_existencias e ON e.sucursal_id = a.sucursal_id AND e.art_id = a.art_id
    ORDER BY a.sucursal_id, a.art_id`).all();
}

// Un precio solo vale para la generación de identidad vigente de su clave: un cambio de clave no lo hereda.
function leerPrecios(sqlite) {
  const filas = sqlite.prepare(`SELECT p.clave, p.precio_centavos, p.version FROM venta_web_precios p
    JOIN venta_web_productos v ON v.clave = p.clave AND v.generacion_identidad = p.generacion_identidad`).all();
  return new Map(filas.map(f => [f.clave, f]));
}

// Sin vigencia por renglón (corrección de la revisión, plan E1): el agente solo manda cambios, así que la fecha del
// renglón es «último cambio recibido», no frescura. El aviso general es el contacto de CEDIS.
// Decisiones vigentes de venta en línea, leídas una vez por consulta.
function leerDecisiones(sqlite) {
  const porClave = (filas, varias) => {
    const m = new Map();
    for (const f of filas) {
      if (varias) m.set(f.clave, [...(m.get(f.clave) || []), f]);
      else m.set(f.clave, f);
    }
    return m;
  };
  const foto = new Map();
  const fotoPorClave = new Map();
  for (const f of sqlite.prepare('SELECT sucursal_id, art_id, clave, fingerprint FROM venta_web_fuentes').all()) {
    foto.set(`${f.sucursal_id}:${f.art_id}`, f.fingerprint);
    if (f.clave) fotoPorClave.set(f.clave, (fotoPorClave.get(f.clave) || 0) + 1);
  }
  return {
    productos: porClave(sqlite.prepare('SELECT * FROM venta_web_productos').all()),
    autorizaciones: porClave(sqlite.prepare('SELECT * FROM venta_web_autorizaciones WHERE activa = 1').all(), true),
    exclusiones: porClave(sqlite.prepare('SELECT * FROM venta_web_exclusiones WHERE activa = 1').all()),
    grupos: sqlite.prepare('SELECT * FROM venta_web_grupos WHERE activo = 1').all(),
    foto, fotoPorClave,
  };
}

// Un grupo es una foto: coincidir con su selector no autoriza, solo hace al producto candidato de «nuevos por aprobar».
function coincideGrupo(g, departamento, categoria) {
  return g.departamento === departamento && (g.tipo === 'departamento' || g.categoria === categoria);
}

// Fallo cerrado: si la foto observada no coincide con los artículos SICAR actuales, nada de esa clave vale.
function identidadObservada(clave, fuentes, d) {
  if (!d.productos.has(clave) || d.fotoPorClave.get(clave) !== fuentes.length) return false;
  return fuentes.every(f => d.foto.get(`${f.sucursal_id}:${String(f.art_id)}`) === huellaDe(normalizarFuente(f)));
}

function autorizacionDe(clave, fuentes, departamento, categoria, conflicto, autorizable, d) {
  const producto = d.productos.get(clave);
  const revision = producto?.revision_aprobacion ?? null;
  const identidad = identidadObservada(clave, fuentes, d);
  const gruposActivos = new Map(d.grupos.map(g => [g.id, g]));
  const vigentes = (d.autorizaciones.get(clave) || []).filter(a => a.origen_tipo === 'individual' || gruposActivos.has(a.origen_id));
  const actual = vigentes.filter(a => a.revision_aprobada === revision);
  const exclusion = d.exclusiones.get(clave) || null;
  const efectiva = identidad && autorizable && !exclusion && actual.length > 0;
  const coincidentes = conflicto || !departamento ? [] : d.grupos.filter(g => coincideGrupo(g, departamento, categoria));
  const vencida = vigentes.some(a => a.revision_aprobada < revision);
  const nuevo = !efectiva && !exclusion && autorizable && identidad
    && (vencida || coincidentes.length > 0 || producto?.pendiente_revision === 1);
  return {
    revision, identidad_observada: identidad, efectiva, nuevo,
    origenes: actual.map(a => ({ tipo: a.origen_tipo, grupo_id: a.origen_tipo === 'grupo' ? a.origen_id : null })),
    exclusion: exclusion ? { motivo: exclusion.motivo, version: exclusion.version } : null,
    grupos_coincidentes: coincidentes.map(g => g.id),
  };
}

function saldoCedis(fuentesCedis, contacto, ahora) {
  const base = { sucursal_id: CEDIS, dato_presente: false, saldo_diezmilesimas: null, saldo_texto: null,
    ultimo_cambio_recibido_en: null, ultimo_contacto_cedis_en: contacto.ultimo_contacto,
    cedis_sin_contacto: contacto.sin_contacto, motivo: null };
  if (fuentesCedis.length > 1) return { ...base, motivo: 'cedis_duplicado' };
  const f = fuentesCedis[0];
  if (!f || f.cant == null) return { ...base, motivo: 'sin_dato_cedis' };
  const saldo = BigInt(f.cant);
  const fecha = Date.parse(f.cambio);
  let motivo = null;
  if (!Number.isFinite(fecha) || fecha > ahora.getTime()) motivo = 'fecha_lectura_invalida';
  else if (saldo < 0n) motivo = 'cedis_negativa';
  else if (saldo % 10000n !== 0n) motivo = 'cantidad_con_decimales';
  else if (saldo === 0n) motivo = 'cero_cedis';
  return { ...base, dato_presente: true, saldo_diezmilesimas: saldo.toString(), saldo_texto: diezmilesimasATexto(saldo),
    ultimo_cambio_recibido_en: f.cambio, motivo };
}

function armarProducto(clave, fuentes, precios, contacto, ahora, decisiones) {
  const estados = [];
  const porTienda = new Map();
  for (const f of fuentes) porTienda.set(f.sucursal_id, (porTienda.get(f.sucursal_id) || 0) + 1);
  if (!clave) estados.push('clave_vacia');
  else if ([...porTienda.values()].some(n => n > 1)) estados.push('clave_duplicada');
  const clasificaciones = new Set(fuentes.map(f => JSON.stringify([normalizarGrupo(f.departamento), normalizarGrupo(f.categoria)])));
  const conflicto = clasificaciones.size > 1;
  if (conflicto) estados.push('clasificacion_en_conflicto');
  const [departamento, categoria] = conflicto ? [null, null] : JSON.parse([...clasificaciones][0]);
  const deCedis = fuentes.filter(f => f.sucursal_id === CEDIS);
  const cedis = saldoCedis(deCedis, contacto, ahora);
  if (cedis.motivo) estados.push(cedis.motivo);
  const filaPrecio = clave ? precios.get(clave) ?? null : null;
  const precio = filaPrecio ? filaPrecio.precio_centavos : null;
  if (precio == null) estados.push('sin_precio');
  estados.push('falta_foto');
  const autorizable = !estados.some(e => BLOQUEAN_AUTORIZACION.has(e));
  const autorizacion = clave ? autorizacionDe(clave, fuentes, departamento, categoria, conflicto, autorizable, decisiones) : null;
  if (autorizacion && !autorizacion.identidad_observada) estados.push('identidad_sin_observar');
  if (autorizacion?.efectiva) estados.push('autorizado');
  if (autorizacion?.exclusion) estados.push('excluido');
  if (autorizacion?.nuevo) estados.push('nuevo_por_aprobar');
  const principal = deCedis[0] || fuentes[0];
  return {
    clave: clave || null, descripcion: principal.descripcion, departamento, categoria,
    fuentes: fuentes.map(f => ({ sucursal_id: f.sucursal_id, art_id: f.art_id, clave: f.clave,
      departamento: f.departamento, categoria: f.categoria })),
    cedis, precio_centavos: precio, precio_version: filaPrecio ? filaPrecio.version : 0, estados, autorizable, autorizacion,
    foto: 'pendiente_entrega_2', publicable: false,
  };
}

// Orden estable: claves válidas por clave; las inválidas al final por tienda y artículo.
function comparar(a, b) {
  if (a.clave && b.clave) return a.clave < b.clave ? -1 : a.clave > b.clave ? 1 : 0;
  if (a.clave) return -1;
  if (b.clave) return 1;
  const fa = a.fuentes[0], fb = b.fuentes[0];
  return fa.sucursal_id - fb.sucursal_id || (fa.art_id < fb.art_id ? -1 : fa.art_id > fb.art_id ? 1 : 0);
}

function construirCatalogo(sqlite, ahora) {
  const contacto = contactoCedis(sqlite, ahora);
  const precios = leerPrecios(sqlite);
  const decisiones = leerDecisiones(sqlite);
  const grupos = new Map();
  for (const f of leerFuentes(sqlite)) {
    const clave = normalizarClave(f.clave);
    const llave = clave ? `c:${clave}` : `s:${f.sucursal_id}:${f.art_id}`;
    if (!grupos.has(llave)) grupos.set(llave, { clave, fuentes: [] });
    grupos.get(llave).fuentes.push(f);
  }
  const productos = [...grupos.values()].map(g => armarProducto(g.clave, g.fuentes, precios, contacto, ahora, decisiones));
  return { productos: productos.sort(comparar), contacto };
}

function enteroEnRango(valor, defecto, min, max, nombre) {
  if (valor === undefined || valor === null || valor === '') return defecto;
  const n = typeof valor === 'string' && /^\d+$/.test(valor) ? Number(valor) : valor;
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new ErrorCatalogo(`El filtro ${nombre} no es válido.`);
  return n;
}
function textoOpcional(valor, nombre, max = Q_MAX) {
  if (valor === undefined || valor === null || valor === '') return null;
  if (typeof valor !== 'string' || valor.length > max) throw new ErrorCatalogo(`El filtro ${nombre} no es válido.`);
  return valor;
}

function consultarCatalogo(sqlite, filtros = {}, ahora = new Date()) {
  const pagina = enteroEnRango(filtros.pagina, 1, 1, Number.MAX_SAFE_INTEGER, 'pagina');
  const tamano = enteroEnRango(filtros.tamano, TAMANO_DEFAULT, 1, TAMANO_MAX, 'tamano');
  const q = textoOpcional(filtros.q, 'q');
  const departamento = textoOpcional(filtros.departamento, 'departamento', 200);
  const categoria = textoOpcional(filtros.categoria, 'categoria', 200);
  const estado = textoOpcional(filtros.estado, 'estado', 60);
  if (estado && !ESTADOS.includes(estado)) throw new ErrorCatalogo('El filtro estado no es válido.');
  const { productos, contacto } = construirCatalogo(sqlite, ahora);
  const busqueda = q ? paraBuscar(q).trim() : '';
  const dep = normalizarGrupo(departamento), cat = normalizarGrupo(categoria);
  const filtrados = productos.filter(p => (!busqueda || paraBuscar(p.clave).includes(busqueda)
      || paraBuscar(p.descripcion).includes(busqueda))
    && (!dep || p.departamento === dep) && (!cat || p.categoria === cat)
    && (!estado || p.estados.includes(estado)));
  const inicio = (pagina - 1) * tamano;
  return { filas: filtrados.slice(inicio, inicio + tamano), total: filtrados.length, pagina, tamano,
    cedis: contacto, hora_servidor: ahora.toISOString() };
}

// Árbol departamento -> categoría con conteos globales. Solo cuentan productos con clave válida y clasificación única.
function arbolGrupos(sqlite, ahora = new Date()) {
  const deps = new Map();
  for (const p of construirCatalogo(sqlite, ahora).productos) {
    if (!p.clave || p.estados.includes('clasificacion_en_conflicto') || !p.departamento) continue;
    if (!deps.has(p.departamento)) deps.set(p.departamento, { departamento: p.departamento, productos: 0, cats: new Map() });
    const d = deps.get(p.departamento);
    d.productos += 1;
    if (p.categoria) d.cats.set(p.categoria, (d.cats.get(p.categoria) || 0) + 1);
  }
  const orden = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return [...deps.values()].sort((a, b) => orden(a.departamento, b.departamento)).map(d => ({
    departamento: d.departamento, productos: d.productos,
    categorias: [...d.cats].sort(([a], [b]) => orden(a, b)).map(([categoria, productos]) => ({ categoria, productos })),
  }));
}

module.exports = { consultarCatalogo, arbolGrupos, construirCatalogo, normalizarClave, normalizarGrupo, ESTADOS,
  ErrorCatalogo };
