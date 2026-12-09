const { randomBytes, randomUUID, createHash, timingSafeEqual } = require('node:crypto');

class ErrorIngestaSicar extends Error {
  constructor(status, codigo) {
    super('La solicitud SICAR no cumple el contrato.');
    this.status = status;
    this.codigo = codigo;
  }
}
const fallar = (codigo = 'DATOS_INVALIDOS', status = 422) => { throw new ErrorIngestaSicar(status, codigo); };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const esId = valor => typeof valor === 'string' && /^[1-9][0-9]{0,127}$/.test(valor);
const hashSicar = valor => createHash('sha256').update(valor).digest('hex');

function objeto(valor, permitidas) {
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) fallar();
  if (Object.keys(valor).some(k => !permitidas.includes(k))) fallar('PROPIEDAD_NO_DECLARADA', 400);
}
function texto(valor, maximo, opcional = false) {
  if (opcional && (valor === null || valor === undefined)) return;
  if (typeof valor !== 'string' || valor.length > maximo || (!opcional && !valor.trim())) fallar();
  // Rechaza caracteres de sustitución y controles: no persiste texto mal decodificado.
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/u.test(valor)) fallar('TEXTO_INVALIDO');
}
function decimal(valor, escala) {
  if (typeof valor !== 'string' || valor.length > 32 || !new RegExp(`^\\d+\\.\\d{${escala}}$`).test(valor)) fallar('IMPORTE_INVALIDO');
  if (BigInt(valor.replace('.', '')) > BigInt(Number.MAX_SAFE_INTEGER)) fallar('IMPORTE_INVALIDO');
}
function fecha(valor, local = false) {
  const patron = local ? /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/
    : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/;
  if (typeof valor !== 'string' || !patron.test(valor)) fallar('FECHA_INVALIDA');
  const base = valor.slice(0, 19);
  const instante = new Date(`${base}Z`);
  if (!Number.isFinite(instante.getTime()) || instante.toISOString().slice(0, 19) !== base) fallar('FECHA_INVALIDA');
  if (!local && !Number.isFinite(Date.parse(valor))) fallar('FECHA_INVALIDA');
}
// Fecha de calendario sola (YYYY-MM-DD), real: rechaza 2026-02-30.
function fechaDia(valor) {
  if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) fallar('FECHA_INVALIDA');
  const instante = new Date(`${valor}T00:00:00Z`);
  if (!Number.isFinite(instante.getTime()) || instante.toISOString().slice(0, 10) !== valor) fallar('FECHA_INVALIDA');
}
function arreglo(valor, maximo, id, unico = true) {
  if (!Array.isArray(valor) || valor.length > maximo) fallar('LIMITE_ENTIDADES');
  const vistos = new Set();
  for (const fila of valor) {
    if (!fila || !esId(fila[id])) fallar('ID_INVALIDO');
    if (unico && vistos.has(fila[id])) fallar('ID_DUPLICADO');
    vistos.add(fila[id]);
  }
}

function enReferencia(referencia, validar) {
  try { return validar(); }
  catch (e) { if (e instanceof ErrorIngestaSicar && !e.referencia) e.referencia = referencia; throw e; }
}

function validarDetalle(d) {
  objeto(d, ['art_id', 'clave', 'descripcion', 'cantidad', 'precio_con', 'precio_sin', 'importe_con', 'descuento_total']);
  texto(d.clave, 100, true);
  texto(d.descripcion, 500);
  for (const campo of ['cantidad', 'precio_con', 'precio_sin']) decimal(d[campo], 4);
  for (const campo of ['importe_con', 'descuento_total']) decimal(d[campo], 2);
}

function validarArticulo(a, indice) {
  objeto(a, ['art_id', 'clave', 'descripcion', 'categoria', 'departamento']);
  if (!esId(a.art_id)) fallar('ID_INVALIDO');
  const textoArticulo = (valor, maximo, opcional = false) => {
    try { texto(valor, maximo, opcional); }
    catch (e) {
      if (e instanceof ErrorIngestaSicar && e.codigo === 'DATOS_INVALIDOS') fallar('TEXTO_INVALIDO');
      throw e;
    }
  };
  // Mismos máximos que los renglones de venta para clave y descripción.
  textoArticulo(a.descripcion, 500);
  for (const [campo, maximo] of [['clave', 100], ['categoria', 100], ['departamento', 100]]) {
    enReferencia(`articulos[${indice}].${campo}`, () => textoArticulo(a[campo], maximo, true));
  }
}

