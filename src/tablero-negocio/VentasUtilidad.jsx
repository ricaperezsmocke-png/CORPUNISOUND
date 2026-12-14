import React, { useCallback, useEffect, useRef, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { apiFetch } from "../api";
import { mensajeDeFallo, mensajeSinConexion } from "../cargaSegura";
import { descargarCSV } from "../reportes/exportarCSV";
import { hoyLocal } from "../fechas";
import { fechaHora } from "./utilInventario";
import { recibirCargaVentas, crearControlCargaVentas, filasCSVVentas, nombreMes, textoPeriodo } from "./utilVentas";
import VentasTiendas from "./VentasTiendas.jsx";
import SerieVentas from "./SerieVentas.jsx";
import GastosCierre from "./GastosCierre.jsx";

/**
 * Ventas y utilidad por tienda (plan 2026-12-10, tarea 9). Solo lectura: el servidor exige ver_tablero_negocio y alcance
 * global; aquí solo se pinta. Un 401/403 borra todo y avisa al tablero para que se cierre completo.
 * Cambiar de mes borra las cifras del anterior en cuanto se pide el nuevo: nunca quedan números viejos bajo un título nuevo.
 */
const MESES_SELECTOR = 24;
const MESES_GRAFICA = 12;
const botonCls = "flex items-center gap-1.5 neu-boton rounded-lg px-3 min-h-[44px] text-sm text-slate-600 disabled:opacity-40";
const selectorCls = "neu-boton rounded-lg px-3 min-h-[44px] text-sm text-slate-700 bg-white max-w-full";
const errorCls = "bg-red-50 border border-red-300 text-red-700 text-sm rounded px-3 py-2 flex flex-wrap items-center gap-2";
const seccionCls = "neu rounded-xl p-3 sm:p-4 space-y-3 min-w-0";

function moverMes(mes, delta) {
  const total = Number(mes.slice(0, 4)) * 12 + Number(mes.slice(5, 7)) - 1 + delta;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
}
const mesesDelSelector = (actual) => Array.from({ length: MESES_SELECTOR }, (_, i) => moverMes(actual, -i));

/** Pide JSON y distingue «sin permiso» (401/403), «falló» y «sin conexión». */
async function pedir(ruta, queEs) {
  try {
    const r = await apiFetch(ruta);
    if (r.status === 401 || r.status === 403) return { denegado: true };
    const cuerpo = await r.json().catch(() => null);
    if (!r.ok || !cuerpo) return { error: mensajeDeFallo(queEs, cuerpo?.error) };
    return { datos: cuerpo };
  } catch {
    return { error: mensajeSinConexion(queEs) };
  }
}

export default function VentasUtilidad({ onDenegado, permisos }) {
  const mesActual = hoyLocal().slice(0, 7);
  const [mes, setMes] = useState(mesActual);
  const [vista, setVista] = useState({ mes: null, cargando: true, resumen: null, serie: null, error: null, denegado: false });
  // Sube con «Actualizar» para que el cierre de gastos también se vuelva a pedir.
  const [recargaGastos, setRecargaGastos] = useState(0);
  const control = useRef(null);
  const avisarDenegado = useRef(onDenegado);
  avisarDenegado.current = onDenegado;

  // El control vive lo que vive la pantalla: al desmontarla (o al remontar en StrictMode) se cierra y descarta lo que llegue.
  useEffect(() => {
    control.current = crearControlCargaVentas();
    return () => { control.current.cerrar(); };
  }, []);

  const cargar = useCallback(async (m) => {
    const c = control.current;
    if (!c) return;
    const turno = c.iniciar(m);
    if (turno === null) return;
    setVista(c.estado());
    await recibirCargaVentas({ control: c, turno,
      resumen: pedir(`/tablero-negocio/ventas?mes=${m}`, "las ventas del mes"),
      serie: pedir(`/tablero-negocio/ventas/serie?desde=${moverMes(m, -(MESES_GRAFICA - 1))}&hasta=${m}`, "la gráfica de ventas"),
      onCambio: setVista, onDenegado: () => avisarDenegado.current?.(),
    });
  }, []);

  useEffect(() => { cargar(mes); }, [cargar, mes]);

  const { resumen, serie, cargando, error } = vista;
  const listo = !!resumen && !cargando && resumen.mes === mes;

  const descargar = () => {
    if (!listo) return;
    const { encabezados, filas } = filasCSVVentas(resumen);
    descargarCSV(`ventas-y-utilidad-${resumen.mes}${resumen.parcial ? "-parcial" : ""}.csv`, encabezados, filas);
  };

  return (
    <section className={seccionCls} aria-labelledby="titulo-ventas">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id="titulo-ventas" className="text-base font-semibold">Ventas y utilidad por tienda</h2>
          <p className="text-xs text-slate-500 break-words">
            {listo ? textoPeriodo(resumen) : nombreMes(mes)}
            {listo && resumen.consultado_en ? ` · consultado el ${fechaHora(resumen.consultado_en)}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 min-w-0">
          <label className="sr-only" htmlFor="mes-ventas">Mes</label>
          <select id="mes-ventas" value={mes} onChange={(e) => setMes(e.target.value)} className={selectorCls}>
            {mesesDelSelector(mesActual).map((m) => <option key={m} value={m}>{nombreMes(m)}</option>)}
          </select>
          <button type="button" onClick={() => { cargar(mes); setRecargaGastos((n) => n + 1); }} disabled={cargando} className={botonCls}>
            <RefreshCw size={15} className={cargando ? "animate-spin" : ""} /> Actualizar
          </button>
          <button type="button" onClick={descargar} disabled={!listo} className={botonCls}>
            <Download size={15} /> Descargar CSV
          </button>
        </div>
      </div>

      {error && (
        <div className={errorCls} role="alert">
          <span className="min-w-0 break-words">⚠ {error}</span>
          <button type="button" onClick={() => cargar(mes)} className="underline font-medium min-h-[40px]">Reintentar</button>
        </div>
      )}
      {cargando && <p className="text-slate-400 py-8 text-center">Cargando ventas de {nombreMes(mes)}…</p>}
      {listo && (resumen.tiendas || []).length === 0 && (
        <p className="text-slate-400 py-8 text-center">Ninguna tienda tiene agente SICAR conectado.</p>
      )}
      {listo && (resumen.tiendas || []).length > 0 && (
        <>
          {resumen.parcial && (
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2">
              Mes en curso: cifras del 1 al {resumen.dia_corte}. Las comparaciones usan el mismo tramo (del 1 al {resumen.dia_corte})
              del mes anterior y del mismo mes del año anterior.
            </p>
          )}
          <VentasTiendas resumen={resumen} />
          <SerieVentas serie={serie} />
        </>
      )}
      {/* Independiente de las ventas: los gastos no dependen de SICAR y se pueden cerrar aunque las ventas fallen. */}
      <GastosCierre mes={mes} permisos={permisos} recarga={recargaGastos} onCambio={() => cargar(mes)}
        onDenegado={() => avisarDenegado.current?.()} />
      <p className="text-[11px] text-slate-400">
        Ventas como en Objetivos: a cliente más mostrador, {resumen?.leyenda || "sin restar devoluciones"}, sin ventas internas ni
        MercadoLibre. La utilidad bruta lleva IVA y solo cuenta los artículos con costo del día de la venta; si falta alguno dice
        «Parcial» y el detalle explica por qué. El total solo es definitivo cuando todas las tiendas tienen datos.
      </p>
    </section>
  );
}
