import React, { useCallback, useEffect, useRef, useState } from "react";
import { ventaEnLinea } from "./api.js";
import {
  etiquetasDeEstados, textoCedis, formatoFecha, centavosATexto, alternarSeleccion, loteDeAprobacion, textoExclusion,
} from "./modelo.js";
import { ModalPrecio, ModalGrupo, ModalConfirmar, ModalRevocarGrupo } from "./AccionesCatalogo.jsx";
import Historial from "./Historial.jsx";
import CapturistasPrecio from "./CapturistasPrecio.jsx";
import Pagina from "./Pagina.jsx";
import { contadorDePeticiones } from "../sicar/cortesSicar.js";

const PAGINA = "mx-auto max-w-7xl p-4 sm:p-6";
const PESTANA = "rounded-t-md border border-b-0 px-4 py-2 text-sm";
const PESTANA_ON = `${PESTANA} border-slate-300 bg-white font-semibold text-slate-900`;
const PESTANA_OFF = `${PESTANA} border-transparent text-slate-600 hover:text-slate-900`;
const CAMPO = "w-full rounded-md border border-slate-400 px-3 py-2 text-sm sm:w-72";
const ENCABEZADO = "border-b border-slate-300 bg-slate-100 px-3 py-2 text-left font-semibold";
const CELDA = "border-b border-slate-200 px-3 py-2 align-top";
const BTN = "rounded-md border border-slate-400 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 disabled:opacity-50";
const BTN_AZUL = "rounded-md bg-blue-700 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50";
const BTN_ROJO = "rounded-md border border-red-400 bg-white px-3 py-1.5 text-xs font-medium text-red-700";
const AVISO = "mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900";
const ERROR = "mt-3 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800";
const TONOS = {
  verde: "border-green-300 bg-green-50 text-green-800", ambar: "border-amber-300 bg-amber-50 text-amber-900",
  rojo: "border-red-300 bg-red-50 text-red-800", gris: "border-slate-300 bg-slate-50 text-slate-700",
};
const FILTRO_ESTADOS = [
  ["", "Todos los estados"], ["autorizado", "Autorizados"], ["nuevo_por_aprobar", "Nuevos por aprobar"], ["excluido", "Excluidos"],
  ["sin_precio", "Sin precio web"], ["clave_duplicada", "Clave repetida"], ["clasificacion_en_conflicto", "Clasificación en conflicto"],
  ["clave_vacia", "Sin clave"], ["sin_dato_cedis", "Sin dato CEDIS"],
];
const MOTIVOS_CUENTA = {
  CUENTA_NO_EXISTE: "no existe una cuenta «victor»", CUENTA_INACTIVA: "la cuenta «victor» está desactivada",
  CUENTA_DUPLICADA: "hay más de una cuenta «victor»", CUENTA_SUSTITUIDA: "la cuenta «victor» fue reemplazada por otra",
  SIN_ACTIVACION: "la cuenta autorizadora no se ha vinculado",
};

function Estados({ producto }) {
  const exclusion = textoExclusion(producto.autorizacion?.exclusion);
  return (
    <ul className="flex flex-wrap gap-1" aria-label="Estado">
      {etiquetasDeEstados(producto.estados).map((e) => (
        <li key={e.id} className={`rounded border px-1.5 py-0.5 text-xs ${TONOS[e.tono]}`}>
          {e.id === "excluido" && exclusion ? exclusion : e.texto}
        </li>
      ))}
    </ul>
  );
}

function Acciones({ producto, capacidades, onAccion }) {
  const a = producto.autorizacion;
  const botones = [];
  if (capacidades.puede_capturar_precio && producto.clave && producto.autorizable && a?.identidad_observada) {
    botones.push(<button key="p" type="button" className={BTN} onClick={() => onAccion("precio", producto)}>Precio</button>);
  }
  if (capacidades.puede_autorizar && producto.clave && producto.autorizable && a?.identidad_observada) {
    if (a.efectiva) {
      botones.push(<button key="e" type="button" className={BTN_ROJO} onClick={() => onAccion("excluir", producto)}>Excluir</button>);
      botones.push(<button key="r" type="button" className={BTN_ROJO} onClick={() => onAccion("revocar", producto)}>Revocar</button>);
    } else if (a.exclusion) {
      botones.push(<button key="l" type="button" className={BTN_AZUL} onClick={() => onAccion("levantar", producto)}>Levantar y autorizar</button>);
    } else {
      botones.push(<button key="a" type="button" className={BTN_AZUL} onClick={() => onAccion("autorizar", producto)}>Autorizar</button>);
      botones.push(<button key="e" type="button" className={BTN_ROJO} onClick={() => onAccion("excluir", producto)}>Excluir</button>);
    }
  }
  return <div className="flex flex-wrap gap-1">{botones}</div>;
}