// Proveedor de SICAR para el Radar de Demanda: id y nombre (mismo máximo que el nombre del cliente).
function validarProveedor(p) {
  objeto(p, ['prv_id', 'nombre', 'rfc']);
  if (Object.hasOwn(p, 'rfc') && p.rfc !== null
    && (typeof p.rfc !== 'string' || !/^[A-Z\u00d1&]{3,4}\d{6}[A-Z0-9]{3}$/.test(p.rfc))) fallar('RFC_INVALIDO', 400);
  if (!esId(p.prv_id)) fallar('ID_INVALIDO');
  try { texto(p.nombre, 250); }
  catch (e) {
    if (e instanceof ErrorIngestaSicar && e.codigo === 'DATOS_INVALIDOS') fallar('TEXTO_INVALIDO');
    throw e;
  }
}

// Costo de SICAR tal cual sale de la base (DECIMAL sin IVA): sin signo, sin exponente ni miles, entero canónico, hasta 12 decimales.
const IMPORTE_COSTO = /^(?:0|[1-9]\d{0,19})(?:\.\d{1,12})?$/;
const TASA_IMPUESTO = /^(?:0|[1-9]\d{0,2})(?:\.\d{1,6})?$/;
const ESTADOS_COSTO = ['disponible', 'sin_columnas', 'invalido'];

// Un impuesto asignado al artículo (articuloimpuesto -> impuesto), transportado como evidencia. El servidor aplica la regla.
function validarImpuestoOriginal(i) {
  objeto(i, ['imp_id', 'tasa', 'tras', 'status', 'tipo_factor']);
  if (!esId(i.imp_id)) fallar('ID_INVALIDO');
  if (typeof i.tasa !== 'string' || !TASA_IMPUESTO.test(i.tasa)) fallar('IMPORTE_INVALIDO');
  if (i.tras !== 0 && i.tras !== 1) fallar();
  if (!Number.isInteger(i.status) || i.status < -128 || i.status > 127) fallar();
  texto(i.tipo_factor, 20, true);
}

// Costo opcional de una existencia (contrato inventario_costos_v1). Omitido = agente anterior; null explícito = error.
function validarCostoInventario(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) fallar('COSTO_INVALIDO');
  objeto(c, ['estado', 'pre_compra_prom', 'precio_compra', 'impuestos']);
  if (!ESTADOS_COSTO.includes(c.estado)) fallar('ESTADO_INVALIDO');
  for (const campo of ['pre_compra_prom', 'precio_compra', 'impuestos']) if (!Object.hasOwn(c, campo)) fallar('COSTO_INVALIDO');
  for (const campo of ['pre_compra_prom', 'precio_compra']) {
    const valor = c[campo];
    if (valor === null) continue;
    // Sin columnas o inválido nunca trae importe: sería un costo vigente disfrazado.
    if (c.estado !== 'disponible') fallar('COSTO_INVALIDO');
    if (typeof valor !== 'string' || valor.length > 32 || !IMPORTE_COSTO.test(valor)) fallar('IMPORTE_INVALIDO');
  }
  if (c.impuestos === null) return;
  arreglo(c.impuestos, 8, 'imp_id');
  c.impuestos.forEach(validarImpuestoOriginal);
}

/**
 * Marcador de vuelta completa (contrato inventario_costos_v1, revisión 2026-12-09). Va en el ÚLTIMO lote de una vuelta
 * completa de existencias y afirma: «entre iniciado_en y el captured_at de este lote mandé TODAS las existencias de la
 * tienda; articulos = cuántas no nulas mandé en la vuelta». Sin él, el servidor nunca da el inventario por completo.
 */
const RECORRIDO_MAXIMO_MS = 24 * 3600 * 1000;
const RECORRIDO_MAXIMO_ARTICULOS = 10000000;
function validarRecorridoCompleto(body) {
  const r = body.inventario_agente.recorrido_completo;
  objeto(r, ['iniciado_en', 'articulos']);
  fecha(r.iniciado_en);
  if (!Number.isSafeInteger(r.articulos) || r.articulos < 0 || r.articulos > RECORRIDO_MAXIMO_ARTICULOS) fallar();
  // Un marcador en un lote sin la colección de existencias no cierra ninguna vuelta.
  if (!Array.isArray(body.existencias)) fallar('RECORRIDO_INVALIDO');
  const duracion = Date.parse(body.captured_at) - Date.parse(r.iniciado_en);
  if (!(duracion >= 0 && duracion <= RECORRIDO_MAXIMO_MS)) fallar('RECORRIDO_INVALIDO');
}

