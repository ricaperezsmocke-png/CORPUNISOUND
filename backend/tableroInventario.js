/**
 * Inventario a costo con IVA por tienda (plan 2026-12-04, tarea 3). Funciones puras: no leen la base ni el reloj.
 *
 * Regla fiscal confirmada en SICAR 4 real (Innotec, 2026-12-04), versión `sicar4-sin-iva-v1`:
 *   costo con IVA = costo SICAR (sin IVA) × (1 + suma de tasas trasladadas vigentes tipo Tasa / 100).
 *   Exento o tasa 0 → mismo costo. Sin ningún impuesto vigente, o con uno que no se sabe aplicar → IVA pendiente.
 *   Nunca se infiere 16%.
 * Decisión de Victor (2026-12-04): costo cero = costo faltante. Se conserva como evidencia y nunca suma $0.
 * Todo el dinero es BigInt sobre el texto; se redondea UNA vez por artículo, a centavos, mitad hacia arriba.
 */
const { fechaLocal } = require('./fechas');
const { SUCURSAL_ML } = require('./mercadolibre');

const SUCURSAL_CEDIS = 6;
const CRITERIO_SICAR4 = Object.freeze({ version: 'sicar4-sin-iva-v1', base: 'sin_iva' });
const UMBRAL_HORAS = 36;
const DECIMAL = /^(\d+)(?:\.(\d+))?$/;

// "150.125" → { n: 150125n, d: 1000n }. Lo que no sea decimal canónico no es un costo: devuelve null.
function racional(texto) {
  const m = typeof texto === 'string' ? DECIMAL.exec(texto) : null;
  if (!m) return null;
  const fraccion = m[2] || '';
  return { n: BigInt(m[1] + fraccion), d: 10n ** BigInt(fraccion.length) };
}
const positivo = r => r !== null && r.n > 0n;
// Cociente positivo redondeado al entero, mitad hacia arriba.
const redondear = (n, d) => (2n * n + d) / (2n * d);

// Suma de tasas (en %) como racional, o null si la base fiscal del artículo no se conoce.
function factorFiscal(impuestos, criterio) {
  if (!criterio || typeof criterio !== 'object') return null;
  if (criterio.base === 'con_iva') return { n: 1n, d: 1n };
  if (criterio.base !== 'sin_iva' || !Array.isArray(impuestos)) return null;
  const vigentes = impuestos.filter(i => i && i.tras === 1 && i.status === 1);
  if (!vigentes.length) return null;
  let suma = { n: 0n, d: 1n };
  for (const i of vigentes) {
    if (i.tipo_factor === 'Exento') continue;
    // Cuota u otro tipo: no hay forma confirmada de convertirlo a costo; falla cerrando.
    if (i.tipo_factor !== 'Tasa') return null;
    const tasa = racional(i.tasa);
    if (!tasa) return null;
    suma = { n: suma.n * tasa.d + tasa.n * suma.d, d: suma.d * tasa.d };
  }
  // 1 + suma/100
  return { n: 100n * suma.d + suma.n, d: 100n * suma.d };
}

/**
 * Costo unitario con IVA de un artículo. `costo` es la fila guardada (o null si el agente nunca mandó costo).
 * Devuelve estado 'disponible' con el racional en pesos, o 'sin_costo' / 'iva_pendiente' sin importe.
 */
function normalizarCostoConIva(costo, criterio) {
  const vacio = { fuente: null, importe_original: null, cero: false, unitario: null, unitario_centavos: null };
  if (!costo || costo.estado !== 'disponible') return { ...vacio, estado: 'sin_costo' };
  const promedio = racional(costo.pre_compra_prom);
  const ultima = racional(costo.precio_compra);
  const fuente = positivo(promedio) ? 'preCompraProm' : positivo(ultima) ? 'precioCompra' : null;
  if (!fuente) {
    const cero = [promedio, ultima].some(r => r !== null && r.n === 0n);
    return { ...vacio, estado: 'sin_costo', cero };
  }
  const base = fuente === 'preCompraProm' ? promedio : ultima;
  const importe_original = fuente === 'preCompraProm' ? costo.pre_compra_prom : costo.precio_compra;
  const factor = factorFiscal(costo.impuestos, criterio);
  if (!factor) return { ...vacio, estado: 'iva_pendiente', fuente, importe_original };
  const unitario = { n: base.n * factor.n, d: base.d * factor.d };
  return { estado: 'disponible', fuente, importe_original, cero: false, unitario,
    unitario_centavos: redondear(unitario.n * 100n, unitario.d).toString() };
}

