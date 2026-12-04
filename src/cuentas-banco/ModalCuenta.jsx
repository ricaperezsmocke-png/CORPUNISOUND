import React, { useRef, useState } from "react";
import { X } from "lucide-react";
import { apiFetch } from "../api";
import {
  respuestaOError, inputCls, etiquetaCls, fondoModalCls, panelModalCls, cabeceraModalCls, cuerpoModalCls,
  pieModalCls, botonSecundarioCls, botonPrimarioCls, errorCajaCls,
} from "./utilCuentas";

/**
 * Alta y edición de una cuenta del catálogo, incluido activarla o desactivarla.
 * Una cuenta nunca se borra: se desactiva y su historial se queda.
 * El saldo inicial NO se captura aquí (tiene su propio permiso y su bitácora).
 */
export default function ModalCuenta({ cuenta, onCerrar, onGuardado }) {
  const editando = !!cuenta;
  const [form, setForm] = useState({
    nombre: cuenta?.nombre || "", banco: cuenta?.banco || "", ultimos4: cuenta?.ultimos4 || "",
    nota: cuenta?.nota || "", activa: cuenta ? cuenta.activa !== false : true,
  });
  const [error, setError] = useState(null);
  const [guardando, setGuardando] = useState(false);
  const enCurso = useRef(false);
  const cambiar = (campo) => (e) => setForm({ ...form, [campo]: e.target.value });

  const guardar = async (e) => {
    e.preventDefault();
    if (enCurso.current) return;
    enCurso.current = true;
    setGuardando(true);
    setError(null);
    try {
      const cuerpo = { nombre: form.nombre, banco: form.banco, ultimos4: form.ultimos4, nota: form.nota };
      if (editando) cuerpo.activa = form.activa;
      const r = await apiFetch(editando ? `/cuentas-banco/${cuenta.id}` : "/cuentas-banco", {
        method: editando ? "PUT" : "POST", body: JSON.stringify(cuerpo),
      });
      const data = await respuestaOError(r);
      onGuardado(editando ? `Cuenta ${data.nombre} actualizada` : `Cuenta ${data.nombre} dada de alta`);
    } catch (err) {
      setError(err.message);
    } finally {
      enCurso.current = false;
      setGuardando(false);
    }
  };

  return (
    <div className={fondoModalCls}>
      <div className={panelModalCls}>
        <div className={cabeceraModalCls}>
          <h3 className="font-semibold text-slate-700">{editando ? `Editar cuenta ${cuenta.nombre}` : "Nueva cuenta bancaria"}</h3>
          <button type="button" onClick={onCerrar} className="text-slate-400 hover:text-slate-600"><X size={18} /></button>
        </div>
        <form id="form-cuenta" onSubmit={guardar} className={cuerpoModalCls}>
          {error && <div className={errorCajaCls}>{error}</div>}
          <div>
            <label className={etiquetaCls}>Nombre *</label>
            <input required value={form.nombre} onChange={cambiar("nombre")} className={inputCls} placeholder="Ej. BBVA Ocosingo" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={etiquetaCls}>Banco *</label>
              <input required value={form.banco} onChange={cambiar("banco")} className={inputCls} />
            </div>
            <div>
              <label className={etiquetaCls}>Últimos 4 dígitos *</label>
              <input required value={form.ultimos4} onChange={cambiar("ultimos4")} className={inputCls}
                inputMode="numeric" pattern="\d{4}" maxLength={4} title="Exactamente 4 dígitos" />
            </div>
          </div>
          <div>
            <label className={etiquetaCls}>Nota</label>
            <textarea rows={2} value={form.nota} onChange={cambiar("nota")} className={inputCls} />
          </div>
          {editando && (
            <label className="flex items-start gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={form.activa} onChange={(e) => setForm({ ...form, activa: e.target.checked })}
                className="mt-0.5" />
              <span>
                Cuenta activa
                <span className="block text-xs text-slate-500">
                  Una cuenta inactiva ya no se ofrece para registrar depósitos ni movimientos. No se borra: su historial y su
                  saldo se siguen viendo aquí.
                </span>
              </span>
            </label>
          )}
        </form>
        <div className={pieModalCls}>
          <button type="button" onClick={onCerrar} className={botonSecundarioCls}>Cancelar</button>
          <button type="submit" form="form-cuenta" disabled={guardando} className={botonPrimarioCls}>
            {guardando ? "Guardando..." : editando ? "Guardar cambios" : "Dar de alta"}
          </button>
        </div>
      </div>
    </div>
  );
}
