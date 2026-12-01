import React, { useCallback, useEffect, useRef, useState } from "react";
import { ventaEnLinea } from "./api.js";
import { formatoFecha, resumenHistorial, textoMotivo } from "./modelo.js";
import { contadorDePeticiones } from "../sicar/cortesSicar.js";

const CAMPO = "w-full rounded-md border border-slate-400 px-3 py-2 text-sm sm:w-72";
const ENCABEZADO = "border-b border-slate-300 bg-slate-100 px-3 py-2 text-left font-semibold";
const CELDA = "border-b border-slate-200 px-3 py-2 align-top";
const BTN = "rounded-md border border-slate-400 px-3 py-2 text-sm disabled:opacity-50";
const ERROR = "mt-3 rounded-md border border-red-300 bg-red-50 p-2 text-sm text-red-800";

// Quién hizo qué y cuándo. Solo lectura: nadie corrige el historial desde aquí.
export default function Historial() {
  const [texto, setTexto] = useState("");
  const [clave, setClave] = useState("");
  const [filas, setFilas] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [error, setError] = useState("");
  const [cargando, setCargando] = useState(false);
  const peticiones = useRef(contadorDePeticiones());

  const cargar = useCallback(async (desde = null) => {
    const n = peticiones.current.nueva();
    setCargando(true);
    setError("");
    try {
      const r = await ventaEnLinea.historial({ clave, cursor: desde ?? undefined });
      if (!peticiones.current.vigente(n)) return;
      setFilas((previas) => (desde ? [...previas, ...r.filas] : r.filas));
      setCursor(r.siguiente_cursor);
    } catch (e) {
      if (!peticiones.current.vigente(n)) return;
      setError(e.message);
      if (!desde) setFilas([]);
    } finally {
      if (peticiones.current.vigente(n)) setCargando(false);
    }
  }, [clave]);
  useEffect(() => { cargar(); }, [cargar]);

  return (
    <section aria-label="Historial">
      <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); setClave(texto.trim()); }}>
        <label className="sr-only" htmlFor="historial-clave">Clave del producto</label>
        <input id="historial-clave" className={CAMPO} value={texto} onChange={(e) => setTexto(e.target.value)}
          placeholder="Filtrar por clave exacta (vacío = todo)" />
        <button type="submit" className={BTN}>Buscar</button>
      </form>
      {error && <p role="alert" className={ERROR}>{error}</p>}
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse text-sm">
          <thead>
            <tr>
              <th className={ENCABEZADO}>Fecha</th>
              <th className={ENCABEZADO}>Quién</th>
              <th className={ENCABEZADO}>Producto</th>
              <th className={ENCABEZADO}>Qué pasó</th>
            </tr>
          </thead>
          <tbody>
            {filas.map((f) => (
              <tr key={f.id}>
                <td className={CELDA}>{formatoFecha(f.fecha)}</td>
                <td className={CELDA}>{f.actor_nombre || f.actor_login}</td>
                <td className={CELDA}>{f.clave || (f.grupo_id ? `Grupo ${f.grupo_id}` : "—")}</td>
                <td className={CELDA}>{resumenHistorial(f)}{f.motivo ? ` (${textoMotivo(f.motivo)})` : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!cargando && !error && filas.length === 0 && <p className="mt-3 text-sm text-slate-600">Todavía no hay movimientos.</p>}
        {cargando && <p className="mt-3 text-sm text-slate-600" role="status">Cargando…</p>}
      </div>
      {cursor && !cargando && (
        <button type="button" className={`${BTN} mt-3`} onClick={() => cargar(cursor)}>Ver más antiguos</button>
      )}
    </section>
  );
}