function valuarArticulo(fila, criterio) {
  const cantidad = BigInt(fila.existencia_diezmilesimas);
  const nada = { valor_centavos: null, fuente: null, unitario_centavos: null, cero: false };
  if (cantidad < 0n) return { ...nada, estado: 'negativo' };
  if (cantidad === 0n) return { ...nada, estado: 'cero' };
  const costo = fila.costo_estado ? { estado: fila.costo_estado, pre_compra_prom: fila.pre_compra_prom,
    precio_compra: fila.precio_compra, impuestos: fila.impuestos } : null;
  const c = normalizarCostoConIva(costo, criterio);
  if (c.estado !== 'disponible') {
    return { ...nada, estado: c.estado, fuente: c.fuente, cero: c.cero, costo_recibido: costo !== null };
  }
  // pesos = unitario × cantidad / 10^4; centavos = × 100. Un solo redondeo por artículo.
  const valor = redondear(c.unitario.n * cantidad * 100n, c.unitario.d * 10000n);
  return { estado: 'valuado', valor_centavos: valor.toString(), fuente: c.fuente, unitario_centavos: c.unitario_centavos,
    cero: false, costo_recibido: true };
}

// La captura nunca es posterior a la recepción: un reloj de tienda adelantado no rejuvenece el dato.
function momento(capturado, recibido) {
  if (!capturado) return null;
  if (!recibido) return capturado;
  return Date.parse(capturado) <= Date.parse(recibido) ? capturado : recibido;
}
const menor = (a, b) => (a === null ? b : b === null ? a : (Date.parse(b) < Date.parse(a) ? b : a));
const mayor = (a, b) => (a === null ? b : b === null ? a : (Date.parse(b) > Date.parse(a) ? b : a));

function tipoDeTienda(id) {
  if (id === SUCURSAL_ML) return 'virtual';
  return id === SUCURSAL_CEDIS ? 'cedis' : 'fisica';
}

const ordenDepartamento = (a, b) => {
  if (a.departamento === null) return b.departamento === null ? 0 : 1;
  if (b.departamento === null) return -1;
  return a.departamento.localeCompare(b.departamento, 'es') || (a.departamento < b.departamento ? -1 : 1);
};

/**
 * Vuelta completa de existencias (revisión 2026-12-09). Lo que llegó no prueba que llegó todo: solo el marcador
 * `recorrido_completo` del agente lo afirma. Su inicio vale lo más antiguo entre el reloj de la tienda y la recepción
 * en el servidor: un reloj adelantado no rejuvenece la vuelta. Sin marcador → null (nunca se supone completa).
 */
function vueltaDe(agente) {
  const iniciado = agente?.recorrido_iniciado_en ?? null;
  const recibido = agente?.recorrido_recibido_en ?? null;
  if (!iniciado || !recibido || !Number.isFinite(Date.parse(iniciado)) || !Number.isFinite(Date.parse(recibido))) return null;
  if (!Number.isSafeInteger(agente.recorrido_articulos) || agente.recorrido_articulos < 0) return null;
  // Bajas legítimas dentro de la vuelta: el artículo llegó con existencia en ella (previo >= inicio) y después se dio de baja.
  // Una baja de algo que no llegó en la vuelta, o que nunca existió, no rellena el conteo.
  const inicio = Date.parse(iniciado);
  const enVuelta = x => !!x && Number.isFinite(Date.parse(x)) && Date.parse(x) >= inicio;
  const bajas = (Array.isArray(agente.bajas) ? agente.bajas : [])
    .filter(b => enVuelta(b?.previo_capturado_en) && enVuelta(b?.capturado_en)).length;
  return { iniciado, desde: momento(iniciado, recibido), articulos: agente.recorrido_articulos, bajas };
}

