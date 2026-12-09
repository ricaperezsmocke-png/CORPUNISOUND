/**
 * Fotos diarias y cierres mensuales del inventario a costo (plan 2026-12-04, tarea 4).
 *
 * - Una fila por día local de Chiapas y tienda (físicas + CEDIS; MercadoLibre no tiene inventario propio).
 *   La del día de hoy es provisional y se actualiza; la de un día anterior ya no se toca (solo se escribe "hoy").
 * - El último día del mes, además, se guarda el detalle por artículo como cierre del mes. Si el servidor estuvo apagado
 *   ese día, no hay cierre: nunca se reconstruye con datos del mes siguiente.
 * - El temporizador no depende de las PCs de tienda (apagan a las 18:00) y se suspende durante mantenimiento/restauración.
 */
const { createHash } = require('node:crypto');
const { resumirInventario, valuarArticulo } = require('./tableroInventario');
const { fechaLocal } = require('./fechas');

function esUltimoDiaDelMes(fecha) {
  const [anio, mes, dia] = fecha.split('-').map(Number);
  return new Date(Date.UTC(anio, mes - 1, dia + 1)).getUTCMonth() !== mes - 1;
}

const momento = (capturado, recibido) => {
  if (!capturado) return null;
  if (!recibido) return capturado;
  return Date.parse(capturado) <= Date.parse(recibido) ? capturado : recibido;
};

function filaFoto(fecha, t, criterio, calculadoEn) {
  const datos = { fecha, sucursal_id: t.sucursal_id, estado: t.estado, piezas_diezmilesimas: t.piezas_diezmilesimas,
    articulos_positivos: t.articulos_positivos, negativos: t.negativos, sin_costo: t.sin_costo, costo_cero: t.costo_cero,
    iva_pendiente: t.iva_pendiente, sin_catalogo: t.sin_catalogo, sin_confirmar: t.frescura.sin_confirmar,
    subtotal_centavos: t.subtotal_centavos, total_centavos: t.total_centavos, capturado_desde: t.frescura.capturado_desde,
    capturado_hasta: t.frescura.capturado_hasta, recibido_hasta: t.frescura.recibido_hasta, costo_desde: t.frescura.costo_desde,
    agente_version: t.agente.version, motivos: JSON.stringify(t.motivos), criterio,
    departamentos: JSON.stringify(t.departamentos) };
  const firma = createHash('sha256').update(JSON.stringify(datos)).digest('hex');
  return { ...datos, firma, calculado_en: calculadoEn };
}

function filasCierre(mes, filas, criterio, calculadoEn) {
  return filas.map(f => {
    const v = valuarArticulo(f, criterio);
    return { mes, sucursal_id: Number(f.sucursal_id), art_id: f.art_id, cantidad_diezmilesimas: String(f.existencia_diezmilesimas),
      departamento: f.departamento ?? null, clave: f.clave ?? null, descripcion: f.descripcion ?? null,
      costo_estado: f.costo_estado ?? null, pre_compra_prom: f.pre_compra_prom ?? null, precio_compra: f.precio_compra ?? null,
      impuestos: f.impuestos === null || f.impuestos === undefined ? null : JSON.stringify(f.impuestos),
      fuente: v.fuente, costo_unitario_centavos: v.unitario_centavos, valor_centavos: v.valor_centavos, estado: v.estado,
      capturado_en: momento(f.confirmado_capturado_en, f.confirmado_recibido_en),
      recibido_en: f.confirmado_recibido_en ?? f.actualizado_en ?? null,
      costo_capturado_en: momento(f.costo_capturado_en, f.costo_recibido_en), criterio: criterio?.version ?? null,
      calculado_en: calculadoEn };
  });
}

/** Una captura completa en UNA transacción: fotos de hoy de todas las tiendas y, si toca, el cierre del mes. */
function capturarFotoInventario({ repo, sucursales, ahora, criterioConfirmado }) {
  return repo.transaccion(() => {
    const filas = repo.leerBaseInventario();
    const resumen = resumirInventario({ sucursales, filas, agentes: repo.leerAgentes(), ahora, criterioConfirmado });
    const calculadoEn = ahora.toISOString();
    const criterio = criterioConfirmado?.version ?? null;
    for (const t of resumen.tiendas) repo.guardarFoto(filaFoto(resumen.fecha, t, criterio, calculadoEn));
    let cierres = 0;
    if (esUltimoDiaDelMes(resumen.fecha)) {
      const mes = resumen.fecha.slice(0, 7);
      for (const t of resumen.tiendas) {
        const propias = filas.filter(f => Number(f.sucursal_id) === t.sucursal_id);
        repo.reemplazarCierre(mes, t.sucursal_id, filasCierre(mes, propias, criterioConfirmado, calculadoEn));
        cierres += propias.length;
      }
    }
    return { fecha: resumen.fecha, tiendas: resumen.tiendas.length, cierres };
  }).immediate();
}

