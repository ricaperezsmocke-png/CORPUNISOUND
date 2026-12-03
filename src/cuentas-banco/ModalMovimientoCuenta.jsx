import React, { useRef, useState } from "react";
import { X, Upload } from "lucide-react";
import { apiFetch } from "../api";
import {
  TIPOS_MOVIMIENTO, GRUPOS_TIPO, terminacion, prepararComprobante, leerArchivoComoBase64, respuestaOError,
  inputCls, etiquetaCls, fondoModalCls, panelModalCls, cabeceraModalCls, cuerpoModalCls, pieModalCls,
  botonSecundarioCls, botonPrimarioCls, errorCajaCls,
} from "./utilCuentas";

/**
 * Registrar una entrada, una salida o un traspaso entre cuentas.
 * El comprobante es OBLIGATORIO y queda en Drive; el folio, la fecha (la de hoy) y el nombre
 * de quien registra los pone el servidor. La dirección (entra/sale) la decide el servidor a
 * partir del tipo: aquí el agrupado solo ayuda a elegir.
 */
export default function ModalMovimientoCuenta({ cuentas, cuentaInicial, onCerrar, onGuardado }) {
  const activas = cuentas.filter((c) => c.activa !== false);
  const inicialValida = activas.some((c) => c.id === cuentaInicial?.id) ? String(cuentaInicial.id) : "";
  const [form, setForm] = useState({
    tipo: "", cuenta_id: inicialValida, cuenta_destino_id: "", monto: "", descripcion: "", referencia: "",
  });
  const [archivo, setArchivo] = useState(null);
  const [pesoOriginal, setPesoOriginal] = useState(null);
  const [comprimiendo, setComprimiendo] = useState(false);
  const [error, setError] = useState(null);
  const [guardando, setGuardando] = useState(false);
  const enCurso = useRef(false);
  const seleccion = useRef(0);
  const cambiar = (campo) => (e) => setForm({ ...form, [campo]: e.target.value });
  const esTraspaso = form.tipo === "TRASPASO";
  const destinos = activas.filter((c) => String(c.id) !== form.cuenta_id);
  // Si el origen pasa a ser la cuenta destino elegida, el destino se borra: nunca origen = destino.
  const elegirOrigen = (e) => {
    const cuenta_id = e.target.value;
    setForm({ ...form, cuenta_id, cuenta_destino_id: form.cuenta_destino_id === cuenta_id ? "" : form.cuenta_destino_id });
  };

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
    if (!archivo) return setError("El comprobante es obligatorio: adjunta el PDF o la foto del movimiento.");
    // Un doble clic registraría dos veces el mismo dinero.
    if (enCurso.current) return;
    enCurso.current = true;
    setGuardando(true);
    setError(null);
    try {
      const contenido_base64 = await leerArchivoComoBase64(archivo);
      const cuerpo = {
        tipo: form.tipo, cuenta_id: Number(form.cuenta_id), monto: form.monto,
        descripcion: form.descripcion, referencia: form.referencia,
        archivo: { nombre_archivo: archivo.name, tipo_mime: archivo.type, contenido_base64 },
      };
      if (esTraspaso) cuerpo.cuenta_destino_id = Number(form.cuenta_destino_id);
      const r = await apiFetch("/cuentas-banco/movimientos", { method: "POST", body: JSON.stringify(cuerpo) });
      const data = await respuestaOError(r);
      onGuardado(`Movimiento ${data.folio} registrado`);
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
          <h3 className="font-semibold text-slate-700">Registrar movimiento de cuenta</h3>
          <button type="button" onClick={onCerrar} className="text-slate-400 hover:text-slate-600"><X size={18} /></button>
        </div>
        <form id="form-movimiento-cuenta" onSubmit={guardar} className={cuerpoModalCls}>
          {error && <div className={errorCajaCls}>{error}</div>}
          {activas.length === 0 && (
            <div className={errorCajaCls}>No hay cuentas activas. Da de alta una cuenta antes de registrar movimientos.</div>
          )}
          <div>
            <label className={etiquetaCls}>Tipo *</label>
            <select required value={form.tipo} onChange={cambiar("tipo")} className={inputCls}>
              <option value="">Elige el tipo…</option>
              {GRUPOS_TIPO.map((g) => (
                <optgroup key={g.direccion} label={g.nombre}>
                  {TIPOS_MOVIMIENTO.filter((t) => t.direccion === g.direccion).map((t) => (
                    <option key={t.tipo} value={t.tipo}>{t.etiqueta}</option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>
          <div className={esTraspaso ? "grid grid-cols-1 sm:grid-cols-2 gap-3" : ""}>
            <div>
              <label className={etiquetaCls}>{esTraspaso ? "Cuenta origen *" : "Cuenta *"}</label>
              <select required value={form.cuenta_id} onChange={elegirOrigen} className={inputCls}>
                <option value="">Elige la cuenta…</option>
                {activas.map((c) => <option key={c.id} value={c.id}>{c.nombre} {terminacion(c)}</option>)}
              </select>
            </div>
            {esTraspaso && (
              <div>
                <label className={etiquetaCls}>Cuenta destino *</label>
                <select required value={form.cuenta_destino_id} onChange={cambiar("cuenta_destino_id")} className={inputCls}>
                  <option value="">Elige la cuenta…</option>
                  {destinos.map((c) => <option key={c.id} value={c.id}>{c.nombre} {terminacion(c)}</option>)}
                </select>
              </div>
            )}
          </div>
          <div>
            <label className={etiquetaCls}>Monto *</label>
            <input required type="number" step="0.01" min="0.01" value={form.monto} onChange={cambiar("monto")} className={inputCls} />
          </div>
          <div>
            <label className={etiquetaCls}>Descripción *</label>
            <input required value={form.descripcion} onChange={cambiar("descripcion")} className={inputCls}
              placeholder={esTraspaso ? "Por qué se mueve el dinero" : "A quién o de quién, y por qué"} />
          </div>
          <div>
            <label className={etiquetaCls}>Referencia</label>
            <input value={form.referencia} onChange={cambiar("referencia")} className={inputCls} placeholder="No. de operación, factura, etc." />
          </div>
          <div>
            <label className={etiquetaCls}>Comprobante * (PDF, JPG o PNG, máx. 10 MB)</label>
            <input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={elegirArchivo} className="text-sm max-w-full" />
            {comprimiendo && <p className="text-xs text-slate-500 mt-1">Preparando la imagen...</p>}
            {archivo && !comprimiendo && (
              <p className="text-xs text-emerald-700 mt-1 flex items-center gap-1">
                <Upload size={12} /> {archivo.name} ({(archivo.size / 1024).toFixed(0)} KB
                {pesoOriginal ? ` — comprimida desde ${(pesoOriginal / 1024 / 1024).toFixed(1)} MB` : ""})
              </p>
            )}
          </div>
          <p className="text-xs text-slate-500">
            Se registra con la fecha de hoy y con tu nombre. No se puede borrar: si te equivocas, se cancela con motivo y se
            vuelve a registrar.
          </p>
        </form>
        <div className={pieModalCls}>
          <button type="button" onClick={onCerrar} className={botonSecundarioCls}>Cancelar</button>
          <button type="submit" form="form-movimiento-cuenta" disabled={guardando || comprimiendo || activas.length === 0}
            className={botonPrimarioCls}>
            {guardando ? "Guardando..." : "Registrar movimiento"}
          </button>
        </div>
      </div>
    </div>
  );
}
