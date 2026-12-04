import React, { useRef, useState } from "react";
import { X, Upload } from "lucide-react";
import { apiFetch } from "../api";
import { hoyLocal } from "../fechas";
import {
  pesos, prepararComprobante, leerArchivoComoBase64, respuestaOError, inputCls, etiquetaCls, fondoModalCls,
  panelModalCls, cabeceraModalCls, cuerpoModalCls, pieModalCls, botonSecundarioCls, botonPrimarioCls, errorCajaCls,
} from "./utilCuentas";

/**
 * Captura de un saldo de la cuenta. Dos usos con el mismo permiso (capturar_saldo_banco):
 *  - modo "inicial": el punto de partida del saldo calculado. Corregirlo exige motivo
 *    (el servidor guarda el anterior, el nuevo, quién y por qué).
 *  - modo "real": lo que dice el banco al cierre de un día, para compararlo contra el
 *    calculado. El comprobante es opcional: si Drive falla el saldo se guarda igual.
 * El saldo puede ser 0 o negativo (sobregiro). Ninguna fecha puede ser futura.
 */
export default function ModalSaldoBanco({ cuenta, modo, onCerrar, onGuardado }) {
  const inicial = modo === "inicial";
  const corrigiendo = inicial && cuenta.saldo_inicial != null;
  const hoy = hoyLocal();
  const [form, setForm] = useState(() => {
    const diaAnterior = new Date(`${hoy}T12:00:00Z`);
    diaAnterior.setUTCDate(diaAnterior.getUTCDate() - 1);
    return { saldo: "", fecha: inicial ? diaAnterior.toISOString().slice(0, 10) : hoy, motivo: "", nota: "" };
  });
  const [archivo, setArchivo] = useState(null);
  const [pesoOriginal, setPesoOriginal] = useState(null);
  const [comprimiendo, setComprimiendo] = useState(false);
  const [error, setError] = useState(null);
  const [guardando, setGuardando] = useState(false);
  const enCurso = useRef(false);
  const seleccion = useRef(0);
  const cambiar = (campo) => (e) => setForm({ ...form, [campo]: e.target.value });

  const elegirArchivo = async (e) => {
    const campo = e.target;
    const original = campo.files?.[0];
    if (!original) return;
    const id = ++seleccion.current;
    setComprimiendo(true);
    setError(null);
    try {
      const listo = await prepararComprobante(original);
      if (id !== seleccion.current) return;
      setArchivo(listo.archivo);
      setPesoOriginal(listo.pesoOriginal);
    } catch (err) {
      if (id === seleccion.current) setError(err.message);
    } finally {
      if (id === seleccion.current) setComprimiendo(false);
      campo.value = "";
    }
  };

  const guardar = async (e) => {
    e.preventDefault();
    if (enCurso.current) return;
    enCurso.current = true;
    setGuardando(true);
    setError(null);
    try {
      let r;
      if (inicial) {
        const cuerpo = { saldo: form.saldo, fecha: form.fecha, motivo: form.motivo };
        r = await apiFetch(`/cuentas-banco/${cuenta.id}/saldo-inicial`, { method: "PUT", body: JSON.stringify(cuerpo) });
      } else {
        const cuerpo = { saldo: form.saldo, fecha: form.fecha, nota: form.nota };
        if (archivo) {
          const contenido_base64 = await leerArchivoComoBase64(archivo);
          cuerpo.archivo = { nombre_archivo: archivo.name, tipo_mime: archivo.type, contenido_base64 };
        }
        r = await apiFetch(`/cuentas-banco/${cuenta.id}/saldos-banco`, { method: "POST", body: JSON.stringify(cuerpo) });
      }
      const data = await respuestaOError(r);
      if (inicial) return onGuardado(`Saldo inicial de ${cuenta.nombre} guardado`);
      const sinComprobante = archivo && !data.drive_link ? " — el comprobante no se pudo subir a Drive" : "";
      onGuardado(`Saldo del banco de ${cuenta.nombre} guardado${sinComprobante}`);
    } catch (err) {
      setError(err.message);
    } finally {
      enCurso.current = false;
      setGuardando(false);
    }
  };

  const titulo = inicial ? (corrigiendo ? "Corregir saldo inicial" : "Capturar saldo inicial") : "Capturar saldo del banco";

  return (
    <div className={fondoModalCls}>
      <div className={panelModalCls}>
        <div className={cabeceraModalCls}>
          <h3 className="font-semibold text-slate-700">{titulo} — {cuenta.nombre}</h3>
          <button type="button" onClick={onCerrar} className="text-slate-400 hover:text-slate-600"><X size={18} /></button>
        </div>
        <form id="form-saldo-banco" onSubmit={guardar} className={cuerpoModalCls}>
          {error && <div className={errorCajaCls}>{error}</div>}
          <p className="text-xs text-slate-500">
            {inicial
              ? "Escribe la cifra con que cerró el banco ESE día, tal como aparece en el estado de cuenta. "
                + "Si cambias la fecha, cambia también la cifra. Lo de ese día ya está incluido en esa cifra; "
                + "el sistema suma y resta a partir del día siguiente."
              : "Escribe lo que dice el banco al cierre del día. El sistema lo compara contra lo que calcula a esa misma fecha."}
          </p>
          {corrigiendo && (
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1.5">
              Saldo inicial actual: <b>{pesos(cuenta.saldo_inicial)}</b> al {cuenta.saldo_inicial_fecha}. Corregirlo queda en la
              bitácora con el valor anterior, el nuevo, quién lo cambió y el motivo.
            </p>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={etiquetaCls}>Saldo *</label>
              <input required type="number" step="0.01" value={form.saldo} onChange={cambiar("saldo")} className={inputCls} />
              <p className="text-[11px] text-slate-400 mt-1">Si la cuenta está sobregirada, escríbelo con signo menos.</p>
            </div>
            <div>
              <label className={etiquetaCls}>Al cierre del día *</label>
              <input required type="date" value={form.fecha} onChange={cambiar("fecha")} className={inputCls}
                max={hoy} min={inicial ? undefined : cuenta.saldo_inicial_fecha || undefined} />
            </div>
          </div>
          {corrigiendo && (
            <div>
              <label className={etiquetaCls}>Motivo de la corrección *</label>
              <textarea required rows={2} value={form.motivo} onChange={cambiar("motivo")} className={inputCls} />
            </div>
          )}
          {!inicial && (
            <>
              <div>
                <label className={etiquetaCls}>Nota</label>
                <textarea rows={2} value={form.nota} onChange={cambiar("nota")} className={inputCls} />
              </div>
              <div>
                <label className={etiquetaCls}>Estado de cuenta o captura del banco (opcional — PDF, JPG o PNG, máx. 10 MB)</label>
                <input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={elegirArchivo} className="text-sm max-w-full" />
                {comprimiendo && <p className="text-xs text-slate-500 mt-1">Preparando la imagen...</p>}
                {archivo && !comprimiendo && (
                  <p className="text-xs text-emerald-700 mt-1 flex items-center gap-1">
                    <Upload size={12} /> {archivo.name} ({(archivo.size / 1024).toFixed(0)} KB
                    {pesoOriginal ? ` — comprimida desde ${(pesoOriginal / 1024 / 1024).toFixed(1)} MB` : ""})
                  </p>
                )}
              </div>
            </>
          )}
        </form>
        <div className={pieModalCls}>
          <button type="button" onClick={onCerrar} className={botonSecundarioCls}>Cancelar</button>
          <button type="submit" form="form-saldo-banco" disabled={guardando || comprimiendo} className={botonPrimarioCls}>
            {guardando ? "Guardando..." : "Guardar saldo"}
          </button>
        </div>
      </div>
    </div>
  );
}
