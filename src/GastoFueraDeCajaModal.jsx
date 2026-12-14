import React, { useEffect, useRef, useState } from "react";
import { HelpCircle, Upload, X } from "lucide-react";
import { apiFetch } from "./api";
import { pedirLista } from "./cargaSegura";
import { hoyLocal } from "./fechas";
import { comprimirImagen } from "./comprimirImagen";
import { sucursalesParaFueraDeCaja, fechaMinimaFueraDeCaja } from "./tablero-negocio/utilGastos";

/**
 * Gasto fuera de caja (plan 2026-12-11, tarea 10): renta, nómina o pagos de meses pasados que NO salieron del cajón de hoy.
 * Se registra con la sucursal y la fecha que se eligen aquí y nunca entra a ningún corte: así no le resta a la cajera
 * del turno abierto dinero que no salió de su cajón. El servidor exige registrar_gasto_fuera_de_caja y alcance global,
 * valida sucursal, fecha (hasta 24 meses atrás), mes abierto y comprobante; esta pantalla solo ayuda a capturarlo.
 * Mismo formato de envío que el gasto normal de Gastos.jsx (campos del gasto + archivo en base64).
 */
const inputCls = "neu-campo w-full rounded-lg px-2.5 py-1.5 text-sm";
const FORMAS_PAGO = ["EFECTIVO", "TRANSFERENCIA", "TARJETA"];
const MIME_OK = ["application/pdf", "image/jpeg", "image/png"];
const TAM_MAX = 10 * 1024 * 1024;
const AVISO = "Este gasto no se descuenta de ningún corte de caja. Úsalo para gastos que no salieron del cajón de hoy: "
  + "renta, nómina o pagos de meses pasados.";
const botonArchivoCls = "inline-flex min-h-11 cursor-pointer items-center justify-center rounded-lg bg-[#1a7fe8] px-4 py-2 text-sm "
  + "font-medium text-white hover:bg-blue-700";
const botonGuardarCls = "min-h-11 px-4 py-1.5 text-sm bg-[#1a7fe8] text-white rounded hover:bg-blue-700 disabled:opacity-40 "
  + "disabled:cursor-not-allowed";
const FORM_VACIO = {
  sucursal_id: "", fecha: "", categoria_id: "", concepto: "", descripcion: "", monto: "", forma_pago: "",
  proveedor_id: "", numero_factura: "",
};

function leerArchivoComoBase64(archivo) {
  return new Promise((resolve, reject) => {
    const lector = new FileReader();
    lector.onload = () => resolve(String(lector.result).split(",")[1]);
    lector.onerror = reject;
    lector.readAsDataURL(archivo);
  });
}

