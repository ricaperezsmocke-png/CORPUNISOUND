/** Cálculo puro del tablero de gastos. No altera DB ni consulta reloj, red o persistencia. */
const { tipoDeTienda, SUCURSAL_CEDIS } = require('./tableroInventario');
const { listarCategorias } = require('./gastosCategorias');

// Victor, 2026-12-11: INNOTEC es otra razón social y no participa en el reparto del CEDIS.
const SUCURSALES_SIN_REPARTO = Object.freeze([7]);

/**
 * Hasta dos decimales efectivos, sin redondeo implícito: 1.2300 sí; 1.005 no.
 * Se interpreta el decimal escrito (incluido exponente) con BigInt, sin multiplicar floats por 100.
 * Un resultado como 0.1 + 0.2 debe llegar previamente normalizado a dos decimales, como exige el plan.
 */
function centavosDeMonto(monto) {
  const error = () => new Error('El monto debe ser finito, no negativo y tener hasta dos decimales efectivos');
  if (!['number', 'string'].includes(typeof monto) || !Number.isFinite(Number(monto)) || Number(monto) < 0) {
    throw error();
  }
  const texto = String(monto).trim();
  const partes = /^\+?(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(texto);
  if (!partes || !(partes[1] + (partes[2] || '')).length) throw error();
  const fraccion = partes[2] || '';
  const digitos = partes[1] + fraccion;
  const significativos = digitos.replace(/0+$/, '');
  if (!significativos) return 0n;
  const escala = Number(partes[3] || 0) - fraccion.length + 2 + digitos.length - significativos.length;
  if (!Number.isSafeInteger(escala) || escala < 0) throw error();
  return BigInt(significativos) * 10n ** BigInt(escala);
}

function rangoDelMes(mes) {
  if (typeof mes !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) {
    throw new Error('El mes debe tener formato AAAA-MM');
  }
  const anio = Number(mes.slice(0, 4));
  const numeroMes = Number(mes.slice(5));
  const bisiesto = anio % 4 === 0 && (anio % 100 !== 0 || anio % 400 === 0);
  const dias = [31, bisiesto ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return { desde: `${mes}-01`, hasta: `${mes}-${dias[numeroMes - 1]}` };
}

function gastosDelMes(DB, mes) {
  const { desde, hasta } = rangoDelMes(mes);
  // Las categorías desactivadas conservan el grupo de los gastos históricos.
  const categorias = new Map(listarCategorias(DB).map(c => [Number(c.id), c]));
  const porSucursal = new Map();
  for (const gasto of DB.gastos.gastos) {
    if (gasto.estatus !== 'activo' || !(gasto.fecha >= desde && gasto.fecha <= hasta)) continue;
    let centavos;
    try {
      centavos = centavosDeMonto(gasto.monto);
    } catch (e) {
      // La regla no cambia (falla cerrando); solo se dice qué gasto corregir.
      throw new Error(`Gasto ${gasto.folio ?? 's/folio'} (id ${gasto.id}) con monto ${JSON.stringify(gasto.monto)}: ${e.message}`);
    }
    const sucursalId = Number(gasto.sucursal_id);
    const hoja = categorias.get(Number(gasto.categoria_id));
    const grupoId = hoja?.categoria_padre_id == null ? null : Number(hoja.categoria_padre_id);
    const padre = grupoId === null ? null : categorias.get(grupoId);
    if (grupoId !== null && !padre) throw new Error(`Categoría padre no encontrada: ${grupoId}`);
    if (!porSucursal.has(sucursalId)) {
      porSucursal.set(sucursalId, { propios: 0n, numero: 0, ids: [], grupos: [] });
    }
    const resumen = porSucursal.get(sucursalId);
    resumen.propios += centavos;
    resumen.numero++;
    resumen.ids.push(Number(gasto.id));
    let grupo = resumen.grupos.find(g => g.grupo_id === grupoId);
    if (!grupo) {
      grupo = { grupo_id: grupoId, nombre: padre ? padre.nombre : 'Sin grupo', centavos: 0n };
      resumen.grupos.push(grupo);
    }
    grupo.centavos += centavos;
  }
  return porSucursal;
}

/**
 * Sucursales que lleva el tablero del mes: las no virtuales dadas de alta a esa fecha y cualquiera con gastos.
 * Única fuente para la lista de consultarGastosMes y para el candado de las virtuales (mesCerradoParaVirtual).
 */
function sucursalesDelMes(sucursales, porSucursal, mes) {
  const { hasta } = rangoDelMes(mes);
  const ids = new Set(sucursales.filter(s => tipoDeTienda(Number(s.id)) !== 'virtual'
    && (s.fecha_alta == null || s.fecha_alta <= hasta)).map(s => Number(s.id)));
  for (const id of porSucursal.keys()) ids.add(id);
  return [...ids].sort((a, b) => a - b);
}

function tiendasConReparto(sucursales, mes) {
  const { hasta } = rangoDelMes(mes);
  return sucursales.filter(s => {
    const id = Number(s.id);
    return tipoDeTienda(id) === 'fisica' && !SUCURSALES_SIN_REPARTO.includes(id)
      && (s.fecha_alta == null || s.fecha_alta <= hasta);
  }).map(s => Number(s.id)).sort((a, b) => a - b);
}

function repartirCedis(totalCentavos, ids) {
  if (typeof totalCentavos !== 'bigint' || totalCentavos < 0n) {
    throw new Error('El total del CEDIS debe ser BigInt no negativo');
  }
  if (!ids.length) {
    if (totalCentavos > 0n) throw new Error('No hay tiendas para repartir los gastos del CEDIS');
    return new Map();
  }
  const numero = BigInt(ids.length);
  const parte = totalCentavos / numero;
  const residuo = totalCentavos % numero;
  return new Map(ids.map((id, indice) => [id, parte + (indice === 0 ? residuo : 0n)]));
}

module.exports = {
  SUCURSAL_CEDIS, SUCURSALES_SIN_REPARTO,
  centavosDeMonto, rangoDelMes, gastosDelMes, sucursalesDelMes, tiendasConReparto, repartirCedis,
};
