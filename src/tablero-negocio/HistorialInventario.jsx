import React, { useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { globoDelDia, prepararSerieInventario } from "./utilInventario";

/**
 * Historial diario del inventario a costo con IVA. Solo se dibuja el valor DEFINITIVO de cada día:
 * un día sin foto o con tienda pendiente queda como hueco (la línea no se une ni cae a cero).
 * El parcial de un día pendiente se lee en el globo al pasar el dedo, nunca como línea.
 * El historial empieza el día en que se instaló esta función: no hay historia anterior.
 */
const COLORES = ["#0f172a", "#1a7fe8", "#059669", "#d97706", "#7c3aed", "#db2777", "#0891b2", "#65a30d", "#dc2626"];
const leyendaCls = "inline-flex items-center gap-1.5 rounded-full border px-3 min-h-[36px] text-xs";
const formatoEje = new Intl.NumberFormat("es-MX", { notation: "compact", maximumFractionDigits: 1 });

// Con filterNull={false} el globo aparece también en un día con todas las líneas pendientes (todas null).
function Globo({ active, payload, label, activeIndex, datos, lineas }) {
  if (!active) return null;
  const globo = globoDelDia({ payload, label, activeIndex, datos, lineas });
  if (!globo) return null;
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow max-w-[260px]">
      <div className="font-medium mb-1">{globo.titulo}</div>
      {globo.renglones.map((r) => (
        <div key={r.clave} className="flex gap-1.5">
          <span className="inline-block w-2 h-2 rounded-full mt-1 shrink-0" style={{ background: r.color }} />
          <span className="break-words"><b>{r.nombre}:</b> {r.texto}</span>
        </div>
      ))}
    </div>
  );
}

export default function HistorialInventario({ historial }) {
  const serie = useMemo(() => prepararSerieInventario(historial), [historial]);
  const [ocultas, setOcultas] = useState(() => new Set());
  const lineas = serie.lineas.map((l, i) => ({ ...l, color: COLORES[i % COLORES.length] }));
  const visibles = lineas.filter((l) => !ocultas.has(l.clave));
  const alternar = (clave) => setOcultas((prev) => {
    const nuevo = new Set(prev);
    if (nuevo.has(clave)) nuevo.delete(clave); else nuevo.add(clave);
    return nuevo;
  });

  if (!serie.datos.length) return <p className="text-sm text-slate-400 py-6 text-center">Sin historial en este rango.</p>;

  return (
    <div className="space-y-2 min-w-0">
      {!serie.hayValores && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2">
          En este rango todavía no hay ningún día con valor completo. Los días pendientes no se dibujan; toca la gráfica para ver su
          parcial.
        </p>
      )}
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Líneas a mostrar">
        {lineas.map((l) => {
          const activa = !ocultas.has(l.clave);
          return (
            <button key={l.clave} type="button" onClick={() => alternar(l.clave)} aria-pressed={activa}
              className={`${leyendaCls} ${activa ? "border-slate-300 bg-white text-slate-700" : "border-slate-200 text-slate-400 line-through"}`}>
              <span className="inline-block w-2.5 h-2.5 rounded-full" style={{ background: activa ? l.color : "#cbd5e1" }} />
              {l.nombre}
            </button>
          );
        })}
      </div>
      <div className="h-64 w-full min-w-0">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={serie.datos} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
            <XAxis dataKey="etiqueta" tick={{ fontSize: 10 }} minTickGap={16} />
            <YAxis tick={{ fontSize: 10 }} width={48} tickFormatter={(v) => `$${formatoEje.format(v)}`} />
            <Tooltip filterNull={false} content={<Globo lineas={visibles} datos={serie.datos} />} />
            {visibles.map((l) => (
              <Line key={l.clave} type="linear" dataKey={l.clave} name={l.nombre} stroke={l.color}
                strokeWidth={l.clave === "total" ? 2.5 : 1.5} dot={{ r: 2 }} connectNulls={false} isAnimationActive={false} />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <p className="text-[11px] text-slate-400">
        Solo se dibujan días con valor completo. Un hueco es un día sin foto o con algún dato pendiente; el historial empieza el día
        en que el sistema comenzó a guardar fotos de inventario.
      </p>
    </div>
  );
}