export default function GastoFueraDeCajaModal({ arbol, proveedores, onCerrar, onGuardado, onAyuda, categoriaElegida }) {
  const hoy = hoyLocal();
  const [form, setForm] = useState({ ...FORM_VACIO, fecha: hoy });
  const [sucursales, setSucursales] = useState([]);
  const [errorSucursales, setErrorSucursales] = useState(null);
  const [archivo, setArchivo] = useState(null);
  const [comprimiendo, setComprimiendo] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState(null);
  const enCurso = useRef(false);
  const seleccion = useRef(0);

  useEffect(() => {
    let vivo = true;
    pedirLista(() => apiFetch("/sucursales"), "las sucursales").then(({ datos, error: e }) => {
      if (!vivo) return;
      setSucursales(sucursalesParaFueraDeCaja(datos));
      setErrorSucursales(e || null);
    });
    return () => { vivo = false; seleccion.current++; };
  }, []);

  // La chuleta de categorías vive en Gastos.jsx: cuando elige una, llega aquí.
  useEffect(() => {
    if (categoriaElegida) setForm((f) => ({ ...f, categoria_id: String(categoriaElegida.id) }));
  }, [categoriaElegida]);

  const cambiar = (campo) => (e) => setForm((f) => ({ ...f, [campo]: e.target.value }));

  const elegirArchivo = async (e) => {
    const original = e.target.files?.[0];
    if (!original) return;
    if (!MIME_OK.includes(original.type)) return setError("Solo se acepta PDF, JPG o PNG");
    const id = ++seleccion.current;
    setComprimiendo(true);
    setError(null);
    try {
      const listo = await comprimirImagen(original);
      if (id !== seleccion.current) return;
      if (listo.size > TAM_MAX) return setError("El archivo no puede pesar más de 10 MB");
      setArchivo(listo);
    } catch (err) {
      if (id === seleccion.current) setError("No se pudo preparar la imagen: " + err.message);
    } finally {
      if (id === seleccion.current) setComprimiendo(false);
    }
  };

  const guardar = async (e) => {
    e.preventDefault();
    if (!archivo) return setError("El comprobante es obligatorio");
    // Un gasto duplicado cuenta dos veces dinero que salió una sola vez.
    if (enCurso.current) return;
    enCurso.current = true;
    setGuardando(true);
    setError(null);
    try {
      const contenido_base64 = await leerArchivoComoBase64(archivo);
      const r = await apiFetch("/gastos/fuera-de-caja", {
        method: "POST",
        body: JSON.stringify({
          ...form, sucursal_id: Number(form.sucursal_id),
          archivo: { nombre_archivo: archivo.name, tipo_mime: archivo.type, contenido_base64 },
        }),
      });
      const data = await r.json().catch(() => null);
      if (!r.ok) throw new Error(data?.error || "No se pudo registrar el gasto. Intenta de nuevo.");
      const sucursal = sucursales.find((s) => String(s.id) === String(form.sucursal_id))?.nombre || "la sucursal elegida";
      onGuardado(`Gasto ${data.folio} registrado fuera de caja en ${sucursal} con fecha ${form.fecha}`);
    } catch (err) {
      // El mensaje del servidor va tal cual (mes cerrado, fecha fuera de rango, sin permiso…).
      setError(err.message);
    } finally {
      enCurso.current = false;
      setGuardando(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-40 p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="titulo-fuera-de-caja"
        className="neu-panel rounded-2xl shadow-xl w-full max-w-lg max-h-[92vh] flex flex-col overflow-hidden">
        <div className="px-4 py-3 border-b border-black/5 flex items-center justify-between shrink-0">
          <h3 id="titulo-fuera-de-caja" className="font-semibold text-slate-700">Gasto fuera de caja</h3>
          <button type="button" onClick={onCerrar} disabled={guardando} aria-label="Cerrar"
            className="text-slate-400 hover:text-slate-600 disabled:opacity-40"><X size={18} /></button>
        </div>

        <form id="form-gasto-fuera-de-caja" onSubmit={guardar} className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1.5">{AVISO}</p>
          {error && <p role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-2 py-1.5">{error}</p>}
          {errorSucursales && <p role="alert" className="text-xs text-red-700">{errorSucursales}</p>}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="fdc-sucursal" className="text-xs text-slate-500 block mb-1">Sucursal *</label>
              <select id="fdc-sucursal" required value={form.sucursal_id} onChange={cambiar("sucursal_id")} className={inputCls}>
                <option value="">Elige la sucursal</option>
                {sucursales.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="fdc-fecha" className="text-xs text-slate-500 block mb-1">Fecha del gasto *</label>
              <input id="fdc-fecha" required type="date" value={form.fecha} max={hoy} min={fechaMinimaFueraDeCaja(hoy)}
                onChange={cambiar("fecha")} className={inputCls} />
            </div>
          </div>

          <div>
            <label htmlFor="fdc-categoria" className="text-xs text-slate-500 flex items-center gap-1.5 mb-1">
              Categoría *
              {onAyuda && (
                <button type="button" onClick={onAyuda} className="text-[#1a7fe8] hover:text-blue-700" title="¿En qué categoría va cada gasto?">
                  <HelpCircle size={14} />
                </button>
              )}
            </label>
            <select id="fdc-categoria" required value={form.categoria_id} onChange={cambiar("categoria_id")} className={inputCls}>
              <option value="">Elige una categoría</option>
              {arbol.map((g) => (
                <optgroup key={g.id} label={g.nombre}>
                  {g.hijas.map((h) => <option key={h.id} value={h.id}>{h.nombre}</option>)}
                </optgroup>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="fdc-concepto" className="text-xs text-slate-500 block mb-1">Concepto *</label>
            <input id="fdc-concepto" required value={form.concepto} onChange={cambiar("concepto")} className={inputCls}
              placeholder="Renta de noviembre" />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="fdc-monto" className="text-xs text-slate-500 block mb-1">Monto *</label>
              <input id="fdc-monto" required type="number" step="0.01" min="0.01" value={form.monto} onChange={cambiar("monto")}
                className={inputCls} />
            </div>
            <div>
              <label htmlFor="fdc-forma" className="text-xs text-slate-500 block mb-1">Forma de pago *</label>
              <select id="fdc-forma" required value={form.forma_pago} onChange={cambiar("forma_pago")} className={inputCls}>
                <option value="">Elige la forma de pago</option>
                {FORMAS_PAGO.map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="fdc-descripcion" className="text-xs text-slate-500 block mb-1">Descripción</label>
            <textarea id="fdc-descripcion" rows={2} value={form.descripcion} onChange={cambiar("descripcion")} className={inputCls} />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="fdc-proveedor" className="text-xs text-slate-500 block mb-1">Proveedor</label>
              <select id="fdc-proveedor" value={form.proveedor_id} onChange={cambiar("proveedor_id")} className={inputCls}>
                <option value="">Sin proveedor</option>
                {(proveedores || []).map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="fdc-factura" className="text-xs text-slate-500 block mb-1">No. de factura</label>
              <input id="fdc-factura" value={form.numero_factura} onChange={cambiar("numero_factura")} className={inputCls} />
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 p-3">
            <label className="text-xs text-slate-500 block mb-2">Comprobante * (PDF, JPG o PNG, máx. 10 MB)</label>
            <label className={botonArchivoCls}>
              Tomar foto o elegir comprobante
              <input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={elegirArchivo} className="sr-only" />
            </label>
            {comprimiendo && <p className="text-xs text-slate-500 mt-1">Preparando la imagen...</p>}
            {archivo && !comprimiendo && (
              <p className="text-xs text-emerald-700 mt-1 flex items-center gap-1">
                <Upload size={12} /> {archivo.name} ({(archivo.size / 1024).toFixed(0)} KB)
              </p>
            )}
          </div>
        </form>

        <div className="px-4 py-3 border-t border-black/5 flex items-center justify-end gap-2 shrink-0">
          {!archivo && <span className="text-xs text-slate-500 mr-auto">Adjunta el comprobante para poder guardar</span>}
          <button type="button" onClick={onCerrar} disabled={guardando}
            className="min-h-11 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 rounded disabled:opacity-40">Cancelar</button>
          <button type="submit" form="form-gasto-fuera-de-caja" disabled={!archivo || guardando || comprimiendo} className={botonGuardarCls}>
            {guardando ? "Guardando..." : "Guardar gasto fuera de caja"}
          </button>
        </div>
      </div>
    </div>
  );
}
