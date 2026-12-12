import React, { useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { globoDelDia } from "./utilInventario";
import { prepararSerieVentas } from "./utilVentas";

/**
 * Ventas de los últimos 12 meses por tienda. Un mes sin datos es un hueco (la línea no se une ni cae a cero);
 * un cero real sí se dibuja en cero. El globo muestra la cifra exacta, no la redondeada del dibujo.
 */
const COLORES = ["#1a7fe8", "#059669", "#d97706", "#7c3aed", "#db2777", "#0891b2", "#65a30d", "#dc2626", "#0f172a"];
const leyendaCls = "inline-flex items-center gap-1.5 rounded-full border px-3 min-h-[40px] text-xs";
const leyendaActivaCls = "border-slate-300 bg-white text-slate-700";
const leyendaApagadaCls = "border-slate-200 text-slate-400 line-through";
const formatoEje = new Intl.NumberFormat("es-MX", { notation: "compact", maximumFractionDigits: 1 });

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

export default function SerieVentas({ serie }) {
  const datosSerie = useMemo(() => prepararSerieVentas(serie), [serie]);
  const [ocultas, setOcultas] = useState(() => new Set());
  const lineas = datosSerie.lineas.map((l, i) => ({ ...l, color: COLORES[i % COLORES.length] }));
  const visibles = lineas.filter((l) => !ocultas.has(l.clave));
  const alternar = (clave) => setOcultas((prev) => {
    const nuevo = new Set(prev);
    if (nuevo.has(clave)) nuevo.delete(clave); else nuevo.add(clave);
    return nuevo;
  });

  if (!datosSerie.datos.length || !lineas.length) {
    return <p className="text-sm text-slate-400 py-6 text-center">Sin ventas que graficar en estos meses.</p>;
  }

  return (
    <div className="space-y-2 min-w-0">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Tiendas a mostrar">
        {lineas.map((l) => {
          const activa = !ocultas.has(l.clave);
          return (
            <button key={l.clave} type="button" onClick={() => alternar(l.clave)} aria-pressed={activa}
              className={`${leyendaCls} ${activa ? leyendaActivaCls : leyendaApagadaCls}`}>
              <span className="inline-block w-2.5 h-2.5 rounded-full" style={{ background: activa ? l.color : "#cbd5e1" }} />
              {l.nombre}
            </button>
          );
        })}
      </div>
      {!datosSerie.hayValores && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2">
          Ningún mes de este rango tiene datos suficientes para graficar (ventas a cliente y mostrador).
        </p>
      )}
      <div className="h-64 w-full min-w-0">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={datosSerie.datos} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
            <XAxis dataKey="etiqueta" tick={{ fontSize: 10 }} minTickGap={12} />
            <YAxis tick={{ fontSize: 10 }} width={48} tickFormatter={(v) => `$${formatoEje.format(v)}`} />
            <Tooltip filterNull={false} content={<Globo lineas={visibles} datos={datosSerie.datos} />} />
            {visibles.map((l) => (
              <Line key={l.clave} type="linear" dataKey={l.clave} name={l.nombre} stroke={l.color} strokeWidth={1.8}
                dot={{ r: 2 }} connectNulls={false} isAnimationActive={false} />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <p className="text-[11px] text-slate-400">
        Ventas de cada mes completo, sin restar devoluciones; el mes en curso va hasta hoy.
        Un hueco es un mes sin datos o sin ventas de mostrador cargadas.
      </p>
    </div>
  );
}
