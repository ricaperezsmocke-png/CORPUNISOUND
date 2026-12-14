/**
 * API de gastos y cierre de mes del Tablero del Negocio (plan 2026-12-11, tarea 7).
 *
 * Consulta: ver_tablero_negocio + alcance global. Cierre y reapertura: cerrar_gastos_mes + ver_tablero_negocio + alcance global.
 * Todo sale del token: ningún ?sucursal_id ni campo del cuerpo concede alcance, y quien cierra es el usuario del token.
 * No depende de SICAR: se registra antes del bloque que responde 503 al resto de /api/tablero-negocio.
 * Las reglas viven en tableroGastosCierres.js; si una falla no se escribe nada, y guardar(DB) solo corre tras el éxito.
 * Como se registran antes del bloqueo general de mantenimiento (server.js), las escrituras revisan mantenimiento aquí.
 */
const { consultarGastosMes } = require('./tableroGastosNeta');
const { cerrarGastosMes, reabrirGastosMes, historialCierres } = require('./tableroGastosCierres');
const { fechaLocal } = require('./fechas');

const RUTA = '/api/tablero-negocio/gastos';
// Lista de lo permitido: AAAA-MM con año 1900–2999 y mes 01–12; nada de arreglos ni objetos.
const MES = /^(19|2\d)\d{2}-(0[1-9]|1[0-2])$/;
const mesValido = valor => typeof valor === 'string' && MES.test(valor);
// Entero positivo como número o como texto de dígitos; true, [1] o 1.5 no son una sucursal.
const sucursalValida = valor => (typeof valor === 'number' && Number.isInteger(valor) && valor > 0)
  || (typeof valor === 'string' && /^[1-9]\d{0,8}$/.test(valor));

function registrarRutasTableroGastos(app, { obtenerDB, guardar, requiereLogin, permisoVer, permisoCerrar, global, mantenimiento,
  reloj = () => new Date() }) {
  if (typeof mantenimiento?.estaActivo !== 'function') throw new Error('Las rutas de gastos del tablero requieren mantenimiento');
  app.get(RUTA, requiereLogin, permisoVer, global, (req, res) => {
    res.set('Cache-Control', 'no-store');
    const ahora = reloj();
    const mes = Object.hasOwn(req.query, 'mes') ? req.query.mes : fechaLocal(ahora).slice(0, 7);
    if (!mesValido(mes)) return res.status(400).json({ error: 'Indica el mes como AAAA-MM.' });
    try {
      const DB = obtenerDB();
      return res.json({ ...consultarGastosMes(DB, { mes, ahora }), historial: historialCierres(DB, { mes }) });
    } catch (e) {
      console.error('TABLERO_GASTOS_FALLO', e.message);
      // Mismo texto que /ventas (tableroVentasRutas): el mensaje trae el folio del gasto culpable para poder corregirlo.
      return res.status(503).json({ error: `No se pudieron leer los gastos del mes: ${e.message}` });
    }
  });

  const mutar = accion => (req, res) => {
    res.set('Cache-Control', 'no-store');
    const cuerpo = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    if (!mesValido(cuerpo.mes)) return res.status(400).json({ error: 'Indica el mes como AAAA-MM.' });
    if (!sucursalValida(cuerpo.sucursal_id)) return res.status(400).json({ error: 'Indica la sucursal.' });
    const usuario = { id: req.usuarioToken.id, nombre: req.usuarioToken.nombre };
    const DB = obtenerDB();
    let evento;
    try {
      evento = accion(DB, cuerpo, usuario, reloj());
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
    guardar(DB);
    return res.json(evento);
  };

  const sinMantenimiento = (req, res, next) => (mantenimiento.estaActivo()
    ? res.status(503).json({ codigo: 'MANTENIMIENTO', error: 'El sistema está en mantenimiento. Intenta en un momento.' }) : next());
  const guardias = [sinMantenimiento, requiereLogin, permisoCerrar, permisoVer, global];
  app.post(`${RUTA}/cierres`, ...guardias, mutar((DB, c, usuario, ahora) => cerrarGastosMes(DB,
    { sucursal_id: c.sucursal_id, mes: c.mes, confirmar_sin_gastos: c.confirmar_sin_gastos }, usuario, ahora)));
  app.post(`${RUTA}/reaperturas`, ...guardias, mutar((DB, c, usuario, ahora) => reabrirGastosMes(DB,
    { sucursal_id: c.sucursal_id, mes: c.mes, motivo: c.motivo }, usuario, ahora)));
}

module.exports = { registrarRutasTableroGastos };
