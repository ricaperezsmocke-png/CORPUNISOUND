/**
 * gastos.js — Salidas de dinero que NO son mercancía (la mercancía vive en
 * Recepción de Compras). Cada gasto se clasifica en una subcategoría, se
 * respalda con un comprobante OBLIGATORIO en Drive, y si se pagó con efectivo
 * de la caja de la tienda se descuenta del Corte de Caja (ver cortes.js).
 *
 * Mismo patrón que garantias.js: funciones planas que reciben DB, con
 * bitácora (gasto_movimientos) y el guard de alcance por sucursal DENTRO del
 * módulo — no en la capa de rutas, que es donde se olvidó en Apartados.
 *
 * `drive` se recibe como parámetro (patrón de garantiasGastos.js) para poder
 * probar sin llamar a la API real de Google.
 */

const { dentroDeAlcance } = require("./auth");
const { buscarHojaActiva, listarCategorias } = require("./gastosCategorias");
const { esDeEstaCaja } = require("./cajas");
const { esDeLaEraSellada } = require("./corteEpoca");
const { fechaLocal } = require("./fechas");
const { resolverCajaDeSucursal } = require("./cajas");
const { exigirImporte } = require("./importes");
const { mesCerrado, mesCerradoParaVirtual } = require("./tableroGastosCierres");
const { tipoDeTienda } = require("./tableroInventario");

const FORMAS_PAGO_GASTO = ["EFECTIVO", "TRANSFERENCIA", "TARJETA"];
const ORIGENES_GASTO = ["CAJON", "CAJA_FUERTE"];
const MIME_VALIDOS = ["application/pdf", "image/jpeg", "image/png"];
const TAMANO_MAXIMO_BYTES = 10 * 1024 * 1024;

function siguienteId(lista) {
  return lista.length ? Math.max(...lista.map((x) => x.id)) + 1 : 1;
}

/**
 * Reserva el siguiente id/folio de forma SÍNCRONA — sin ningún `await` entre
 * leer y escribir `DB.gastos.ultimo_id`. Node ejecuta este cuerpo de un
 * tirón (no hay await dentro), así que dos `crearGasto` que entren casi al
 * mismo tiempo NUNCA pueden intercalarse aquí y sacar el mismo número, sin
 * importar cuánto tarde después la subida a Drive.
 *
 * Se toma el máximo entre el contador guardado y el mayor id que ya exista
 * en `DB.gastos.gastos`, para convivir con bases persistidas ANTES de que
 * `ultimo_id` existiera (ese campo llega en 0/undefined y sin este máximo se
 * repetirían ids ya usados).
 */
function reservarSiguienteId(DB) {
  const maxExistente = DB.gastos.gastos.reduce((m, g) => Math.max(m, g.id), 0);
  const base = Math.max(DB.gastos.ultimo_id || 0, maxExistente);
  DB.gastos.ultimo_id = base + 1;
  return DB.gastos.ultimo_id;
}

