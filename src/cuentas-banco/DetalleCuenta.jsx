import React, { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Ban, Download, FileText, Plus } from "lucide-react";
import { apiFetch } from "../api";
import { hoyLocal } from "../fechas";
import { pedirDato, pedirLista } from "../cargaSegura";
import { descargarCSV } from "../reportes/exportarCSV.js";
import {
  pesos, terminacion, rangoDelMes, textoDiferencia, SIN_SALDO_INICIAL, respuestaOError, inputCls, etiquetaCls,
  fondoModalCls, panelModalCls, cabeceraModalCls, cuerpoModalCls, pieModalCls, botonSecundarioCls, botonPeligroCls,
  botonBarraCls, botonAccionCls, errorCajaCls, descripcionLegible,
} from "./utilCuentas";

const ORIGEN_TEXTO = { deposito: "Depósito", movimiento: "Movimiento" };

/** Concepto del renglón: etiqueta del tipo y, en traspasos, la otra cuenta con su flecha. */
function concepto(r) {
  if (!r.cuenta_contraria) return r.etiqueta;
  return r.signo === "+" ? `${r.etiqueta} ← desde ${r.cuenta_contraria}` : `${r.etiqueta} → hacia ${r.cuenta_contraria}`;
}

/**
 * Detalle de una cuenta por mes: depósitos, entradas, salidas y traspasos, en orden.
 * Los cancelados se ven (tachados, con su motivo) pero no suman. Los anteriores o del
 * mismo día del saldo inicial se ven, pero tampoco suman: ya están dentro de ese saldo.
 */
