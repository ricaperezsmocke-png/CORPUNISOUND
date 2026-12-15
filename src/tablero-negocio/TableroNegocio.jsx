import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { apiFetch } from "../api";
import { mensajeDeFallo, mensajeSinConexion } from "../cargaSegura";
import { descargarCSV } from "../reportes/exportarCSV";
import { haceDiasLocal, hoyLocal } from "../fechas";
import { caducarResumen, fechaHora, filasCSVInventario, INTERVALO_REFRESCO_MS } from "./utilInventario";
import InventarioTiendas from "./InventarioTiendas.jsx";
import HistorialInventario from "./HistorialInventario.jsx";
import VentasUtilidad from "./VentasUtilidad.jsx";
import DineroParado from "./DineroParado.jsx";

/**
 * Tablero del Negocio: ventas y utilidad por tienda (plan 2026-12-10, tarea 9) e inventario a costo con IVA de cada
 * tienda física y CEDIS (plan 2026-12-04, tarea 8).
 * Solo Victor y el contador: el servidor exige ver_tablero_negocio y alcance global; aquí solo se pinta.
 * Un 403 borra lo que hubiera en pantalla: no se quedan costos a la vista de quien ya no tiene permiso.
 */
const RANGOS = [
  { dias: 30, texto: "30 días" },
  { dias: 90, texto: "90 días" },
  { dias: 365, texto: "12 meses" },
];
const botonCls = "flex items-center gap-1.5 neu-boton rounded-lg px-3 min-h-[44px] text-sm text-slate-600 disabled:opacity-40";
const rangoCls = (activo) => `px-3 min-h-[40px] rounded-lg text-xs ${activo ? "bg-[#1a7fe8] text-white" : "neu-boton text-slate-600"}`;
const errorCls = "bg-red-50 border border-red-300 text-red-700 text-sm rounded px-3 py-2 flex flex-wrap items-center gap-2";
const seccionCls = "neu rounded-xl p-3 sm:p-4 space-y-3 min-w-0";
// Reloj de la pantalla para la caducidad local: cada minuto se vuelve a evaluar si un «Al día» ya venció.
const TIC_RELOJ_MS = 60 * 1000;

/** Pide JSON y distingue «sin permiso», «falló» y «sin conexión»; nunca devuelve datos vacíos como si fueran ciertos. */
async function pedir(ruta, queEs) {
  try {
    const r = await apiFetch(ruta);
    if (r.status === 403) return { denegado: true };
    const cuerpo = await r.json().catch(() => null);
    if (!r.ok || !cuerpo) return { error: mensajeDeFallo(queEs, cuerpo?.error) };
    return { datos: cuerpo };
  } catch {
    return { error: mensajeSinConexion(queEs) };
  }
}

function CajaError({ texto, onReintentar }) {
  return (
    <div className={errorCls} role="alert">
      <span className="min-w-0 break-words">⚠ {texto}</span>
      <button type="button" onClick={onReintentar} className="underline font-medium min-h-[40px]">Reintentar</button>
    </div>
  );
}

