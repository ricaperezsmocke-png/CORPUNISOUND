/**
 * API de dinero parado en inventario del Tablero del Negocio (plan 2026-12-15, tarea 4).
 *
 * Solo lectura, global: exige ver_tablero_negocio Y alcance global (ver_todas_las_sucursales), los dos del token.
 * Ningún ?sucursal_id, caja ni encabezado cambia lo que se ve: la tienda del detalle sale solo de la ruta.
 * Dinero viaja como texto de centavos; lo desconocido viaja como null, nunca como 0.
 */
const { resumirParadoCediendo } = require('./tableroParado');
const { tipoDeTienda } = require('./tableroInventario');

const ERROR_CALCULO = 'No se pudo calcular el dinero parado. Intenta de nuevo.';

function registrarRutasTableroParado(app, { obtenerSqlite, repo, obtenerSucursales, requiereLogin, permiso, global,
  reloj = () => new Date(), vigenciaMs = 60 * 60 * 1000, calcular = resumirParadoCediendo }) {
  const repositorio = () => (typeof repo === 'function' ? repo() : repo);
  const sucursales = () => (obtenerSucursales() || []).map(s => ({ id: Number(s.id), nombre: s.nombre }));
  // null identifica el resumen; los ids numéricos identifican los detalles. Solo memoria de este servidor.
  const memoria = new Map();
  const consultar = (clave, producir) => {
    const entrada = memoria.get(clave);
    const ahora = reloj();
    // También vence un cálculo en curso: uno que nunca termine no cuelga la ruta para siempre.
    if (entrada && ahora.getTime() - entrada.inicio < vigenciaMs) return entrada.promesa;
    const nueva = { inicio: ahora.getTime() };
    // Diferir el cálculo permite guardar la promesa antes de empezar, incluso si producir falla síncronamente.
    nueva.promesa = Promise.resolve().then(() => producir(ahora)).catch(error => {
      // Un cálculo reemplazado no borra la entrada que lo sustituyó.
      if (memoria.get(clave) === nueva) memoria.delete(clave);
      throw error;
    });
    memoria.set(clave, nueva);
    return nueva.promesa;
  };
  // El cálculo cede el hilo entre tiendas (las cajas siguen cobrando): las rutas son async y toda falla, síncrona o no, es 503.
  const responder = fn => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { return await fn(req, res); }
    catch (e) {
      console.error('TABLERO_PARADO_FALLO', e.message);
      if (res.headersSent) return undefined;
      return res.status(503).json({ error: ERROR_CALCULO });
    }
  };

  app.get('/api/tablero-negocio/inventario/parado', requiereLogin, permiso, global, responder(async (req, res) => {
    res.json(await consultar(null, ahora => calcular({ sqlite: obtenerSqlite(), inventario: repositorio(),
      sucursales: sucursales(), ahora, conDetalle: false })));
  }));

  // Detalle completo (sin tope: el CSV trae todo; la pantalla recorta). El id de la URL llega como texto: Number().
  app.get('/api/tablero-negocio/inventario/parado/:sucursal_id', requiereLogin, permiso, global, responder(async (req, res) => {
    const id = Number(req.params.sucursal_id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'La tienda indicada no es válida.' });
    const inventario = repositorio();
    const sucursal = sucursales().find(s => s.id === id);
    if (!sucursal || tipoDeTienda(id) === 'virtual') return res.status(404).json({ error: 'Tienda no encontrada.' });
    res.json(await consultar(id, async ahora => {
      const resumen = await calcular({ sqlite: obtenerSqlite(), inventario, sucursales: [sucursal], ahora, conDetalle: true });
      const tienda = resumen.tiendas[0];
      // Sin datos o sin historia: el detalle es desconocido (null), no una lista vacía que parezca «nada parado».
      return { fecha: resumen.fecha, calculado_en: resumen.calculado_en, ...tienda, articulos: tienda.articulos ?? null };
    }));
  }));
}

module.exports = { registrarRutasTableroParado };
