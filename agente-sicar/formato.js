const { randomUUID, createHash } = require('node:crypto');
const PUBLICOS = Object.freeze(['1', '2', '3', '13', '21', '33', '4566', '4567', '4572']);
const ZONA = 'America/Mexico_City';
function id(valor) {
  if (typeof valor === 'number' && !Number.isSafeInteger(valor)) throw new Error('ID_INVALIDO');
  const texto = String(valor);
  if (!/^[1-9][0-9]{0,127}$/.test(texto)) throw new Error('ID_INVALIDO');
  return texto;
}
// redondear solo para precios unitarios (informativos) y el importeCon de compras, que SICAR ya guarda con 2 decimales.
function decimal(valor, escala, redondear = false) {
  if (typeof valor !== 'string' || !/^\d+(?:\.\d+)?$/.test(valor)) throw new Error('DECIMAL_INVALIDO');
  const [entero, fraccion = ''] = valor.split('.');
  let resultado = `${entero.replace(/^0+(?=\d)/, '')}.${fraccion.slice(0, escala).padEnd(escala, '0')}`;
  if (/[1-9]/.test(fraccion.slice(escala))) {
    if (!redondear) throw new Error('PRECISION_NO_PACTADA');
    if (fraccion[escala] >= '5') {
      const unidades = (BigInt(resultado.replace('.', '')) + 1n).toString().padStart(escala + 1, '0');
      resultado = `${unidades.slice(0, -escala)}.${unidades.slice(-escala)}`;
    }
  }
  if (BigInt(resultado.replace('.', '')) > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('IMPORTE_EXCESIVO');
  return resultado;
}
function texto(valor, maximo, opcional = true) {
  if (valor == null && opcional) return null;
  if (typeof valor !== 'string' || valor.length > maximo || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/u.test(valor)) {
    throw new Error('TEXTO_INVALIDO');
  }
  if (!opcional && !valor.trim()) throw new Error('TEXTO_VACIO');
  return valor;
}
const RFC = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/i;
// Público en general: sin cliente en SICAR, sin nombre, uno de los ids de público o el nombre "PÚBLICO EN GENERAL".
const esPublico = (c, publicos = PUBLICOS) => !c || !c.nombre?.trim()
  || publicos.some(p => String(p).replace(/^0+(?=\d)/, '') === String(c.cli_id)) || /^P.BLICO EN GENERAL/i.test(c.nombre.trim());
function cliente(c, avisar = () => {}, publicos) {
  if (esPublico(c, publicos)) return null;
  const cli_id = id(c.cli_id);
  // Un dato de contacto mal capturado no detiene toda la carga: se omite y queda en el registro.
  function contacto(campo, valor, maximo, patron) {
    if (valor == null || (typeof valor === 'string' && !valor.trim())) return null;
    try {
      const limpio = texto(valor, maximo);
      if (patron && !patron.test(limpio.trim())) throw new Error('TEXTO_INVALIDO');
      return patron ? limpio.trim() : limpio;
    } catch { avisar({ cli_id, campo }); return null; }
  }
  return { cli_id, nombre: texto(c.nombre, 250, false), telefono: contacto('telefono', c.telefono, 40),
    celular: contacto('celular', c.celular, 40), email: contacto('email', c.mail, 254), rfc: contacto('rfc', c.rfc, 13, RFC) };
}
function venta(v, c, detalles, enviada, avisar, publicos) {
  const ven_id = id(v.ven_id);
  try { return armarVenta(ven_id, v, c, detalles, enviada, avisar, publicos); }
  catch (error) { error.ven_id = ven_id; throw error; }
}
function armarVenta(ven_id, v, c, detalles, enviada, avisar, publicos) {
  const persona = cliente(c, avisar, publicos);
  if (!persona) return enviada ? { ven_id, estado: 'excluida' } : null;
  if (!['1', '-1'].includes(String(v.status))) throw new Error('ESTADO_VENTA_DESCONOCIDO');
  // Mismo criterio que el servidor: 0000-00-00 o 30 de febrero no son fechas (el servidor rechazaría el lote con 422).
  const fecha_local = fechaLocal(v.fecha);
  if (!detalles.length || detalles.length > 500) throw new Error('DETALLE_FUERA_DE_LIMITE');
  return { ven_id, cli_id: persona.cli_id, fecha_local, timezone: ZONA,
    estado: String(v.status) === '1' ? 'vigente' : 'cancelada', moneda: 'MXN', total: decimal(v.total, 2),
    detalle: detalles.map(d => ({ art_id: id(d.art_id), clave: texto(d.clave, 100), descripcion: texto(d.descripcion, 500, false),
      cantidad: decimal(d.cantidad, 4), precio_con: decimal(d.precioCon, 4, true), precio_sin: decimal(d.precioSin, 4, true),
      importe_con: decimal(d.importeCon, 2), descuento_total: decimal(d.descTotal, 2) })) };
}
function sobre(sequence, mode, ahora) {
  return { schema_version: 1, mapping_version: 'ocosingo-f0-v1', batch_id: randomUUID(), sequence: id(sequence),
    captured_at: ahora.toISOString(), mode,
    window: { from: new Date(ahora.getTime() - 48 * 3600000).toISOString(), to: ahora.toISOString() }, clientes: [], ventas: [] };
}
function cabe(lote) {
  const mostrador = lote.mostrador || [];
  // Mismos topes que el servidor (validarLoteSicar): 100 filas de mostrador y 1,000 renglones, contados aparte de ventas.
  return lote.clientes.length <= 100 && lote.ventas.length <= 100 && mostrador.length <= 100
    && mostrador.every(m => (m.detalle?.length || 0) <= 500) && mostrador.reduce((n, m) => n + (m.detalle?.length || 0), 0) <= 1000
    && (lote.articulos?.length || 0) <= 500
    && (lote.proveedores?.length || 0) <= 500 && (lote.existencias?.length || 0) <= 500 && (lote.cortes?.length || 0) <= 100
    && (lote.traspasos?.length || 0) <= 100 && (lote.traspasos || []).every(t => (t.detalle?.length || 0) <= 500)
    && (lote.traspasos || []).reduce((n, t) => n + (t.detalle?.length || 0), 0) <= 1000
    && (lote.traspasos_omitidos?.length || 0) <= 1000
    && lote.ventas.every(v => (v.detalle?.length || 0) <= 500)
    && lote.ventas.reduce((n, v) => n + (v.detalle?.length || 0), 0) <= 1000
    && Buffer.byteLength(JSON.stringify(lote), 'utf8') <= 1024 * 1024;
}
function esHorarioHistorico(ahora) {
  const hora = Number(new Intl.DateTimeFormat('en-GB', { timeZone: ZONA, hour: '2-digit', hourCycle: 'h23' }).format(ahora));
  return hora >= 20 || hora < 7;
}
// Datos de SICAR que el agente no sabe leer. Decisión de Victor (2026-10-15): se salta esa venta o ese cliente,
// queda en el registro con su id y el motivo, y la carga sigue. Cualquier otro error sí detiene la corrida.
const DATOS_RAROS = new Set(['ID_INVALIDO', 'DECIMAL_INVALIDO', 'PRECISION_NO_PACTADA', 'IMPORTE_EXCESIVO',
  'TEXTO_INVALIDO', 'TEXTO_VACIO', 'ESTADO_VENTA_DESCONOCIDO', 'FECHA_INVALIDA', 'DETALLE_FUERA_DE_LIMITE',
  'ESTADO_TRASPASO_DESCONOCIDO', 'TRASPASO_ESQUEMA_ANTERIOR']);
function clienteSeguro(c, avisar, publicos) {
  try { return { cliente: cliente(c, avisar, publicos), omitido: null }; }
  catch (error) {
    if (!DATOS_RAROS.has(error.message) || !/^[1-9]\d*$/.test(String(c?.cli_id))) throw error;
    return { cliente: null, omitido: { cli_id: String(c.cli_id), codigo: error.message } };
  }
}
// Mismos límites que el servidor (sicarIngesta.js). Vacío → null; la descripción es obligatoria.
function articulo(a) {
  const art_id = id(a.art_id);
  // Se recorta antes de medir: SICAR rellena con espacios y eso no debe dejar fuera al artículo.
  const opcional = (valor, maximo) => {
    if (valor == null) return null;
    return texto(String(valor).trim(), maximo) || null;
  };
  return { art_id, clave: opcional(a.clave, 100), descripcion: texto(String(a.descripcion ?? '').trim(), 500, false),
    categoria: opcional(a.categoria, 100), departamento: opcional(a.departamento, 100) };
}
// Un artículo que el contrato no acepta no detiene la carga: se salta con su id, como ventas y clientes.
function articuloSeguro(a) {
  const art_id = id(a?.art_id);
  try { return { articulo: articulo(a), omitido: null }; }
  catch (error) {
    if (!DATOS_RAROS.has(error.message)) throw error;
    return { articulo: null, omitido: { art_id, codigo: error.message } };
  }
}
// Proveedor de SICAR: RFC opcional para asociar compras con facturas; mismo máximo de nombre que el cliente (250).
function proveedorSeguro(p) {
  const prv_id = id(p?.prv_id);
  const rfc = typeof p.rfc === 'string' ? p.rfc.toUpperCase().replace(/[\s-]/g, '') : '';
  const fiscal = Object.hasOwn(p, 'rfc') ? { rfc: RFC.test(rfc) ? rfc : null } : {};
  try { return { proveedor: { prv_id, nombre: texto(String(p.nombre ?? '').trim(), 250, false), ...fiscal }, omitido: null }; }
  catch (error) {
    if (!DATOS_RAROS.has(error.message)) throw error;
    return { proveedor: null, omitido: { prv_id, codigo: error.message } };
  }
}
// Existencia de un artículo vigente: texto con signo y 4 decimales, tal cual la guarda SICAR (sin redondear). decimal()
// no acepta negativos, así que el signo se separa aquí y se valida la parte sin signo. '-0.0000' se manda como '0.0000'.
function existencia(valor) {
  const negativa = typeof valor === 'string' && valor.startsWith('-');
  const absoluta = decimal(negativa ? valor.slice(1) : valor, 4);
  return negativa && /[1-9]/.test(absoluta) ? `-${absoluta}` : absoluta;
}
// Una existencia que el contrato no acepta no detiene la carga: se salta con su id. Un art_id inválido sí detiene.
function existenciaSegura(fila) {
  const art_id = id(fila?.art_id);
  try { return { existencia: { art_id, existencia: existencia(fila.existencia) }, omitido: null }; }
  catch (error) {
    if (!DATOS_RAROS.has(error.message)) throw error;
    return { existencia: null, omitido: { art_id, codigo: error.message } };
  }
}
// Importe de corte: texto con signo y 2 decimales, tal cual lo guarda SICAR (sin redondear). '-0.00' va como '0.00'.
function conSigno(valor) {
  const negativo = typeof valor === 'string' && valor.startsWith('-');
  const absoluto = decimal(negativo ? valor.slice(1) : valor, 2);
  return negativo && /[1-9]/.test(absoluto) ? `-${absoluto}` : absoluto;
}
const centavos = importe => BigInt(importe.replace('.', ''));
function importe(c) {
  const signo = c < 0n ? '-' : '';
  const texto = (c < 0n ? -c : c).toString().padStart(3, '0');
  const salida = `${signo}${texto.slice(0, -2)}.${texto.slice(-2)}`;
  if (centavos(salida.replace('-', '')) > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('IMPORTE_EXCESIVO');
  return salida;
}
function fechaLocal(valor) {
  const fecha = String(valor).replace(' ', 'T');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(fecha)) throw new Error('FECHA_INVALIDA');
  // Mismo criterio que el servidor: 0000-00-00 o 30 de febrero no son fechas.
  const instante = new Date(`${fecha}Z`);
  if (!Number.isFinite(instante.getTime()) || instante.toISOString().slice(0, 19) !== fecha) throw new Error('FECHA_INVALIDA');
  return fecha;
}
const IMPORTES_CORTE = ['contado', 'calculado', 'diferencia', 'retiro'];
// Un usu_id que no es un id (0, texto raro) no tumba el corte: queda sin persona (null), nunca se le carga a otra.
function usuario(valor) {
  try { return valor == null ? null : id(valor); } catch { return null; }
}
// Corte de caja de SICAR con sus formas de pago y, por usuario que dio de alta la venta, lo que se cobró y canceló en el
// turno. Recibe las filas de toda la página y toma solo las de este cor_id. Solo usu_id: nunca nombres.
function corte({ corte: c, pagos, cajeros, ventas }) {
  const cor_id = id(c.cor_id);
  const suyos = filas => filas.filter(f => String(f.cor_id) === cor_id);
  const importes = fila => Object.fromEntries(IMPORTES_CORTE.map(campo => [campo, conSigno(fila[campo])]));
  // Solo las formas de pago con algún importe: SICAR guarda un renglón en cero por cada forma que existe.
  const formas = suyos(pagos).map(p => ({ tpa_id: id(p.tpa_id), ...importes(p) }))
    .filter(p => IMPORTES_CORTE.some(campo => /[1-9]/.test(p[campo])))
    .sort((a, b) => (BigInt(a.tpa_id) < BigInt(b.tpa_id) ? -1 : 1));
  if (new Set(formas.map(p => p.tpa_id)).size !== formas.length) throw new Error('ID_INVALIDO');
  if (formas.length > 8) throw new Error('DETALLE_FUERA_DE_LIMITE');
  // Quien cerró: el usu_id de su único renglón CorteCaja. Con cero o más de uno no se adivina.
  const cierre = cajeros.filter(h => String(h.id) === cor_id);
  const usu_id = cierre.length === 1 ? usuario(cierre[0].usu_id) : null;
  // El JOIN con historial puede repetir una venta: cuenta una vez. Si trae dos altas distintas, no se le carga a nadie.
  const porVenta = new Map();
  for (const v of suyos(ventas)) {
    const ven_id = id(v.ven_id);
    const quien = usuario(v.usu_id);
    if (!['1', '-1'].includes(String(v.status))) throw new Error('ESTADO_VENTA_DESCONOCIDO');
    const previa = porVenta.get(ven_id);
    porVenta.set(ven_id, { quien: previa && previa.quien !== quien ? null : quien, vigente: String(v.status) === '1',
      total: centavos(conSigno(v.total)) });
  }
  const cobros = new Map();
  const orden = [...porVenta].sort(([a], [b]) => (BigInt(a) < BigInt(b) ? -1 : 1));
  for (const [, v] of orden) {
    const cobro = cobros.get(v.quien) || { ventas: 0, total: 0n, canceladas: 0, total_canceladas: 0n };
    if (v.vigente) { cobro.ventas++; cobro.total += v.total; } else { cobro.canceladas++; cobro.total_canceladas += v.total; }
    cobros.set(v.quien, cobro);
  }
  // Las ventas sin alta en historial (usu_id null) van al final.
  const usuarios = [...cobros.keys()].filter(u => u !== null).concat(cobros.has(null) ? [null] : []);
  if (usuarios.length > 50) throw new Error('DETALLE_FUERA_DE_LIMITE');
  return { cor_id, caj_id: id(c.caj_id), fecha_local: fechaLocal(c.fecha), usu_id, ...importes(c), pagos: formas,
    cobros: usuarios.map(u => {
      const b = cobros.get(u);
      return { usu_id: u, ventas: b.ventas, total: importe(b.total), canceladas: b.canceladas, total_canceladas: importe(b.total_canceladas) };
    }) };
}
// Un corte que el contrato no acepta no detiene la carga: se salta con su cor_id. Un cor_id inválido sí detiene.
function corteSeguro(datos) {
  const cor_id = id(datos?.corte?.cor_id);
  try { return { corte: corte(datos), omitido: null }; }
  catch (error) {
    if (!DATOS_RAROS.has(error.message)) throw error;
    return { corte: null, omitido: { cor_id, codigo: error.message } };
  }
}
// Venta de público en general para la colección mostrador: solo ven_id, fecha, estado, total y por renglón art_id,
// cantidad, importe y descuento. Nunca cliente, nombre, teléfono, descripción, clave ni precios unitarios.
function armarMostrador(ven_id, v, detalles) {
  if (!['1', '-1'].includes(String(v.status))) throw new Error('ESTADO_VENTA_DESCONOCIDO');
  // Mismo criterio que el servidor: 0000-00-00 o 30 de febrero no son fechas (el servidor rechazaría el lote con 422).
  const fecha_local = fechaLocal(v.fecha);
  if (!detalles.length || detalles.length > 500) throw new Error('DETALLE_FUERA_DE_LIMITE');
  return { ven_id, fecha_local, estado: String(v.status) === '1' ? 'vigente' : 'cancelada', total: decimal(v.total, 2),
    detalle: detalles.map(d => ({ art_id: id(d.art_id), cantidad: decimal(d.cantidad, 4), importe_con: decimal(d.importeCon, 2),
      descuento_total: decimal(d.descTotal, 2) })) };
}
// Con datos raros: cancelada ya enviada a mostrador → cancelación corta; si no, se salta y se anota. Mostrador no tiene
// 'excluida': una vigente ya enviada que se vuelve rara conserva en el servidor su última versión.
function mostradorSeguro(v, detalles, enviada) {
  const ven_id = id(v.ven_id);
  try { return { mostrador: armarMostrador(ven_id, v, detalles), omitida: null }; }
  catch (error) {
    if (!DATOS_RAROS.has(error.message)) throw error;
    if (String(v.status) === '-1' && enviada) return { mostrador: { ven_id, estado: 'cancelada' }, omitida: null };
    return { mostrador: null, omitida: { ven_id, codigo: error.message } };
  }
}
// mostrador: { enviada } (ya confirmada en mostrador) cuando el interruptor está prendido; sin él la salida es la de siempre.
function ventaSegura(v, c, detalles, enviada, avisar, mostrador, publicos) {
  const salida = ventaClienteSegura(v, c, detalles, enviada, avisar, publicos);
  if (!mostrador) return salida;
  if (!esPublico(c, publicos)) return { ...salida, mostrador: null };
  // De público la parte de ventas nunca falla por datos (solo devuelve excluida o null): la omisión es de mostrador.
  const m = mostradorSeguro(v, detalles, mostrador.enviada);
  return { venta: salida.venta, omitida: m.omitida, mostrador: m.mostrador };
}
function ventaClienteSegura(v, c, detalles, enviada, avisar, publicos) {
  try { return { venta: venta(v, c, detalles, enviada, avisar, publicos), omitida: null }; }
  catch (error) {
    if (!DATOS_RAROS.has(error.message) || !error.ven_id) throw error;
    // Cancelada con datos raros (por ejemplo, sin renglones) que el CRM ya tiene: basta avisar que se canceló,
    // para que no se siga contando como vigente.
    if (String(v.status) === '-1' && enviada) return { venta: { ven_id: error.ven_id, estado: 'cancelada' }, omitida: null };
    // Vigente ya enviada que ahora no se puede leer: se saca del CRM en vez de dejar la versión vieja.
    const omitida = { ven_id: error.ven_id, codigo: error.message };
    return { venta: enviada ? { ven_id: error.ven_id, estado: 'excluida' } : null, omitida };
  }
}
// Traspaso de SICAR entre sucursales (Seguimiento de facturas, 2026-10-25). status 2 = recibido (aplicado), 1 = enviado
// sin recibir, -1 = cancelado. Solo números de sucursal: aliasOri/aliasDes (nombres) nunca se mandan.
const ESTADOS_TRASPASO = new Map([['2', 'recibido'], ['1', 'enviado'], ['-1', 'cancelado']]);
// Yajalón, medido 2026-11-17: 428 con -4 y fechaApl, 89 con -3 y fechaCan, 7 con -2 sin ambas fechas.
// Historia de 2015 a agosto de 2023, casi toda entre sucursales -2 y 1: no se traduce al esquema actual.
const ESTADOS_TRASPASO_ANTERIOR = new Set(['-4', '-3', '-2']);
// fecha es date en SICAR; si llegara con hora, cuenta el día. Mismo criterio que el servidor: 2026-02-30 no es fecha.
function fechaDia(valor) {
  const dia = /^(\d{4}-\d{2}-\d{2})(?: \d{2}:\d{2}:\d{2})?$/.exec(String(valor))?.[1];
  if (!dia) throw new Error('FECHA_INVALIDA');
  return fechaLocal(`${dia} 00:00:00`).slice(0, 10);
}
// fechaApl / fechaCan: sin fecha (null, o la fecha cero de MySQL) va como null; una imposible es dato raro.
const fechaHora = valor => (valor == null || String(valor) === '0000-00-00 00:00:00' ? null : fechaLocal(valor));
function traspaso({ traspaso: t, detalles }) {
  if (ESTADOS_TRASPASO_ANTERIOR.has(String(t.status))) throw new Error('TRASPASO_ESQUEMA_ANTERIOR');
  const tra_id = id(t.tra_id);
  const estado = ESTADOS_TRASPASO.get(String(t.status));
  if (!estado) throw new Error('ESTADO_TRASPASO_DESCONOCIDO');
  const suyos = detalles.filter(d => String(d.tra_id) === tra_id);
  if (!suyos.length || suyos.length > 500) throw new Error('DETALLE_FUERA_DE_LIMITE');
  const detalle = suyos.map(d => ({ art_id: id(d.art_id), cantidad: decimal(d.cantidad, 4), precio_sin: decimal(d.precioSin, 2),
    precio_con: decimal(d.precioCon, 2) }));
  // Un art_id repetido lo rechaza el servidor (ID_DUPLICADO, 422) y detendría el agente entero: mejor se omite el traspaso.
  if (new Set(detalle.map(x => x.art_id)).size !== detalle.length) throw new Error('ID_INVALIDO');
  return { tra_id, folio: texto(String(t.folio ?? '').trim(), 45, false), suc_origen: id(t.sucOri), suc_destino: id(t.sucDes),
    fecha: fechaDia(t.fecha), estado, fecha_aplicado: fechaHora(t.fechaApl), fecha_cancelado: fechaHora(t.fechaCan),
    total: decimal(t.total, 2), detalle };
}
// Para --verificar: true si las fechas del traspaso (fecha, fechaApl, fechaCan) harían que se omitiera con FECHA_INVALIDA.
function traspasoConFechaInvalida(t) {
  try {
    fechaDia(t.fecha);
    fechaHora(t.fechaApl);
    fechaHora(t.fechaCan);
    return false;
  } catch (error) {
    if (error.message !== 'FECHA_INVALIDA') throw error;
    return true;
  }
}
// Un traspaso que el contrato no acepta no detiene la carga: se salta con su tra_id. Un tra_id inválido sí detiene.
function traspasoSeguro(datos) {
  const tra_id = id(datos?.traspaso?.tra_id);
  try { return { traspaso: traspaso(datos), omitido: null }; }
  catch (error) {
    if (!DATOS_RAROS.has(error.message)) throw error;
    return { traspaso: null, omitido: { tra_id, codigo: error.message } };
  }
}
// Los precios de SICAR traen hasta 6 decimales (detallec decimal(20,6)): se redondean a 2, mitad hacia arriba, sin float.
// Un art_id o un texto que el servidor rechazaria omite solo esa compra; nunca detiene al agente ni atora el cursor.
function compraSegura({ compra: c, detalles, cancelaciones }) {
  const com_id = id(c.com_id);
  const omitir = codigo => ({ compra: null, omitida: { com_id, codigo } });
  if (!['1', '-1'].includes(String(c.status))) return omitir('STATUS_DESCONOCIDO');
  const suyos = detalles.filter(d => String(d.com_id) === com_id);
  if (!suyos.length) return omitir('SIN_DETALLE');
  if (suyos.length > 500) return omitir('DEMASIADOS_RENGLONES');
  const articulo = valor => {
    try { return id(valor); } catch { throw new Error('ARTICULO_INVALIDO'); }
  };
  // El servidor rechaza cantidad <= 0 con 400 (CANTIDAD_INVALIDA) y eso detendria al agente: se omite solo esa compra.
  const cantidad = valor => {
    if (typeof valor === 'string' && /^-\d+(?:\.\d+)?$/.test(valor)) throw new Error('CANTIDAD_INVALIDA');
    const texto4 = decimal(valor, 4);
    if (BigInt(texto4.replace('.', '')) <= 0n) throw new Error('CANTIDAD_INVALIDA');
    return texto4;
  };
  // Solo la columna ausente equivale a una pieza por empaque; un dato presente inválido omite la compra.
  const factor = d => {
    const texto4 = decimal(Object.hasOwn(d, 'factor') ? d.factor : '1', 4);
    if (BigInt(texto4.replace('.', '')) <= 0n) throw new Error('DECIMAL_INVALIDO');
    return texto4;
  };
  let pro_id;
  try {
    pro_id = id(c.pro_id);
    const fecha = fechaLocal(c.fecha);
    const estado = String(c.status) === '1' ? 'vigente' : 'cancelada';
    const cancelacion = cancelaciones.filter(h => String(h.id) === com_id).at(-1);
    const cancelada_en = estado === 'cancelada' && cancelacion ? fechaCancelacion(cancelacion.fecha) : null;
    const detalle = suyos.map(d => ({ art_id: articulo(d.art_id), cantidad: cantidad(d.cantidad), factor: factor(d),
      precio_sin: decimal(d.precioSin, 2, true), precio_con: decimal(d.precioCon, 2, true), importe_con: decimal(d.importeCon, 2, true) }));
    const total_con = importe(detalle.reduce((suma, d) => suma + centavos(d.importe_con), 0n));
    return { compra: { com_id, fecha, pro_id, folio: texto(String(c.folio ?? '').trim().slice(0, 60), 60),
      comentario: texto(String(c.comentario ?? '').trim().slice(0, 200), 200), estado, cancelada_en, total_con, detalle }, omitida: null };
  } catch (error) {
    if (pro_id === undefined && error.message === 'ID_INVALIDO') return omitir('PROVEEDOR_INVALIDO');
    if (['FECHA_INVALIDA', 'ARTICULO_INVALIDO', 'TEXTO_INVALIDO', 'CANTIDAD_INVALIDA'].includes(error.message)) return omitir(error.message);
    if (['DECIMAL_INVALIDO', 'PRECISION_NO_PACTADA', 'IMPORTE_EXCESIVO'].includes(error.message)) return omitir('IMPORTE_INVALIDO');
    throw error;
  }
}
// Una cancelacion con fecha imposible en el historial no oculta que la compra esta cancelada: va sin fecha.
function fechaCancelacion(valor) {
  try { return fechaLocal(valor); }
  catch (error) {
    if (error.message !== 'FECHA_INVALIDA') throw error;
    return null;
  }
}
// ---- Costo de inventario (contrato inventario_costos_v1, agente 1.1.0) ----
// articulo.preCompraProm / precioCompra: DECIMAL(20,3) SIN IVA (confirmado en Innotec, 2026-12-04). Viajan como texto, tal
// cual, nunca como número: mismo patrón que acepta el servidor (sicarIngesta.js). El servidor aplica el IVA, no el agente.
const IMPORTE_COSTO = /^(?:0|[1-9]\d{0,19})(?:\.\d{1,12})?$/;
const TASA_IMPUESTO = /^(?:0|[1-9]\d{0,2})(?:\.\d{1,6})?$/;
const MAXIMO_IMPUESTOS = 8;
const importeCosto = valor => (valor === null || valor === undefined ? null
  : typeof valor === 'string' && valor.length <= 32 && IMPORTE_COSTO.test(valor) ? valor : undefined);
// tras/status llegan de MySQL como número, texto o BIT (Buffer de un byte): se normalizan a entero o se rechazan.
function entero(valor) {
  if (Buffer.isBuffer(valor)) return valor.length === 1 ? valor[0] : undefined;
  if (typeof valor === 'number') return Number.isInteger(valor) ? valor : undefined;
  if (typeof valor === 'string' && /^-?\d{1,3}$/.test(valor)) return Number(valor);
  return undefined;
}
// Todas las filas asignadas al artículo (también borradas o retenidas): el servidor decide cuáles valen. Una fila rara
// invalida la lista completa (null): mandarla tumbaría el lote entero (422) con ventas y todo.
function impuestosSeguros(filas) {
  if (filas === null || filas === undefined) return null;
  if (!Array.isArray(filas)) return undefined;
  const vistos = new Map();
  for (const f of filas) {
    let imp_id;
    try { imp_id = id(f?.imp_id); } catch { return undefined; }
    const tras = entero(f.tras), status = entero(f.status);
    const tipo = f.tipoFactor ?? null;
    if (typeof f.tasa !== 'string' || !TASA_IMPUESTO.test(f.tasa) || (tras !== 0 && tras !== 1)
      || status === undefined || status < -128 || status > 127) return undefined;
    if (tipo !== null && (typeof tipo !== 'string' || tipo.length > 20 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/u.test(tipo))) {
      return undefined;
    }
    if (!vistos.has(imp_id)) vistos.set(imp_id, { imp_id, tasa: f.tasa, tras, status, tipo_factor: tipo });
  }
  if (vistos.size > MAXIMO_IMPUESTOS) return undefined;
  return [...vistos.values()];
}
// Costo de una existencia. Sin columnas confirmadas: sin_columnas. Un importe raro: invalido, sin importes (la cantidad
// se manda igual). Devuelve { costo, aviso }; aviso = { art_id, codigo } para el registro, nunca con importes.
function costoSeguro(fila, disponibles) {
  const art_id = id(fila?.art_id);
  if (!disponibles) return { costo: { estado: 'sin_columnas', pre_compra_prom: null, precio_compra: null, impuestos: null }, aviso: null };
  let impuestos = impuestosSeguros(fila.impuestos), aviso = null;
  if (impuestos === undefined) { impuestos = null; aviso = { art_id, codigo: 'IMPUESTOS_INVALIDOS' }; }
  const promedio = importeCosto(fila.preCompraProm), ultima = importeCosto(fila.precioCompra);
  if (promedio === undefined || ultima === undefined) {
    return { costo: { estado: 'invalido', pre_compra_prom: null, precio_compra: null, impuestos }, aviso: { art_id, codigo: 'COSTO_INVALIDO' } };
  }
  return { costo: { estado: 'disponible', pre_compra_prom: promedio, precio_compra: ultima, impuestos }, aviso };
}
// Qué costo usaría el tablero (mismo criterio que el servidor): promedio positivo; si no, última compra positiva; cero
// o nada = sin costo (decisión de Victor 2026-12-04). Solo para el diagnóstico: el agente manda ambos.
function seleccionarCosto(fila) {
  const positivo = valor => { const v = importeCosto(valor); return typeof v === 'string' && /[1-9]/.test(v); };
  if (positivo(fila?.preCompraProm)) return 'preCompraProm';
  if (positivo(fila?.precioCompra)) return 'precioCompra';
  return null;
}
// Huella de un costo tal como se manda: impuestos ordenados por imp_id para que el orden de SICAR no cuente como cambio.
function huellaCosto(costo) {
  const impuestos = costo.impuestos === null ? null : [...costo.impuestos]
    .sort((a, b) => (BigInt(a.imp_id) < BigInt(b.imp_id) ? -1 : 1))
    .map(i => [i.imp_id, i.tasa, i.tras, i.status, i.tipo_factor ?? null]);
  const texto = JSON.stringify([costo.estado, costo.pre_compra_prom, costo.precio_compra, impuestos]);
  return createHash('sha256').update(texto).digest('hex').slice(0, 16);
}
module.exports = { PUBLICOS, esPublico, id, decimal, cliente, venta, sobre, cabe, esHorarioHistorico, DATOS_RAROS, clienteSeguro, ventaSegura, articuloSeguro,
  proveedorSeguro, existenciaSegura, corteSeguro, traspasoSeguro, traspasoConFechaInvalida, compraSegura,
  costoSeguro, seleccionarCosto, huellaCosto };
