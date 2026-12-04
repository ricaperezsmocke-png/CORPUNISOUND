/**
 * API del inventario a costo del Tablero del Negocio (plan 2026-12-04, tarea 6).
 *
 * Solo lectura, global: exige ver_tablero_negocio Y alcance global (ver_todas_las_sucursales), los dos del token.
 * Ningún ?sucursal_id ni encabezado cambia lo que se ve. Consultar no crea ni reescribe fotos.
 * Dinero y piezas viajan como texto exacto (centavos y diezmilésimas); lo desconocido viaja como null, nunca como 0.
 */
const { resumirInventario, CRITERIO_SICAR4, tipoDeTienda } = require('./tableroInventario');
const { compararConCierre, leerHistorialConHuecos, sumarDia } = require('./tableroInventarioFotos');
const { fechaLocal } = require('./fechas');

const MAX_DIAS = 366;
const DIAS_POR_DEFECTO = 30;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const fechaValida = valor => typeof valor === 'string' && FECHA.test(valor)
  && new Date(`${valor}T00:00:00Z`).toISOString().slice(0, 10) === valor;
const diasEntre = (desde, hasta) => Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86400000);

function compararTotal(tiendas, fotosCierre, criterio) {
  const porTienda = new Map(fotosCierre.map(f => [Number(f.sucursal_id), f]));
  const actual = tiendas.every(t => t.total_centavos !== null)
    ? { total_centavos: tiendas.reduce((n, t) => n + BigInt(t.total_centavos), 0n).toString(), criterio } : { total_centavos: null, criterio };
  if (!fotosCierre.length) return compararConCierre(actual, null);
  // Misma cobertura o nada: si una tienda no tuvo foto de cierre, la suma anterior no es comparable.
  const anteriores = tiendas.map(t => porTienda.get(t.sucursal_id));
  if (anteriores.some(f => !f)) return { disponible: false, motivo: 'cobertura_distinta' };
  const incompleto = anteriores.some(f => f.total_centavos === null);
  const criterios = new Set(anteriores.map(f => f.criterio ?? null));
  const cierre = { fecha: anteriores[0].fecha, calculado_en: anteriores.map(f => f.calculado_en).sort()[0] ?? null,
    criterio: criterios.size === 1 ? [...criterios][0] : '__mezcla__',
    total_centavos: incompleto ? null : anteriores.reduce((n, f) => n + BigInt(f.total_centavos), 0n).toString() };
  return compararConCierre(actual, cierre);
}

function registrarRutasTableroInventario(app, { repo, obtenerSucursales, requiereLogin, permiso, global, reloj = () => new Date(),
  criterio = CRITERIO_SICAR4 }) {
  const repositorio = () => (typeof repo === 'function' ? repo() : repo);
  const fisicasYVirtuales = () => (obtenerSucursales() || []).map(s => ({ id: Number(s.id), nombre: s.nombre }));
  const responder = fn => (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { return fn(req, res); }
    catch (e) {
      console.error('TABLERO_INVENTARIO_FALLO', e.message);
      return res.status(503).json({ error: 'No se pudo leer el inventario. Intenta de nuevo.' });
    }
  };

  app.get('/api/tablero-negocio/inventario', requiereLogin, permiso, global, responder((req, res) => {
    const r = repositorio();
    const ahora = reloj();
    const resumen = resumirInventario({ sucursales: fisicasYVirtuales(), filas: r.leerBaseInventario(), agentes: r.leerAgentes(),
      ahora, criterioConfirmado: criterio });
    const fechaCierre = sumarDia(`${resumen.fecha.slice(0, 7)}-01`, -1);
    const fotosCierre = r.leerFotosDelDia(fechaCierre);
    const porTienda = new Map(fotosCierre.map(f => [Number(f.sucursal_id), f]));
    const tiendas = resumen.tiendas.map(t => ({ ...t,
      comparacion: compararConCierre({ total_centavos: t.total_centavos, criterio: resumen.criterio }, porTienda.get(t.sucursal_id) ?? null) }));
    res.json({ ...resumen, consultado_en: ahora.toISOString(), tiendas,
      cierre_anterior: { fecha: fechaCierre, tiendas_con_foto: fotosCierre.length },
      total: { ...resumen.total, comparacion: compararTotal(resumen.tiendas, fotosCierre, resumen.criterio) } });
  }));

  app.get('/api/tablero-negocio/inventario/historial', requiereLogin, permiso, global, responder((req, res) => {
    const { desde: d, hasta: h } = req.query;
    let desde = d, hasta = h;
    if (d === undefined && h === undefined) {
      hasta = fechaLocal(reloj());
      desde = sumarDia(hasta, -(DIAS_POR_DEFECTO - 1));
    }
    if (!fechaValida(desde) || !fechaValida(hasta)) return res.status(400).json({ error: 'Indica desde y hasta como AAAA-MM-DD.' });
    if (desde > hasta) return res.status(400).json({ error: 'La fecha inicial es posterior a la final.' });
    if (diasEntre(desde, hasta) + 1 > MAX_DIAS) return res.status(400).json({ error: `El rango máximo es de ${MAX_DIAS} días.` });
    const tiendas = fisicasYVirtuales().sort((a, b) => a.id - b.id);
    const historial = leerHistorialConHuecos(repositorio(), { desde, hasta });
    const incluidas = new Set(tiendas.filter(t => tipoDeTienda(t.id) !== 'virtual').map(t => t.id));
    const series = historial.series.filter(s => incluidas.has(s.sucursal_id));
    // Total del día solo con foto valuada de TODAS las tiendas incluidas; el subtotal conocido va aparte.
    const total = historial.fechas.map((fecha, i) => {
      const puntos = [...incluidas].map(id => series.find(s => s.sucursal_id === id)?.puntos[i] ?? null);
      const conFoto = puntos.filter(Boolean);
      if (!conFoto.length) return null;
      const completo = puntos.every(p => p && p.total_centavos !== null);
      const subtotales = conFoto.filter(p => p.subtotal_centavos !== null);
      return { total_centavos: completo ? puntos.reduce((n, p) => n + BigInt(p.total_centavos), 0n).toString() : null,
        subtotal_centavos: subtotales.length ? subtotales.reduce((n, p) => n + BigInt(p.subtotal_centavos), 0n).toString() : null,
        tiendas_con_foto: conFoto.length, tiendas_incluidas: incluidas.size };
    });
    res.json({ desde, hasta, fechas: historial.fechas, tiendas: tiendas.filter(t => incluidas.has(t.id))
      .map(t => ({ sucursal_id: t.id, nombre: t.nombre, tipo: tipoDeTienda(t.id) })), series, total: { puntos: total } });
  }));
}

module.exports = { registrarRutasTableroInventario };