function resumirTienda(sucursal, filas, agente, ahora, criterio) {
  const id = Number(sucursal.id);
  const vuelta = vueltaDe(agente);
  const base = { sucursal_id: id, nombre: sucursal.nombre ?? null, tipo: tipoDeTienda(id),
    agente: { version: agente?.version ?? null, costos_recibidos_en: agente?.costos_recibidos_en ?? null } };
  if (!filas.length) {
    return { ...base, estado: 'sin_datos', motivos: ['sin_datos'], piezas_diezmilesimas: null, articulos_positivos: null,
      negativos: null, sin_costo: null, costo_cero: null, iva_pendiente: null, sin_catalogo: null, costo_no_recibido: null,
      subtotal_centavos: null, total_centavos: null,
      frescura: { capturado_desde: null, capturado_hasta: null, recibido_hasta: null, costo_desde: null, sin_confirmar: null,
        vieja: null, umbral_horas: UMBRAL_HORAS, recorrido_desde: vuelta?.desde ?? null, recorrido_articulos: vuelta?.articulos ?? null,
        fuera_del_recorrido: null },
      departamentos: [] };
  }
  const c = { piezas: 0n, positivos: 0, negativos: 0, sinCosto: 0, cero: 0, iva: 0, sinCatalogo: 0, noRecibido: 0, subtotal: 0n,
    sinConfirmar: 0, fuera: 0, enVuelta: 0 };
  // Ambas fechas salen del reloj de la tienda: comparar captura contra inicio de vuelta no depende de su desfase.
  const dentroDeVuelta = f => vuelta !== null && !!f.confirmado_capturado_en
    && Date.parse(f.confirmado_capturado_en) >= Date.parse(vuelta.iniciado);
  let capturadoDesde = null, capturadoHasta = null, recibidoHasta = null, costoDesde = null;
  const deptos = new Map();
  for (const f of filas) {
    const confirmado = momento(f.confirmado_capturado_en, f.confirmado_recibido_en);
    if (confirmado === null) c.sinConfirmar++;
    else { capturadoDesde = menor(capturadoDesde, confirmado); capturadoHasta = mayor(capturadoHasta, confirmado); }
    const enVuelta = dentroDeVuelta(f);
    if (enVuelta) c.enVuelta++;
    // Fuera de la última vuelta completa (también en 0 o negativa): el agente no la volvió a mandar; su cantidad real no
    // está confirmada y hoy podría ser positiva.
    if (vuelta !== null && confirmado !== null && !enVuelta) {
      c.fuera++;
      c.sinConfirmar++;
    }
    recibidoHasta = mayor(recibidoHasta, f.confirmado_recibido_en ?? f.actualizado_en ?? null);
    const v = valuarArticulo(f, criterio);
    const departamento = f.departamento ?? null;
    if (!deptos.has(departamento)) {
      deptos.set(departamento, { departamento, piezas: 0n, articulos_positivos: 0, negativos: 0, sin_costo: 0, iva_pendiente: 0,
        subtotal: 0n });
    }
    const d = deptos.get(departamento);
    if (v.estado === 'negativo') { c.negativos++; d.negativos++; continue; }
    if (v.estado === 'cero') continue;
    const cantidad = BigInt(f.existencia_diezmilesimas);
    c.piezas += cantidad; d.piezas += cantidad;
    c.positivos++; d.articulos_positivos++;
    if (!f.en_catalogo) c.sinCatalogo++;
    if (!v.costo_recibido) c.noRecibido++;
    if (v.estado === 'sin_costo') { c.sinCosto++; d.sin_costo++; if (v.cero) c.cero++; continue; }
    if (v.estado === 'iva_pendiente') { c.iva++; d.iva_pendiente++; continue; }
    c.subtotal += BigInt(v.valor_centavos); d.subtotal += BigInt(v.valor_centavos);
    const costo = momento(f.costo_capturado_en, f.costo_recibido_en) ?? f.costo_recibido_en ?? null;
    costoDesde = menor(costoDesde, costo);
  }
  const limite = ahora.getTime() - UMBRAL_HORAS * 3600 * 1000;
  const vieja = c.sinConfirmar > 0 || (capturadoDesde !== null && Date.parse(capturadoDesde) < limite)
    || (costoDesde !== null && Date.parse(costoDesde) < limite) || (vuelta !== null && Date.parse(vuelta.desde) < limite);
  // Sin vuelta declarada, o con menos artículos guardados de los que el agente dice haber mandado en ella.
  const recorridoIncompleto = vuelta === null || c.enVuelta + vuelta.bajas < vuelta.articulos;
  const motivos = [];
  if (recorridoIncompleto) motivos.push('recorrido_incompleto');
  if (c.noRecibido > 0) motivos.push('agente_sin_costos');
  if (c.sinCosto > 0) motivos.push('sin_costo');
  if (c.iva > 0) motivos.push('iva_pendiente');
  if (c.sinConfirmar > 0) motivos.push('sin_confirmar');
  if (vieja) motivos.push('vieja');
  if (c.sinCatalogo > 0) motivos.push('sin_catalogo');
  if (c.negativos > 0) motivos.push('negativos');
  const definitivo = c.sinCosto === 0 && c.iva === 0 && !vieja && !recorridoIncompleto && !!criterio;
  return { ...base, estado: definitivo ? 'valuado' : 'pendiente', motivos,
    piezas_diezmilesimas: c.piezas.toString(), articulos_positivos: c.positivos, negativos: c.negativos, sin_costo: c.sinCosto,
    costo_cero: c.cero, iva_pendiente: c.iva, sin_catalogo: c.sinCatalogo, costo_no_recibido: c.noRecibido,
    subtotal_centavos: c.subtotal.toString(), total_centavos: definitivo ? c.subtotal.toString() : null,
    frescura: { capturado_desde: capturadoDesde, capturado_hasta: capturadoHasta, recibido_hasta: recibidoHasta,
      costo_desde: costoDesde, sin_confirmar: c.sinConfirmar, vieja, umbral_horas: UMBRAL_HORAS,
      recorrido_desde: vuelta?.desde ?? null, recorrido_articulos: vuelta?.articulos ?? null, fuera_del_recorrido: c.fuera },
    departamentos: [...deptos.values()].map(d => ({ departamento: d.departamento, piezas_diezmilesimas: d.piezas.toString(),
      articulos_positivos: d.articulos_positivos, negativos: d.negativos, sin_costo: d.sin_costo, iva_pendiente: d.iva_pendiente,
      subtotal_centavos: d.subtotal.toString() })).sort(ordenDepartamento) };
}

