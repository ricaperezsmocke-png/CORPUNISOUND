import React, { useEffect, useRef, useState } from "react";
import { ventaEnLinea } from "./api.js";
import { pesosACentavos, centavosATexto } from "./modelo.js";

const FONDO = "fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4";
const VENTANA = "w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-lg bg-white p-5 shadow-xl";
const TITULO = "text-lg font-semibold text-slate-900";
const CAMPO = "mt-1 w-full rounded-md border border-slate-400 px-3 py-2 text-sm";
const BTN = "rounded-md px-4 py-2 text-sm font-medium disabled:opacity-50";
const BTN_PRIMARIO = `${BTN} bg-blue-700 text-white hover:bg-blue-800`;
const BTN_PELIGRO = `${BTN} bg-red-700 text-white hover:bg-red-800`;
const BTN_SECUNDARIO = `${BTN} border border-slate-400 bg-white text-slate-700`;
const ERROR = "mt-3 rounded-md border border-red-300 bg-red-50 p-2 text-sm text-red-800";
const LISTA = "mt-2 max-h-48 overflow-y-auto rounded-md border border-slate-200 p-2 text-xs";

// Ventana con foco inicial, cierre con Escape y regreso del foco a quien la abrió.
function Ventana({ titulo, onCerrar, children }) {
  const caja = useRef(null);
  useEffect(() => {
    const anterior = document.activeElement;
    caja.current?.querySelector("input, button")?.focus();
    const tecla = (e) => { if (e.key === "Escape") onCerrar(); };
    document.addEventListener("keydown", tecla);
    return () => { document.removeEventListener("keydown", tecla); anterior?.focus?.(); };
  }, [onCerrar]);
  return (
    <div className={FONDO} role="dialog" aria-modal="true" aria-label={titulo}>
      <div ref={caja} className={VENTANA}>
        <h2 className={TITULO}>{titulo}</h2>
        {children}
      </div>
    </div>
  );
}

// Envío único: el botón se deshabilita mientras espera y solo después de la respuesta se da por hecho.
function useEnvio(onHecho) {
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState("");
  const enviar = async (accion) => {
    if (enviando) return;
    setEnviando(true);
    setError("");
    try {
      await accion();
      onHecho();
    } catch (e) {
      setError(e.message);
      if (e.status === 409) onHecho({ conflicto: true, mensaje: e.message });
    } finally {
      setEnviando(false);
    }
  };
  return { enviando, error, enviar };
}

