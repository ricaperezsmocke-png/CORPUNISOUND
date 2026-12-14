import React, { useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, ChevronDown, ChevronRight } from "lucide-react";
import { presentarTotalVentas, presentarVenta, ROTULO_UTILIDAD } from "./utilVentas";
import { AVISO_GASTOS, presentarGastosDeVentas, ROTULO_NETA } from "./utilGastos";

/**
 * Ventas, crecimiento y utilidad por tienda del mes elegido. En PC es tabla con su propio desplazamiento;
 * en celular (375 px) son tarjetas. Lo desconocido se dice con palabras («Sin datos», «Sin historia», «Sin costos»),
 * nunca como $0.00. Una utilidad incompleta siempre dice «Parcial».
 * La utilidad neta (plan 2026-12-11, tarea 9) solo lleva cifra con gastos de la tienda y del CEDIS cerrados y bruta completa;
 * si no, dice «Pendiente de gastos» o «Pendiente de costos». Los textos salen de utilGastos.js.
 */
const celdaCls = "py-2 px-3 align-top";
const encabezadoCls = "py-2 px-3 font-medium text-left";
const tarjetaCls = "neu rounded-xl p-3 space-y-2 min-w-0";
const botonDetalleCls = "inline-flex items-center gap-1 text-xs text-[#1a7fe8] min-h-[44px] md:min-h-0 py-1";
const avisoCls = "flex gap-1.5 text-xs text-amber-800";
const detalleCls = "grid gap-3 sm:grid-cols-2 lg:grid-cols-3 text-xs";
const bloqueCls = "rounded-lg border border-slate-200 bg-white/70 p-2.5 space-y-1 min-w-0";
const renglonCls = "flex flex-wrap justify-between gap-x-3 gap-y-0.5";
const COLOR_CAMBIO = { verde: "text-emerald-700", roja: "text-red-700" };
const ETIQUETA_REF = { anterior: "vs mes ant.", anual: "vs año ant." };

function Cambio({ c, referencia }) {
  const Flecha = c.flecha === "sube" ? ArrowUp : c.flecha === "baja" ? ArrowDown : null;
  const color = COLOR_CAMBIO[c.color] || "text-slate-500";
  return (
    <div className={`flex gap-1 text-[11px] leading-snug ${color}`}>
      <span className="text-slate-400 shrink-0">{ETIQUETA_REF[referencia]}</span>
      {Flecha && <Flecha size={12} className="shrink-0 mt-0.5" aria-label={c.flecha === "sube" ? "subió" : "bajó"} />}
      <span className="break-words min-w-0">{c.texto}</span>
    </div>
  );
}