function Tabla({ filas, capacidades, onAccion, seleccion, onSeleccion }) {
  return (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full min-w-[900px] border-collapse text-sm">
        <thead>
          <tr>
            {onSeleccion && <th className={ENCABEZADO}><span className="sr-only">Seleccionar</span></th>}
            <th className={ENCABEZADO}>Clave</th>
            <th className={ENCABEZADO}>Descripción</th>
            <th className={ENCABEZADO}>Estado</th>
            <th className={ENCABEZADO}>Precio web (con IVA)</th>
            <th className={ENCABEZADO}>Existencia CEDIS</th>
            <th className={ENCABEZADO}>Acciones</th>
          </tr>
        </thead>
        <tbody>
          {filas.map((p) => {
            const llave = p.clave || `${p.fuentes[0].sucursal_id}-${p.fuentes[0].art_id}`;
            return (
              <tr key={llave}>
                {onSeleccion && (
                  <td className={CELDA}>
                    <input type="checkbox" aria-label={`Seleccionar ${p.clave}`} checked={seleccion.has(p.clave)}
                      onChange={() => onSeleccion(p.clave)} />
                  </td>
                )}
                <td className={`${CELDA} font-mono`}>{p.clave || <span className="text-slate-500">Sin clave (tienda {p.fuentes[0].sucursal_id})</span>}</td>
                <td className={CELDA}>
                  {p.descripcion}
                  <span className="block text-xs text-slate-500">{[p.departamento, p.categoria].filter(Boolean).join(" › ")}</span>
                </td>
                <td className={CELDA}><Estados producto={p} /></td>
                <td className={CELDA}>{p.precio_centavos ? centavosATexto(p.precio_centavos) : "—"}</td>
                <td className={CELDA}>
                  {textoCedis(p.cedis)}
                  {p.cedis?.dato_presente && (
                    <span className="block text-xs text-slate-500">Último cambio recibido: {formatoFecha(p.cedis.ultimo_cambio_recibido_en)}</span>
                  )}
                </td>
                <td className={CELDA}><Acciones producto={p} capacidades={capacidades} onAccion={onAccion} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Arbol({ arbol, grupos, filtro, onFiltro, capacidades, onGrupo, onRevocar }) {
  const activo = (tipo, dep, cat = null) => grupos.find((g) => g.activo === 1 && g.tipo === tipo && g.departamento === dep
    && (tipo === "departamento" || g.categoria === cat));
  const marcado = (dep, cat) => filtro.departamento === dep && (filtro.categoria || "") === (cat || "");
  const Control = ({ tipo, dep, cat }) => {
    const g = activo(tipo, dep, cat);
    if (g) {
      return (
        <span className="ml-1 text-xs text-green-700">
          Autorizado{capacidades.puede_autorizar && (
            <button type="button" className="ml-1 underline" onClick={() => onRevocar(g)}>revocar</button>
          )}
        </span>
      );
    }
    if (!capacidades.puede_autorizar) return null;
    return (
      <button type="button" className="ml-1 text-xs text-blue-700 underline"
        onClick={() => onGrupo(tipo === "departamento" ? { tipo, departamento: dep } : { tipo, departamento: dep, categoria: cat })}>
        autorizar
      </button>
    );
  };
  return (
    <nav aria-label="Departamentos y líneas" className="text-sm">
      <button type="button" className={`mb-2 block ${!filtro.departamento ? "font-semibold" : ""}`} onClick={() => onFiltro({})}>
        Todos los productos
      </button>
      <ul className="space-y-2">
        {arbol.map((d) => (
          <li key={d.departamento}>
            <button type="button" className={marcado(d.departamento, null) ? "font-semibold" : ""}
              onClick={() => onFiltro({ departamento: d.departamento })}>
              {d.departamento} <span className="text-slate-500">({d.productos})</span>
            </button>
            <Control tipo="departamento" dep={d.departamento} />
            <ul className="ml-4 mt-1 space-y-1">
              {d.categorias.map((c) => (
                <li key={c.categoria}>
                  <button type="button" className={marcado(d.departamento, c.categoria) ? "font-semibold" : ""}
                    onClick={() => onFiltro({ departamento: d.departamento, categoria: c.categoria })}>
                    {c.categoria} <span className="text-slate-500">({c.productos})</span>
                  </button>
                  <Control tipo="categoria" dep={d.departamento} cat={c.categoria} />
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export default function VentaEnLinea({ usuario }) {
  const [pestana, setPestana] = useState("catalogo");
  const [texto, setTexto] = useState("");
  const [q, setQ] = useState("");
  const [estado, setEstado] = useState("");
  const [grupo, setGrupo] = useState({});
  const [pagina, setPagina] = useState(1);
  const [datos, setDatos] = useState(null);
  const [arbol, setArbol] = useState({ arbol: [], grupos: [] });
  const [error, setError] = useState("");
  const [aviso, setAviso] = useState("");
  const [cargando, setCargando] = useState(false);
  const [modal, setModal] = useState(null);
  const [seleccion, setSeleccion] = useState(new Set());
  const [aprobando, setAprobando] = useState(false);
  const peticiones = useRef(contadorDePeticiones());
  const permitido = !usuario?.permisos || usuario.permisos.includes("ver_venta_en_linea");

  useEffect(() => {
    const t = setTimeout(() => { setQ(texto.trim()); setPagina(1); }, 300);
    return () => clearTimeout(t);
  }, [texto]);

  const cargar = useCallback(async () => {
    if (!permitido || pestana === "historial" || pestana === "capturistas" || pestana === "pagina") return;
    const n = peticiones.current.nueva();
    setCargando(true);
    setError("");
    try {
      const filtros = { q, pagina, tamano: 50, ...grupo, ...(pestana === "catalogo" ? { estado } : {}) };
      const [r, g] = await Promise.all([pestana === "nuevos" ? ventaEnLinea.nuevos(filtros) : ventaEnLinea.catalogo(filtros),
        ventaEnLinea.grupos()]);
      if (!peticiones.current.vigente(n)) return;
      setDatos(r);
      setArbol(g);
    } catch (e) {
      if (!peticiones.current.vigente(n)) return;
      setDatos(null);
      setError(e.message);
    } finally {
      if (peticiones.current.vigente(n)) setCargando(false);
    }
  }, [permitido, pestana, q, pagina, grupo, estado]);
  useEffect(() => { cargar(); }, [cargar]);

  if (!permitido) {
    return <div className={PAGINA}><p className={AVISO}>Tu rol no tiene acceso a Venta en Línea.</p></div>;
  }

  const capacidades = datos?.capacidades || {};
  const terminar = (resultado) => {
    setModal(null);
    setAviso(resultado?.conflicto ? resultado.mensaje : "");
    setSeleccion(new Set());
    cargar();
  };
  const aprobarSeleccion = async () => {
    const lote = loteDeAprobacion(seleccion, datos?.filas);
    if (!lote.length || aprobando) return;
    setAprobando(true);
    try {
      const r = await ventaEnLinea.aprobarNuevos(lote);
      terminar();
      setAviso(r.aprobados === 1 ? "Se aprobó 1 producto." : `Se aprobaron ${r.aprobados} productos.`);
    } catch (e) {
      setError(e.message);
      if (e.status === 409) cargar();
    } finally {
      setAprobando(false);
    }
  };
  const paginas = datos ? Math.max(1, Math.ceil(datos.total / datos.tamano)) : 1;
  const cambiarPestana = (p) => { setPestana(p); setPagina(1); setSeleccion(new Set()); setAviso(""); };

  return (
    <div className={PAGINA}>
      <h1 className="text-xl font-semibold text-slate-900">Venta en línea</h1>
      <p className="mt-1 text-sm text-slate-600">
        Qué productos de CEDIS pueden ir a la página y a MercadoLibre, y su precio web. Lo autorizado con precio se da de alta apagado en la página; todavía no se vende nada.
      </p>
      {datos?.cedis?.sin_contacto ? (
        <p className={AVISO} role="status">
          CEDIS no ha mandado datos en más de 24 horas (último contacto: {formatoFecha(datos.cedis.ultimo_contacto)}). Las existencias pueden no estar al día.
        </p>
      ) : datos?.cedis?.ultimo_contacto && (
        <p className="mt-2 text-sm text-slate-600">Último contacto de CEDIS: {formatoFecha(datos.cedis.ultimo_contacto)}</p>
      )}
      {datos && capacidades.autorizacion_disponible === false && (
        <p className={AVISO} role="status">
          La autorización está cerrada: {MOTIVOS_CUENTA[capacidades.motivo_autorizacion] || capacidades.motivo_autorizacion}.
          El precio web se puede seguir capturando.
        </p>
      )}
      {aviso && <p className={AVISO} role="status">{aviso}</p>}

      <div role="tablist" className="mt-4 flex flex-wrap gap-1 border-b border-slate-300">
        {[["catalogo", "Catálogo"], ["nuevos", "Nuevos por aprobar"], ["pagina", "En la página"], ["historial", "Historial"],
          ...(capacidades.puede_autorizar ? [["capturistas", "Quién captura precio"]] : [])].map(([id, nombre]) => (
          <button key={id} type="button" role="tab" aria-selected={pestana === id} className={pestana === id ? PESTANA_ON : PESTANA_OFF}
            onClick={() => cambiarPestana(id)}>{nombre}</button>
        ))}
      </div>

      {pestana === "pagina" ? <div className="mt-4"><Pagina puedeAjustar={!!capacidades.puede_autorizar} /></div>
        : pestana === "capturistas" ? <div className="mt-4"><CapturistasPrecio /></div> : pestana === "historial" ? (
        <div className="mt-4"><Historial /></div>
      ) : (
        <div className="mt-4 grid gap-4 lg:grid-cols-[260px_1fr]">
          <aside className="rounded-lg border border-slate-300 bg-white p-3">
            <Arbol arbol={arbol.arbol} grupos={arbol.grupos} filtro={grupo} capacidades={capacidades}
              onFiltro={(g) => { setGrupo(g); setPagina(1); }} onGrupo={(s) => setModal({ tipo: "grupo", selector: s })}
              onRevocar={(g) => setModal({ tipo: "revocar_grupo", grupo: g })} />
          </aside>
          <section aria-label={pestana === "nuevos" ? "Nuevos por aprobar" : "Catálogo"}>
            <div className="flex flex-wrap items-center gap-2">
              <label className="sr-only" htmlFor="venta-buscar">Buscar</label>
              <input id="venta-buscar" className={CAMPO} value={texto} onChange={(e) => setTexto(e.target.value)}
                placeholder="Buscar por clave o descripción" />
              {pestana === "catalogo" && (
                <>
                  <label className="sr-only" htmlFor="venta-estado">Estado</label>
                  <select id="venta-estado" className="rounded-md border border-slate-400 px-2 py-2 text-sm" value={estado}
                    onChange={(e) => { setEstado(e.target.value); setPagina(1); }}>
                    {FILTRO_ESTADOS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
                  </select>
                </>
              )}
              {pestana === "nuevos" && capacidades.puede_autorizar && (
                <button type="button" className={BTN_AZUL} disabled={!seleccion.size || aprobando} onClick={aprobarSeleccion}>
                  {aprobando ? "Aprobando…" : `Aprobar seleccionados (${seleccion.size})`}
                </button>
              )}
            </div>
            {pestana === "nuevos" && (
              <p className="mt-2 text-xs text-slate-600">
                Productos que entraron a un grupo autorizado o que cambiaron en SICAR después de aprobarse. No quedan autorizados hasta que se aprueben aquí.
              </p>
            )}
            {error && <p role="alert" className={ERROR}>{error} <button type="button" className="underline" onClick={cargar}>Reintentar</button></p>}
            {cargando && <p className="mt-3 text-sm text-slate-600" role="status">Cargando…</p>}
            {datos && !error && (
              <>
                <p className="mt-3 text-xs text-slate-600">{datos.total} productos</p>
                {datos.filas.length === 0 ? <p className="mt-3 text-sm text-slate-600">No hay productos con estos filtros.</p> : (
                  <Tabla filas={datos.filas} capacidades={capacidades} onAccion={(accion, producto) => setModal({ tipo: accion, producto })}
                    seleccion={seleccion} onSeleccion={pestana === "nuevos" && capacidades.puede_autorizar
                      ? (c) => setSeleccion((s) => alternarSeleccion(s, c)) : null} />
                )}
                <div className="mt-3 flex items-center gap-2 text-sm">
                  <button type="button" className={BTN} disabled={pagina <= 1} onClick={() => setPagina(pagina - 1)}>Anterior</button>
                  <span>Página {pagina} de {paginas}</span>
                  <button type="button" className={BTN} disabled={pagina >= paginas} onClick={() => setPagina(pagina + 1)}>Siguiente</button>
                </div>
              </>
            )}
          </section>
        </div>
      )}

      {modal?.tipo === "precio" && <ModalPrecio producto={modal.producto} onCerrar={() => setModal(null)} onHecho={terminar} />}
      {modal?.tipo === "grupo" && <ModalGrupo selector={modal.selector} onCerrar={() => setModal(null)} onHecho={terminar} />}
      {modal?.tipo === "revocar_grupo" && <ModalRevocarGrupo grupo={modal.grupo} onCerrar={() => setModal(null)} onHecho={terminar} />}
      {["autorizar", "levantar", "excluir", "revocar"].includes(modal?.tipo) && (
        <ModalConfirmar accion={modal.tipo} producto={modal.producto} onCerrar={() => setModal(null)} onHecho={terminar} />
      )}
    </div>
  );
}
