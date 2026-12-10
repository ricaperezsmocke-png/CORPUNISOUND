import React, { useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, Clock } from "lucide-react";
import { presentarFilaInventario, presentarTotalInventario } from "./utilInventario";

/**
 * Inventario a costo con IVA, una fila por tienda física, CEDIS y el total; MercadoLibre aparte y sin sumar.
 * En PC es tabla; en celular (375 px) son tarjetas, para que nada empuje la página de lado.
 * Un importe incompleto SIEMPRE dice «Parcial» y el total dice «Total pendiente»: nunca se presenta como el total.
 */
const celdaCls = "py-2 px-3 align-top";
const encabezadoCls = "py-2 px-3 font-medium";
const tarjetaCls = "neu rounded-xl p-3 space-y-2 min-w-0";
const botonDesgloseCls = "inline-flex items-center gap-1 text-xs text-[#1a7fe8] min-h-[44px] md:min-h-0 py-1";
const avisoCls = "flex gap-1.5 text-xs text-amber-800";

function Importe({ importe, grande }) {
  const tam = grande ? "text-base" : "text-sm";
  if (importe.tipo === "total") {
    return (
      <div>
        <div className={`${tam} font-semibold text-slate-900 break-words`}>{importe.texto}</div>
        <div className="text-[11px] text-emerald-700">{importe.titulo}</div>
      </div>
    );
  }
  if (importe.tipo === "pendiente") {
    return (
      <div>
        <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-800">{importe.titulo}</div>
        <div className={`${tam} font-medium text-slate-700 break-words`}>{importe.texto}</div>
        {importe.detalle && <div className="text-[11px] text-amber-800 break-words">{importe.detalle}</div>}
      </div>
    );
  }
  return <div className="text-sm text-slate-500 italic break-words">{importe.texto}</div>;
}

function Avisos({ avisos }) {
  if (!avisos.length) return null;
  return (
    <ul className="space-y-0.5">
      {avisos.map((a) => (
        <li key={a} className={avisoCls}><AlertTriangle size={13} className="shrink-0 mt-0.5" /><span className="break-words">{a}</span></li>
      ))}
    </ul>
  );
}

function Frescura({ frescura }) {
  return (
    <span className={`inline-flex gap-1 text-xs break-words ${frescura.vieja ? "text-amber-800 font-medium" : "text-slate-500"}`}>
      <Clock size={13} className="shrink-0 mt-0.5" />{frescura.texto}
    </span>
  );
}

function Desglose({ departamentos }) {
  if (!departamentos.length) return <p className="text-xs text-slate-400">Sin departamentos que mostrar.</p>;
  return (
    <ul className="divide-y divide-slate-100 text-xs">
      {departamentos.map((d) => (
        <li key={d.nombre} className="py-1.5 flex flex-wrap justify-between gap-x-3 gap-y-0.5">
          <span className="font-medium text-slate-700 min-w-0 break-words">{d.nombre}</span>
          <span className="text-slate-500">{d.piezas} pzas · {d.articulos} art.</span>
          <span className="text-slate-800 font-medium">{d.importe}</span>
          {d.avisos && <span className="w-full text-amber-800">{d.avisos}</span>}
        </li>
      ))}
    </ul>
  );
}

function BotonDesglose({ abierto, onClick }) {
  const Icono = abierto ? ChevronDown : ChevronRight;
  return (
    <button type="button" onClick={onClick} className={botonDesgloseCls} aria-expanded={abierto}>
      <Icono size={14} /> {abierto ? "Ocultar departamentos" : "Ver por departamento"}
    </button>
  );
}

function RenglonTabla({ p, abierto, onAlternar }) {
  const desglosable = p.departamentos && p.departamentos.length > 0;
  return (
    <>
      <tr className={`border-b border-slate-100 ${p.sumable ? "" : "bg-slate-50 text-slate-500"}`}>
        <td className={celdaCls}>
          <div className="font-medium">{p.nombre}</div>
          {p.tipo === "cedis" && <div className="text-[11px] text-slate-500">Bodega; sí cuenta en el total</div>}
          {desglosable && <BotonDesglose abierto={abierto} onClick={onAlternar} />}
        </td>
        <td className={`${celdaCls} text-right whitespace-nowrap`}>{p.piezas ?? "—"}</td>
        <td className={`${celdaCls} text-right whitespace-nowrap`}>{p.articulos ?? "—"}</td>
        <td className={celdaCls}><Importe importe={p.importe} /><div className="mt-1"><Avisos avisos={p.avisos} /></div></td>
        <td className={`${celdaCls} text-xs text-slate-600`}>{p.comparacion ? p.comparacion.texto : "—"}</td>
        <td className={celdaCls}><Frescura frescura={p.frescura} /></td>
      </tr>
      {abierto && desglosable && (
        <tr className="border-b border-slate-100 bg-slate-50/60">
          <td colSpan={6} className="px-6 py-2"><Desglose departamentos={p.departamentos} /></td>
        </tr>
      )}
    </>
  );
}

