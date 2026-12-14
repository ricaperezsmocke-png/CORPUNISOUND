/**
 * API de ventas y utilidad del Tablero del Negocio (plan 2026-12-10, tarea 8).
 *
 * Solo lectura, global: exige ver_tablero_negocio Y alcance global (ver_todas_las_sucursales), los dos del token.
 * Ningún ?sucursal_id ni caja cambia lo que se ve. Consultar no escribe ni evalúa costos: lo que falta se informa.
 * Dinero viaja como texto exacto de centavos; lo desconocido viaja como null, nunca como 0.
 */
const { consultarVentasMes, consultarSerieVentas, moverMes } = require('./tableroVentas');
const { fechaLocal } = require('./fechas');
const { agregarUtilidadNeta, agregarUtilidadNetaSinGastos } = require('./tableroGastosNeta');

const MAX_MESES = 24;
const MESES_POR_DEFECTO = 12;
// Lista de lo permitido: AAAA-MM con año 1900–2999 y mes 01–12; nada de espacios, saltos, arreglos ni objetos.
const MES = /^(19|2\d)\d{2}-(0[1-9]|1[0-2])$/;
const mesValido = valor => typeof valor === 'string' && MES.test(valor);
const contarMeses = (desde, hasta) => (Number(hasta.slice(0, 4)) - Number(desde.slice(0, 4))) * 12
  + Number(hasta.slice(5, 7)) - Number(desde.slice(5, 7)) + 1;

// obtenerGastosMes(mes, ahora) es opcional: si viene, /ventas agrega gastos y utilidad neta; si no, responde igual que antes.
function registrarRutasTableroVentas(app, { obtenerSqlite, obtenerSucursales, requiereLogin, permiso, global, reloj = () => new Date(),
  obtenerGastosMes }) {
  const sucursales = () => (obtenerSucursales() || []).map(s => ({ id: Number(s.id), nombre: s.nombre ?? null }));
  const responder = fn => (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const sqlite = obtenerSqlite();
      if (!sqlite) return res.status(503).json({ error: 'Las ventas SICAR no están disponibles.' });
      return fn(req, res, sqlite);
    } catch (e) {
      console.error('TABLERO_VENTAS_FALLO', e.message);
      return res.status(503).json({ error: 'No se pudieron leer las ventas. Intenta de nuevo.' });
    }
  };

  app.get('/api/tablero-negocio/ventas', requiereLogin, permiso, global, responder((req, res, sqlite) => {
    const ahora = reloj();
    const mes = Object.hasOwn(req.query, 'mes') ? req.query.mes : fechaLocal(ahora).slice(0, 7);
    if (!mesValido(mes)) return res.status(400).json({ error: 'Indica el mes como AAAA-MM.' });
    const ventas = consultarVentasMes(sqlite, { mes, ahora, sucursales: sucursales() });
    if (!obtenerGastosMes) return res.json(ventas);
    let gastos;
    try {
      gastos = obtenerGastosMes(mes, ahora);
    } catch (e) {
      // Un gasto mal capturado no debe tumbar las ventas: se muestran y la neta queda pendiente_gastos.
      console.error('TABLERO_GASTOS_FALLO', e.message);
      return res.json(agregarUtilidadNetaSinGastos(ventas, `No se pudieron leer los gastos del mes: ${e.message}`));
    }
    res.json(agregarUtilidadNeta(ventas, gastos));
  }));

  app.get('/api/tablero-negocio/ventas/serie', requiereLogin, permiso, global, responder((req, res, sqlite) => {
    const ahora = reloj();
    const tieneDesde = Object.hasOwn(req.query, 'desde');
    const tieneHasta = Object.hasOwn(req.query, 'hasta');
    let { desde, hasta } = req.query;
    if (!tieneDesde && !tieneHasta) {
      hasta = fechaLocal(ahora).slice(0, 7);
      desde = moverMes(hasta, -(MESES_POR_DEFECTO - 1));
    }
    if (!mesValido(desde) || !mesValido(hasta)) return res.status(400).json({ error: 'Indica desde y hasta como AAAA-MM.' });
    if (desde > hasta) return res.status(400).json({ error: 'El mes inicial es posterior al final.' });
    if (contarMeses(desde, hasta) > MAX_MESES) return res.status(400).json({ error: `El rango máximo es de ${MAX_MESES} meses.` });
    res.json(consultarSerieVentas(sqlite, { desde, hasta, ahora, sucursales: sucursales() }));
  }));
}

module.exports = { registrarRutasTableroVentas };
