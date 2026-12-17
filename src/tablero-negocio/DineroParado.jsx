import React, { useCallback, useEffect, useRef, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { apiFetch } from "../api";
import { mensajeDeFallo, mensajeSinConexion } from "../cargaSegura";
import { descargarCSV } from "../reportes/exportarCSV";
import { hoyLocal } from "../fechas";
import { fechaHora, fechaCorta, pesosDeCentavos, piezasDeDiezmilesimas } from "./utilInventario";
import {
  GRUPOS_PARADO, TOPE_PANTALLA, TEXTO_MOVIMIENTO, presentarTiendaParado, textoDias, filtrarDetalle, filasCSVParado,
} from "./utilParado";

const seccionCls = "neu rounded-xl p-3 sm:p-4 space-y-3 min-w-0";
const botonCls = "flex items-center gap-1.5 neu-boton rounded-lg px-3 min-h-[44px] text-sm text-slate-600 disabled:opacity-40";
const enlaceCls = "text-[#1a7fe8] text-left min-h-[44px] break-words max-w-full";
const celdaCls = "px-3 py-2 align-top break-words";
const avisoCls = "text-xs text-amber-800 break-words";
const errorCls = "bg-red-50 border border-red-300 text-red-700 text-sm rounded px-3 py-2";
const selectorCls = "neu-boton rounded-lg px-3 min-h-[44px] text-sm text-slate-700 bg-white max-w-full";
const columnasDetalle = ["Clave", "Artículo", "Existencia", "Costo unitario", "Valor", "Días", "Última venta", "Último movimiento"];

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

function Importe({ celda }) {
  return <div><span>{celda.texto}</span>{celda.sinCosto && <div className={avisoCls}>{celda.sinCosto}</div>}</div>;
}

function Estado({ p }) {
  return p.provisional ? <p className={avisoCls}>⚠ {p.estado}</p> : null;
}

function Avisos({ p }) {
  return (
    <div className="space-y-1">
      {p.avisoHistoria && <p className={avisoCls}>{p.avisoHistoria}</p>}
      {p.noUbicados && <p className={avisoCls}>{p.nombre}: {p.noUbicados}</p>}
    </div>
  );
}

function Resumen({ resumen, seleccion, onAbrir }) {
  const tiendas = resumen.tiendas ?? [];
  // El total ya viene sumado del servidor; solo se adapta su forma al presentador existente.
  const total = presentarTiendaParado({ ...resumen.total, nombre: "Total", total: resumen.total });
  const filas = tiendas.map((t) => ({ id: t.sucursal_id, p: presentarTiendaParado(t) }));
  const todas = [...filas, { id: null, p: total }];
  const nombre = ({ id, p }) => id === null ? <span className="font-semibold">Total</span> : (
    <button type="button" className={enlaceCls} onClick={() => onAbrir(id)} aria-expanded={seleccion === id}>
      {p.nombre} · {seleccion === id ? "Ocultar detalle" : "Ver detalle"}
    </button>
  );
  return (
    <>
      <div className="md:hidden space-y-2 min-w-0">
        {todas.map((fila) => (
          <div key={fila.id ?? "total"} className="neu rounded-xl p-3 space-y-2 min-w-0">
            {nombre(fila)}
            <Estado p={fila.p} />
            <dl className="space-y-2">
              {GRUPOS_PARADO.map((g, i) => (
                <div key={g.clave} className="flex flex-wrap justify-between gap-x-3 gap-y-1">
                  <dt>{g.titulo}</dt><dd className="break-words min-w-0"><Importe celda={fila.p.celdas[i]} /></dd>
                </div>
              ))}
              <div className="border-t pt-2 font-medium break-words"><dt>Total ≥90</dt><dd><Importe celda={fila.p.total} /></dd></div>
            </dl>
          </div>
        ))}
      </div>
      <div className="hidden md:block w-full overflow-x-auto rounded-xl">
        <table className="w-full min-w-[750px] text-sm text-left">
          <thead className="bg-[#1a7fe8] text-white">
            <tr><th className={celdaCls}>Tienda</th>
              {GRUPOS_PARADO.map((g) => <th key={g.clave} className={celdaCls}>{g.titulo}</th>)}
              <th className={celdaCls}>Total ≥90</th>
            </tr>
          </thead>
          <tbody>
            {todas.map((fila) => (
              <tr key={fila.id ?? "total"} className="border-b border-slate-100">
                <td className={celdaCls}>{nombre(fila)}<Estado p={fila.p} /></td>
                {fila.p.celdas.map((celda, i) => <td key={GRUPOS_PARADO[i].clave} className={celdaCls}><Importe celda={celda} /></td>)}
                <td className={celdaCls}><Importe celda={fila.p.total} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {filas.map(({ id, p }) => <Avisos key={id} p={p} />)}
      {!tiendas.length && <p className="text-slate-500">No hay tiendas dadas de alta.</p>}
    </>
  );
}

function Detalle({ detalle }) {
  const [grupo, setGrupo] = useState("");
  const p = presentarTiendaParado(detalle);
  const disponible = Array.isArray(detalle.articulos);
  const filtrados = filtrarDetalle(detalle.articulos, grupo);
  const visibles = filtrados.slice(0, TOPE_PANTALLA);
  const descargar = () => {
    const { encabezados, filas } = filasCSVParado(detalle);
    descargarCSV(`dinero-parado-${detalle.nombre}-${detalle.fecha || hoyLocal()}.csv`, encabezados, filas);
  };
  return (
    <div className="min-w-0 space-y-3 border-t pt-3">
      <h3 className="font-semibold break-words">{detalle.nombre}</h3>
      {detalle.calculado_en && <p className="text-xs text-slate-500">calculado el {fechaHora(detalle.calculado_en)}</p>}
      <Estado p={p} /><Avisos p={p} />
      {disponible && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="grupo-parado">Grupo</label>
            <select id="grupo-parado" value={grupo} onChange={(e) => setGrupo(e.target.value)} className={selectorCls}>
              <option value="">Todos</option>
              {GRUPOS_PARADO.map((g) => <option key={g.clave} value={g.clave}>{g.titulo}</option>)}
            </select>
            <button type="button" className={botonCls} onClick={descargar}><Download size={15} /> Descargar CSV</button>
          </div>
          <p className="text-xs text-slate-500">Costo unitario y valor con IVA.</p>
          {filtrados.length > TOPE_PANTALLA && (
            <p className="text-sm">Mostrando {TOPE_PANTALLA} de {filtrados.length}; descarga el CSV para verlos todos</p>
          )}
          {!filtrados.length ? <p className="text-slate-500">No hay artículos en este grupo.</p> : (
            <div className="w-full max-w-full overflow-x-auto rounded-xl">
              <table className="w-full min-w-[1000px] text-sm text-left">
                <thead className="bg-[#1a7fe8] text-white">
                  <tr>{columnasDetalle.map((c) => <th key={c} className={celdaCls}>{c}</th>)}</tr>
                </thead>
                <tbody>
                  {visibles.map((a) => (
                    <tr key={a.art_id} className="border-b border-slate-100">
                      <td className={celdaCls}>{a.clave ?? "—"}</td>
                      <td className={celdaCls}>{a.descripcion ?? "—"}</td>
                      <td className={celdaCls}>{piezasDeDiezmilesimas(a.existencia_diezmilesimas) ?? "Sin datos"}</td>
                      <td className={celdaCls}>{pesosDeCentavos(a.costo_unitario_centavos) ?? "Sin costo"}</td>
                      <td className={celdaCls}>{pesosDeCentavos(a.valor_centavos) ?? "Sin costo"}</td>
                      <td className={celdaCls}>{textoDias(a, detalle.historia_desde)}</td>
                      <td className={celdaCls}>{fechaCorta(a.ultima_venta) ?? "Sin venta registrada"}</td>
                      <td className={celdaCls}>
                        {TEXTO_MOVIMIENTO[a.ultimo_movimiento?.tipo] ?? "Sin movimiento registrado"}
                        <div>{fechaCorta(a.ultimo_movimiento?.fecha)}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default function DineroParado({ onDenegado }) {
  const [resumen, setResumen] = useState(null);
  const [detalle, setDetalle] = useState(null);
  const [seleccion, setSeleccion] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [cargandoDetalle, setCargandoDetalle] = useState(false);
  const [error, setError] = useState(null);
  const [errorDetalle, setErrorDetalle] = useState(null);
  const control = useRef(null);
  const avisarDenegado = useRef(onDenegado);
  avisarDenegado.current = onDenegado;

  const recibir = useCallback((c, r) => {
    if (!c.activo || c.denegado) return false;
    if (!r.denegado) return true;
    c.denegado = true;
    setResumen(null);
    setDetalle(null);
    setError(null);
    setErrorDetalle(null);
    setCargando(false);
    setCargandoDetalle(false);
    avisarDenegado.current?.();
    return false;
  }, []);

  const cargar = useCallback(async () => {
    const c = control.current;
    if (!c?.activo || c.denegado) return;
    const turno = Symbol();
    c.resumen = turno;
    c.detalle = null;
    setResumen(null);
    setDetalle(null);
    setSeleccion(null);
    setError(null);
    setErrorDetalle(null);
    setCargando(true);
    setCargandoDetalle(false);
    const r = await pedir("/tablero-negocio/inventario/parado", "el dinero parado en inventario");
    if (!recibir(c, r) || c.resumen !== turno) return;
    setResumen(r.datos ?? null);
    setError(r.error ?? null);
    setCargando(false);
  }, [recibir]);

  useEffect(() => {
    const c = { activo: true, denegado: false };
    control.current = c;
    cargar();
    return () => { c.activo = false; };
  }, [cargar]);

  const abrir = async (id, reintentar = false) => {
    const c = control.current;
    if (!c?.activo || c.denegado) return;
    const turno = Symbol();
    c.detalle = turno;
    setDetalle(null);
    setErrorDetalle(null);
    if (seleccion === id && !reintentar) {
      setSeleccion(null);
      setCargandoDetalle(false);
      return;
    }
    setSeleccion(id);
    setCargandoDetalle(true);
    const r = await pedir(`/tablero-negocio/inventario/parado/${id}`, "el detalle del dinero parado");
    if (!recibir(c, r) || c.detalle !== turno) return;
    setDetalle(r.datos ?? null);
    setErrorDetalle(r.error ?? null);
    setCargandoDetalle(false);
  };

  return (
    <section className={seccionCls} aria-labelledby="titulo-parado">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id="titulo-parado" className="text-base font-semibold">Dinero parado en inventario</h2>
          {resumen?.calculado_en && <p className="text-xs text-slate-500">calculado el {fechaHora(resumen.calculado_en)}</p>}
          {resumen && <p className="text-xs text-slate-500">Se recalcula como máximo cada hora.</p>}
        </div>
        <button type="button" onClick={cargar} disabled={cargando} className={botonCls}>
          <RefreshCw size={15} className={cargando ? "animate-spin" : ""} /> Actualizar
        </button>
      </div>
      {error && <div className={errorCls} role="alert">{error}
        <button type="button" className="block underline min-h-[44px]" onClick={cargar}>Reintentar</button>
      </div>}
      {cargando && <p className="text-slate-400 py-8 text-center" role="status">Cargando dinero parado…</p>}
      {resumen && <Resumen resumen={resumen} seleccion={seleccion} onAbrir={abrir} />}
      {cargandoDetalle && <p className="text-slate-400 py-4" role="status">Cargando detalle…</p>}
      {errorDetalle && <div className={errorCls} role="alert">{errorDetalle}
        <button type="button" className="block underline min-h-[44px]" onClick={() => abrir(seleccion, true)}>Reintentar</button>
      </div>}
      {detalle && <Detalle key={seleccion} detalle={detalle} />}
    </section>
  );
}
