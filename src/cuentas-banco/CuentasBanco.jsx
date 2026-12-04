import React, { useCallback, useEffect, useState } from "react";
import { Plus, Eye, Pencil, Landmark, Flag } from "lucide-react";
import { apiFetch } from "../api";
import { pedirLista } from "../cargaSegura";
import DetalleCuenta from "./DetalleCuenta.jsx";
import DepositosSinCuenta from "./DepositosSinCuenta.jsx";
import ModalCuenta from "./ModalCuenta.jsx";
import ModalMovimientoCuenta from "./ModalMovimientoCuenta.jsx";
import ModalSaldoBanco from "./ModalSaldoBanco.jsx";
import { pesos, terminacion, textoDiferencia, SIN_SALDO_INICIAL, botonAccionCls, botonBarraCls, errorCajaCls } from "./utilCuentas";

const pestanaCls = (activa) => `px-4 py-2 border-b-2 ${activa ? "border-[#1a7fe8] text-[#1a7fe8] font-medium" : "border-transparent text-slate-500"}`;
const iconoAccionCls = "inline-flex items-center gap-1 text-xs text-slate-600 hover:text-[#1a7fe8] px-1.5 py-1 whitespace-nowrap";

/**
 * Cuentas Bancarias: cuánto debería haber en cada cuenta según el sistema, lo último que
 * dijo el banco y la diferencia. La diferencia se muestra por CUENTA, nunca por persona
 * (spec §2): es una señal para revisar el detalle, no un señalamiento.
 * Los botones se esconden según permiso; el servidor exige cada permiso de todas formas.
 */