// Existencia de SICAR para la pantalla Existencias SICAR: art_id y cantidad como texto exacto con cuatro decimales; null = ya no vigente.
function validarExistencia(e) {
  objeto(e, ['art_id', 'existencia', 'costo']);
  if (!esId(e.art_id)) fallar('ID_INVALIDO');
  if (e.existencia === null) {
    if (Object.hasOwn(e, 'costo')) fallar('COSTO_CONTRADICTORIO');
    return;
  }
  if (Object.hasOwn(e, 'costo')) validarCostoInventario(e.costo);
  if (typeof e.existencia !== 'string' || !/^-?\d{1,16}\.\d{4}$/.test(e.existencia)) fallar('IMPORTE_INVALIDO');
  if (BigInt(e.existencia.replace('-', '').replace('.', '')) > BigInt(Number.MAX_SAFE_INTEGER)) fallar('IMPORTE_INVALIDO');
}

// Importe con signo para cortes: texto con dos decimales exactos; el valor sin punto no pasa del entero seguro.
function importeConSigno(valor) {
  if (typeof valor !== 'string' || !/^-?\d{1,16}\.\d{2}$/.test(valor)) fallar('IMPORTE_INVALIDO');
  if (BigInt(valor.replace('-', '').replace('.', '')) > BigInt(Number.MAX_SAFE_INTEGER)) fallar('IMPORTE_INVALIDO');
}
const conteo = valor => { if (!Number.isInteger(valor) || valor < 0 || valor > 100000) fallar(); };

// Corte de caja de SICAR con sus pagos por forma de pago y sus cobros por usuario (usu_id null = ventas sin alta en historial).
function validarCorte(c) {
  objeto(c, ['cor_id', 'caj_id', 'fecha_local', 'usu_id', 'contado', 'calculado', 'diferencia', 'retiro', 'pagos', 'cobros']);
  if (!esId(c.cor_id) || !esId(c.caj_id) || (c.usu_id !== null && !esId(c.usu_id))) fallar('ID_INVALIDO');
  fecha(c.fecha_local, true);
  for (const campo of ['contado', 'calculado', 'diferencia', 'retiro']) importeConSigno(c[campo]);
  arreglo(c.pagos, 8, 'tpa_id');
  for (const p of c.pagos) {
    objeto(p, ['tpa_id', 'contado', 'calculado', 'diferencia', 'retiro']);
    for (const campo of ['contado', 'calculado', 'diferencia', 'retiro']) importeConSigno(p[campo]);
  }
  if (!Array.isArray(c.cobros) || c.cobros.length > 50) fallar('LIMITE_ENTIDADES');
  const usuarios = new Set();
  for (const b of c.cobros) {
    objeto(b, ['usu_id', 'ventas', 'total', 'canceladas', 'total_canceladas']);
    if (b.usu_id !== null && !esId(b.usu_id)) fallar('ID_INVALIDO');
    if (usuarios.has(b.usu_id)) fallar('ID_DUPLICADO');
    usuarios.add(b.usu_id);
    conteo(b.ventas);
    conteo(b.canceladas);
    importeConSigno(b.total);
    importeConSigno(b.total_canceladas);
  }
}

// Venta de mostrador (publico en general): sin cliente, nombre, clave ni descripcion. Devuelve cuantos renglones trae.
// La cancelacion corta { ven_id, estado: 'cancelada' } solo cambia el estado de una fila ya recibida.
function validarMostrador(m, indice) {
  objeto(m, ['ven_id', 'fecha_local', 'estado', 'total', 'detalle']);
  if (!['vigente', 'cancelada'].includes(m.estado)) fallar('ESTADO_INVALIDO');
  if (m.estado === 'cancelada' && m.fecha_local === undefined) {
    objeto(m, ['ven_id', 'estado']);
    return 0;
  }
  fecha(m.fecha_local, true);
  decimal(m.total, 2);
  arreglo(m.detalle, 500, 'art_id', false);
  if (!m.detalle.length) fallar('DETALLE_VACIO');
  m.detalle.forEach((d, i) => enReferencia(`mostrador[${indice}].detalle[${i}]`, () => {
    objeto(d, ['art_id', 'cantidad', 'importe_con', 'descuento_total']);
    decimal(d.cantidad, 4);
    decimal(d.importe_con, 2);
    decimal(d.descuento_total, 2);
  }));
  return m.detalle.length;
}

