import React, { useCallback, useEffect, useState } from "react";
import { ventaEnLinea } from "./api.js";
import { formatoFecha } from "./modelo.js";

const CAMPO = "w-full rounded-md border border-slate-400 px-3 py-2 text-sm sm:w-72";
const BTN_AZUL = "rounded-md bg-blue-700 px-3 py-2 text-sm font-medium text-white disabled:opacity-50";
const BTN_ROJO = "rounded-md border border-red-400 bg-white px-3 py-1.5 text-xs font-medium text-red-700 disabled:opacity-50";
const ERROR = "mt-3 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800";
const AVISO = "mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900";
const FILA = "flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 py-2";

// Solo la cuenta de Victor llega aquí (el servidor lo vuelve a exigir). Quien no esté en la lista no captura
// precio web aunque su rol tenga el permiso.
export default function CapturistasPrecio() {
  const [datos, setDatos] = useState(null);
  const [elegida, setElegida] = useState("");
  const [error, setError] = useState("");
  const [ocupado, setOcupado] = useState(false);

  // Recargar nunca borra el error de la operación anterior: Victor tiene que ver por qué no se aplicó su cambio.
  const cargar = useCallback(async () => {
    try {
      setDatos(await ventaEnLinea.capturistas());
    } catch (e) {
      setError(e.message);
    }
  }, []);
  useEffect(() => { cargar(); }, [cargar]);

  const ejecutar = async (accion) => {
    setOcupado(true);
    setError("");
    try {
      await accion();
      setElegida("");
    } catch (e) {
      setError(e.message);
    }
    await cargar();
    setOcupado(false);
  };

  if (!datos) return error ? <p className={ERROR} role="alert">{error}</p> : <p className="text-sm text-slate-600">Cargando…</p>;
  return (
    <section className="rounded-lg border border-slate-300 bg-white p-4">
      <h2 className="text-base font-semibold text-slate-900">Quién captura precio web</h2>
      <p className="mt-1 text-sm text-slate-600">
        Tu cuenta siempre puede. Además, solo las cuentas de esta lista; ningún otro administrador, aunque su rol tenga el permiso.
        La cuenta también necesita el permiso «Capturar Precio Web» en su rol.
      </p>
      {error && <p className={ERROR} role="alert">{error}</p>}
      <ul className="mt-3">
        {datos.cuentas.length === 0 && <li className="py-2 text-sm text-slate-600">Nadie más captura precios.</li>}
        {datos.cuentas.map((c) => (
          <li key={c.id} className={FILA}>
            <span className="text-sm text-slate-900">
              {c.nombre} <span className="text-slate-500">({c.login}) · desde {formatoFecha(c.agregada_en)}</span>
            </span>
            {!c.vigente && (
              <span className={AVISO}>La cuenta cambió o se desactivó: ya no puede capturar. Quítala y vuelve a apuntarla si corresponde.</span>
            )}
            <button type="button" className={BTN_ROJO} disabled={ocupado}
              onClick={() => ejecutar(() => ventaEnLinea.quitarCapturista(c.id, datos.version))}>Quitar</button>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap items-end gap-2">
        <label className="text-sm text-slate-700">
          <span className="block">Apuntar otra cuenta</span>
          <select className={CAMPO} value={elegida} onChange={(e) => setElegida(e.target.value)} disabled={ocupado}>
            <option value="">Elige una cuenta…</option>
            {datos.disponibles.map((u) => <option key={u.id} value={u.id}>{u.nombre} ({u.login})</option>)}
          </select>
        </label>
        <button type="button" className={BTN_AZUL} disabled={ocupado || !elegida}
          onClick={() => ejecutar(() => ventaEnLinea.agregarCapturista(Number(elegida), datos.version))}>Apuntar</button>
      </div>
    </section>
  );
}