export function ModalPrecio({ producto, onCerrar, onHecho }) {
  const actual = producto.precio_centavos;
  const [texto, setTexto] = useState(actual ? (actual / 100).toFixed(2) : "");
  const centavos = pesosACentavos(texto);
  const { enviando, error, enviar } = useEnvio(onHecho);
  const enviarFormulario = (e) => {
    e.preventDefault();
    if (centavos == null) return;
    enviar(() => ventaEnLinea.guardarPrecio(producto.clave, centavos, producto.precio_version));
  };
  return (
    <Ventana titulo={`Precio web de ${producto.clave}`} onCerrar={onCerrar}>
      <p className="mt-1 text-sm text-slate-600">{producto.descripcion}</p>
      <form onSubmit={enviarFormulario} className="mt-4">
        <label className="block text-sm font-medium text-slate-800">
          Precio final al cliente, con IVA incluido
          <input className={CAMPO} inputMode="decimal" value={texto} onChange={(e) => setTexto(e.target.value)}
            placeholder="Ej. 12,500.00" aria-describedby="ayuda-precio" />
        </label>
        <p id="ayuda-precio" className="mt-1 text-xs text-slate-500">
          {actual ? `Precio actual: ${centavosATexto(actual)}. ` : "Todavía no tiene precio web. "}
          {texto && centavos == null ? "Escribe un precio mayor a cero, con máximo dos decimales." : ""}
          {centavos != null ? `Se guardará: ${centavosATexto(centavos)}` : ""}
        </p>
        {error && <p role="alert" className={ERROR}>{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className={BTN_SECUNDARIO} onClick={onCerrar}>Cancelar</button>
          <button type="submit" className={BTN_PRIMARIO} disabled={centavos == null || enviando || centavos === actual}>
            {enviando ? "Guardando…" : "Guardar precio"}
          </button>
        </div>
      </form>
    </Ventana>
  );
}

// Autorizar un grupo es una foto: se muestra exactamente quién entra y quién no antes de confirmar.
export function ModalGrupo({ selector, onCerrar, onHecho }) {
  const [vista, setVista] = useState(null);
  const [errorCarga, setErrorCarga] = useState("");
  const { enviando, error, enviar } = useEnvio(onHecho);
  useEffect(() => {
    let vigente = true;
    ventaEnLinea.previsualizar(selector).then((v) => { if (vigente) setVista(v); }).catch((e) => { if (vigente) setErrorCarga(e.message); });
    return () => { vigente = false; };
  }, [selector]);
  const nombre = selector.tipo === "categoria" ? `la línea ${selector.categoria} de ${selector.departamento}`
    : `el departamento ${selector.departamento}`;
  return (
    <Ventana titulo={`Autorizar ${nombre}`} onCerrar={onCerrar}>
      {!vista && !errorCarga && <p className="mt-3 text-sm text-slate-600" role="status">Cargando productos…</p>}
      {errorCarga && <p role="alert" className={ERROR}>{errorCarga}</p>}
      {vista && (
        <>
          <p className="mt-3 text-sm text-slate-700">
            Se autorizan <strong>{vista.miembros.length}</strong> productos que hoy están en el grupo. Los que entren
            después NO quedan autorizados: aparecerán en «Nuevos por aprobar».
          </p>
          <ul className={LISTA} aria-label="Productos que se autorizan">
            {vista.miembros.map((m) => <li key={m.clave}>{m.clave}</li>)}
          </ul>
          {vista.bloqueados.length > 0 && (
            <>
              <p className="mt-3 text-sm text-slate-700">No entran ({vista.bloqueados.length}):</p>
              <ul className={LISTA} aria-label="Productos que no entran">
                {vista.bloqueados.map((b) => <li key={b.clave}>{b.clave} — {b.motivo.replace(/_/g, " ")}</li>)}
              </ul>
            </>
          )}
        </>
      )}
      {error && <p role="alert" className={ERROR}>{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className={BTN_SECUNDARIO} onClick={onCerrar}>Cancelar</button>
        <button type="button" className={BTN_PRIMARIO} disabled={!vista?.miembros.length || enviando}
          onClick={() => enviar(() => ventaEnLinea.autorizarGrupo(selector, vista.hash))}>
          {enviando ? "Autorizando…" : `Autorizar ${vista?.miembros.length ?? ""} productos`}
        </button>
      </div>
    </Ventana>
  );
}

const ACCIONES = {
  autorizar: { titulo: "Autorizar producto", boton: "Autorizar", peligro: false,
    texto: "El producto queda autorizado para venta en línea. Con precio web se da de alta apagado en la página; se vende cuando tenga foto y se prenda la venta." },
  levantar: { titulo: "Levantar exclusión y autorizar", boton: "Levantar y autorizar", peligro: false,
    texto: "Este producto estaba excluido. Al confirmar se levanta la exclusión y queda autorizado. Las dos cosas quedan en el historial." },
  excluir: { titulo: "Excluir producto", boton: "Excluir", peligro: true,
    texto: "El producto queda fuera de internet aunque su grupo esté autorizado, y no vuelve a entrar al autorizar el grupo otra vez." },
  revocar: { titulo: "Revocar producto", boton: "Revocar", peligro: true,
    texto: "Se retira la autorización del producto en todos sus orígenes (individual y de grupo)." },
};

export function ModalConfirmar({ accion, producto, onCerrar, onHecho }) {
  const a = ACCIONES[accion];
  const { enviando, error, enviar } = useEnvio(onHecho);
  const revision = producto.autorizacion.revision;
  const ejecutar = () => enviar(() => {
    if (accion === "excluir") return ventaEnLinea.excluirProducto(producto.clave, revision);
    if (accion === "revocar") return ventaEnLinea.revocarProducto(producto.clave, revision);
    return ventaEnLinea.autorizarProducto(producto.clave, revision, accion === "levantar");
  });
  return (
    <Ventana titulo={`${a.titulo}: ${producto.clave}`} onCerrar={onCerrar}>
      <p className="mt-1 text-sm text-slate-600">{producto.descripcion}</p>
      <p className="mt-3 text-sm text-slate-800">{a.texto}</p>
      {error && <p role="alert" className={ERROR}>{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className={BTN_SECUNDARIO} onClick={onCerrar}>Cancelar</button>
        <button type="button" className={a.peligro ? BTN_PELIGRO : BTN_PRIMARIO} disabled={enviando} onClick={ejecutar}>
          {enviando ? "Guardando…" : a.boton}
        </button>
      </div>
    </Ventana>
  );
}

export function ModalRevocarGrupo({ grupo, onCerrar, onHecho }) {
  const { enviando, error, enviar } = useEnvio(onHecho);
  const nombre = grupo.tipo === "categoria" ? `la línea ${grupo.categoria} de ${grupo.departamento}` : `el departamento ${grupo.departamento}`;
  return (
    <Ventana titulo={`Revocar ${nombre}`} onCerrar={onCerrar}>
      <p className="mt-3 text-sm text-slate-800">
        Se retira la autorización de todos los productos que entraron por este grupo. Los que también estén autorizados
        por otro camino (individual u otro grupo) siguen autorizados.
      </p>
      {error && <p role="alert" className={ERROR}>{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className={BTN_SECUNDARIO} onClick={onCerrar}>Cancelar</button>
        <button type="button" className={BTN_PELIGRO} disabled={enviando}
          onClick={() => enviar(() => ventaEnLinea.revocarGrupo(grupo.id, grupo.version))}>
          {enviando ? "Revocando…" : "Revocar grupo"}
        </button>
      </div>
    </Ventana>
  );
}
