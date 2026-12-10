/**
 * Inventario a costo por tienda (plan 2026-12-04, tareas 2 y 4): tablas hermanas de sicar_existencias.
 *
 * - El costo se guarda TAL CUAL llegó de SICAR (texto, sin IVA) con los impuestos asignados como evidencia.
 *   El costo con IVA no se guarda aquí: lo calcula tableroInventario.js con el criterio fiscal vigente.
 * - La confirmación de cantidad es la fecha de captura del lote del agente, no la de un contacto cualquiera.
 * - Nada de aquí abre transacciones propias al aplicar un lote: corre dentro de la del lote SICAR.
 */

const ESQUEMA_INVENTARIO = `
  CREATE TABLE IF NOT EXISTS sicar_inventario_costos (
    sucursal_id INTEGER NOT NULL, art_id TEXT NOT NULL,
    estado TEXT NOT NULL CHECK (estado IN ('disponible', 'sin_columnas', 'invalido')),
    pre_compra_prom TEXT, precio_compra TEXT, impuestos TEXT,
    capturado_en TEXT, recibido_en TEXT NOT NULL,
    PRIMARY KEY (sucursal_id, art_id),
    FOREIGN KEY (sucursal_id) REFERENCES sicar_tiendas(sucursal_id)
  );
  CREATE TABLE IF NOT EXISTS sicar_inventario_confirmaciones (
    sucursal_id INTEGER NOT NULL, art_id TEXT NOT NULL, capturado_en TEXT, recibido_en TEXT NOT NULL,
    baja INTEGER NOT NULL DEFAULT 0 CHECK (baja IN (0, 1)), previo_capturado_en TEXT,
    PRIMARY KEY (sucursal_id, art_id),
    FOREIGN KEY (sucursal_id) REFERENCES sicar_tiendas(sucursal_id)
  );
  CREATE TABLE IF NOT EXISTS sicar_inventario_agentes (
    sucursal_id INTEGER PRIMARY KEY NOT NULL, version TEXT, version_recibida_en TEXT, costos_recibidos_en TEXT,
    recorrido_iniciado_en TEXT, recorrido_articulos INTEGER, recorrido_recibido_en TEXT,
    FOREIGN KEY (sucursal_id) REFERENCES sicar_tiendas(sucursal_id)
  );
  -- Sin llave foránea: una tienda sin agente también tiene foto (sin datos), y no se inventan agentes para cumplir una FK.
  CREATE TABLE IF NOT EXISTS sicar_inventario_fotos (
    fecha TEXT NOT NULL, sucursal_id INTEGER NOT NULL, estado TEXT NOT NULL,
    piezas_diezmilesimas TEXT, articulos_positivos INTEGER, negativos INTEGER, sin_costo INTEGER, costo_cero INTEGER,
    iva_pendiente INTEGER, sin_catalogo INTEGER, sin_confirmar INTEGER,
    subtotal_centavos TEXT, total_centavos TEXT,
    capturado_desde TEXT, capturado_hasta TEXT, recibido_hasta TEXT, costo_desde TEXT,
    agente_version TEXT, motivos TEXT NOT NULL DEFAULT '[]', criterio TEXT, departamentos TEXT NOT NULL DEFAULT '[]',
    firma TEXT NOT NULL, calculado_en TEXT NOT NULL,
    PRIMARY KEY (fecha, sucursal_id)
  );
  CREATE TABLE IF NOT EXISTS sicar_inventario_cierres (
    mes TEXT NOT NULL, sucursal_id INTEGER NOT NULL, art_id TEXT NOT NULL,
    cantidad_diezmilesimas TEXT NOT NULL, departamento TEXT, clave TEXT, descripcion TEXT,
    costo_estado TEXT, pre_compra_prom TEXT, precio_compra TEXT, impuestos TEXT,
    fuente TEXT, costo_unitario_centavos TEXT, valor_centavos TEXT, estado TEXT NOT NULL,
    capturado_en TEXT, recibido_en TEXT, costo_capturado_en TEXT, criterio TEXT, calculado_en TEXT NOT NULL,
    PRIMARY KEY (mes, sucursal_id, art_id)
  );
`;