// Traspaso de SICAR entre sucursales: solo ids (nunca nombres de sucursal). Devuelve cuantos renglones trae.
function validarTraspaso(t, indice) {
  objeto(t, ['tra_id', 'folio', 'suc_origen', 'suc_destino', 'fecha', 'estado', 'fecha_aplicado', 'fecha_cancelado', 'total', 'detalle']);
  if (!esId(t.tra_id) || !esId(t.suc_origen) || !esId(t.suc_destino)) fallar('ID_INVALIDO');
  if (!['enviado', 'recibido', 'cancelado'].includes(t.estado)) fallar('ESTADO_INVALIDO');
  texto(t.folio, 45);
  fechaDia(t.fecha);
  for (const campo of ['fecha_aplicado', 'fecha_cancelado']) if (t[campo] !== null) fecha(t[campo], true);
  decimal(t.total, 2);
  arreglo(t.detalle, 500, 'art_id');
  if (!t.detalle.length) fallar('DETALLE_VACIO');
  t.detalle.forEach((d, i) => enReferencia(`traspasos[${indice}].detalle[${i}]`, () => {
    objeto(d, ['art_id', 'cantidad', 'precio_sin', 'precio_con']);
    decimal(d.cantidad, 4);
    decimal(d.precio_sin, 2);
    decimal(d.precio_con, 2);
  }));
  return t.detalle.length;
}

// Compras usa 400 para todo incumplimiento del contrato, sin cambiar las colecciones anteriores.
function contratoCompra(validar) {
  try { return validar(); }
  catch (error) {
    if (error instanceof ErrorIngestaSicar) error.status = 400;
    throw error;
  }
}
function validarCompra(c, indice) {
  objeto(c, ['com_id', 'fecha', 'pro_id', 'folio', 'comentario', 'estado', 'cancelada_en', 'total_con', 'detalle']);
  if (!esId(c.com_id) || !esId(c.pro_id)) fallar('ID_INVALIDO');
  if (!['vigente', 'cancelada'].includes(c.estado)) fallar('ESTADO_INVALIDO');
  fecha(c.fecha, true);
  if (c.cancelada_en !== null) fecha(c.cancelada_en, true);
  // Folio y comentario pueden ser vacios; el agente siempre manda texto.
  for (const [campo, maximo] of [['folio', 60], ['comentario', 200]]) {
    if (typeof c[campo] !== 'string') fallar('TEXTO_INVALIDO');
    texto(c[campo], maximo, true);
  }
  decimal(c.total_con, 2);
  arreglo(c.detalle, 500, 'art_id', false);
  if (!c.detalle.length) fallar('DETALLE_VACIO');
  c.detalle.forEach((d, i) => enReferencia(`compras[${indice}].detalle[${i}]`, () => {
    objeto(d, ['art_id', 'cantidad', 'precio_sin', 'precio_con', 'importe_con', 'factor']);
    decimal(d.cantidad, 4);
    if (BigInt(d.cantidad.replace('.', '')) <= 0n) fallar('CANTIDAD_INVALIDA');
    if (Object.hasOwn(d, 'factor')) {
      if (typeof d.factor !== 'string' || d.factor.length > 32 || !/^\d+(?:\.\d{1,4})?$/.test(d.factor)) fallar('IMPORTE_INVALIDO');
      const [entero, fraccion = ''] = d.factor.split('.');
      const factor = `${entero}.${fraccion.padEnd(4, '0')}`;
      decimal(factor, 4);
      if (BigInt(factor.replace('.', '')) <= 0n) fallar('IMPORTE_INVALIDO');
    }
    for (const campo of ['precio_sin', 'precio_con', 'importe_con']) decimal(d[campo], 2);
  }));
}