function Tarjeta({ p, abierto, onAlternar }) {
  const desglosable = p.departamentos && p.departamentos.length > 0;
  return (
    <div className={`${tarjetaCls} ${p.sumable ? "" : "opacity-80"}`}>
      <div className="flex justify-between gap-2">
        <div className="font-medium min-w-0 break-words">{p.nombre}</div>
        {p.piezas !== null && <div className="text-xs text-slate-500 text-right shrink-0">{p.piezas} pzas<br />{p.articulos} art.</div>}
      </div>
      <Importe importe={p.importe} grande />
      <Avisos avisos={p.avisos} />
      {p.comparacion && <div className="text-xs text-slate-600 break-words">{p.comparacion.texto}</div>}
      {p.frescura.texto !== "—" && <Frescura frescura={p.frescura} />}
      {desglosable && <BotonDesglose abierto={abierto} onClick={onAlternar} />}
      {abierto && desglosable && <Desglose departamentos={p.departamentos} />}
    </div>
  );
}

export default function InventarioTiendas({ resumen }) {
  const [abiertos, setAbiertos] = useState(() => new Set());
  const alternar = (id) => setAbiertos((prev) => {
    const nuevo = new Set(prev);
    if (nuevo.has(id)) nuevo.delete(id); else nuevo.add(id);
    return nuevo;
  });
  const filas = (resumen.tiendas || []).map((t) => presentarFilaInventario(t));
  const virtuales = (resumen.virtuales || []).map((t) => presentarFilaInventario(t));
  const total = presentarTotalInventario(resumen);

  return (
    <div className="space-y-3">
      {/* Celular y tableta chica: tarjetas */}
      <div className="md:hidden space-y-2">
        <div className="neu rounded-xl p-3 border-2 border-[#1a7fe8]/30">
          <div className="font-semibold mb-1">{total.nombre}</div>
          <Importe importe={total.importe} grande />
          {total.piezas !== null && <div className="text-xs text-slate-500 mt-1">{total.piezas} piezas</div>}
          {total.cobertura && <div className="text-xs text-slate-500">{total.cobertura}</div>}
          <div className="text-xs text-slate-600 mt-1 break-words">{total.comparacion.texto}</div>
        </div>
        {filas.map((p) => <Tarjeta key={p.id} p={p} abierto={abiertos.has(p.id)} onAlternar={() => alternar(p.id)} />)}
        {virtuales.map((p) => <Tarjeta key={p.id} p={p} abierto={false} onAlternar={() => {}} />)}
      </div>

      {/* PC: tabla con su propio desplazamiento */}
      <div className="hidden md:block neu rounded-xl overflow-hidden">
        <div className="w-full overflow-x-auto">
          <table className="w-full min-w-[900px] text-sm">
            <thead className="bg-[#1a7fe8] text-white">
              <tr>
                <th className={`${encabezadoCls} text-left`}>Tienda</th>
                <th className={`${encabezadoCls} text-right`}>Piezas</th>
                <th className={`${encabezadoCls} text-right`}>Artículos</th>
                <th className={`${encabezadoCls} text-left`}>Inventario a costo con IVA</th>
                <th className={`${encabezadoCls} text-left`}>Contra cierre del mes anterior</th>
                <th className={`${encabezadoCls} text-left`}>Frescura</th>
              </tr>
            </thead>
            <tbody>
              {filas.map((p) => <RenglonTabla key={p.id} p={p} abierto={abiertos.has(p.id)} onAlternar={() => alternar(p.id)} />)}
              <tr className="border-t-2 border-slate-300 bg-blue-50/50 font-medium">
                <td className={celdaCls}>{total.nombre}</td>
                <td className={`${celdaCls} text-right whitespace-nowrap`}>{total.piezas ?? "—"}</td>
                <td className={`${celdaCls} text-right`}>—</td>
                <td className={celdaCls}><Importe importe={total.importe} grande /></td>
                <td className={`${celdaCls} text-xs text-slate-600 font-normal`}>{total.comparacion.texto}</td>
                <td className={`${celdaCls} text-xs text-slate-500 font-normal`}>{total.cobertura || "—"}</td>
              </tr>
              {virtuales.map((p) => <RenglonTabla key={p.id} p={p} abierto={false} onAlternar={() => {}} />)}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