const TABLAS_INVENTARIO = Object.freeze(['sicar_inventario_costos', 'sicar_inventario_confirmaciones', 'sicar_inventario_agentes',
  'sicar_inventario_fotos', 'sicar_inventario_cierres']);

// Última vuelta completa de existencias declarada por el agente (revisión 2026-12-09). Aditivas: van al final de la tabla,
// igual en una base nueva que en una vieja, para que el respaldo copie las columnas en el mismo orden.
const COLUMNAS_RECORRIDO = Object.freeze([['recorrido_iniciado_en', 'TEXT'], ['recorrido_articulos', 'INTEGER'],
  ['recorrido_recibido_en', 'TEXT']]);
// Constancia de bajas (re-revisión 2026-12-09): la confirmación de un artículo dado de baja se conserva marcada, con la
// captura de la última vez que llegó con existencia. Así una baja legítima no rompe el conteo de la vuelta completa.
const COLUMNAS_BAJA = Object.freeze([['baja', 'INTEGER NOT NULL DEFAULT 0 CHECK (baja IN (0, 1))'], ['previo_capturado_en', 'TEXT']]);

/**
 * ¿Se registra esta vuelta? (revisiones 2026-12-09). Nunca se rechaza el lote por el marcador: congelaría ventas y cortes.
 * - Inicio más de 10 min después de la hora del SERVIDOR: reloj de la PC adelantado; no se registra y el recibo lo avisa.
 * - Mismo inicio que la guardada: nada cambia (la antigüedad queda anclada a su primera recepción; no se rejuvenece).
 * - Inicio anterior a la guardada: lote atrasado; no se registra y el recibo lo avisa. Excepción: si la guardada "empieza
 *   en el futuro" (aceptada antes de esta regla con el reloj adelantado), la primera vuelta honesta la reemplaza.
 */
const TOLERANCIA_RELOJ_MS = 10 * 60 * 1000;
function decidirVuelta(recorrido, guardada, recibidoEn) {
  const limite = Date.parse(recibidoEn) + TOLERANCIA_RELOJ_MS;
  const inicio = Date.parse(recorrido.iniciado_en);
  if (!(inicio <= limite)) return { registrar: false, aviso: 'RELOJ_TIENDA_ADELANTADO' };
  const previa = guardada?.recorrido_iniciado_en && guardada?.recorrido_recibido_en ? Date.parse(guardada.recorrido_iniciado_en) : NaN;
  if (!Number.isFinite(previa) || previa > limite || inicio > previa) return { registrar: true, aviso: null };
  if (inicio === previa) return { registrar: false, aviso: null };
  return { registrar: false, aviso: 'VUELTA_ANTERIOR_IGNORADA' };
}

function migrarInventario(sqlite) {
  sqlite.exec(ESQUEMA_INVENTARIO);
  const existentes = sqlite.pragma('table_info(sicar_inventario_agentes)').map(c => c.name);
  for (const [columna, tipo] of COLUMNAS_RECORRIDO) {
    if (!existentes.includes(columna)) sqlite.exec(`ALTER TABLE sicar_inventario_agentes ADD COLUMN ${columna} ${tipo}`);
  }
  const deConfirmaciones = sqlite.pragma('table_info(sicar_inventario_confirmaciones)').map(c => c.name);
  for (const [columna, tipo] of COLUMNAS_BAJA) {
    if (!deConfirmaciones.includes(columna)) sqlite.exec(`ALTER TABLE sicar_inventario_confirmaciones ADD COLUMN ${columna} ${tipo}`);
  }
}