/**
 * Envuelve la captura: lee el repositorio y las tiendas en cada vuelta (tras una restauración usa la base vigente)
 * y solo recalcula si algo cambió, si cambió el día o si pasó media hora (la frescura de 36 h depende del reloj).
 */
function crearCapturador({ repo, sucursales, criterio, reloj = () => new Date(), capturar = capturarFotoInventario,
  recalcularCada = 30 * 60 * 1000 }) {
  let anterior = null, ultima = 0;
  return () => {
    const ahora = reloj();
    const r = repo();
    const lista = sucursales() || [];
    const marca = [r.marcaInventario(), fechaLocal(ahora), criterio?.version ?? '',
      JSON.stringify(lista.map(s => [s.id, s.nombre]))].join('#');
    if (marca === anterior && ahora.getTime() - ultima < recalcularCada) return null;
    const resultado = capturar({ repo: r, sucursales: lista, ahora, criterioConfirmado: criterio });
    anterior = marca;
    ultima = ahora.getTime();
    return resultado;
  };
}

let instalado = null;
function iniciarFotosInventario({ capturar, mantenimiento, programar = setTimeout, cancelar = clearTimeout, intervalo = 60000,
  esperaInicial = 5000, avisar = e => console.error('INVENTARIO_FOTO_FALLO', e.message) }) {
  if (instalado) return instalado;
  let temporizador = null, detenido = false, ejecutando = false;
  const siguiente = ms => {
    if (detenido) return;
    temporizador = programar(vuelta, ms);
    temporizador?.unref?.();
  };
  function vuelta() {
    if (detenido || ejecutando) return;
    ejecutando = true;
    try {
      if (!mantenimiento?.estaActivo?.()) capturar();
    } catch (e) { avisar(e); }
    ejecutando = false;
    siguiente(intervalo);
  }
  const detener = () => {
    if (detenido) return;
    detenido = true;
    cancelar(temporizador);
    if (instalado === detener) instalado = null;
  };
  instalado = detener;
  siguiente(esperaInicial);
  return detener;
}

/** Diferencia contra el cierre del mes anterior; sin base comparable no hay número inventado. */
function compararConCierre(actual, cierre) {
  const no = motivo => ({ disponible: false, motivo });
  if (!cierre) return no('sin_cierre');
  if (actual?.total_centavos === null || actual?.total_centavos === undefined) return no('actual_incompleto');
  if (cierre.total_centavos === null || cierre.total_centavos === undefined) return no('cierre_incompleto');
  if ((actual.criterio ?? null) !== (cierre.criterio ?? null)) return no('criterio_distinto');
  const hoy = BigInt(actual.total_centavos), antes = BigInt(cierre.total_centavos);
  const diferencia = hoy - antes;
  let porcentaje = null;
  if (antes > 0n) {
    const negativo = diferencia < 0n;
    const absoluto = negativo ? -diferencia : diferencia;
    const decimas = (absoluto * 2000n + antes) / (2n * antes); // décimas de punto, mitad hacia arriba
    porcentaje = `${negativo && decimas > 0n ? '-' : ''}${decimas / 10n}.${decimas % 10n}`;
  }
  return { disponible: true, fecha: cierre.fecha, calculado_en: cierre.calculado_en ?? null,
    anterior_centavos: antes.toString(), diferencia_centavos: diferencia.toString(), porcentaje };
}

function sumarDia(fecha, dias) {
  const [a, m, d] = fecha.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + dias)).toISOString().slice(0, 10);
}

/** Serie diaria por tienda con huecos explícitos (null): un día sin foto no se dibuja como cero. */
function leerHistorialConHuecos(repo, { desde, hasta }) {
  const fotos = repo.leerHistorial({ desde, hasta });
  const fechas = [];
  for (let f = desde; f <= hasta; f = sumarDia(f, 1)) fechas.push(f);
  const indice = new Map(fechas.map((f, i) => [f, i]));
  const series = new Map();
  for (const foto of fotos) {
    if (!series.has(foto.sucursal_id)) series.set(foto.sucursal_id, { sucursal_id: foto.sucursal_id, puntos: fechas.map(() => null) });
    series.get(foto.sucursal_id).puntos[indice.get(foto.fecha)] = {
      estado: foto.estado, total_centavos: foto.total_centavos, subtotal_centavos: foto.subtotal_centavos,
      piezas_diezmilesimas: foto.piezas_diezmilesimas, articulos_positivos: foto.articulos_positivos, sin_costo: foto.sin_costo,
      iva_pendiente: foto.iva_pendiente,
      motivos: foto.motivos, capturado_desde: foto.capturado_desde, capturado_hasta: foto.capturado_hasta,
      calculado_en: foto.calculado_en, criterio: foto.criterio };
  }
  return { fechas, series: [...series.values()].sort((a, b) => a.sucursal_id - b.sucursal_id) };
}

module.exports = { capturarFotoInventario, iniciarFotosInventario, crearCapturador, compararConCierre, esUltimoDiaDelMes,
  leerHistorialConHuecos, sumarDia };
