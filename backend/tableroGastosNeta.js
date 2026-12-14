/** Composición de gastos, cierres y ventas. Separada para evitar el ciclo gastos -> cierres -> gastos. */
const { gastosDelMes, rangoDelMes, sucursalesDelMes, tiendasConReparto, repartirCedis, SUCURSAL_CEDIS } = require('./tableroGastos');
const { estadoCierre } = require('./tableroGastosCierres');
const { tipoDeTienda } = require('./tableroInventario');
const { fechaLocal } = require('./fechas');

const ROTULO_NETA = 'Utilidad neta (con IVA en ventas y costo)';
const AVISO_GASTOS = 'Los gastos van tal como se capturaron (con o sin IVA según el comprobante).';

function consultarGastosMes(DB, { mes, ahora }) {
  rangoDelMes(mes);
  if (!(ahora instanceof Date) || !Number.isFinite(ahora.getTime())) throw new Error('La fecha de consulta no es válida');
  const mesActual = fechaLocal(ahora).slice(0, 7);
  const cierrePermitido = mes < mesActual;
  const sucursales = DB.pos.sucursales;
  const porSucursal = gastosDelMes(DB, mes);
  const idsReparto = tiendasConReparto(sucursales, mes);
  const reparto = repartirCedis(porSucursal.get(SUCURSAL_CEDIS)?.propios ?? 0n, idsReparto);
  const catalogo = new Map(sucursales.map(s => [Number(s.id), s]));

  function fila(id) {
    const gastos = porSucursal.get(id);
    const { estado, ultimo } = estadoCierre(DB, id, mes);
    return {
      sucursal_id: id, nombre: catalogo.get(id)?.nombre ?? null, tipo: tipoDeTienda(id),
      recibe_reparto: reparto.has(id), propios_centavos: (gastos?.propios ?? 0n).toString(),
      parte_cedis_centavos: (reparto.get(id) ?? 0n).toString(),
      grupos: (gastos?.grupos ?? []).map(g => ({ ...g, centavos: g.centavos.toString() })),
      numero_gastos: gastos?.numero ?? 0,
      cierre: { estado, por: ultimo?.usuario ?? null, en: ultimo?.fecha_hora ?? null, motivo: ultimo?.motivo ?? null },
    };
  }

  const tiendas = sucursalesDelMes(sucursales, porSucursal, mes).map(fila);
  // D-C7: las virtuales aportan gasto al total, pero no requieren un cierre que T3 prohíbe.
  const pendientes = tiendas.filter(t => t.tipo !== 'virtual' && (!cierrePermitido || t.cierre.estado !== 'cerrado'))
    .map(t => t.sucursal_id);
  const total = [...porSucursal.values()].reduce((suma, g) => suma + g.propios, 0n);
  return {
    mes, parcial: mes === mesActual, cierre_permitido: cierrePermitido, tiendas,
    cedis: { ...(tiendas.find(t => t.sucursal_id === SUCURSAL_CEDIS) ?? fila(SUCURSAL_CEDIS)), repartido_entre: idsReparto },
    total: { gastos_centavos: total.toString(), estado_cierres: cierrePermitido && !pendientes.length ? 'completo' : 'pendiente', pendientes },
  };
}

// Los argumentos de cierre son los valores de cierre.estado, no los eventos de la bitácora.
function estadoGastosTienda({ cierreTienda, cierreCedis, recibeReparto }) {
  return cierreTienda === 'cerrado' && (!recibeReparto || cierreCedis === 'cerrado') ? 'cerrados' : 'pendiente';
}

function salidaNeta(estado, centavos = null) {
  return { estado, utilidad_neta_centavos: centavos === null ? null : centavos.toString(), rotulo: ROTULO_NETA };
}

// gastos es el ResumenGastos completo: conserva la dependencia del CEDIS y la prohibición de cerrar el mes en curso.
function utilidadNetaTienda({ tienda, utilidad, gastos }) {
  const id = Number(tienda.sucursal_id);
  if (tipoDeTienda(id) !== 'fisica') return salidaNeta('no_aplica');
  if (tienda.estado !== 'con_datos') return salidaNeta('sin_datos');
  const fila = gastos.tiendas.find(t => Number(t.sucursal_id) === id);
  const cerrados = fila && estadoGastosTienda({
    cierreTienda: fila.cierre.estado, cierreCedis: gastos.cedis.cierre.estado, recibeReparto: fila.recibe_reparto,
  }) === 'cerrados';
  if (!gastos.cierre_permitido || !cerrados) return salidaNeta('pendiente_gastos');
  let bruta;
  if (utilidad?.estado === 'sin_ventas') bruta = 0n; // D-C6: solo con datos de ventas comprobados.
  else if (utilidad?.estado === 'completa' && utilidad.utilidad_centavos != null) bruta = BigInt(utilidad.utilidad_centavos);
  else return salidaNeta('pendiente_costos');
  return salidaNeta('completa', bruta - BigInt(fila.propios_centavos) - BigInt(fila.parte_cedis_centavos));
}

function netaTotal(total, gastos) {
  // tiendas_sin_datos (tableroVentas.resumirTotal): con una sola tienda sin ventas SICAR el total no se puede conocer.
  const faltanVentas = Array.isArray(total.tiendas_sin_datos) && total.tiendas_sin_datos.length > 0;
  if (total.utilidad?.estado === 'sin_datos' || faltanVentas) return salidaNeta('sin_datos');
  if (!gastos.cierre_permitido || gastos.total.estado_cierres !== 'completo') return salidaNeta('pendiente_gastos');
  if (total.utilidad?.estado !== 'completa' || total.utilidad.utilidad_centavos == null) return salidaNeta('pendiente_costos');
  // D-C7: se resta el gasto original una sola vez; nunca se suman de nuevo las partes repartidas.
  return salidaNeta('completa', BigInt(total.utilidad.utilidad_centavos) - BigInt(gastos.total.gastos_centavos));
}

function agregarUtilidadNeta(resumenVentas, resumenGastos) {
  return {
    ...resumenVentas, gastos: resumenGastos,
    tiendas: resumenVentas.tiendas.map(tienda => ({
      ...tienda, neta: utilidadNetaTienda({ tienda, utilidad: tienda.utilidad, gastos: resumenGastos }),
    })),
    total: resumenVentas.total === null ? null : { ...resumenVentas.total, neta: netaTotal(resumenVentas.total, resumenGastos) },
  };
}

// Si los gastos no se pueden leer (p. ej. un monto mal capturado), las ventas se muestran igual y la neta queda pendiente.
function agregarUtilidadNetaSinGastos(resumenVentas, error) {
  const sinCierre = { cierre_permitido: false, tiendas: [], cedis: { cierre: { estado: 'abierto' } },
    total: { estado_cierres: 'pendiente' } };
  return { ...agregarUtilidadNeta(resumenVentas, sinCierre), gastos: { error } };
}

module.exports = {
  consultarGastosMes, estadoGastosTienda, utilidadNetaTienda, agregarUtilidadNeta, agregarUtilidadNetaSinGastos,
  ROTULO_NETA, AVISO_GASTOS,
};
