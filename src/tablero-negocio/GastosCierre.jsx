import React, { useCallback, useEffect, useRef, useState } from "react";
import { Lock, Unlock, X } from "lucide-react";
import { apiFetch } from "../api";
import { mensajeDeFallo, mensajeSinConexion } from "../cargaSegura";
import { nombreMes } from "./utilVentas";
import { filasCierre, motivoReaperturaValido, presentarHistorialCierres, MES_EN_CURSO_TEXTO } from "./utilGastos";

/**
 * Cierre de gastos por tienda y mes (plan 2026-12-11, tarea 9). Hasta que la tienda y el CEDIS estén cerrados, la
 * utilidad neta dice «Pendiente de gastos». Los botones solo se ven con cerrar_gastos_mes; el servidor vuelve a exigir el
 * permiso y el alcance global, y rechaza cerrar el mes en curso. Aquí no se calcula dinero: todo sale de utilGastos.js.
 */
const seccionCls = "rounded-xl border border-slate-200 bg-white/60 p-3 space-y-3 min-w-0";
const errorCls = "bg-red-50 border border-red-300 text-red-700 text-sm rounded px-3 py-2 flex flex-wrap items-center gap-2";
const renglonCls = "flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 py-2 min-w-0";
const botonCerrarCls = "inline-flex items-center gap-1.5 rounded-lg bg-[#1a7fe8] px-3 min-h-[44px] text-sm text-white hover:bg-blue-700";
const botonReabrirCls = "inline-flex items-center gap-1.5 neu-boton rounded-lg px-3 min-h-[44px] text-sm text-slate-700";
const fondoModalCls = "fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4";
const modalCls = "neu-panel rounded-2xl shadow-xl w-full max-w-md max-h-[92vh] flex flex-col overflow-hidden";
const pieModalCls = "px-4 py-3 border-t border-black/5 flex justify-end gap-2 shrink-0";
const botonVolverCls = "min-h-11 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 rounded disabled:opacity-40";
const botonEnviarCls = "min-h-11 px-4 py-1.5 text-sm bg-[#1a7fe8] text-white rounded hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed";
const campoCls = "neu-campo w-full rounded-lg px-2.5 py-1.5 text-sm";
const COLOR_ESTADO = { cerrado: "text-emerald-700", desfasado: "text-red-700", abierto: "text-amber-800" };

async function pedirGastos(mes) {
  try {
    const r = await apiFetch(`/tablero-negocio/gastos?mes=${mes}`);
    if (r.status === 401 || r.status === 403) return { denegado: true };
    const cuerpo = await r.json().catch(() => null);
    if (!r.ok || !cuerpo) return { error: mensajeDeFallo("los gastos del mes", cuerpo?.error) };
    return { datos: cuerpo };
  } catch {
    return { error: mensajeSinConexion("los gastos del mes") };
  }
}

/** Manda el cierre o la reapertura. Devuelve el mensaje de error del servidor tal cual, o null si salió bien. */
async function enviar(ruta, cuerpo) {
  try {
    const r = await apiFetch(ruta, { method: "POST", body: JSON.stringify(cuerpo) });
    if (r.ok) return null;
    const datos = await r.json().catch(() => null);
    return datos?.error || "No se pudo guardar. Intenta de nuevo.";
  } catch {
    return "No se pudo conectar con el sistema. Revisa tu internet: el cambio NO se guardó.";
  }
}

function Modal({ titulo, idTitulo, onCerrar, ocupado, children, pie }) {
  return (
    <div className={fondoModalCls}>
      <div role="dialog" aria-modal="true" aria-labelledby={idTitulo} className={modalCls}>
        <div className="px-4 py-3 border-b border-black/5 flex items-center justify-between shrink-0">
          <h3 id={idTitulo} className="font-semibold text-slate-700">{titulo}</h3>
          <button type="button" onClick={onCerrar} disabled={ocupado} aria-label="Cerrar"
            className="text-slate-400 hover:text-slate-600 disabled:opacity-40"><X size={18} /></button>
        </div>
        {children}
        <div className={pieModalCls}>{pie}</div>
      </div>
    </div>
  );
}

