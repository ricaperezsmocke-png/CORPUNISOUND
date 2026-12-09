import React, { useCallback, useEffect, useRef, useState } from "react";
import { ventaEnLinea } from "./api.js";
import { formatoFecha, textoAviso, textoConexion, textoFrescura, textoMotivoApagado } from "./modelo.js";
import { contadorDePeticiones } from "../sicar/cortesSicar.js";

const ENCABEZADO = "border-b border-slate-300 bg-slate-100 px-3 py-2 text-left font-semibold";
const CELDA = "border-b border-slate-200 px-3 py-2 align-top";
const BTN = "rounded-md border border-slate-400 px-3 py-2 text-sm disabled:opacity-50";
const ERROR = "mt-3 rounded-md border border-red-300 bg-red-50 p-2 text-sm text-red-800";
const TARJETA = "rounded-lg border border-slate-300 bg-white p-3";
const CAMPO = "w-28 rounded-md border border-slate-400 px-2 py-1 text-sm";

// Ajustes de PrestaShop que solo Victor cambia. El grupo de impuestos es obligatorio antes de dar de alta nada.
function Ajustes({ ajustes, onGuardado }) {
  const [impuestos, setImpuestos] = useState(ajustes?.ps_id_tax_rules_group ?? "");
  const [error, setError] = useState("");
  const [guardando, setGuardando] = useState(false);
  const guardar = async (e) => {
    e.preventDefault();
    const n = Number(impuestos);
    if (!Number.isSafeInteger(n) || n < 1) { setError("Escribe el número del grupo de impuestos (por ejemplo 9)."); return; }
    setGuardando(true);
    setError("");
    try { await ventaEnLinea.guardarAjustesPagina({ ps_id_tax_rules_group: n }); onGuardado(); }
    catch (x) { setError(x.message); }
    finally { setGuardando(false); }
  };
  return (
    <form className={`${TARJETA} mt-3`} onSubmit={guardar}>
      <p className="text-sm font-semibold">Grupo de impuestos de la página (IVA 16%)</p>
      <p className="text-xs text-slate-600">Confírmalo en el panel de PrestaShop. Sin este dato no se da de alta ningún producto.</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="pagina-impuestos">Grupo de impuestos</label>
        <input id="pagina-impuestos" className={CAMPO} inputMode="numeric" value={impuestos} onChange={(e) => setImpuestos(e.target.value)} />
        <button type="submit" className={BTN} disabled={guardando}>{guardando ? "Guardando…" : "Guardar"}</button>
      </div>
      {error && <p role="alert" className={ERROR}>{error}</p>}
    </form>
  );
}

// Qué hay en unisoundimusa.com: lo dado de alta, si tiene foto, por qué no se vende y los avisos. Solo lectura, salvo
// los ajustes de Victor.
export default function Pagina({ puedeAjustar }) {
  const [datos, setDatos] = useState(null);
  const [avisos, setAvisos] = useState([]);
  const [error, setError] = useState("");
  const peticiones = useRef(contadorDePeticiones());

  const cargar = useCallback(async () => {
    const n = peticiones.current.nueva();
    setError("");
    try {
      const [p, a] = await Promise.all([ventaEnLinea.pagina(), ventaEnLinea.avisosPagina()]);
      if (!peticiones.current.vigente(n)) return;
      setDatos(p);
      setAvisos(a.filas.filter((f) => !f.atendido));
    } catch (e) {
      if (peticiones.current.vigente(n)) setError(e.message);
    }
  }, []);
  useEffect(() => { cargar(); }, [cargar]);

  if (error) return <p role="alert" className={ERROR}>{error}</p>;
  if (!datos) return <p className="text-sm text-slate-600" role="status">Cargando…</p>;
  const ciclo = datos.ultimo_ciclo;
  return (
    <section aria-label="En la página">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className={TARJETA}>
          <p className="text-xs text-slate-600">Página</p>
          <p className="font-semibold">{textoConexion(datos.conexion)}</p>
          <p className="text-xs text-slate-600">
            Última revisión: {ciclo ? formatoFecha(ciclo.fin || ciclo.inicio) : "nunca"}
            {ciclo?.error ? ` (falló: ${ciclo.error})` : ""}
          </p>
        </div>
        <div className={TARJETA}>
          <p className="text-xs text-slate-600">CEDIS</p>
          <p className={datos.cedis?.fresca ? "font-semibold" : "font-semibold text-red-700"}>{textoFrescura(datos.cedis)}</p>
          <p className="text-xs text-slate-600">Último aviso: {datos.cedis?.comparadas_en ? formatoFecha(datos.cedis.comparadas_en) : "nunca"}</p>
        </div>
        <div className={TARJETA}>
          <p className="text-xs text-slate-600">En la página</p>
          <p className="font-semibold">{datos.resumen.en_pagina} productos, {datos.resumen.con_foto} con foto</p>
          <p className="text-xs text-slate-600">Todavía no se vende nada: la Parte 2b prende los productos.</p>
        </div>
      </div>
      {puedeAjustar && <Ajustes key={datos.ajustes.ps_id_tax_rules_group ?? "vacio"} ajustes={datos.ajustes} onGuardado={cargar} />}

      <h3 className="mt-4 font-semibold">Avisos</h3>
      {avisos.length === 0 ? <p className="text-sm text-slate-600">Sin avisos.</p> : (
        <ul className="mt-1 space-y-1 text-sm">
          {avisos.map((a) => (
            <li key={a.id} className="rounded-md border border-amber-300 bg-amber-50 p-2">
              <span className="font-semibold">{a.clave?.startsWith("ps:") ? `Producto ${a.clave.slice(3)} de la página` : a.clave || "Página"}</span>: {textoAviso(a.codigo)}
              <span className="text-xs text-slate-600"> · {formatoFecha(a.ultima_vez)}{a.veces > 1 ? ` · ${a.veces} veces` : ""}</span>
            </li>
          ))}
        </ul>
      )}

      <h3 className="mt-4 font-semibold">Productos dados de alta</h3>
      <div className="mt-1 overflow-x-auto">
        <table className="w-full min-w-[560px] border-collapse text-sm">
          <thead>
            <tr>
              <th className={ENCABEZADO}>Clave</th>
              <th className={ENCABEZADO}>Foto</th>
              <th className={ENCABEZADO}>Prendido</th>
              <th className={ENCABEZADO}>Por qué no se vende</th>
              <th className={ENCABEZADO}>Revisado</th>
            </tr>
          </thead>
          <tbody>
            {datos.productos.map((p) => (
              <tr key={p.clave}>
                <td className={CELDA}>{p.clave}</td>
                <td className={CELDA}>{p.tiene_foto == null ? "—" : p.tiene_foto ? "Sí" : "No"}</td>
                <td className={CELDA}>{p.activo_en_pagina ? "Sí" : "No"}</td>
                <td className={CELDA}>{textoMotivoApagado(p.motivo_apagado)}</td>
                <td className={CELDA}>{p.revisado_en ? formatoFecha(p.revisado_en) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {datos.productos.length === 0 && (
          <p className="mt-2 text-sm text-slate-600">Todavía no hay productos en la página. Se dan de alta los autorizados que tienen precio web.</p>
        )}
      </div>
      <button type="button" className={`${BTN} mt-3`} onClick={cargar}>Actualizar</button>
    </section>
  );
}
