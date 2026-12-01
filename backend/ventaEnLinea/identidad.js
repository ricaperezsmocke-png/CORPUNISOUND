// Identidad de un artículo para venta en línea: compartida por el catálogo (lectura) y la observación (escritura).

// NFC y recorte de extremos; sensible a mayúsculas. No se quitan ceros, signos ni acentos: es identidad, no búsqueda.
function normalizarClave(clave) {
  return clave == null ? '' : String(clave).normalize('NFC').trim();
}
function normalizarGrupo(valor) {
  const texto = valor == null ? '' : String(valor).normalize('NFC').trim();
  return texto || null;
}
function normalizarFuente(a) {
  return { sucursal_id: a.sucursal_id, art_id: String(a.art_id), clave: normalizarClave(a.clave) || null,
    departamento: normalizarGrupo(a.departamento), categoria: normalizarGrupo(a.categoria) };
}
const huellaDe = f => JSON.stringify([f.clave, f.departamento, f.categoria]);

module.exports = { normalizarClave, normalizarGrupo, normalizarFuente, huellaDe };