// Orden determinista y forma fija: el mismo conjunto de impuestos produce siempre el mismo texto.
function impuestosCanonicos(impuestos) {
  if (impuestos === null || impuestos === undefined) return null;
  const orden = [...impuestos].sort((a, b) => (BigInt(a.imp_id) < BigInt(b.imp_id) ? -1 : 1));
  return JSON.stringify(orden.map(i => ({ imp_id: i.imp_id, tasa: i.tasa, tras: i.tras, status: i.status,
    tipo_factor: i.tipo_factor ?? null })));
}

// Solo llega recorrido_recibido_en cuando decidirVuelta ya resolvió registrar la vuelta.
const REGISTRA = 'excluded.recorrido_recibido_en IS NOT NULL';

function crearRepositorioInventario(sqlite) {
  migrarInventario(sqlite);
  const s = {
    costo: sqlite.prepare(`INSERT INTO sicar_inventario_costos
      (sucursal_id, art_id, estado, pre_compra_prom, precio_compra, impuestos, capturado_en, recibido_en)
      VALUES (@sucursal_id, @art_id, @estado, @pre_compra_prom, @precio_compra, @impuestos, @capturado_en, @recibido_en)
      ON CONFLICT(sucursal_id, art_id) DO UPDATE SET estado=excluded.estado, pre_compra_prom=excluded.pre_compra_prom,
        precio_compra=excluded.precio_compra, impuestos=excluded.impuestos, capturado_en=excluded.capturado_en,
        recibido_en=excluded.recibido_en`),
    confirmar: sqlite.prepare(`INSERT INTO sicar_inventario_confirmaciones (sucursal_id, art_id, capturado_en, recibido_en)
      VALUES (?, ?, ?, ?) ON CONFLICT(sucursal_id, art_id) DO UPDATE SET capturado_en=excluded.capturado_en,
        recibido_en=excluded.recibido_en, baja=0, previo_capturado_en=NULL`),
    borrarCosto: sqlite.prepare('DELETE FROM sicar_inventario_costos WHERE sucursal_id=? AND art_id=?'),
    // Una baja repetida conserva la captura previa real (la de la última vez con existencia), no la de la baja anterior.
    marcarBaja: sqlite.prepare(`UPDATE sicar_inventario_confirmaciones
      SET previo_capturado_en = CASE WHEN baja = 1 THEN previo_capturado_en ELSE capturado_en END, baja = 1,
        capturado_en = ?, recibido_en = ? WHERE sucursal_id = ? AND art_id = ?`),
    bajas: sqlite.prepare(`SELECT sucursal_id, capturado_en, previo_capturado_en FROM sicar_inventario_confirmaciones
      WHERE baja = 1 AND previo_capturado_en IS NOT NULL`),
    agente: sqlite.prepare(`INSERT INTO sicar_inventario_agentes (sucursal_id, version, version_recibida_en, costos_recibidos_en,
        recorrido_iniciado_en, recorrido_articulos, recorrido_recibido_en)
      VALUES (@sucursal_id, @version, @version_recibida_en, @costos_recibidos_en,
        @recorrido_iniciado_en, @recorrido_articulos, @recorrido_recibido_en)
      ON CONFLICT(sucursal_id) DO UPDATE SET
        version=COALESCE(excluded.version, version),
        version_recibida_en=COALESCE(excluded.version_recibida_en, version_recibida_en),
        costos_recibidos_en=COALESCE(excluded.costos_recibidos_en, costos_recibidos_en),
        recorrido_iniciado_en=CASE WHEN ${REGISTRA} THEN excluded.recorrido_iniciado_en ELSE recorrido_iniciado_en END,
        recorrido_articulos=CASE WHEN ${REGISTRA} THEN excluded.recorrido_articulos ELSE recorrido_articulos END,
        recorrido_recibido_en=CASE WHEN ${REGISTRA} THEN excluded.recorrido_recibido_en ELSE recorrido_recibido_en END`),
    vueltaGuardada: sqlite.prepare(`SELECT recorrido_iniciado_en, recorrido_recibido_en FROM sicar_inventario_agentes
      WHERE sucursal_id = ?`),
    base: sqlite.prepare(`SELECT e.sucursal_id, e.art_id, e.existencia_diezmilesimas, e.actualizado_en,
        a.clave, a.descripcion, a.departamento, (a.art_id IS NOT NULL) AS en_catalogo,
        c.estado AS costo_estado, c.pre_compra_prom, c.precio_compra, c.impuestos,
        c.capturado_en AS costo_capturado_en, c.recibido_en AS costo_recibido_en,
        CASE WHEN f.baja = 0 THEN f.capturado_en END AS confirmado_capturado_en,
        CASE WHEN f.baja = 0 THEN f.recibido_en END AS confirmado_recibido_en
      FROM sicar_existencias e
      LEFT JOIN sicar_articulos a ON a.sucursal_id = e.sucursal_id AND a.art_id = e.art_id
      LEFT JOIN sicar_inventario_costos c ON c.sucursal_id = e.sucursal_id AND c.art_id = e.art_id
      LEFT JOIN sicar_inventario_confirmaciones f ON f.sucursal_id = e.sucursal_id AND f.art_id = e.art_id
      WHERE (@sucursal IS NULL OR e.sucursal_id = @sucursal)
      ORDER BY e.sucursal_id, length(e.art_id), e.art_id`),
    agentes: sqlite.prepare(`SELECT sucursal_id, version, version_recibida_en, costos_recibidos_en, recorrido_iniciado_en,
      recorrido_articulos, recorrido_recibido_en FROM sicar_inventario_agentes`),
    foto: sqlite.prepare(`INSERT INTO sicar_inventario_fotos (fecha, sucursal_id, estado, piezas_diezmilesimas, articulos_positivos,
        negativos, sin_costo, costo_cero, iva_pendiente, sin_catalogo, sin_confirmar, subtotal_centavos, total_centavos,
        capturado_desde, capturado_hasta, recibido_hasta, costo_desde, agente_version, motivos, criterio, departamentos, firma, calculado_en)
      VALUES (@fecha, @sucursal_id, @estado, @piezas_diezmilesimas, @articulos_positivos, @negativos, @sin_costo, @costo_cero,
        @iva_pendiente, @sin_catalogo, @sin_confirmar, @subtotal_centavos, @total_centavos, @capturado_desde, @capturado_hasta,
        @recibido_hasta, @costo_desde, @agente_version, @motivos, @criterio, @departamentos, @firma, @calculado_en)
      ON CONFLICT(fecha, sucursal_id) DO UPDATE SET estado=excluded.estado, piezas_diezmilesimas=excluded.piezas_diezmilesimas,
        articulos_positivos=excluded.articulos_positivos, negativos=excluded.negativos, sin_costo=excluded.sin_costo,
        costo_cero=excluded.costo_cero, iva_pendiente=excluded.iva_pendiente, sin_catalogo=excluded.sin_catalogo,
        sin_confirmar=excluded.sin_confirmar, subtotal_centavos=excluded.subtotal_centavos, total_centavos=excluded.total_centavos,
        capturado_desde=excluded.capturado_desde, capturado_hasta=excluded.capturado_hasta, recibido_hasta=excluded.recibido_hasta,
        costo_desde=excluded.costo_desde, agente_version=excluded.agente_version, motivos=excluded.motivos, criterio=excluded.criterio,
        departamentos=excluded.departamentos, firma=excluded.firma, calculado_en=excluded.calculado_en`),
    borrarCierre: sqlite.prepare('DELETE FROM sicar_inventario_cierres WHERE mes=? AND sucursal_id=?'),
    cierre: sqlite.prepare(`INSERT INTO sicar_inventario_cierres (mes, sucursal_id, art_id, cantidad_diezmilesimas, departamento, clave,
        descripcion, costo_estado, pre_compra_prom, precio_compra, impuestos, fuente, costo_unitario_centavos, valor_centavos, estado,
        capturado_en, recibido_en, costo_capturado_en, criterio, calculado_en)
      VALUES (@mes, @sucursal_id, @art_id, @cantidad_diezmilesimas, @departamento, @clave, @descripcion, @costo_estado,
        @pre_compra_prom, @precio_compra, @impuestos, @fuente, @costo_unitario_centavos, @valor_centavos, @estado,
        @capturado_en, @recibido_en, @costo_capturado_en, @criterio, @calculado_en)`),
    historial: sqlite.prepare(`SELECT * FROM sicar_inventario_fotos WHERE fecha >= @desde AND fecha <= @hasta
      AND (@sucursal IS NULL OR sucursal_id = @sucursal) ORDER BY fecha, sucursal_id`),
    leerCierre: sqlite.prepare(`SELECT * FROM sicar_inventario_cierres WHERE mes = @mes AND (@sucursal IS NULL OR sucursal_id = @sucursal)
      ORDER BY sucursal_id, length(art_id), art_id`),
    fotoDe: sqlite.prepare('SELECT * FROM sicar_inventario_fotos WHERE fecha = ? ORDER BY sucursal_id'),
    // Huella barata de "algo cambió" para no recalcular cada minuto si no llegó nada (conteos + última recepción por tabla).
    marca: sqlite.prepare(`SELECT
        (SELECT count(*) || ':' || ifnull(max(actualizado_en), '') || ':' || ifnull(sum(existencia_diezmilesimas), '') FROM sicar_existencias)
        || '|' || (SELECT count(*) || ':' || ifnull(max(recibido_en), '') FROM sicar_inventario_costos)
        || '|' || (SELECT count(*) || ':' || ifnull(max(recibido_en), '') FROM sicar_inventario_confirmaciones)
        || '|' || (SELECT count(*) || ':' || ifnull(max(version_recibida_en), '') || ifnull(max(costos_recibidos_en), '')
          || ifnull(max(recorrido_recibido_en), '') FROM sicar_inventario_agentes)
        || '|' || (SELECT count(*) || ':' || ifnull(max(actualizado_en), '') FROM sicar_articulos) AS marca`),
  };

  function guardarCosto({ sucursalId, articulo, capturadoEn, recibidoEn }) {
    const c = articulo.costo;
    s.costo.run({ sucursal_id: sucursalId, art_id: articulo.art_id, estado: c.estado,
      pre_compra_prom: c.pre_compra_prom ?? null, precio_compra: c.precio_compra ?? null,
      impuestos: impuestosCanonicos(c.impuestos), capturado_en: capturadoEn ?? null, recibido_en: recibidoEn });
  }
  function confirmarExistencia({ sucursalId, artId, capturadoEn, recibidoEn }) {
    s.confirmar.run(sucursalId, artId, capturadoEn ?? null, recibidoEn);
  }
  function darDeBaja({ sucursalId, artId, capturadoEn, recibidoEn }) {
    s.borrarCosto.run(sucursalId, artId);
    // Sin confirmación previa (nunca llegó con existencia) no queda constancia: no hay nada que la vuelta haya mandado.
    s.marcarBaja.run(capturadoEn ?? null, recibidoEn, sucursalId, artId);
  }

  // Se llama DENTRO de la transacción del lote, después de escribir sicar_existencias.
  function aplicarExistencias({ sucursalId, lote, recibidoEn }) {
    const capturadoEn = lote.captured_at ?? null;
    let conCosto = false;
    for (const e of lote.existencias || []) {
      if (e.existencia === null) { darDeBaja({ sucursalId, artId: e.art_id, capturadoEn, recibidoEn }); continue; }
      confirmarExistencia({ sucursalId, artId: e.art_id, capturadoEn, recibidoEn });
      // Sin campo costo = agente anterior: el costo guardado conserva su procedencia y su fecha.
      if (Object.hasOwn(e, 'costo')) { guardarCosto({ sucursalId, articulo: e, capturadoEn, recibidoEn }); conCosto = true; }
    }
    const version = lote.inventario_agente?.version ?? null;
    // El marcador ya viene validado (sicarIngesta): se guarda normalizado a UTC; sin marcador, la vuelta anterior queda igual.
    const marcador = lote.inventario_agente?.recorrido_completo ?? null;
    const decision = marcador ? decidirVuelta(marcador, s.vueltaGuardada.get(sucursalId), recibidoEn) : null;
    const recorrido = decision?.registrar ? marcador : null;
    if (version || conCosto || recorrido) {
      s.agente.run({ sucursal_id: sucursalId, version, version_recibida_en: version ? recibidoEn : null,
        costos_recibidos_en: conCosto ? recibidoEn : null,
        recorrido_iniciado_en: recorrido ? new Date(recorrido.iniciado_en).toISOString() : null,
        recorrido_articulos: recorrido ? recorrido.articulos : null, recorrido_recibido_en: recorrido ? recibidoEn : null });
    }
    // Constancia para el recibo del lote: un marcador no registrado nunca es silencioso.
    return { aviso: decision?.aviso ?? null };
  }

  function leerBaseInventario(sucursalId = null) {
    return s.base.all({ sucursal: sucursalId === null ? null : Number(sucursalId) }).map(f => ({
      ...f, en_catalogo: f.en_catalogo === 1, impuestos: f.impuestos === null ? null : JSON.parse(f.impuestos),
    }));
  }
  // Cada agente lleva sus bajas con constancia; tableroInventario decide cuáles caen dentro de la vuelta.
  function leerAgentes() {
    const bajas = new Map();
    for (const b of s.bajas.all()) {
      if (!bajas.has(b.sucursal_id)) bajas.set(b.sucursal_id, []);
      bajas.get(b.sucursal_id).push({ capturado_en: b.capturado_en, previo_capturado_en: b.previo_capturado_en });
    }
    return s.agentes.all().map(a => ({ ...a, bajas: bajas.get(a.sucursal_id) || [] }));
  }
  const json = (valor, vacio) => (valor === null || valor === undefined ? vacio : JSON.parse(valor));
  const fotoLeida = f => ({ ...f, motivos: json(f.motivos, []), departamentos: json(f.departamentos, []) });

  // Las escrituras de foto y cierre las llama tableroInventarioFotos.js dentro de UNA transacción suya.
  const guardarFoto = foto => s.foto.run(foto);
  function reemplazarCierre(mes, sucursalId, filas) {
    s.borrarCierre.run(mes, sucursalId);
    for (const fila of filas) s.cierre.run(fila);
  }
  const leerHistorial = ({ desde, hasta, sucursalId = null }) => s.historial
    .all({ desde, hasta, sucursal: sucursalId === null ? null : Number(sucursalId) }).map(fotoLeida);
  const leerCierre = ({ mes, sucursalId = null }) => s.leerCierre
    .all({ mes, sucursal: sucursalId === null ? null : Number(sucursalId) }).map(f => ({ ...f, impuestos: json(f.impuestos, null) }));
  const leerFotosDelDia = fecha => s.fotoDe.all(fecha).map(fotoLeida);
  const marcaInventario = () => s.marca.get().marca;

  return { guardarCosto, confirmarExistencia, darDeBaja, aplicarExistencias, leerBaseInventario, leerAgentes, guardarFoto,
    reemplazarCierre, leerHistorial, leerCierre, leerFotosDelDia, marcaInventario, transaccion: fn => sqlite.transaction(fn),
    conexion: () => sqlite };
}

module.exports = { crearRepositorioInventario, migrarInventario, TABLAS_INVENTARIO, impuestosCanonicos };