function Medida({ texto, titulo, detalle, comparaciones, grande }) {
  return (
    <div className="min-w-0">
      {titulo && <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-800">{titulo}</div>}
      <div className={`${grande ? "text-base" : "text-sm"} font-semibold text-slate-900 break-words`}>{texto}</div>
      {detalle && <div className="text-[11px] text-amber-800 break-words">{detalle}</div>}
      {comparaciones && (
        <div className="mt-0.5 space-y-0.5">
          <Cambio c={comparaciones.anterior} referencia="anterior" />
          <Cambio c={comparaciones.anual} referencia="anual" />
        </div>
      )}
    </div>
  );
}

function Utilidad({ u }) {
  return (
    <div className="min-w-0">
      {u.parcial && <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-800">Parcial</div>}
      <div className={`text-sm break-words ${u.conocida ? "font-semibold text-slate-900" : "italic text-slate-500"}`}>{u.texto}</div>
      {u.titulo && <div className={`text-[11px] ${u.parcial ? "text-amber-800" : "text-emerald-700"}`}>{u.titulo}</div>}
    </div>
  );
}

/** Utilidad neta: cifra solo si el servidor la dio por completa; si no, el estado en palabras. */
function Neta({ n }) {
  return (
    <div className="min-w-0">
      <div className={`text-sm break-words ${n.conocida ? "font-semibold text-slate-900" : "italic text-slate-500"}`}>{n.texto}</div>
      {n.titulo && <div className="text-[11px] text-amber-800 break-words">{n.titulo}</div>}
    </div>
  );
}

/** Cifra de gastos con su estado de cierre abajo: mientras no esté cerrado, la cifra todavía puede cambiar. */
function Gasto({ texto, nota }) {
  return (
    <div className="min-w-0">
      <div className="text-sm break-words">{texto}</div>
      {nota && <div className="text-[11px] text-slate-500 break-words">{nota}</div>}
    </div>
  );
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

function Renglon({ nombre, valor }) {
  return (
    <div className={renglonCls}>
      <span className="text-slate-500 min-w-0 break-words">{nombre}</span>
      <span className="font-medium text-slate-800 break-words">{valor ?? "—"}</span>
    </div>
  );
}

function DetalleGastos({ g }) {
  return (
    <div className={bloqueCls}>
      <div className="font-semibold text-slate-700">Gastos del mes</div>
      <Renglon nombre="Cierre" valor={g.cierre.estado ? g.cierre.texto : g.nota || "Sin dato"} />
      {g.cierre.detalle && <p className="text-[11px] text-slate-500 break-words">{g.cierre.detalle}</p>}
      <Renglon nombre="Gastos propios" valor={g.propios} />
      {g.grupos.map((x) => <Renglon key={x.nombre} nombre={`· ${x.nombre}`} valor={x.texto} />)}
      <Renglon nombre="Parte CEDIS" valor={g.parteCedis} />
      <Renglon nombre={ROTULO_NETA} valor={g.neta.texto} />
      {g.neta.titulo && <p className="text-[11px] text-amber-800 break-words">{g.neta.titulo}</p>}
    </div>
  );
}

function Detalle({ p, g, leyenda }) {
  const d = p.detalle;
  return (
    <div className={detalleCls}>
      <div className={bloqueCls}>
        <div className="font-semibold text-slate-700">Ventas</div>
        {d.cliente !== null && <Renglon nombre="A cliente" valor={d.cliente} />}
        {d.mostrador !== null && <Renglon nombre="Mostrador (público en general)" valor={d.mostrador} />}
        <Renglon nombre="Descuentos dados" valor={p.descuento.monto ? `${p.descuento.monto} (${p.descuento.texto})` : p.descuento.texto} />
        <p className="text-[11px] text-slate-500">Cifras {leyenda || "sin restar devoluciones"}.</p>
      </div>

      <div className={bloqueCls}>
        <div className="font-semibold text-slate-700">{ROTULO_UTILIDAD}</div>
        <Renglon nombre="Estado" valor={p.sinDatos ? "Sin datos de ventas" : d.estadoUtilidad} />
        {!p.sinDatos && (
          <>
            <Renglon nombre={ROTULO_UTILIDAD} valor={p.utilidad.conocida ? `${p.utilidad.texto}${p.utilidad.parcial ? " (parcial)" : ""}` : p.utilidad.texto} />
            <Renglon nombre="Costo con IVA" valor={d.costo || "Sin dato"} />
            <Renglon nombre="Vendido con costo" valor={d.vendidoConCosto || "Sin dato"} />
            <Renglon nombre="Vendido sin costo" valor={`${d.vendidoSinCosto || "Sin dato"}${d.renglonesSinCosto ? ` · ${d.renglonesSinCosto}` : ""}`} />
            <Renglon nombre="Cobertura" valor={p.cobertura} />
            <Renglon nombre="Margen" valor={p.margen} />
          </>
        )}
        {d.motivos.length > 0 && (
          <div className="pt-1">
            <div className="text-slate-600 font-medium">Por qué falta costo</div>
            <ul className="space-y-0.5">
              {d.motivos.map((m) => (
                <li key={m.clave} className="text-amber-800 break-words">{m.texto}: {m.vendido} · {m.renglones}</li>
              ))}
            </ul>
          </div>
        )}
        {d.diferencias.length > 0 && (
          <div className="pt-1">
            <div className="text-slate-600 font-medium">Ventas cuyo total no cuadra con sus artículos (más de $1)</div>
            <ul className="space-y-0.5">
              {d.diferencias.map((x) => (
                <li key={x.clave} className="text-amber-800 break-words">
                  {x.origen} venta {x.venta}: total {x.total}, artículos {x.detalles}, diferencia {x.diferencia}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <div className={bloqueCls}>
        <div className="font-semibold text-slate-700">Dinero que entró por forma de pago (cortes SICAR)</div>
        <div className={p.pagos.estado === "completo" || p.pagos.estado === "con_datos" ? "text-slate-500" : "text-amber-800"}>
          {p.pagos.texto}
        </div>
        {p.pagos.formas.map((f) => (
          <Renglon key={f.id} nombre={f.nombre} valor={`${f.texto}${f.porcentaje ? ` · ${f.porcentaje}` : ""}`} />
        ))}
        {p.pagos.total && <Renglon nombre="Total de los cortes" valor={p.pagos.total} />}
        {p.pagos.diferencia && <Renglon nombre="Diferencia" valor={p.pagos.diferencia} />}
        <p className="text-[11px] text-slate-500">
          Incluye abonos y anticipos y se cuenta por día de corte, así que no cuadra al centavo con las ventas. Es solo para ver
          cómo entra el dinero.
        </p>
      </div>

      {g && <DetalleGastos g={g} />}
    </div>
  );
}

function BotonDetalle({ abierto, onClick }) {
  const Icono = abierto ? ChevronDown : ChevronRight;
  return (
    <button type="button" onClick={onClick} className={botonDetalleCls} aria-expanded={abierto}>
      <Icono size={14} /> {abierto ? "Ocultar detalle" : "Ver detalle"}
    </button>
  );
}

function ResumenPagos({ pagos }) {
  return (
    <div className="min-w-0 text-xs space-y-1 break-words">
      {pagos.formas.filter(f => f.id === '1' || f.id === '6').map(f => (
        <Renglon key={f.id} nombre={f.nombre} valor={`${f.texto}${f.porcentaje ? ` · ${f.porcentaje}` : ''}`} />
      ))}
      <p className="text-slate-500">{pagos.texto}</p>
    </div>
  );
}

function RenglonTabla({ p, g, abierto, onAlternar, leyenda, esTotal }) {
  return (
    <>
      <tr className={`border-b border-slate-100 ${esTotal ? "border-t-2 border-t-slate-300 bg-blue-50/50" : ""}`}>
        <td className={celdaCls}>
          <div className="font-medium">{p.nombre}</div>
          <Avisos avisos={p.avisos} />
          <BotonDetalle abierto={abierto} onClick={onAlternar} />
        </td>
        <td className={celdaCls}><Medida {...p.venta} comparaciones={p.comparaciones.venta} /></td>
        <td className={celdaCls}><Medida texto={p.numero.texto} comparaciones={p.comparaciones.numero} /></td>
        <td className={celdaCls}><Medida texto={p.ticket.texto} comparaciones={p.comparaciones.ticket} /></td>
        <td className={celdaCls}><Medida texto={p.descuento.texto} comparaciones={p.comparaciones.descuento} /></td>
        <td className={celdaCls}><Utilidad u={p.utilidad} /></td>
        <td className={`${celdaCls} text-xs text-slate-600`}>
          <div className="break-words">{p.margen}</div>
          <div className="text-slate-500 break-words">{p.cobertura}</div>
        </td>
        <td className={celdaCls}><ResumenPagos pagos={p.pagos} /></td>
        <td className={celdaCls}><Gasto texto={g.propios} nota={g.nota} /></td>
        <td className={celdaCls}><Gasto texto={g.parteCedis} /></td>
        <td className={celdaCls}><Neta n={g.neta} /></td>
      </tr>
      {abierto && (
        <tr className="border-b border-slate-100 bg-slate-50/60">
          <td colSpan={11} className="px-4 py-3"><Detalle p={p} g={g} leyenda={leyenda} /></td>
        </tr>
      )}
    </>
  );
}

function Tarjeta({ p, g, abierto, onAlternar, leyenda, esTotal }) {
  return (
    <div className={`${tarjetaCls} ${esTotal ? "border-2 border-[#1a7fe8]/30" : ""}`}>
      <div className="font-semibold min-w-0 break-words">{p.nombre}</div>
      <Avisos avisos={p.avisos} />
      <Medida {...p.venta} comparaciones={p.comparaciones.venta} grande />
      <div className="grid grid-cols-2 gap-2">
        <div><div className="text-[11px] text-slate-500">Número de ventas</div><Medida texto={p.numero.texto} comparaciones={p.comparaciones.numero} /></div>
        <div><div className="text-[11px] text-slate-500">Ticket promedio</div><Medida texto={p.ticket.texto} comparaciones={p.comparaciones.ticket} /></div>
        <div>
          <div className="text-[11px] text-slate-500">% de descuento</div>
          <Medida texto={p.descuento.texto} comparaciones={p.comparaciones.descuento} />
        </div>
        <div><div className="text-[11px] text-slate-500">{ROTULO_UTILIDAD}</div><Utilidad u={p.utilidad} /></div>
        <div><div className="text-[11px] text-slate-500">Gastos propios</div><Gasto texto={g.propios} nota={g.nota} /></div>
        <div><div className="text-[11px] text-slate-500">Parte CEDIS</div><Gasto texto={g.parteCedis} /></div>
        <div className="col-span-2"><div className="text-[11px] text-slate-500">{ROTULO_NETA}</div><Neta n={g.neta} /></div>
      </div>
      <div className="text-xs text-slate-600 break-words">Margen: {p.margen} · {p.cobertura}</div>
      <div className="text-[11px] text-slate-500">Efectivo / Tarjeta (cortes SICAR)</div>
      <ResumenPagos pagos={p.pagos} />
      <BotonDetalle abierto={abierto} onClick={onAlternar} />
      {abierto && <Detalle p={p} g={g} leyenda={leyenda} />}
    </div>
  );
}

export default function VentasTiendas({ resumen }) {
  const [abiertos, setAbiertos] = useState(() => new Set());
  const alternar = (id) => setAbiertos((prev) => {
    const nuevo = new Set(prev);
    if (nuevo.has(id)) nuevo.delete(id); else nuevo.add(id);
    return nuevo;
  });
  const nombres = new Map((resumen.tiendas || []).map((t) => [t.sucursal_id, t.nombre || `Tienda ${t.sucursal_id}`]));
  const filas = (resumen.tiendas || []).map((t) => presentarVenta(t, nombres));
  const total = presentarTotalVentas(resumen);
  const todas = total ? [...filas, total] : filas;
  const gastos = presentarGastosDeVentas(resumen);
  const props = (p) => ({ p, g: p.id === "total" ? gastos.total : gastos.porTienda.get(p.id), abierto: abiertos.has(p.id),
    onAlternar: () => alternar(p.id), leyenda: resumen.leyenda, esTotal: p.id === "total" });

  return (
    <div className="space-y-3">
      {/* Celular y tableta chica: tarjetas, el total primero */}
      <div className="md:hidden space-y-2">
        {total && <Tarjeta key="total" {...props(total)} />}
        {filas.map((p) => <Tarjeta key={p.id} {...props(p)} />)}
      </div>

      {/* PC: tabla con su propio desplazamiento */}
      <div className="hidden md:block neu rounded-xl overflow-hidden">
        <div className="w-full overflow-x-auto">
          <table className="w-full min-w-[1350px] text-sm">
            <thead className="bg-[#1a7fe8] text-white">
              <tr>
                <th className={encabezadoCls}>Tienda</th>
                <th className={encabezadoCls}>Ventas</th>
                <th className={encabezadoCls}>Número de ventas</th>
                <th className={encabezadoCls}>Ticket promedio</th>
                <th className={encabezadoCls}>% de descuento</th>
                <th className={encabezadoCls}>{ROTULO_UTILIDAD}</th>
                <th className={encabezadoCls}>Margen y cobertura</th>
                <th className={encabezadoCls}>Efectivo / Tarjeta (cortes SICAR)</th>
                <th className={encabezadoCls}>Gastos propios</th>
                <th className={encabezadoCls}>Parte CEDIS</th>
                <th className={encabezadoCls}>{ROTULO_NETA}</th>
              </tr>
            </thead>
            <tbody>
              {todas.map((p) => <RenglonTabla key={p.id} {...props(p)} />)}
            </tbody>
          </table>
        </div>
      </div>
      <p className="text-[11px] text-slate-400">{AVISO_GASTOS} La parte CEDIS reparte en partes iguales los gastos del CEDIS entre las
        tiendas Unisound del mes; el total del negocio resta todos los gastos una sola vez.</p>
    </div>
  );
}