export default function DetalleCuenta({ resumen, puede, recarga, onVolver, onRegistrar, onCambio }) {
  const [mes, setMes] = useState(hoyLocal().slice(0, 7));
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState(null);
  const [cancelando, setCancelando] = useState(null); // renglón a cancelar
  const [motivo, setMotivo] = useState("");
  const [errorCancelar, setErrorCancelar] = useState(null);
  const [enviando, setEnviando] = useState(false);
  const [cambiosHistorial, setCambiosHistorial] = useState(0);
  const enCurso = useRef(false);

  const cargar = useCallback(async () => {
    if (!mes) return;
    const { fecha_inicio, fecha_fin } = rangoDelMes(mes);
    const { datos: d, error: e } = await pedirDato(
      () => apiFetch(`/cuentas-banco/${resumen.id}/detalle?fecha_inicio=${fecha_inicio}&fecha_fin=${fecha_fin}`),
      "el detalle de la cuenta"
    );
    setDatos(d);
    setError(e);
  }, [mes, resumen.id]);

  // `recarga` sube cuando se registra algo desde fuera de esta pantalla (modal de movimiento).
  useEffect(() => { cargar(); }, [cargar, recarga]);

  const renglones = datos?.renglones || [];
  const sumados = renglones.filter((r) => r.suma_al_saldo);
  const entradas = sumados.filter((r) => r.signo === "+").reduce((s, r) => s + Math.round(r.monto * 100), 0) / 100;
  const salidas = sumados.filter((r) => r.signo === "-").reduce((s, r) => s + Math.round(r.monto * 100), 0) / 100;

  const cancelar = async (e) => {
    e.preventDefault();
    if (enCurso.current || !cancelando) return;
    enCurso.current = true;
    setEnviando(true);
    setErrorCancelar(null);
    try {
      const r = await apiFetch(`/cuentas-banco/movimientos/${cancelando.id}/cancelar`, {
        method: "PUT", body: JSON.stringify({ motivo }),
      });
      await respuestaOError(r);
      const folio = cancelando.folio;
      setCancelando(null);
      setMotivo("");
      setCambiosHistorial((n) => n + 1);
      cargar();
      onCambio(`Movimiento ${folio} cancelado`);
    } catch (err) {
      setErrorCancelar(err.message);
    } finally {
      enCurso.current = false;
      setEnviando(false);
    }
  };

  const exportar = () => {
    const encabezados = ["Fecha", "Folio", "Origen", "Concepto", "Descripción", "Entrada", "Salida", "Estatus", "Suma al saldo",
      "Registró", "Comprobante", "Motivo de cancelación"];
    const filas = renglones.map((r) => [
      r.fecha, r.folio, ORIGEN_TEXTO[r.origen] || r.origen, concepto(r), r.descripcion || "",
      r.signo === "+" ? Number(r.monto).toFixed(2) : "", r.signo === "-" ? Number(r.monto).toFixed(2) : "",
      r.estatus, r.suma_al_saldo ? "Sí" : "No", r.usuario_nombre || "", r.drive_link || "", r.motivo_cancelacion || "",
    ]);
    filas.push([]);
    filas.push(["TOTAL QUE SUMA AL SALDO", "", "", "", "", entradas.toFixed(2), salidas.toFixed(2)]);
    descargarCSV(`cuenta_${resumen.nombre}_${mes}.csv`, encabezados, filas);
  };

  const diferencia = textoDiferencia(resumen.diferencia);

  return (
    <div className="flex flex-col min-h-0 min-w-0 max-w-full">
      <div className="neu rounded-none px-4 py-3 flex flex-wrap gap-3 items-end shrink-0">
        <button type="button" onClick={onVolver} className={botonBarraCls}><ArrowLeft size={15} /> Cuentas</button>
        <div className="min-w-0">
          <div className="font-semibold text-slate-700 truncate">{resumen.nombre}</div>
          <div className="text-xs text-slate-500">{resumen.banco} {terminacion(resumen)}{resumen.activa === false ? " · Inactiva" : ""}</div>
        </div>
        <div>
          <label className={etiquetaCls}>Mes</label>
          <input type="month" value={mes} onChange={(e) => setMes(e.target.value)} className="neu-campo rounded-lg px-2 py-1.5 text-sm" />
        </div>
        <button type="button" onClick={exportar} disabled={!datos} className={botonBarraCls}><Download size={15} /> Exportar CSV</button>
        {puede("registrar_movimientos_cuenta") && resumen.activa !== false && (
          <button type="button" onClick={onRegistrar} className={botonAccionCls}><Plus size={16} /> Registrar movimiento</button>
        )}
      </div>

      <div className="p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="neu rounded-xl p-3">
            <div className="text-xs text-slate-500">Saldo calculado hoy</div>
            <div className="font-semibold text-slate-800">
              {resumen.saldo_calculado == null ? <span className="text-amber-700 text-sm">{SIN_SALDO_INICIAL}</span> : pesos(resumen.saldo_calculado)}
            </div>
            {resumen.saldo_inicial != null && (
              <div className="text-[11px] text-slate-400">Desde {pesos(resumen.saldo_inicial)} al {resumen.saldo_inicial_fecha}</div>
            )}
          </div>
          <div className="neu rounded-xl p-3">
            <div className="text-xs text-slate-500">Último saldo del banco</div>
            <div className="font-semibold text-slate-800">
              {resumen.ultimo_saldo_real ? pesos(resumen.ultimo_saldo_real.saldo) : <span className="text-slate-400 text-sm">Sin capturar</span>}
            </div>
            {resumen.ultimo_saldo_real && <div className="text-[11px] text-slate-400">Al cierre del {resumen.ultimo_saldo_real.fecha}</div>}
          </div>
          <div className="neu rounded-xl p-3">
            <div className="text-xs text-slate-500">Diferencia a esa fecha</div>
            <div className={`font-semibold text-sm ${diferencia === "Cuadra" ? "text-emerald-700" : "text-amber-800"}`}>
              {diferencia || <span className="text-slate-400">—</span>}
            </div>
          </div>
        </div>

        {error && <div className={errorCajaCls}>⚠ {error}</div>}

        <div className="neu rounded-xl overflow-hidden">
          <div className="w-full overflow-x-auto">
            <table className="w-full min-w-[820px] text-sm">
              <thead className="bg-[#1a7fe8] text-white">
                <tr>
                  <th className="py-2 px-3 text-left font-medium">Fecha</th>
                  <th className="py-2 px-3 text-left font-medium">Folio</th>
                  <th className="py-2 px-3 text-left font-medium">Concepto</th>
                  <th className="py-2 px-3 text-left font-medium">Registró</th>
                  <th className="py-2 px-3 text-center font-medium">Comprobante</th>
                  <th className="py-2 px-3 text-right font-medium">Monto</th>
                  <th className="py-2 px-3 text-center font-medium">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {datos && renglones.length === 0 && (
                  <tr><td colSpan={7} className="text-center text-slate-400 py-10">Sin movimientos en el mes</td></tr>
                )}
                {renglones.map((r) => (
                  <RenglonDetalle key={`${r.origen}-${r.id}`} r={r} puede={puede}
                    onCancelar={() => { setCancelando(r); setMotivo(""); setErrorCancelar(null); }} />
                ))}
              </tbody>
              {renglones.length > 0 && (
                <tfoot>
                  <tr className="bg-slate-100 font-semibold">
                    <td colSpan={5} className="py-2 px-3">Lo que suma al saldo en el mes</td>
                    <td className="py-2 px-3 text-right whitespace-nowrap">
                      <div className="text-emerald-700">+{pesos(entradas)}</div>
                      <div className="text-red-600">−{pesos(salidas)}</div>
                    </td>
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
        <p className="text-[11px] text-slate-400">
          Los depósitos se cancelan desde Estado de Cuenta. Los renglones tachados están cancelados y no suman.
        </p>
        <HistorialCuenta key={resumen.id} cuentaId={resumen.id} recarga={recarga} cambios={cambiosHistorial} />
      </div>

      {cancelando && (
        <div className={fondoModalCls}>
          <div className={panelModalCls}>
            <div className={cabeceraModalCls}>
              <h3 className="font-semibold text-slate-700">Cancelar movimiento {cancelando.folio}</h3>
            </div>
            <form id="form-cancelar-movimiento" onSubmit={cancelar} className={cuerpoModalCls}>
              {errorCancelar && <div className={errorCajaCls}>{errorCancelar}</div>}
              <p className="text-sm text-slate-700">
                {concepto(cancelando)} por <b>{pesos(cancelando.monto)}</b> del {cancelando.fecha}.
              </p>
              <p className="text-xs text-slate-500">
                No se borra: queda marcado como cancelado con tu nombre y el motivo, su comprobante se conserva y deja de contar
                en el saldo calculado.
              </p>
              <div>
                <label className={etiquetaCls}>Motivo *</label>
                <textarea required rows={3} value={motivo} onChange={(e) => setMotivo(e.target.value)} className={inputCls} />
              </div>
            </form>
            <div className={pieModalCls}>
              <button type="button" onClick={() => setCancelando(null)} className={botonSecundarioCls}>Volver</button>
              <button type="submit" form="form-cancelar-movimiento" disabled={enviando} className={botonPeligroCls}>
                {enviando ? "Cancelando..." : "Cancelar movimiento"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const ETIQUETAS_HISTORIAL = {
  cuenta: { creacion: "Creación de la cuenta", edicion: "Edición de la cuenta", saldo_inicial: "Saldo inicial" },
  movimiento: { creacion: "Movimiento registrado", cancelacion: "Cancelación de movimiento", folio_sin_usar: "Folio sin usar" },
  saldo_banco: { creacion: "Saldo del banco", cancelacion: "Cancelación de saldo del banco" },
  deposito: { cuenta: "Cuenta asignada a depósito" },
};

function HistorialCuenta({ cuentaId, recarga, cambios }) {
  const [estado, setEstado] = useState({ datos: null, error: null });
  useEffect(() => {
    let vigente = true;
    pedirLista(() => apiFetch(`/cuentas-banco/${cuentaId}/historial`), "el historial de la cuenta")
      .then((resultado) => { if (vigente) setEstado(resultado); });
    return () => { vigente = false; };
  }, [cuentaId, recarga, cambios]);

  return (
    <section className="neu rounded-xl p-3 min-w-0 max-w-full" aria-label="Historial">
      <h3 className="font-semibold text-slate-700">Historial</h3>
      <p className="text-sm text-slate-500 mb-3">Todo cambio a esta cuenta queda aquí y no se puede borrar.</p>
      {estado.error && <div role="alert" className={errorCajaCls}>{estado.error}</div>}
      {!estado.datos && !estado.error && <p className="text-sm text-slate-500">Cargando historial...</p>}
      {!estado.error && estado.datos?.length === 0 && <p className="text-sm text-slate-500">Sin cambios registrados.</p>}
      <ol className="space-y-3">
        {(estado.datos || []).map((r, i) => (
          <li key={i} className="border-t border-slate-200 pt-3 text-sm [overflow-wrap:anywhere]">
            <div className="font-medium text-slate-700">{ETIQUETAS_HISTORIAL[r.origen]?.[r.tipo] || r.tipo}</div>
            <div className="text-xs text-slate-500">
              <time dateTime={r.fecha}>{new Date(r.fecha).toLocaleString("es-MX")}</time> · {r.usuario}
            </div>
            <p className="mt-1 text-slate-600 whitespace-pre-wrap">{descripcionLegible(r)}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

function RenglonDetalle({ r, puede, onCancelar }) {
  const cancelado = r.estatus === "cancelado";
  const colorMonto = cancelado ? "text-slate-400 line-through" : r.signo === "+" ? "text-emerald-700" : "text-red-600";
  return (
    <tr className={`border-b border-slate-100 align-top ${cancelado ? "bg-slate-50" : ""}`}>
      <td className="py-2 px-3 whitespace-nowrap">{r.fecha}</td>
      <td className={`py-2 px-3 font-medium whitespace-nowrap ${cancelado ? "line-through text-slate-400" : ""}`}>{r.folio}</td>
      <td className="py-2 px-3">
        <div className={cancelado ? "line-through text-slate-400" : ""}>{concepto(r)}</div>
        {r.descripcion && <div className="text-[11px] text-slate-500 max-w-[260px] truncate" title={r.descripcion}>{r.descripcion}</div>}
        {cancelado && <div className="text-[11px] text-red-600">Cancelado: {r.motivo_cancelacion || "sin motivo"}</div>}
        {!cancelado && !r.suma_al_saldo && (
          <div className="text-[11px] text-amber-700">No suma: es anterior al saldo inicial o la cuenta no tiene saldo inicial</div>
        )}
      </td>
      <td className="py-2 px-3">{r.usuario_nombre || "—"}</td>
      <td className="py-2 px-3 text-center">
        {r.drive_link ? (
          <a href={r.drive_link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[#1a7fe8] hover:underline">
            <FileText size={14} /> Ver
          </a>
        ) : <span className="text-slate-300">—</span>}
      </td>
      <td className={`py-2 px-3 text-right font-medium whitespace-nowrap ${colorMonto}`}>
        {r.signo === "+" ? "+" : "−"}{pesos(r.monto)}
      </td>
      <td className="py-2 px-3 text-center">
        {r.origen === "movimiento" && !cancelado && puede("cancelar_movimientos_cuenta") && (
          <button type="button" onClick={onCancelar} className="text-slate-500 hover:text-red-600 px-1" title="Cancelar movimiento">
            <Ban size={15} />
          </button>
        )}
      </td>
    </tr>
  );
}