/**
 * Resumen de todas las tiendas del catálogo del negocio (no solo las que tienen agente). MercadoLibre va aparte:
 * no tiene inventario físico propio. El total del negocio solo existe si TODAS las tiendas físicas y CEDIS están valuadas.
 */
function resumirInventario({ sucursales, filas, agentes = [], ahora, criterioConfirmado }) {
  const porTienda = new Map();
  for (const f of filas) {
    const id = Number(f.sucursal_id);
    if (!porTienda.has(id)) porTienda.set(id, []);
    porTienda.get(id).push(f);
  }
  const agentePor = new Map(agentes.map(a => [Number(a.sucursal_id), a]));
  const todas = [...sucursales].sort((a, b) => Number(a.id) - Number(b.id))
    .map(s => resumirTienda(s, porTienda.get(Number(s.id)) || [], agentePor.get(Number(s.id)), ahora, criterioConfirmado));
  const tiendas = todas.filter(t => t.tipo !== 'virtual');
  const virtuales = todas.filter(t => t.tipo === 'virtual')
    .map(t => ({ sucursal_id: t.sucursal_id, nombre: t.nombre, tipo: t.tipo, nota: 'Virtual; inventario en tiendas' }));
  const conDatos = tiendas.filter(t => t.estado !== 'sin_datos');
  const suma = campo => conDatos.reduce((n, t) => n + BigInt(t[campo]), 0n).toString();
  const pendientes = tiendas.filter(t => t.total_centavos === null).map(t => t.sucursal_id);
  const completo = tiendas.length > 0 && pendientes.length === 0;
  return {
    fecha: fechaLocal(ahora), calculado_en: ahora.toISOString(), criterio: criterioConfirmado?.version ?? null,
    umbral_horas: UMBRAL_HORAS, tiendas, virtuales,
    total: { total_centavos: completo ? suma('total_centavos') : null, subtotal_centavos: conDatos.length ? suma('subtotal_centavos') : null,
      piezas_diezmilesimas: conDatos.length ? suma('piezas_diezmilesimas') : null, completo, pendientes,
      tiendas_con_datos: conDatos.length, tiendas_incluidas: tiendas.length },
  };
}

module.exports = { normalizarCostoConIva, valuarArticulo, resumirInventario, CRITERIO_SICAR4, UMBRAL_HORAS, SUCURSAL_CEDIS,
  tipoDeTienda };