export default function TableroNegocio({ permisos }) {
  const [resumen, setResumen] = useState(null);
  const [errorResumen, setErrorResumen] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [denegado, setDenegado] = useState(false);
  const [dias, setDias] = useState(30);
  const [historial, setHistorial] = useState(null);
  const [errorHistorial, setErrorHistorial] = useState(null);
  const [cargandoHistorial, setCargandoHistorial] = useState(true);
  const [ahora, setAhora] = useState(() => Date.now());
  // Cada consulta lleva un número; la respuesta de una consulta vieja (rango anterior, pantalla cerrada) se descarta.
  const turnoResumen = useRef(0);
  const turnoHistorial = useRef(0);
  const montado = useRef(true);
  // Se vuelve a marcar al montar: React (StrictMode) monta, desmonta y remonta, y sin esto se descartaba toda respuesta.
  useEffect(() => {
    montado.current = true;
    return () => { montado.current = false; };
  }, []);

  // Sin permiso en cualquier sección: se cierra TODO el tablero y se invalidan las consultas que sigan en camino.
  const negar = useCallback(() => {
    turnoResumen.current++;
    turnoHistorial.current++;
    setDenegado(true);
    setResumen(null);
    setHistorial(null);
  }, []);

  const cargarResumen = useCallback(async () => {
    const turno = ++turnoResumen.current;
    setCargando(true);
    const r = await pedir("/tablero-negocio/inventario", "el inventario de las tiendas");
    if (!montado.current || turno !== turnoResumen.current) return;
    if (r.denegado) negar();
    else if (r.error) { setErrorResumen(r.error); setResumen(null); }
    else { setErrorResumen(null); setResumen(r.datos); }
    setCargando(false);
  }, [negar]);

  const cargarHistorial = useCallback(async (n) => {
    const turno = ++turnoHistorial.current;
    setCargandoHistorial(true);
    const desde = haceDiasLocal(n - 1);
    const hasta = hoyLocal();
    const ruta = `/tablero-negocio/inventario/historial?desde=${desde}&hasta=${hasta}`;
    const r = await pedir(ruta, "el historial del inventario");
    if (!montado.current || turno !== turnoHistorial.current) return;
    if (r.denegado) negar();
    else if (r.error) { setErrorHistorial(r.error); setHistorial(null); }
    else { setErrorHistorial(null); setHistorial(r.datos); }
    setCargandoHistorial(false);
  }, [negar]);

  useEffect(() => { cargarResumen(); }, [cargarResumen]);
  // Pantalla abierta horas: vuelve a consultar cada 10 minutos y al regresar a la pestaña; el reloj corre cada minuto.
  useEffect(() => {
    const refrescar = () => { setAhora(Date.now()); cargarResumen(); };
    const alVolver = () => { if (document.visibilityState === "visible") refrescar(); };
    const consulta = setInterval(refrescar, INTERVALO_REFRESCO_MS);
    const reloj = setInterval(() => setAhora(Date.now()), TIC_RELOJ_MS);
    document.addEventListener("visibilitychange", alVolver);
    window.addEventListener("focus", alVolver);
    return () => {
      clearInterval(consulta);
      clearInterval(reloj);
      document.removeEventListener("visibilitychange", alVolver);
      window.removeEventListener("focus", alVolver);
    };
  }, [cargarResumen]);
  useEffect(() => { cargarHistorial(dias); }, [cargarHistorial, dias]);

  // Lo que se pinta y se descarga: el resumen del servidor con la caducidad local aplicada.
  const vista = useMemo(() => caducarResumen(resumen, ahora), [resumen, ahora]);

  const descargar = () => {
    if (!vista) return;
    const { encabezados, filas } = filasCSVInventario(caducarResumen(resumen, Date.now()));
    descargarCSV(`inventario-a-costo-${vista.fecha || hoyLocal()}.csv`, encabezados, filas);
  };

  if (denegado) {
    return (
      <div className="p-4">
        <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          No tienes permiso para ver el Tablero del Negocio. Solo lo ven el dueño y el contador.
        </p>
      </div>
    );
  }

  return (
    <div className="w-full min-w-0 p-3 sm:p-4 space-y-4 text-slate-800 text-sm">
      <VentasUtilidad onDenegado={negar} permisos={permisos} />

      <section className={seccionCls} aria-labelledby="titulo-inventario">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 id="titulo-inventario" className="text-base font-semibold">Inventario a costo con IVA</h2>
            <p className="text-xs text-slate-500">
              {resumen?.consultado_en ? `Consultado el ${fechaHora(resumen.consultado_en)}` : "Por tienda física y CEDIS"}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => { setAhora(Date.now()); cargarResumen(); }} disabled={cargando} className={botonCls}>
              <RefreshCw size={15} className={cargando ? "animate-spin" : ""} /> Actualizar
            </button>
            <button type="button" onClick={descargar} disabled={!resumen} className={botonCls}>
              <Download size={15} /> Descargar CSV
            </button>
          </div>
        </div>

        {errorResumen && <CajaError texto={errorResumen} onReintentar={cargarResumen} />}
        {cargando && !resumen && !errorResumen && <p className="text-slate-400 py-8 text-center">Cargando inventario…</p>}
        {resumen && (resumen.tiendas || []).length === 0 && (
          <p className="text-slate-400 py-8 text-center">No hay tiendas dadas de alta.</p>
        )}
        {vista && (vista.tiendas || []).length > 0 && <InventarioTiendas resumen={vista} />}
        <p className="text-[11px] text-slate-400">
          El total del negocio solo aparece cuando todas las tiendas y CEDIS tienen cada artículo con costo, IVA confirmado y datos de
          las últimas 36 horas, y el agente de cada una terminó de mandar su inventario completo. Mientras falte algo verás
          «Total pendiente» y un parcial con lo que sí se conoce. Los artículos sin
          costo (incluido costo $0 en SICAR) no suman. MercadoLibre no suma: su mercancía está en las tiendas.
        </p>
      </section>

      <section className={seccionCls} aria-labelledby="titulo-historial">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="titulo-historial" className="text-base font-semibold">Historial</h2>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Rango del historial">
            {RANGOS.map((r) => (
              <button key={r.dias} type="button" onClick={() => setDias(r.dias)} className={rangoCls(dias === r.dias)}
                aria-pressed={dias === r.dias}>
                {r.texto}
              </button>
            ))}
          </div>
        </div>
        {errorHistorial && <CajaError texto={errorHistorial} onReintentar={() => cargarHistorial(dias)} />}
        {cargandoHistorial && !errorHistorial && <p className="text-slate-400 py-6 text-center">Cargando historial…</p>}
        {!cargandoHistorial && historial && <HistorialInventario historial={historial} />}
      </section>
      <DineroParado onDenegado={negar} />

    </div>
  );
}
