import { apiFetch } from "../api";
import { mensajeDeError } from "./modelo.js";

// Llamadas a /api/venta-en-linea. Devuelven el cuerpo o lanzan un Error con el mensaje para la persona y su status.
async function pedir(ruta, { metodo = "GET", cuerpo } = {}) {
  const res = await apiFetch(`/venta-en-linea${ruta}`, {
    method: metodo,
    ...(cuerpo === undefined ? {} : { body: JSON.stringify(cuerpo) }),
  });
  const datos = await res.json().catch(() => null);
  if (!res.ok) {
    const error = new Error(mensajeDeError(res.status, datos));
    error.status = res.status;
    error.datos = datos;
    throw error;
  }
  return datos;
}

const query = (params) => {
  const limpio = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "");
  return limpio.length ? `?${new URLSearchParams(limpio)}` : "";
};

export const ventaEnLinea = {
  catalogo: (filtros) => pedir(`/catalogo${query(filtros)}`),
  nuevos: (filtros) => pedir(`/nuevos${query(filtros)}`),
  grupos: () => pedir("/grupos"),
  historial: (filtros) => pedir(`/historial${query(filtros)}`),
  previsualizar: (selector) => pedir("/grupos/previsualizar", { metodo: "POST", cuerpo: { selector } }),
  autorizarGrupo: (selector, hash) => pedir("/grupos/autorizar", { metodo: "POST", cuerpo: { selector, hash } }),
  revocarGrupo: (id, version) => pedir(`/grupos/${id}/revocar`, { metodo: "POST", cuerpo: { version_esperada: version } }),
  autorizarProducto: (clave, revision, levantar) => pedir("/productos/autorizar",
    { metodo: "POST", cuerpo: { clave, revision_esperada: revision, levantar_exclusion: !!levantar } }),
  excluirProducto: (clave, revision) => pedir("/productos/excluir", { metodo: "POST", cuerpo: { clave, revision_esperada: revision } }),
  revocarProducto: (clave, revision) => pedir("/productos/revocar", { metodo: "POST", cuerpo: { clave, revision_esperada: revision } }),
  aprobarNuevos: (productos) => pedir("/nuevos/aprobar", { metodo: "POST", cuerpo: { productos } }),
  capturistas: () => pedir("/capturistas"),
  agregarCapturista: (id, version) => pedir("/capturistas/agregar", { metodo: "POST", cuerpo: { usuario_id: id, version_esperada: version } }),
  quitarCapturista: (id, version) => pedir("/capturistas/quitar", { metodo: "POST", cuerpo: { usuario_id: id, version_esperada: version } }),
  pagina: () => pedir("/pagina"),
  avisosPagina: () => pedir("/pagina/avisos"),
  escriturasPagina: (clave) => pedir(`/pagina/escrituras${query({ clave })}`),
  guardarAjustesPagina: (ajustes) => pedir("/pagina/ajustes", { metodo: "PUT", cuerpo: ajustes }),
  guardarPrecio: (clave, centavos, version) => pedir("/precio",
    { metodo: "PUT", cuerpo: { clave, precio_centavos: centavos, version_esperada: version } }),
};