export default function GastosCierre({ mes, permisos, recarga, onCambio, onDenegado }) {
  const [vista, setVista] = useState({ mes: null, datos: null, error: null, cargando: true });
  const [accion, setAccion] = useState(null); // { tipo: "cerrar" | "reabrir", fila }
  const [motivo, setMotivo] = useState("");
  const [confirmado, setConfirmado] = useState(false);
  const [errorAccion, setErrorAccion] = useState(null);
  const [guardando, setGuardando] = useState(false);
  const enCurso = useRef(false);
  const turno = useRef(0);
  const avisarDenegado = useRef(onDenegado);
  avisarDenegado.current = onDenegado;

  useEffect(() => () => { turno.current++; }, []);

  const cargar = useCallback(async (m) => {
    const t = ++turno.current;
    // Las cifras del mes anterior se borran en cuanto se pide otro mes: nunca quedan bajo un título nuevo.
    setVista((v) => ({ mes: m, datos: v.mes === m ? v.datos : null, error: null, cargando: true }));
    const r = await pedirGastos(m);
    if (t !== turno.current) return;
    if (r.denegado) {
      setVista({ mes: m, datos: null, error: null, cargando: false });
      avisarDenegado.current?.();
      return;
    }
    setVista({ mes: m, datos: r.datos || null, error: r.error || null, cargando: false });
  }, []);

  useEffect(() => { cargar(mes); }, [cargar, mes, recarga]);

  const datos = vista.mes === mes ? vista.datos : null;
  const filas = filasCierre(datos, permisos);
  const nombres = new Map(filas.map((f) => [Number(f.sucursal_id), f.nombre]));
  const historial = presentarHistorialCierres(datos?.historial, nombres);

  const abrir = (tipo, fila) => {
    setAccion({ tipo, fila });
    setMotivo("");
    setConfirmado(false);
    setErrorAccion(null);
  };
  const cerrarModal = () => { if (!enCurso.current) setAccion(null); };

  const confirmar = async (e) => {
    e.preventDefault();
    if (!accion || enCurso.current) return;
    const { tipo, fila } = accion;
    if (tipo === "reabrir" && !motivoReaperturaValido(motivo)) {
      setErrorAccion("Escribe el motivo de la reapertura (al menos 5 letras).");
      return;
    }
    if (tipo === "cerrar" && fila.sinGastos && !confirmado) {
      setErrorAccion("Marca la casilla para confirmar que de verdad no hubo gastos.");
      return;
    }
    enCurso.current = true;
    setGuardando(true);
    setErrorAccion(null);
    // confirmar_sin_gastos solo viaja en true si la pantalla mostró la tienda sin gastos y la persona marcó la casilla.
    const error = tipo === "cerrar"
      ? await enviar("/tablero-negocio/gastos/cierres",
        { sucursal_id: fila.sucursal_id, mes, confirmar_sin_gastos: fila.sinGastos && confirmado })
      : await enviar("/tablero-negocio/gastos/reaperturas", { sucursal_id: fila.sucursal_id, mes, motivo: motivo.trim() });
    enCurso.current = false;
    setGuardando(false);
    if (error) { setErrorAccion(error); return; }
    setAccion(null);
    cargar(mes);
    onCambio?.();
  };

  return (
    <section className={seccionCls} aria-labelledby="titulo-cierre-gastos">
      <div className="min-w-0">
        <h3 id="titulo-cierre-gastos" className="text-sm font-semibold">Cierre de gastos de {nombreMes(mes)}</h3>
        <p className="text-xs text-slate-500">
          La utilidad neta de una tienda sale con cifra solo cuando sus gastos y los del CEDIS están cerrados.
        </p>
      </div>

      {datos && !datos.cierre_permitido && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2">{MES_EN_CURSO_TEXTO}</p>
      )}
      {vista.error && vista.mes === mes && (
        <div className={errorCls} role="alert">
          <span className="min-w-0 break-words">⚠ {vista.error}</span>
          <button type="button" onClick={() => cargar(mes)} className="underline font-medium min-h-[40px]">Reintentar</button>
        </div>
      )}
      {vista.cargando && !datos && <p className="text-slate-400 py-4 text-center text-xs">Cargando gastos de {nombreMes(mes)}…</p>}

      {datos && (
        <ul className="min-w-0">
          {filas.map((f) => (
            <li key={f.sucursal_id} className={renglonCls}>
              <div className="min-w-0">
                <div className="font-medium break-words">{f.nombre}</div>
                <div className={`text-xs break-words ${COLOR_ESTADO[f.estado] || "text-slate-500"}`}>{f.texto}</div>
                {f.detalle && <div className="text-[11px] text-slate-500 break-words">{f.detalle}</div>}
                <div className="text-[11px] text-slate-500">
                  {f.sinGastos ? "Sin gastos capturados" : `${f.numero ?? "?"} gasto(s) por ${f.total}`}
                </div>
              </div>
              {f.accion === "cerrar" && (
                <button type="button" onClick={() => abrir("cerrar", f)} className={botonCerrarCls}>
                  <Lock size={15} /> Cerrar gastos de {nombreMes(mes)}
                </button>
              )}
              {f.accion === "reabrir" && (
                <button type="button" onClick={() => abrir("reabrir", f)} className={botonReabrirCls}>
                  <Unlock size={15} /> Reabrir
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {datos && (
        <div className="min-w-0">
          <h4 className="text-xs font-semibold text-slate-600 mb-1">Historial de cierres de {nombreMes(mes)}</h4>
          {historial.length === 0 && <p className="text-xs text-slate-400">Nadie ha cerrado ni reabierto este mes.</p>}
          <ul className="space-y-1">
            {historial.map((h) => (
              <li key={h.id} className="text-xs text-slate-600 break-words">
                <span className="font-medium">{h.accion}</span> de {h.tienda} por {h.por} el {h.cuando} · {h.foto}
                {h.motivo && <span className="text-slate-500"> · Motivo: {h.motivo}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {accion?.tipo === "cerrar" && (
        <Modal titulo={`Cerrar gastos de ${accion.fila.nombre}`} idTitulo="titulo-cerrar-gastos" onCerrar={cerrarModal}
          ocupado={guardando}
          pie={(
            <>
              <button type="button" onClick={cerrarModal} disabled={guardando} className={botonVolverCls}>Volver</button>
              <button type="submit" form="form-cerrar-gastos" disabled={guardando || (accion.fila.sinGastos && !confirmado)}
                className={botonEnviarCls}>
                {guardando ? "Cerrando..." : "Cerrar gastos"}
              </button>
            </>
          )}>
          <form id="form-cerrar-gastos" onSubmit={confirmar} className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3 text-sm">
            {errorAccion && <p role="alert" className="text-xs text-red-700">{errorAccion}</p>}
            <p>
              Vas a cerrar los gastos de <strong>{accion.fila.nombre}</strong> de <strong>{nombreMes(mes)}</strong>
              {accion.fila.sinGastos ? "." : ` con ${accion.fila.numero ?? "?"} gasto(s) por ${accion.fila.total}.`}
            </p>
            <p className="text-xs text-slate-500">
              Con el mes cerrado ya no se pueden registrar ni cancelar gastos de esa fecha en esta tienda. Para cambiar algo
              hay que reabrirlo con un motivo, y todo queda en el historial con tu nombre.
            </p>
            {accion.fila.sinGastos && (
              <div className="rounded border border-amber-300 bg-amber-50 p-2 space-y-2">
                <p className="text-xs text-amber-900">
                  Esta tienda no tiene ningún gasto capturado en {nombreMes(mes)}. Si cierras así, su utilidad neta saldrá sin
                  restar renta, nómina ni ningún otro gasto. Confirma solo si de verdad no hubo gastos.
                </p>
                <label className="flex items-start gap-2 text-xs text-amber-900">
                  <input type="checkbox" checked={confirmado} onChange={(e) => setConfirmado(e.target.checked)} disabled={guardando}
                    className="mt-0.5" />
                  Confirmo que en {nombreMes(mes)} no hubo gastos en {accion.fila.nombre}.
                </label>
              </div>
            )}
          </form>
        </Modal>
      )}

      {accion?.tipo === "reabrir" && (
        <Modal titulo={`Reabrir gastos de ${accion.fila.nombre}`} idTitulo="titulo-reabrir-gastos" onCerrar={cerrarModal}
          ocupado={guardando}
          pie={(
            <>
              <button type="button" onClick={cerrarModal} disabled={guardando} className={botonVolverCls}>Volver</button>
              <button type="submit" form="form-reabrir-gastos" disabled={guardando || !motivoReaperturaValido(motivo)}
                className={botonEnviarCls}>
                {guardando ? "Reabriendo..." : "Reabrir"}
              </button>
            </>
          )}>
          <form id="form-reabrir-gastos" onSubmit={confirmar} className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3 text-sm">
            {errorAccion && <p role="alert" className="text-xs text-red-700">{errorAccion}</p>}
            <p>
              Al reabrir {nombreMes(mes)} de <strong>{accion.fila.nombre}</strong>, su utilidad neta vuelve a «Pendiente de gastos»
              hasta que alguien lo cierre otra vez.
            </p>
            <div>
              <label htmlFor="motivo-reapertura" className="text-xs text-slate-500 block mb-1">Motivo *</label>
              <textarea id="motivo-reapertura" required rows={3} value={motivo} onChange={(e) => setMotivo(e.target.value)}
                disabled={guardando} className={campoCls} placeholder="Ej.: faltó capturar el recibo de luz" />
              <p className="text-[11px] text-slate-500 mt-1">Queda en el historial junto con tu nombre.</p>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