function validarVenta(v, indice) {
  objeto(v, ['ven_id', 'cli_id', 'fecha_local', 'timezone', 'estado', 'moneda', 'total', 'detalle']);
  if (!['vigente', 'cancelada', 'excluida'].includes(v.estado)) fallar('ESTADO_INVALIDO');
  if (v.estado === 'excluida' || (v.estado === 'cancelada' && v.cli_id === undefined)) {
    objeto(v, ['ven_id', 'estado']);
    return 0;
  }
  if (!esId(v.cli_id)) fallar('ID_INVALIDO');
  fecha(v.fecha_local, true);
  if (v.timezone !== 'America/Mexico_City' || v.moneda !== 'MXN') fallar('MONEDA_ZONA_INVALIDA');
  decimal(v.total, 2);
  arreglo(v.detalle, 500, 'art_id', false);
  if (!v.detalle.length) fallar('DETALLE_VACIO');
  v.detalle.forEach((d, i) => enReferencia(`ventas[${indice}].detalle[${i}]`, () => validarDetalle(d)));
  return v.detalle.length;
}

function validarSobreSicar(body) {
  objeto(body, ['schema_version', 'mapping_version', 'batch_id', 'sequence', 'captured_at', 'mode', 'window', 'clientes', 'ventas', 'articulos',
    'proveedores', 'existencias', 'cortes', 'mostrador', 'traspasos', 'traspasos_omitidos', 'compras', 'compras_omitidas',
    'existencias_comparadas_en', 'existencias_omitidas', 'inventario_agente']);
  if (body.schema_version !== 1) fallar('VERSION_NO_SOPORTADA', 400);
  if (typeof body.batch_id !== 'string' || !UUID.test(body.batch_id)) fallar('BATCH_INVALIDO', 400);
}

function validarLoteSicar(body, mapping = 'ocosingo-f0-v1') {
  validarSobreSicar(body);
  if (body.mapping_version !== mapping) fallar('MAPEO_NO_SOPORTADO', 400);
  if (!esId(body.sequence)) fallar('SECUENCIA_INVALIDA');
  fecha(body.captured_at);
  if (!['incremental', 'historico', 'conciliacion'].includes(body.mode)) fallar('MODO_INVALIDO');
  objeto(body.window, ['from', 'to']);
  fecha(body.window.from);
  fecha(body.window.to);
  if (Date.parse(body.window.from) > Date.parse(body.window.to)) fallar('VENTANA_INVALIDA');
  // Aviso de vida (venta en línea E2): la comparación terminó antes de armar el sobre, nunca después.
  if (body.existencias_comparadas_en !== undefined) {
    fecha(body.existencias_comparadas_en);
    if (Date.parse(body.existencias_comparadas_en) > Date.parse(body.captured_at)) fallar('FECHA_INVALIDA');
  }
  // Existencias que el agente no supo leer en esa vuelta: solo viajan con el aviso (sin aviso no significan nada).
  if (body.existencias_omitidas !== undefined) {
    if (body.existencias_comparadas_en === undefined) fallar();
    const omitidas = body.existencias_omitidas;
    if (!Array.isArray(omitidas) || omitidas.length > 500) fallar('LIMITE_ENTIDADES');
    if (!omitidas.every(esId)) fallar('ID_INVALIDO');
    if (new Set(omitidas).size !== omitidas.length) fallar('ID_DUPLICADO');
  }
  arreglo(body.clientes, 100, 'cli_id');
  arreglo(body.ventas, 100, 'ven_id');
  if (body.articulos !== undefined) {
    arreglo(body.articulos, 500, 'art_id');
    body.articulos.forEach((a, i) => enReferencia(`articulos[${i}]`, () => validarArticulo(a, i)));
  }
  if (body.proveedores !== undefined) {
    arreglo(body.proveedores, 500, 'prv_id');
    body.proveedores.forEach((p, i) => enReferencia(`proveedores[${i}]`, () => validarProveedor(p)));
  }
  if (body.inventario_agente !== undefined) {
    objeto(body.inventario_agente, ['version', 'recorrido_completo']);
    if (typeof body.inventario_agente.version !== 'string' || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(body.inventario_agente.version)) fallar();
    if (Object.hasOwn(body.inventario_agente, 'recorrido_completo')) validarRecorridoCompleto(body);
  }
  if (body.existencias !== undefined) {
    arreglo(body.existencias, 500, 'art_id');
    body.existencias.forEach((e, i) => enReferencia(`existencias[${i}]`, () => validarExistencia(e)));
  }
  if (body.cortes !== undefined) {
    arreglo(body.cortes, 100, 'cor_id');
    body.cortes.forEach((c, i) => enReferencia(`cortes[${i}]`, () => validarCorte(c)));
  }
  if (body.mostrador !== undefined) {
    arreglo(body.mostrador, 100, 'ven_id');
    let renglones = 0;
    body.mostrador.forEach((m, i) => {
      renglones += enReferencia(`mostrador[${i}]`, () => validarMostrador(m, i));
      if (renglones > 1000) fallar('LIMITE_ENTIDADES');
    });
  }
  if (body.traspasos !== undefined) {
    arreglo(body.traspasos, 100, 'tra_id');
    let renglones = 0;
    body.traspasos.forEach((t, i) => {
      renglones += enReferencia(`traspasos[${i}]`, () => validarTraspaso(t, i));
      if (renglones > 1000) fallar('LIMITE_ENTIDADES');
    });
  }
  // Traspasos que el agente no pudo mandar: solo su tra_id y el codigo del motivo. Un codigo desconocido no tumba el lote
  // (las ventas del mismo envio no se pueden frenar por una alerta): el repositorio lo guarda como OTRO.
  if (body.traspasos_omitidos !== undefined) {
    arreglo(body.traspasos_omitidos, 1000, 'tra_id');
    body.traspasos_omitidos.forEach((o, i) => enReferencia(`traspasos_omitidos[${i}]`, () => objeto(o, ['tra_id', 'codigo'])));
  }
  if (body.compras !== undefined) contratoCompra(() => {
    arreglo(body.compras, 100, 'com_id');
    body.compras.forEach((c, i) => enReferencia(`compras[${i}]`, () => validarCompra(c, i)));
  });
  // Como en traspasos, un codigo nuevo no frena las ventas: el repositorio lo guarda como OTRO.
  if (body.compras_omitidas !== undefined) contratoCompra(() => {
    arreglo(body.compras_omitidas, 1000, 'com_id');
    body.compras_omitidas.forEach((o, i) => enReferencia(`compras_omitidas[${i}]`, () => {
      objeto(o, ['com_id', 'codigo']);
    }));
  });
  body.clientes.forEach((c, i) => enReferencia(`clientes[${i}]`, () => {
    objeto(c, ['cli_id', 'nombre', 'telefono', 'celular', 'email', 'rfc']);
    texto(c.nombre, 250);
    for (const [campo, max] of [['telefono', 40], ['celular', 40], ['email', 254], ['rfc', 13]]) texto(c[campo], max, true);
  }));
  let lineas = 0;
  body.ventas.forEach((v, i) => {
    lineas += enReferencia(`ventas[${i}]`, () => validarVenta(v, i));
    if (lineas > 1000) fallar('LIMITE_ENTIDADES');
  });
  return body;
}