function redondear(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function pushMovimiento(DB, gasto, tipo, descripcion, usuario) {
  DB.gastos.gasto_movimientos.push({
    id: siguienteId(DB.gastos.gasto_movimientos),
    gasto_id: gasto.id,
    fecha: new Date().toISOString(),
    usuario: usuario?.nombre || "—",
    tipo,
    descripcion: descripcion || "",
  });
}

/** Busca el gasto y aplica el guard de alcance. Lanza "Gasto no encontrado"
 *  tanto si no existe como si es de otra sucursal — no revela su existencia. */
function buscarConGuardia(DB, id, alcance) {
  const gasto = DB.gastos.gastos.find((g) => g.id === Number(id));
  if (!gasto) throw new Error("Gasto no encontrado");
  if (!dentroDeAlcance(gasto.sucursal_id, alcance)) throw new Error("Gasto no encontrado");
  return gasto;
}

function exigirMesAbierto(DB, sucursalId, fecha, ahora) {
  const tienda = DB.pos.sucursales.find(s => Number(s.id) === Number(sucursalId));
  if (tipoDeTienda(Number(sucursalId)) === "virtual") {
    if (!mesCerradoParaVirtual(DB, fecha, ahora)) return;
    throw new Error(
      `Los gastos de ${fecha.slice(0, 7)} ya están cerrados en todas las tiendas. Pide que se reabra alguna tienda de ese mes `
      + `(con motivo) antes de registrar o cancelar gastos de ${tienda?.nombre || sucursalId}.`
    );
  }
  if (!mesCerrado(DB, sucursalId, fecha)) return;
  throw new Error(
    `Los gastos de ${fecha.slice(0, 7)} de ${tienda?.nombre || sucursalId} ya están cerrados. `
    + "Pide que se reabra el mes (con motivo) antes de registrar o cancelar."
  );
}

/**
 * Crea un gasto. El comprobante es OBLIGATORIO: se sube a Drive ANTES de
 * tocar DB, para que una falla de Drive no deje un gasto sin respaldo ni un
 * renglón de bitácora huérfano.
 *
 * `sucursalId` viene del token, salvo la ruta global explícita fuera de caja.
 */
async function crearGasto(DB, datos, sucursalId, usuario, drive, cajaId, opciones = {}) {
  const fueraDeCaja = opciones.fueraDeCaja;
  // Mismo criterio que sucursalValida (tableroGastosRutas.js): Number() convertiría true, [3] o "0x3".
  if (fueraDeCaja && !((typeof sucursalId === "number" && Number.isInteger(sucursalId) && sucursalId > 0)
    || (typeof sucursalId === "string" && /^[1-9]\d{0,8}$/.test(sucursalId)))) {
    throw new Error("La sucursal debe existir, ser un entero positivo y no ser virtual");
  }
  const categoria = buscarHojaActiva(DB, datos.categoria_id);

  const concepto = (datos.concepto || "").trim();
  if (!concepto) throw new Error("Escribe el concepto del gasto");

  const monto = Number(datos.monto);
  if (!Number.isFinite(monto) || monto <= 0) throw new Error("El monto debe ser un número mayor que cero");
  exigirImporte(monto, "el gasto");

  const forma_pago = (datos.forma_pago || "").toUpperCase();
  if (!FORMAS_PAGO_GASTO.includes(forma_pago)) throw new Error("Elige una forma de pago válida");

  // Solo ausente o null absorbe el histórico como cajón. Otros valores
  // inválidos se rechazan: no cambiar lo que declaró quien captura.
  const origen = fueraDeCaja ? null
    : (typeof datos.origen === "string" ? datos.origen.toUpperCase() : (datos.origen ?? "CAJON"));
  if (!fueraDeCaja && !ORIGENES_GASTO.includes(origen)) {
    throw new Error("El origen del dinero debe ser el cajón o la caja fuerte");
  }

  const archivo = datos.archivo;
  if (!archivo || !archivo.contenido_base64) {
    throw new Error("El comprobante es obligatorio — adjunta la foto del ticket o la factura");
  }
  if (!MIME_VALIDOS.includes(archivo.tipo_mime)) {
    throw new Error("Tipo de archivo no permitido — solo PDF, JPG o PNG");
  }
  const buffer = Buffer.from(archivo.contenido_base64, "base64");
  if (buffer.length > TAMANO_MAXIMO_BYTES) throw new Error("El archivo no puede pesar más de 10 MB");

  // Debe venir del token de sesión. Si el usuario tiene sucursal_id vacía o
  // inválida (p. ej. quedó en "" tras un PUT /api/usuarios/:id mal formado),
  // NO se asume la sucursal 1: eso cargaría el gasto a la tienda equivocada
  // en silencio y lo dejaría invisible para quien lo creó.
  const sucursal_id = Number(sucursalId);
  if (!Number.isFinite(sucursal_id) || sucursal_id <= 0) {
    throw new Error("No se pudo determinar tu sucursal — vuelve a iniciar sesión antes de registrar el gasto");
  }
  const existente = DB.pos.sucursales.find((s) => Number(s.id) === sucursal_id);
  if (fueraDeCaja && (!Number.isInteger(sucursal_id) || !existente || tipoDeTienda(sucursal_id) === "virtual")) {
    throw new Error("La sucursal debe existir, ser un entero positivo y no ser virtual");
  }
  const sucursal = existente || { id: sucursal_id };
  const caja = fueraDeCaja ? null : resolverCajaDeSucursal(DB, sucursal_id, cajaId);
  const ahora = (opciones.ahora ?? new Date()).toISOString();
  const hoy = fechaLocal(ahora);
  const fecha = fueraDeCaja ? fueraDeCaja.fecha : hoy;
  if (fueraDeCaja) {
    const elegida = typeof fecha === "string" && /^\d{4}-\d{2}-\d{2}$/.test(fecha)
      ? new Date(`${fecha}T12:00:00.000Z`) : new Date(NaN);
    if (!Number.isFinite(elegida.getTime()) || elegida.toISOString().slice(0, 10) !== fecha) {
      throw new Error("La fecha debe ser una fecha real con formato AAAA-MM-DD");
    }
    // La ventana nace del día de México, no del día UTC del registro.
    const minima = `${Number(hoy.slice(0, 4)) - 2}${hoy.slice(4)}`;
    if (fecha > hoy || fecha < minima) throw new Error("La fecha debe estar entre hoy y 24 meses atrás");
  }
  exigirMesAbierto(DB, sucursal_id, fecha, opciones.ahora);

  // Reserva el id/folio de forma SÍNCRONA, antes de cualquier `await`: es lo
  // único que evita que dos capturas casi simultáneas (de sucursales
  // distintas o no) saquen el mismo número mientras ambas esperan a Drive.
  const nuevoId = reservarSiguienteId(DB);
  const folio = `GA-${String(nuevoId).padStart(4, "0")}`;

  // Se sube ANTES de crear el registro: si Drive falla, no queda nada a medias.
  const carpetaId = await drive.asegurarCarpetaGastosSucursal(DB, sucursal);
  const subido = await drive.subirArchivoADrive(DB, {
    nombre: `${folio} - ${concepto} - ${archivo.nombre_archivo}`,
    mimeType: archivo.tipo_mime,
    contenidoBuffer: buffer,
    carpetaId,
  });
  if (!subido || !subido.id || !subido.webViewLink) {
    throw new Error("Drive no confirmó la subida del comprobante — inténtalo de nuevo");
  }
  // Pudieron cerrar el mes mientras subía el comprobante. Igual que una falla de Drive: el folio reservado queda
  // sin usar, el archivo queda en Drive y no se escribe gasto ni bitácora.
  exigirMesAbierto(DB, sucursal_id, fecha, opciones.ahora);

  const gasto = {
    id: nuevoId,
    folio,
    fecha,
    fecha_hora: ahora,
    sucursal_id,
    caja_id: caja?.id ?? null,
    origen,
    categoria_id: categoria.id,
    concepto,
    descripcion: (datos.descripcion || "").trim(),
    monto: redondear(monto),
    forma_pago,
    proveedor_id: datos.proveedor_id != null && datos.proveedor_id !== "" ? Number(datos.proveedor_id) : null,
    numero_factura: (datos.numero_factura || "").trim(),
    nombre_archivo: archivo.nombre_archivo,
    drive_file_id: subido.id,
    drive_link: subido.webViewLink,
    usuario: usuario?.nombre || "—",
    estatus: "activo",
    motivo_cancelacion: null,
    corte_id: null,
    ...(fueraDeCaja ? { fuera_de_corte: true } : {}),
  };
  DB.gastos.gastos.push(gasto);

  pushMovimiento(DB, gasto, "creacion",
    fueraDeCaja ? `Registrado fuera de caja con fecha ${fecha} por ${usuario?.nombre || "—"}; no entra a ningún corte`
      : `Registrado: ${categoria.nombre} — $${gasto.monto.toFixed(2)} (${forma_pago})`, usuario);
  return gasto;
}

/** Cancela SIN borrar: el registro y su comprobante en Drive se conservan. */
const MENSAJE_CANCELAR_FUERA_DE_CAJA = "Este gasto se registró fuera de caja: solo quien tiene permiso de gastos fuera de caja"
  + " y ve todas las sucursales puede cancelarlo.";

/**
 * `opciones.puedeFueraDeCaja` lo calcula la ruta SOLO del token (registrar_gasto_fuera_de_caja + ver_todas_las_sucursales).
 * Un gasto fuera de caja no salió de ningún cajón: cancelarlo cambia la utilidad neta de un mes que quizá ya se cerró,
 * así que un gerente con cancelar_gastos no basta (decisión de Victor, 2026-12-14). Falla cerrando: sin `true` explícito
 * no se cancela, y la marca se lee con cualquier valor verdadero. Se valida antes de tocar nada.
 */
function cancelarGasto(DB, id, motivo, usuario, alcance, opciones = {}) {
  const gasto = buscarConGuardia(DB, id, alcance);
  if (gasto.fuera_de_corte && opciones?.puedeFueraDeCaja !== true) {
    const error = new Error(MENSAJE_CANCELAR_FUERA_DE_CAJA);
    error.status = 403;
    throw error;
  }
  if (gasto.estatus === "cancelado") throw new Error("Ese gasto ya está cancelado");

  const limpio = (motivo || "").trim();
  if (!limpio) throw new Error("Escribe el motivo de la cancelación");

  exigirMesAbierto(DB, gasto.sucursal_id, gasto.fecha);
  gasto.estatus = "cancelado";
  gasto.motivo_cancelacion = limpio;
  pushMovimiento(DB, gasto, "cancelacion", `Cancelado: ${limpio}`, usuario);
  return gasto;
}

function enRango(fecha, desde, hasta) {
  if (desde && fecha < desde) return false;
  if (hasta && fecha > hasta) return false;
  return true;
}

/**
 * Corrige el origen —y opcionalmente la caja— de un gasto que todavia NO ha
 * entrado en un corte cerrado.
 *
 * Sin esto, un gasto marcado con el origen equivocado es un faltante permanente
 * a nombre de quien cerro la caja ese dia: cuenta su cajon, el corte le pide de
 * mas por una nomina que salio del resguardo, y no hay forma de arreglarlo.
 *
 * Despues de un corte cerrado NO se toca, por la misma razon que las ventas con
 * `cambiarCajaVenta`: cambiaria el calculado de un corte que alguien ya firmo.
 * Se protege tanto el sello `corte_id` como los gastos anteriores a un corte
 * de su caja, aunque todavia no tengan sello.
 */
function corregirOrigenGasto(DB, id, cambios, usuario, alcance) {
  if (!alcance || typeof alcance !== "object" ||
      (alcance.verTodas !== true && !Number.isFinite(alcance.sucursalId))) {
    throw new Error("Gasto no encontrado");
  }
  const gasto = buscarConGuardia(DB, id, {
    verTodas: alcance.verTodas === true,
    sucursalId: alcance.sucursalId,
  });
  if (gasto.fuera_de_corte === true) {
    throw new Error("Este gasto se registró fuera de caja: no tiene origen de caja que corregir");
  }
  if (gasto.estatus !== "activo") throw new Error("Un gasto cancelado ya no se corrige");
  if (gasto.corte_id != null) {
    throw new Error("Este gasto ya entro en un corte cerrado y su origen no se puede cambiar");
  }
  const cajaActual = resolverCajaDeSucursal(DB, gasto.sucursal_id, gasto.caja_id);
  const tieneCortePosterior = DB.pos.cortes_caja.some((corte) =>
    Number(corte.sucursal_id) === Number(gasto.sucursal_id) &&
    esDeEstaCaja(corte, cajaActual) && corte.fecha_hora > gasto.fecha_hora
  );
  if (tieneCortePosterior) {
    throw new Error("Este gasto ya entro en un corte cerrado y su origen no se puede cambiar");
  }

  const antes = { origen: gasto.origen || "CAJON", caja_id: gasto.caja_id };
  const nuevoOrigen = cambios.origen !== undefined
    ? String(cambios.origen).toUpperCase() : antes.origen;
  if (!ORIGENES_GASTO.includes(nuevoOrigen)) {
    throw new Error("El origen del dinero debe ser el cajón o la caja fuerte");
  }
  const nuevaCajaId = cambios.caja_id !== undefined
    ? resolverCajaDeSucursal(DB, gasto.sucursal_id, cambios.caja_id).id : gasto.caja_id;

  if (cambios.origen !== undefined) gasto.origen = nuevoOrigen;
  if (cambios.caja_id !== undefined) gasto.caja_id = nuevaCajaId;

  pushMovimiento(DB, gasto, "correccion",
    `Origen: ${antes.origen} → ${gasto.origen || "CAJON"}; caja: ${antes.caja_id} → ${gasto.caja_id}`, usuario);
  return gasto;
}

function listarGastos(DB, filtros, alcance) {
  const { fecha_inicio, fecha_fin, categoria_id, forma_pago, estatus } = filtros || {};
  const categorias = listarCategorias(DB, {});
  const nombreCategoria = (id) => categorias.find((c) => c.id === id) || null;
  const nombreSucursal = (id) => (DB.pos.sucursales.find((s) => s.id === id) || {}).nombre || "—";
  // Un gasto histórico (anterior a las cajas) tiene `caja_id: null` y no lleva
  // nombre: el corte de la predeterminada lo absorbe, pero la lista no debe
  // afirmar que salió de una caja que nadie eligió.
  const nombreCaja = (id) => (id == null ? "—" : ((DB.pos.cajas || []).find((c) => c.id === Number(id)) || {}).nombre || "—");
  const nombreProveedor = (id) =>
    id == null ? null : (DB["catalogo-productos"].proveedores.find((p) => p.id === id) || {}).nombre || null;

  let lista = DB.gastos.gastos.filter((g) => dentroDeAlcance(g.sucursal_id, alcance));
  lista = lista.filter((g) => enRango(g.fecha, fecha_inicio, fecha_fin));
  if (categoria_id) lista = lista.filter((g) => g.categoria_id === Number(categoria_id));
  if (forma_pago) lista = lista.filter((g) => g.forma_pago === String(forma_pago).toUpperCase());
  if (estatus) lista = lista.filter((g) => g.estatus === estatus);

  return lista
    .map((g) => {
      const categoria = nombreCategoria(g.categoria_id);
      const grupo = categoria ? nombreCategoria(categoria.categoria_padre_id) : null;
      return {
        ...g,
        categoria_nombre: categoria ? categoria.nombre : "—",
        grupo_nombre: grupo ? grupo.nombre : "—",
        sucursal_nombre: nombreSucursal(g.sucursal_id),
        caja_nombre: nombreCaja(g.caja_id),
        proveedor_nombre: nombreProveedor(g.proveedor_id),
      };
    })
    .sort((a, b) => b.fecha_hora.localeCompare(a.fecha_hora));
}

function movimientosDeGasto(DB, id, alcance) {
  const gasto = buscarConGuardia(DB, id, alcance);
  return DB.gastos.gasto_movimientos
    .filter((m) => m.gasto_id === gasto.id)
    .sort((a, b) => a.fecha.localeCompare(b.fecha));
}

/**
 * Lista de los gastos que SALIERON DE LA CAJA en el turno en curso — única
 * fuente de verdad, usada tanto para el monto (gastosEfectivoDelTurno) como
 * para el conteo (gastos_incluidos en cortes.js), para que nunca puedan
 * desincronizarse.
 *
 * Las condiciones son deliberadas y cada una tiene prueba propia en
 * gastos.test.js (bloque "gastosEfectivoDelTurno: ...") y en
 * gastosCorteCaja.test.js:
 *   - estatus activo  : un gasto cancelado no salió de la caja
 *   - EFECTIVO        : una transferencia o tarjeta no toca la caja de la tienda
 *   - origen cajón    : la caja fuerte no resta; ausente o null conserva el histórico
 *   - misma sucursal  : el gasto de otra tienda no descuadra ésta
 *   - misma caja      : aplica en ambas eras; los registros sin caja pertenecen
 *                       solo a la caja predeterminada
 *   - transición histórica: hasta corte_epoca conserva fecha_hora > desde
 *   - era sellada: después de corte_epoca solo entra corte_id null
 */
function gastosEfectivoDelTurnoLista(DB, sucursal_id, desde, caja) {
  return DB.gastos.gastos
    // Estos gastos no salieron de ningún cajón, aunque se pagaran en efectivo.
    .filter((g) => g.fuera_de_corte !== true)
    .filter((g) => g.estatus === "activo")
    .filter((g) => g.forma_pago === "EFECTIVO")
    // El resguardo nunca estuvo en el cajón: descontarlo inventa un faltante.
    .filter((g) => g.origen !== "CAJA_FUERTE")
    .filter((g) => g.sucursal_id === Number(sucursal_id))
    .filter((g) => esDeEstaCaja(g, caja))
    .filter((g) => {
      const esPosteriorAEpoca = esDeLaEraSellada(g.fecha_hora, DB);
      if (esPosteriorAEpoca) return g.corte_id == null;
      return g.corte_id == null && (!desde || g.fecha_hora > desde);
    });
}

/** Suma de los gastos que SALIERON DE LA CAJA en el turno en curso. Es lo que
 *  el Corte de Caja resta del efectivo esperado. Deriva de
 *  gastosEfectivoDelTurnoLista — ver ahí sus condiciones. */
function gastosEfectivoDelTurno(DB, sucursal_id, desde, caja) {
  return redondear(
    gastosEfectivoDelTurnoLista(DB, sucursal_id, desde, caja)
      .reduce((suma, g) => suma + Number(g.monto || 0), 0)
  );
}

module.exports = {
  corregirOrigenGasto,
  crearGasto, cancelarGasto, listarGastos, movimientosDeGasto,
  gastosEfectivoDelTurno, gastosEfectivoDelTurnoLista,
  buscarConGuardia, FORMAS_PAGO_GASTO, MIME_VALIDOS, TAMANO_MAXIMO_BYTES,
};