export default function CuentasBanco({ permisos }) {
  const puede = useCallback((clave) => !permisos || permisos.includes(clave), [permisos]);
  const [tab, setTab] = useState("cuentas");
  const [cuentas, setCuentas] = useState([]);
  const [error, setError] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [aviso, setAviso] = useState(null);
  const [detalleId, setDetalleId] = useState(null);
  // null | { tipo: "cuenta" | "movimiento" | "saldo_inicial" | "saldo_real", cuenta }
  const [modal, setModal] = useState(null);
  // Sube cada vez que algo se guarda, para que el detalle abierto vuelva a pedir sus renglones.
  const [recarga, setRecarga] = useState(0);

  const mostrarAviso = (t) => { setAviso(t); setTimeout(() => setAviso(null), 5000); };

  const cargar = useCallback(async () => {
    const { datos, error: e } = await pedirLista(() => apiFetch("/cuentas-banco"), "las cuentas bancarias");
    setCuentas(datos);
    setError(e);
    setCargando(false);
  }, []);

  useEffect(() => { cargar(); }, [cargar]);

  const alGuardar = (texto) => {
    setModal(null);
    mostrarAviso(`✅ ${texto}`);
    setRecarga((n) => n + 1);
    cargar();
  };

  const enDetalle = detalleId != null ? cuentas.find((c) => c.id === detalleId) : null;
  const modales = (
    <>
      {modal?.tipo === "cuenta" && <ModalCuenta cuenta={modal.cuenta} onCerrar={() => setModal(null)} onGuardado={alGuardar} />}
      {modal?.tipo === "movimiento" && (
        <ModalMovimientoCuenta cuentas={cuentas} cuentaInicial={modal.cuenta} onCerrar={() => setModal(null)} onGuardado={alGuardar} />
      )}
      {(modal?.tipo === "saldo_inicial" || modal?.tipo === "saldo_real") && (
        <ModalSaldoBanco cuenta={modal.cuenta} modo={modal.tipo === "saldo_inicial" ? "inicial" : "real"}
          onCerrar={() => setModal(null)} onGuardado={alGuardar} />
      )}
    </>
  );
  const barraAviso = aviso && <div className="bg-slate-800 text-white text-xs px-4 py-2 shrink-0">{aviso}</div>;

  if (enDetalle) {
    return (
      <div className="w-full h-full flex flex-col bg-background text-slate-800 text-sm">
        {barraAviso}
        <DetalleCuenta resumen={enDetalle} puede={puede} recarga={recarga} onVolver={() => setDetalleId(null)}
          onRegistrar={() => setModal({ tipo: "movimiento", cuenta: enDetalle })}
          onCambio={(texto) => { mostrarAviso(`✅ ${texto}`); cargar(); }} />
        {modales}
      </div>
    );
  }

  return (
    <div className="w-full h-full flex flex-col bg-background text-slate-800 text-sm">
      {barraAviso}
      <div className="neu rounded-none flex shrink-0 overflow-x-auto">
        <button type="button" onClick={() => setTab("cuentas")} className={pestanaCls(tab === "cuentas")}>Cuentas</button>
        {puede("administrar_cuentas") && (
          <button type="button" onClick={() => setTab("sin_cuenta")} className={pestanaCls(tab === "sin_cuenta")}>
            Depósitos sin cuenta
          </button>
        )}
      </div>

      {tab === "sin_cuenta" && puede("administrar_cuentas") ? (
        <DepositosSinCuenta cuentas={cuentas} onAsignado={(texto) => { mostrarAviso(`✅ ${texto}`); cargar(); }} />
      ) : (
        <>
          <div className="neu rounded-none px-4 py-3 flex flex-wrap gap-2 items-center shrink-0">
            {puede("registrar_movimientos_cuenta") && (
              <button type="button" onClick={() => setModal({ tipo: "movimiento", cuenta: null })} className={botonAccionCls}>
                <Plus size={16} /> Registrar movimiento
              </button>
            )}
            {puede("administrar_cuentas") && (
              <button type="button" onClick={() => setModal({ tipo: "cuenta", cuenta: null })} className={botonBarraCls}>
                <Plus size={15} /> Nueva cuenta
              </button>
            )}
          </div>

          <div className="p-4 space-y-3">
            {error && <div className={errorCajaCls}>⚠ {error} <b>Los saldos de abajo NO son confiables.</b></div>}
            <div className="neu rounded-xl overflow-hidden">
              <div className="w-full overflow-x-auto">
                <table className="w-full min-w-[860px] text-sm">
                  <thead className="bg-[#1a7fe8] text-white">
                    <tr>
                      <th className="py-2 px-3 text-left font-medium">Cuenta</th>
                      <th className="py-2 px-3 text-right font-medium">Saldo calculado</th>
                      <th className="py-2 px-3 text-right font-medium">Último saldo del banco</th>
                      <th className="py-2 px-3 text-left font-medium">Diferencia</th>
                      <th className="py-2 px-3 text-center font-medium">Acciones</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cargando && <tr><td colSpan={5} className="text-center text-slate-400 py-10">Cargando…</td></tr>}
                    {!cargando && !error && cuentas.length === 0 && (
                      <tr><td colSpan={5} className="text-center text-slate-400 py-10">Todavía no hay cuentas dadas de alta</td></tr>
                    )}
                    {cuentas.map((c) => (
                      <RenglonCuenta key={c.id} c={c} puede={puede} onDetalle={() => setDetalleId(c.id)}
                        onModal={(tipo) => setModal({ tipo, cuenta: c })} />
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <p className="text-[11px] text-slate-400">
              El saldo calculado es el saldo inicial más depósitos y entradas, menos salidas, con traspasos. La diferencia
              compara lo que dijo el banco contra lo que el sistema calcula a esa misma fecha.
            </p>
          </div>
        </>
      )}
      {modales}
    </div>
  );
}

function RenglonCuenta({ c, puede, onDetalle, onModal }) {
  const inactiva = c.activa === false;
  const diferencia = textoDiferencia(c.diferencia);
  let textoDif = diferencia;
  if (!diferencia) textoDif = c.ultimo_saldo_real ? "Sin saldo calculado a esa fecha" : "Sin saldo del banco capturado";
  const colorDif = diferencia === "Cuadra" ? "text-emerald-700 font-medium" : diferencia ? "text-amber-800 font-medium" : "text-slate-400";
  return (
    <tr className={`border-b border-slate-100 align-top ${inactiva ? "bg-slate-50 text-slate-500" : ""}`}>
      <td className="py-2 px-3">
        <div className="font-medium">
          {c.nombre}
          {inactiva && <span className="ml-1.5 text-[10px] bg-slate-200 text-slate-600 rounded px-1.5 py-0.5">Inactiva</span>}
        </div>
        <div className="text-[11px] text-slate-500">{c.banco} {terminacion(c)}</div>
      </td>
      <td className="py-2 px-3 text-right whitespace-nowrap">
        {c.saldo_calculado == null
          ? <span className="text-amber-700 text-xs whitespace-normal">{SIN_SALDO_INICIAL}</span>
          : <span className="font-semibold">{pesos(c.saldo_calculado)}</span>}
      </td>
      <td className="py-2 px-3 text-right whitespace-nowrap">
        {c.ultimo_saldo_real ? (
          <>
            <div className="font-semibold">{pesos(c.ultimo_saldo_real.saldo)}</div>
            <div className="text-[11px] text-slate-500">al {c.ultimo_saldo_real.fecha}</div>
          </>
        ) : <span className="text-slate-400">—</span>}
      </td>
      <td className={`py-2 px-3 ${colorDif}`}>{textoDif}</td>
      <td className="py-2 px-3">
        <div className="flex flex-wrap justify-center gap-1">
          <button type="button" onClick={onDetalle} className={iconoAccionCls}><Eye size={14} /> Detalle</button>
          {puede("capturar_saldo_banco") && c.saldo_inicial != null && (
            <button type="button" onClick={() => onModal("saldo_real")} className={iconoAccionCls}><Landmark size={14} /> Saldo del banco</button>
          )}
          {puede("capturar_saldo_banco") && (
            <button type="button" onClick={() => onModal("saldo_inicial")} className={iconoAccionCls}>
              <Flag size={14} /> {c.saldo_inicial == null ? "Saldo inicial" : "Corregir saldo inicial"}
            </button>
          )}
          {puede("administrar_cuentas") && (
            <button type="button" onClick={() => onModal("cuenta")} className={iconoAccionCls}><Pencil size={14} /> Editar</button>
          )}
        </div>
      </td>
    </tr>
  );
}