function crearLlaveSicar(repo, sucursalId, actor) {
  const keyId = randomUUID();
  const secreto = randomBytes(32).toString('hex');
  const creada = new Date().toISOString();
  repo.guardarLlave({ key_id: keyId, sucursal_id: sucursalId, secreto_hash: hashSicar(secreto), creada, actor: String(actor) });
  return { key_id: keyId, sucursal_id: sucursalId, creada, llave: `${keyId}.${secreto}` };
}

function autenticarLlaveSicar(repo, authorization) {
  const coincidencia = typeof authorization === 'string' && /^Bearer ([\da-f-]{36})\.([\da-f]{64})$/i.exec(authorization);
  if (!coincidencia) return null;
  const llave = repo.obtenerLlave(coincidencia[1]);
  const esperado = Buffer.from(llave?.secreto_hash || '0'.repeat(64), 'hex');
  const recibido = Buffer.from(hashSicar(coincidencia[2]), 'hex');
  const coincide = esperado.length === recibido.length && timingSafeEqual(esperado, recibido);
  return coincide && llave && !llave.revocada ? llave : null;
}

function crearControlSicar(reloj = Date.now) {
  const ventanas = new Map(), ocupadas = new Set();
  return {
    admitir(id) {
      const ahora = reloj();
      for (const [clave, v] of ventanas) if (ahora - v.desde >= 60000) ventanas.delete(clave);
      let ventana = ventanas.get(id);
      if (!ventana) {
        if (ventanas.size >= 10000) return false;
        ventana = { desde: ahora, cantidad: 0 };
        ventanas.set(id, ventana);
      }
      return ++ventana.cantidad <= 12;
    },
    ocupar(id) { if (ocupadas.has(id)) return false; ocupadas.add(id); return true; },
    liberar(id) { ocupadas.delete(id); },
  };
}

module.exports = { validarLoteSicar, validarSobreSicar, validarCostoInventario, validarImpuestoOriginal, crearLlaveSicar, autenticarLlaveSicar, crearControlSicar, hashSicar, UUID };
