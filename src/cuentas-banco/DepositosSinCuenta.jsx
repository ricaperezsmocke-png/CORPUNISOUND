import React, { useCallback, useEffect, useRef, useState } from "react";
import { FileText } from "lucide-react";
import { apiFetch } from "../api";
import { pedirLista } from "../cargaSegura";
import {
  pesos, terminacion, respuestaOError, fondoModalCls, panelModalCls, cabeceraModalCls, cuerpoModalCls,
  pieModalCls, botonSecundarioCls, botonPrimarioCls, errorCajaCls,
} from "./utilCuentas";

const selectCls = "neu-campo rounded-lg px-2 py-1 text-sm w-full min-w-[160px]";
const asignarCls = "px-3 py-1 text-sm bg-[#1a7fe8] text-white rounded hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed";

/**
 * Depósitos activos registrados antes de que existieran las cuentas (o mientras no había
 * ninguna activa). Se les asigna cuenta UNA sola vez: después ya no se puede cambiar
 * (si fue un error, se cancela el depósito y se vuelve a registrar). Por eso hay un paso
 * de confirmación propio antes de mandar la asignación.
 */
export default function DepositosSinCuenta({ cuentas, onAsignado }) {
  const activas = cuentas.filter((c) => c.activa !== false);
  const [depositos, setDepositos] = useState([]);
  const [error, setError] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [eleccion, setEleccion] = useState({}); // { [deposito_id]: cuenta_id }
  const [confirmando, setConfirmando] = useState(null); // { deposito, cuenta }
  const [errorAsignar, setErrorAsignar] = useState(null);
  const [asignando, setAsignando] = useState(false);
  const enCurso = useRef(false);

  const cargar = useCallback(async () => {
    setCargando(true);
    // sucursal_id=todas explícito: si no, apiFetch filtra por la tienda del encabezado y
    // esconde depósitos de otras sucursales que también necesitan su cuenta.
    const { datos, error: e } = await pedirLista(
      () => apiFetch("/depositos?estatus=activo&sucursal_id=todas"), "los depósitos sin cuenta"
    );
    setDepositos(datos.filter((d) => d.estatus === "activo" && d.cuenta_id == null));
    setError(e);
    setCargando(false);
  }, []);

  useEffect(() => { cargar(); }, [cargar]);

  const pedirConfirmacion = (d) => {
    const cuenta = activas.find((c) => String(c.id) === eleccion[d.id]);
    if (!cuenta) return;
    setErrorAsignar(null);
    setConfirmando({ deposito: d, cuenta });
  };

  const asignar = async (e) => {
    e.preventDefault();
    if (enCurso.current || !confirmando) return;
    enCurso.current = true;
    setAsignando(true);
    setErrorAsignar(null);
    try {
      const { deposito, cuenta } = confirmando;
      const r = await apiFetch(`/depositos/${deposito.id}/cuenta`, {
        method: "PUT", body: JSON.stringify({ cuenta_id: cuenta.id }),
      });
      await respuestaOError(r);
      setConfirmando(null);
      onAsignado(`Depósito ${deposito.folio} asignado a ${cuenta.nombre}`);
      cargar();
    } catch (err) {
      setErrorAsignar(err.message);
    } finally {
      enCurso.current = false;
      setAsignando(false);
    }
  };

  return (
    <div className="p-4 space-y-3">
      <p className="text-xs text-slate-500">
        Depósitos activos que no dicen a qué cuenta entraron. Mientras no tengan cuenta, no suman al saldo calculado de
        ninguna. La asignación es de una sola vez y no se puede deshacer.
      </p>
      {error && <div className={errorCajaCls}>⚠ {error}</div>}
      {activas.length === 0 && (
        <div className={errorCajaCls}>No hay cuentas activas a las cuales asignar. Da de alta una cuenta primero.</div>
      )}
      <div className="neu rounded-xl overflow-hidden">
        <div className="w-full overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="bg-[#1a7fe8] text-white">
              <tr>
                <th className="py-2 px-3 text-left font-medium">Folio</th>
                <th className="py-2 px-3 text-left font-medium">Fecha</th>
                <th className="py-2 px-3 text-left font-medium">Sucursal</th>
                <th className="py-2 px-3 text-left font-medium">Referencia</th>
                <th className="py-2 px-3 text-right font-medium">Monto</th>
                <th className="py-2 px-3 text-left font-medium">Cuenta a la que entró</th>
                <th className="py-2 px-3" />
              </tr>
            </thead>
            <tbody>
              {!cargando && depositos.length === 0 && !error && (
                <tr><td colSpan={7} className="text-center text-slate-400 py-10">Todos los depósitos activos tienen cuenta</td></tr>
              )}
              {cargando && <tr><td colSpan={7} className="text-center text-slate-400 py-10">Cargando…</td></tr>}
              {depositos.map((d) => (
                <tr key={d.id} className="border-b border-slate-100">
                  <td className="py-2 px-3 font-medium whitespace-nowrap">
                    {d.folio}
                    {d.drive_link && (
                      <a href={d.drive_link} target="_blank" rel="noreferrer" className="ml-1.5 text-[#1a7fe8]" title="Ver ficha">
                        <FileText size={13} className="inline" />
                      </a>
                    )}
                  </td>
                  <td className="py-2 px-3 whitespace-nowrap">{d.fecha}</td>
                  <td className="py-2 px-3">{d.sucursal_nombre}</td>
                  <td className="py-2 px-3">{d.referencia || "—"}</td>
                  <td className="py-2 px-3 text-right whitespace-nowrap">{pesos(d.monto)}</td>
                  <td className="py-2 px-3">
                    <select value={eleccion[d.id] || ""} onChange={(e) => setEleccion({ ...eleccion, [d.id]: e.target.value })}
                      className={selectCls} disabled={activas.length === 0}>
                      <option value="">Elige la cuenta…</option>
                      {activas.map((c) => <option key={c.id} value={c.id}>{c.nombre} {terminacion(c)}</option>)}
                    </select>
                  </td>
                  <td className="py-2 px-3 text-right">
                    <button type="button" onClick={() => pedirConfirmacion(d)} disabled={!eleccion[d.id]} className={asignarCls}>
                      Asignar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {confirmando && (
        <div className={fondoModalCls}>
          <div className={panelModalCls}>
            <div className={cabeceraModalCls}>
              <h3 className="font-semibold text-slate-700">Confirmar cuenta del depósito {confirmando.deposito.folio}</h3>
            </div>
            <form id="form-asignar-cuenta" onSubmit={asignar} className={cuerpoModalCls}>
              {errorAsignar && <div className={errorCajaCls}>{errorAsignar}</div>}
              <p className="text-sm text-slate-700">
                Depósito <b>{confirmando.deposito.folio}</b> de {confirmando.deposito.sucursal_nombre}, del{" "}
                {confirmando.deposito.fecha}, por <b>{pesos(confirmando.deposito.monto)}</b>.
              </p>
              <p className="text-sm text-slate-700">
                Va a quedar en la cuenta <b>{confirmando.cuenta.nombre} {terminacion(confirmando.cuenta)}</b> ({confirmando.cuenta.banco}).
              </p>
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                <p className="font-semibold">Esto no se puede deshacer.</p>
                <p className="mt-1 text-[13px]">
                  Una vez asignada, la cuenta del depósito ya no se puede cambiar. Si te equivocas, hay que cancelar el depósito
                  en Estado de Cuenta y volver a registrarlo.
                </p>
              </div>
            </form>
            <div className={pieModalCls}>
              <button type="button" onClick={() => setConfirmando(null)} className={botonSecundarioCls}>Volver</button>
              <button type="submit" form="form-asignar-cuenta" disabled={asignando} className={botonPrimarioCls}>
                {asignando ? "Asignando..." : "Sí, asignar a esta cuenta"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
