const { setTimeout: pausa } = require('node:timers/promises');
const { createHash } = require('node:crypto');
const { cargar, guardar, bloquear, LIMITE_AVISOS } = require('./estado');
const { cliente, venta, esPublico, sobre, cabe, esHorarioHistorico, id, clienteSeguro, ventaSegura, articuloSeguro,
  proveedorSeguro, existenciaSegura, corteSeguro, traspasoSeguro, compraSegura, costoSeguro, huellaCosto } = require('./formato');
const { enviarPendiente, consultarCapacidades, bajarALegado, enriquecido } = require('./envio');
// Versión que se anuncia en inventario_agente (solo con un servidor que anuncia inventario_costos_v1).
const VERSION = require('./package.json').version;
const MAXIMO_LOTES_POR_CORRIDA = 300;
const MAXIMO_PAGINAS_POR_CORRIDA = 1000;
// Ventas bajo el cursor que se releen por si otra caja las confirmó tarde (ids asignados antes, guardadas después).
const MARGEN_VENTAS = 200;
// Carga de ventas de mostrador desde 2025: a lo más estas páginas por corrida, para que la corrida termine pronto y la
// siguiente (con las ventas nuevas) no espere.
const PAGINAS_MOSTRADOR_POR_CORRIDA = 10;
const INICIO_MOSTRADOR = '2025-01-01 00:00:00';
// Con el interruptor mostrador (exactamente true) la venta de público en general sale además como fila de mostrador.
// soloPublico (carga desde 2025): las de cliente no se devuelven; las de público, con su tumba excluida si hace falta.
function elementos(pagina, estado, avisar, omitir, config = {}, soloPublico = false) {
  const clientes = new Map(pagina.clientes.map(c => [String(c.cli_id), c]));
  const conMostrador = config.mostrador === true;
  return pagina.filas.flatMap(v => {
    const c = clientes.get(String(v.cli_id));
    if (soloPublico && !esPublico(c, config.publicos)) return [];
    const detalles = pagina.detalles.filter(d => String(d.ven_id) === String(v.ven_id));
    const opciones = conMostrador ? { enviada: !!estado.mostrador_enviadas[String(v.ven_id)] } : undefined;
    const { venta: salida, omitida, mostrador = null } = ventaSegura(v, c, detalles,
      !!estado.enviadas[String(v.ven_id)], avisar, opciones, config.publicos);
    if (omitida) omitir('VENTA_OMITIDA', omitida);
    // Solo una venta completa trae cliente: la excluida y la cancelación sin renglones no.
    return [{ venta: salida, cliente: salida?.cli_id ? cliente(c, undefined, config.publicos) : null, mostrador }];
  });
}
function agregar(lote, elemento) {
  if (elemento.compra) (lote.compras ??= []).push(elemento.compra);
  if (elemento.compra_omitida) (lote.compras_omitidas ??= []).push(elemento.compra_omitida);
  if (elemento.cliente && !lote.clientes.some(c => c.cli_id === elemento.cliente.cli_id)) lote.clientes.push(elemento.cliente);
  if (elemento.venta) lote.ventas.push(elemento.venta);
  // La colección solo aparece cuando hay artículos: un lote sin ellos queda idéntico al de antes.
  if (elemento.articulo) (lote.articulos ??= []).push(elemento.articulo);
  if (elemento.proveedor) (lote.proveedores ??= []).push(elemento.proveedor);
  // La fila nunca es null (su existencia sí puede serlo: artículo que dejó de ser vigente).
  if (elemento.existencia) (lote.existencias ??= []).push(elemento.existencia);
  // 1.1.0, solo con servidor que anuncia inventario_costos_v1: la versión del agente y, en el ÚLTIMO lote de una vuelta
  // completa de existencias, el marcador recorrido_completo (que exige la llave existencias, aunque sea []).
  if (elemento.agente) lote.inventario_agente ??= { version: elemento.agente };
  if (elemento.recorrido) {
    lote.existencias ??= [];
    lote.inventario_agente = { version: elemento.agente ?? VERSION, recorrido_completo: elemento.recorrido };
  }
  // Aviso de vida (venta en línea E2): solo el último elemento de una vuelta completa de existencias lo trae.
  if (elemento.aviso_vida) {
    lote.existencias_comparadas_en = elemento.aviso_vida.en;
    lote.existencias_omitidas = elemento.aviso_vida.omitidas;
  }
  if (elemento.corte) (lote.cortes ??= []).push(elemento.corte);
  // Va en el mismo lote que la tumba excluida de su venta: el servidor la acepta solo así. elementos() solo la produce
  // con el interruptor mostrador === true.
  if (elemento.mostrador) (lote.mostrador ??= []).push(elemento.mostrador);
  if (elemento.traspaso) (lote.traspasos ??= []).push(elemento.traspaso);
  // Traspaso que el contrato no acepta: solo su tra_id y el codigo, para que CORPUNISOUND lo muestre como alerta.
  if (elemento.traspaso_omitido) (lote.traspasos_omitidos ??= []).push(elemento.traspaso_omitido);
}
// Un prv_id repetido en el lote lo rechaza el servidor (ID_DUPLICADO, 422) y eso detendría el agente entero, con clientes
// y ventas. La lista de proveedores es opcional: se conserva la primera aparición de cada id y se sigue.
function sinIdsRepetidos(filas) {
  const vistos = new Set();
  return filas.filter(p => !vistos.has(String(p.prv_id)) && vistos.add(String(p.prv_id)));
}
const vacio = lote => !lote.clientes.length && !lote.ventas.length && !lote.articulos?.length && !lote.proveedores?.length
  && !lote.existencias?.length && !lote.cortes?.length && !lote.mostrador?.length && !lote.traspasos?.length
  && !lote.traspasos_omitidos?.length && !lote.compras?.length && !lote.compras_omitidas?.length
  && lote.existencias_comparadas_en === undefined && lote.inventario_agente === undefined;
// Solo un lote de existencias, cortes y/o traspasos (validos u omitidos) se puede descartar; nunca uno que traiga clientes, ventas, artículos,
// proveedores o mostrador (la carga de mostrador mueve su cursor solo al confirmar, pero sus ventas sí cuentan).
const descartable = lote => (!!lote.existencias?.length || lote.existencias_comparadas_en !== undefined
  || lote.inventario_agente !== undefined
  || !!lote.cortes?.length || !!lote.traspasos?.length
  || !!lote.traspasos_omitidos?.length || !!lote.compras?.length || !!lote.compras_omitidas?.length)
  && !lote.clientes?.length
  && !lote.ventas?.length && !lote.articulos?.length && !lote.proveedores?.length && !lote.mostrador?.length;
const EXISTENCIAS_POR_LOTE = 500;
const CORTES_POR_LOTE = 100;
// SICAR escribe el corte, luego el renglón de historial de quién lo cerró (0-22 s) y enseguida el resumen (1 s): un
// corte leído en esos segundos puede estar a medias. Ninguno se manda antes de 2 minutos; sin quién lo cerró o sin
// resumen se espera hasta 10. Uno fechado más de 10 minutos en el futuro (reloj de SICAR adelantado) no se espera.
const ESPERA_CORTE_MS = 2 * 60000;
const ESPERA_INCOMPLETO_MS = 10 * 60000;
// Cortes bajo el cursor que se releen por si otra caja los guardó tarde (como MARGEN_VENTAS) y cuántos se recuerdan.
const MARGEN_CORTES = 50;
const FECHA_SICAR = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
// enviadas y mostrador_enviadas olvidan las ventas fechadas hace más de esto que ya están fuera del margen de relectura.
const DIAS_RECUERDO_VENTAS = 90;
// Traspasos: hasta 100 por lote (tope del servidor). Cambian después de creados (1 → 2 o -1) y SICAR no guarda cuándo: en
// cada corrida se releen los abiertos y los de los últimos 30 días; una vez por semana, de noche, se releen todos.
const COMPRAS_POR_LOTE = 100;
const DIAS_RELECTURA_COMPRAS = 60;
const DIAS_VUELTA_COMPRAS = 7;
const DIAS_ATRASO_COMPRAS = 8;
const huellaCompra = item => firma(item.compra ?? item);
const comId = item => (item.compra ?? item.compra_omitida).com_id;
const TRASPASOS_POR_LOTE = 100;
const DIAS_RELECTURA_TRASPASOS = 30;
const DIAS_VUELTA_TRASPASOS = 7;
// De día la vuelta solo se adelanta si lleva más de 7 + 1 de gracia: una PC prendida de noche la hace de noche primero.
const DIAS_ATRASO_TRASPASOS = DIAS_VUELTA_TRASPASOS + 1;
// Huella de un traspaso tal como se manda: si no cambió desde lo último confirmado, la relectura no lo reenvía. Un omitido
// deja la huella de { traspaso_omitido: { tra_id, codigo } }: nunca coincide con la de un traspaso válido, así que al
// corregirse en SICAR se manda, y si cambia el motivo se vuelve a mandar.
const firma = traspaso => createHash('sha256').update(JSON.stringify(traspaso)).digest('hex').slice(0, 16);
const huella = item => firma(item.traspaso ?? item);
const traId = item => (item.traspaso ?? item.traspaso_omitido).tra_id;
function cache(pagina, estado) {
  const ventana = { ...estado.ventana };
  for (const v of pagina.filas) ventana[id(v.ven_id)] = String(v.fecha).replace(' ', 'T');
  return ventana;
}
// ¿Falta la vuelta diaria de hoy? (1.1.0, plan 2026-12-04 tarea 9). La primera corrida del día la hace, de día o de noche:
// las tiendas apagan la PC a las 18:00 y esperar la noche o a «antes de ayer» dejaba el catálogo un día atrasado.
function vueltaPendienteHoy(ultimoDia, hoy) {
  return ultimoDia !== hoy;
}
const mayorId = (a, b) => (BigInt(a) >= BigInt(b) ? a : b);
function horaLocal(ms) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(ms)).replace(' ', 'T');
}
// Olvida de enviadas, mostrador_enviadas y ventana las ventas fechadas hace más de 90 días que ya quedaron fuera del
// margen de relectura: ninguna corrida normal las vuelve a leer y el estado.json crecería para siempre. Nunca se olvida
// una venta sin fecha válida en la ventana, ni una de las 200 bajo el cursor, ni nada mientras la carga de mostrador
// desde 2025 está prendida y sin terminar (decide la tumba 'excluida' de ventas viejas). La regla se decide con la ventana
// de antes de podar, igual para los tres mapas. Devuelve true si quitó algo.
function podar(estado, config, ahora) {
  if (estado.fase !== 'incremental' || (config.mostrador === true && !estado.mostrador_terminado)) return false;
  const limite = horaLocal(ahora - DIAS_RECUERDO_VENTAS * 86400000);
  const piso = BigInt(estado.ven_id) - BigInt(MARGEN_VENTAS);
  const ventana = estado.ventana;
  const fecha = ven => ventana[ven];
  const olvidable = ven => /^[1-9]\d*$/.test(ven) && BigInt(ven) <= piso && typeof fecha(ven) === 'string'
    && FECHA_SICAR.test(fecha(ven)) && fecha(ven) < limite;
  let quito = false;
  for (const mapa of ['enviadas', 'mostrador_enviadas', 'ventana']) {
    const quedan = Object.entries(estado[mapa]).filter(([ven]) => !olvidable(ven));
    if (quedan.length === Object.keys(estado[mapa]).length) continue;
    estado[mapa] = Object.fromEntries(quedan);
    quito = true;
  }
  return quito;
}
async function ejecutar(archivo, config, deps) {
  const { fuente, reloj = Date.now, esperar = pausa, log = () => {} } = deps;
  const avisar = aviso => log('CAMPO_OMITIDO', aviso);
  const omitir = (evento, datos) => log(evento, datos);
  const clientePermitido = c => {
    const { cliente: salida, omitido } = clienteSeguro(c, avisar, config.publicos);
    if (omitido) omitir('CLIENTE_OMITIDO', omitido);
    return salida;
  };
  // Negociación de costos de ESTA corrida (nunca se guarda: un servidor revertido no hereda un «sí» viejo). null = sin
  // preguntar; el envío la baja a false si el servidor rechaza lo de 1.1.0 y ya no lo anuncia.
  const negociacion = { costos: null };
  const envio = { ...deps, negociacion };
  const liberar = deps.bloqueado ? async () => {} : await bloquear(archivo);
  if (!liberar) { log('OTRA_CORRIDA_ACTIVA'); return; }
  try {
    const estado = await cargar(archivo);
    if (estado.detenido) throw new Error(estado.detenido);
    if (config.publicos === undefined) log('PUBLICOS_SIN_CONFIGURAR');
    if (!config.historial?.columna_referencia) log('HISTORIAL_SIN_CONFIGURAR');
    // Avisos repetibles (un artículo o un corte raro, las existencias sin columnas): una vez por día por id o por evento,
    // no en cada corrida. El recuerdo vive en estado.json y se guarda con lo demás o al final de existencias y cortes.
    let vistos = null, avisosNuevos = false;
    function avisarUnaVez(evento, clave, datos) {
      const dia = horaLocal(reloj()).slice(0, 10);
      if (estado.avisos_dia !== dia) { estado.avisos_dia = dia; estado.avisos = []; vistos = null; avisosNuevos = true; }
      vistos ??= new Set(estado.avisos);
      const llave = clave ? `${evento}:${clave}` : evento;
      if (vistos.has(llave)) return;
      if (estado.avisos.length < LIMITE_AVISOS) { estado.avisos.push(llave); vistos.add(llave); avisosNuevos = true; }
      log(evento, datos);
    }
    async function guardarAvisos() {
      if (!avisosNuevos) return;
      avisosNuevos = false;
      await guardar(archivo, estado);
    }
    await fuente.validar();
    const pedidos = deps.reenviarClientes;
    const personas = new Map();
    // Primero se validan TODOS: ni siquiera un pendiente sale si se pidió un público.
    if (pedidos) {
      for (let i = 0; i < pedidos.length; i += fuente.tamano) {
        const ids = pedidos.slice(i, i + fuente.tamano);
        const filas = await fuente.clientesIds(ids);
        for (const cli_id of ids) {
          const c = filas.find(c => String(c.cli_id) === cli_id);
          if (!c) throw Object.assign(new Error('REENVIO_CLIENTE_INEXISTENTE'), { cli_id });
          if (esPublico(c, config.publicos)) throw Object.assign(new Error('REENVIO_CLIENTE_PUBLICO'), { cli_id });
          personas.set(cli_id, cliente(c, avisar, config.publicos));
        }
        await esperar(200);
      }
      // Un pendiente normal podría mover cursores: debe resolverse en una corrida normal primero.
      if (estado.pendiente && JSON.stringify(estado.pendiente.reenvio) !== JSON.stringify(pedidos)) {
        throw new Error('REENVIO_LOTE_PENDIENTE');
      }
    }
    function permitido(mode) {
      if (mode !== 'historico' || deps.historicoAhora || esHorarioHistorico(new Date(reloj()))) return true;
      log('FUERA_DE_HORARIO');
      return false;
    }
    if (estado.pendiente) {
      if (!permitido(JSON.parse(estado.pendiente.bytes).mode)) return;
      if (!await enviarPendiente(archivo, estado, config, envio)) {
        // Lo más importante del agente son las ventas: un lote de SOLO existencias y/o cortes que agotó sus intentos (5xx,
        // red, 409) se descarta sin aplicar sus cambios: cortes_cursor y cortes_enviados quedan como estaban y esos cortes
        // se vuelven a leer y mandar. Si el servidor sí lo había aceptado, el siguiente lote recibe 409 SECUENCIA_INCORRECTA
        // y se renumera solo; por eso los artículos que el lote traía con valor quedan marcados con '?', que nunca coincide
        // con un valor real: si siguen vigentes se reenvía su valor y si dejaron de serlo se manda su baja (null). Las bajas
        // (null) se quedan en el mapa para recalcularse y mandarse otra vez.
        if (!estado.pendiente) return;
        const atorado = JSON.parse(estado.pendiente.bytes);
        if (!descartable(atorado)) return;
        estado.pendiente = null;
        for (const { art_id, existencia } of atorado.existencias || []) {
          if (existencia !== null) estado.existencias[art_id] = '?';
        }
        await guardar(archivo, estado);
        if (atorado.existencias?.length) log('EXISTENCIAS_DESCARTADAS');
        if (atorado.cortes?.length) log('CORTES_DESCARTADOS');
        if (atorado.compras?.length || atorado.compras_omitidas?.length) log('COMPRAS_DESCARTADAS');
        if (atorado.traspasos?.length || atorado.traspasos_omitidos?.length) log('TRASPASOS_DESCARTADOS');
      }
    }
    const mode = pedidos ? 'historico' : estado.fase === 'incremental' ? 'incremental' : 'historico';
    if (!permitido(mode)) return;
    if (!pedidos && podar(estado, config, reloj())) await guardar(archivo, estado);
    let enviados = 0, paginas = 0;
    async function transmitir(items, cambios, modo = mode) {
      if (++paginas > MAXIMO_PAGINAS_POR_CORRIDA) { log('TOPE_DE_CORRIDA'); return false; }
      // Nada que mandar (página de puro público, historial sin cancelaciones, fin de fase): avanza sin gastar envío.
      const prueba = sobre(estado.siguiente_secuencia, modo, new Date(reloj()));
      for (const item of items) agregar(prueba, item);
      if (vacio(prueba)) {
        Object.assign(estado, cambios);
        await guardar(archivo, estado);
        await esperar(200);
        return true;
      }
      const grupos = [];
      let lote = sobre(estado.siguiente_secuencia, modo, new Date(reloj()));
      for (const item of items) {
        const candidato = structuredClone(lote);
        agregar(candidato, item);
        if (cabe(candidato)) { lote = candidato; continue; }
        if (vacio(lote)) throw new Error('ENTIDAD_EXCEDE_LOTE');
        grupos.push(lote);
        lote = sobre(estado.siguiente_secuencia, modo, new Date(reloj()));
        agregar(lote, item);
        if (!cabe(lote)) throw new Error('ENTIDAD_EXCEDE_LOTE');
      }
      grupos.push(lote);
      for (let i = 0; i < grupos.length; i++) {
        if (!permitido(modo)) return false;
        // Tope por corrida: ninguna corrida legítima se acerca a las 6 horas en que su candado se daría por abandonado.
        if (enviados >= MAXIMO_LOTES_POR_CORRIDA) { log('TOPE_DE_CORRIDA'); return false; }
        enviados++;
        const actual = grupos[i];
        actual.sequence = estado.siguiente_secuencia;
        const enviadas = { ...estado.enviadas };
        for (const v of actual.ventas) enviadas[v.ven_id] = true;
        // Las de mostrador se recuerdan aparte: enviadas decide la tumba excluida de ventas y no se mezcla.
        const mostrador = actual.mostrador?.length ? { ...estado.mostrador_enviadas } : null;
        for (const m of actual.mostrador || []) mostrador[m.ven_id] = true;
        estado.pendiente = { bytes: JSON.stringify(actual), ...(pedidos ? { reenvio: pedidos } : {}),
          cambios: { enviadas, ...(mostrador ? { mostrador_enviadas: mostrador } : {}), ...(i === grupos.length - 1 ? cambios : {}) } };
        // Re-revisión 2026-12-10: si un grupo anterior de esta corrida bajó los costos, los grupos ya preparados con costos
        // salen en formato 1.0.0 y no confirman huellas de costo.
        if (negociacion.costos === false && enriquecido(actual)) estado.pendiente = bajarALegado(estado.pendiente);
        await guardar(archivo, estado);
        if (!await enviarPendiente(archivo, estado, config, envio)) return false;
      }
      await esperar(1000);
      return true;
    }
    if (pedidos) {
      let progreso = estado.reenvio;
      if (!progreso || JSON.stringify(progreso.ids) !== JSON.stringify(pedidos)) {
        progreso = { ids: pedidos, cursor: '0', clientesEnviados: false };
      }
      // Cursor exclusivo de reparación: nunca se aplican cambios a cli_id, ven_id, his_id, fase ni tope.
      while (true) {
        const ids = pedidos;
        if (!progreso.clientesEnviados) {
          progreso = { ...progreso, clientesEnviados: true };
          if (!await transmitir(ids.map(cli_id => ({ cliente: personas.get(cli_id) })), { reenvio: progreso })) return;
        }
        const pagina = await fuente.ventasClientes(ids, progreso.cursor, fuente.tamano);
        if (!pagina.filas.length) break;
        const items = pagina.filas.map(v => {
          const c = pagina.clientes.find(c => String(c.cli_id) === String(v.cli_id));
          if (!ids.includes(String(v.cli_id)) || esPublico(c, config.publicos)) throw new Error('REENVIO_CLIENTE_PUBLICO');
          const detalles = pagina.detalles.filter(d => String(d.ven_id) === String(v.ven_id));
          // La reparación exige venta completa: no convierte datos dañados en una cancelación corta o exclusión.
          return { cliente: cliente(c, avisar, config.publicos), venta: venta(v, c, detalles, false, avisar, config.publicos) };
        });
        const cursor = id(pagina.filas.at(-1).ven_id);
        if (BigInt(cursor) <= BigInt(progreso.cursor)) throw new Error('ID_INVALIDO');
        progreso = { ...progreso, cursor };
        if (!await transmitir(items, { reenvio: progreso })) return;
      }
      estado.reenvio = null;
      await guardar(archivo, estado);
      log('REENVIO_CLIENTES_COMPLETO');
      return;
    }
    if (estado.fase !== 'incremental') {
      if (estado.tope === null) { estado.tope = await fuente.tope(); await guardar(archivo, estado); }
      while (estado.fase === 'clientes' && permitido(mode)) {
        const filas = await fuente.clientes(estado.cli_id, fuente.tamano);
        const cambios = filas.length ? { cli_id: id(filas.at(-1).cli_id) } : { fase: 'ventas' };
        if (!await transmitir(filas.map(c => ({ cliente: clientePermitido(c) })), cambios)) return;
      }
      while (estado.fase === 'ventas' && permitido(mode)) {
        const pagina = await fuente.ventas(estado.ven_id, estado.tope, fuente.tamano);
        const cambios = pagina.filas.length ? { ven_id: id(pagina.filas.at(-1).ven_id), ventana: cache(pagina, estado) }
          : { fase: 'incremental' };
        if (!await transmitir(elementos(pagina, estado, avisar, omitir, config), cambios)) return;
      }
      return;
    }
    const tope = await fuente.tope();
    while (BigInt(estado.ven_id) < BigInt(tope)) {
      const pagina = await fuente.ventas(estado.ven_id, tope, fuente.tamano);
      if (!pagina.filas.length) break;
      if (!await transmitir(elementos(pagina, estado, avisar, omitir, config), {
        ven_id: id(pagina.filas.at(-1).ven_id), ventana: cache(pagina, estado),
      })) return;
    }
    let desdeMargen = BigInt(estado.ven_id) > BigInt(MARGEN_VENTAS) ? String(BigInt(estado.ven_id) - BigInt(MARGEN_VENTAS)) : '0';
    while (BigInt(desdeMargen) < BigInt(estado.ven_id)) {
      const pagina = await fuente.ventas(desdeMargen, estado.ven_id, fuente.tamano);
      if (!pagina.filas.length) break;
      desdeMargen = id(pagina.filas.at(-1).ven_id);
      const nuevas = { ...pagina, filas: pagina.filas.filter(v => !estado.ventana[id(v.ven_id)]) };
      if (!nuevas.filas.length) continue;
      if (!await transmitir(elementos(nuevas, estado, avisar, omitir, config), { ventana: cache(nuevas, estado) })) return;
    }
    if (config.historial?.columna_referencia) {
      while (true) {
        const movimientos = await fuente.historial(estado.his_id, fuente.tamano);
        if (!movimientos.length) break;
        const ventasIds = [...new Set(movimientos.filter(m => m.tabla === 'Venta' && String(m.movimiento) === '2').map(m => id(m.referencia)))];
        const clientesIds = [...new Set(movimientos.filter(m => m.tabla === 'Cliente'
          && ['0', '1', '2'].includes(String(m.movimiento))).map(m => id(m.referencia)))];
        const pagina = { filas: [], clientes: [], detalles: [] };
        for (let i = 0; i < ventasIds.length; i += fuente.tamano) {
          const parte = await fuente.porIds(ventasIds.slice(i, i + fuente.tamano));
          for (const k of Object.keys(pagina)) pagina[k].push(...parte[k]);
        }
        const clientes = clientesIds.length ? await fuente.clientesIds(clientesIds) : [];
        const items = clientes.map(c => ({ cliente: clientePermitido(c) })).concat(elementos(pagina, estado, avisar, omitir, config));
        if (!await transmitir(items, { his_id: id(movimientos.at(-1).his_id), ventana: cache(pagina, estado) })) return;
      }
    }
    const desde = horaLocal(reloj() - 48 * 3600000), hasta = horaLocal(reloj());
    const ids = Object.keys(estado.ventana).filter(ven => estado.ventana[ven] >= desde && estado.ventana[ven] <= hasta);
    for (let i = 0; i < ids.length;) {
      const paginaIds = ids.slice(i, i + fuente.tamano);
      const pagina = await fuente.porIds(paginaIds);
      if (!await transmitir(elementos(pagina, estado, avisar, omitir, config), { ventana: cache(pagina, estado) })) return;
      i += paginaIds.length;
    }
    // Listas diarias (artículos con departamento y categoría; proveedores para el Radar): de noche, de día si están atrasadas
    // o a mano, después de las ventas. Cada una apagada mientras su interruptor no sea true: un servidor viejo rechaza la
    // colección y detendría las ventas.
    const hoy = horaLocal(reloj()).slice(0, 10);
    async function listaDiaria(lista, { ahora, disponible, aviso, leer, idDe, seguro, evento, maximo }) {
      if (config[lista] !== true) return true;
      // A mano (--articulos-ahora / --proveedores-ahora) se manda una vuelta completa aunque hoy ya se haya mandado:
      // sirve tras restaurar un respaldo que dejó la lista vacía. Automáticamente, una vez al día: en la primera corrida
      // del día (1.1.0). Si la vuelta se corta, el día no se marca y la siguiente corrida sigue donde iba.
      let vueltaCompleta = false;
      const toca = () => (ahora ? !vueltaCompleta : vueltaPendienteHoy(estado[`${lista}_dia`], hoy));
      if (!toca()) return true;
      if (!disponible) { log(aviso); return true; }
      while (toca()) {
        const filas = await leer(estado[`${lista}_cursor`], 500);
        const cambios = filas.length ? { [`${lista}_cursor`]: id(idDe(filas.at(-1))) } : { [`${lista}_cursor`]: '0', [`${lista}_dia`]: hoy };
        // El máximo permanente (altas) también avanza con cada página confirmada del barrido; nunca retrocede.
        if (maximo && filas.length) cambios[maximo] = mayorId(estado[maximo], id(idDe(filas.at(-1))));
        const items = filas.map(fila => {
          const { item, omitido } = seguro(fila);
          if (omitido) omitir(evento, omitido);
          return item;
        });
        if (!await transmitir(items, cambios, 'incremental')) return false;
        if (!filas.length) vueltaCompleta = true;
      }
      return true;
    }
    if (!await listaDiaria('articulos', { ahora: deps.articulosAhora, disponible: fuente.articulosDisponibles,
      aviso: 'ARTICULOS_NO_DISPONIBLES', leer: (cursor, n) => fuente.articulos(cursor, n), idDe: a => a.art_id,
      seguro: a => { const r = articuloSeguro(a); return { item: { articulo: r.articulo }, omitido: r.omitido }; },
      evento: 'ARTICULO_OMITIDO', maximo: 'articulos_ultimo_id' })) return;
    // Altas de artículos en CADA corrida (1.1.0): los de art_id mayor al último confirmado, antes de existencias y de las
    // compras que dependen de ellos. El máximo avanza solo con ACK; uno que el contrato no acepta queda en el registro, el
    // máximo lo pasa y el barrido diario de mañana lo vuelve a intentar.
    async function mandarArticulosNuevos() {
      if (config.articulos !== true || !fuente.articulosDisponibles) return true;
      while (true) {
        const desde = estado.articulos_ultimo_id;
        const filas = await fuente.articulos(desde, 500);
        if (!filas.length) return true;
        const ultimo = id(filas.at(-1).art_id);
        if (BigInt(ultimo) <= BigInt(desde)) throw new Error('ID_INVALIDO');
        const items = filas.filter(a => BigInt(id(a.art_id)) > BigInt(desde)).map(a => {
          const r = articuloSeguro(a);
          if (r.omitido) omitir('ARTICULO_OMITIDO', r.omitido);
          return { articulo: r.articulo };
        });
        if (!await transmitir(items, { articulos_ultimo_id: ultimo }, 'incremental')) return false;
      }
    }
    if (!await mandarArticulosNuevos()) return;
    if (!await listaDiaria('proveedores', { ahora: deps.proveedoresAhora, disponible: fuente.proveedoresDisponibles,
      aviso: 'PROVEEDORES_NO_DISPONIBLES', leer: async (cursor, n) => sinIdsRepetidos(await fuente.proveedores(cursor, n)), idDe: p => p.prv_id,
      seguro: p => { const r = proveedorSeguro(p); return { item: { proveedor: r.proveedor }, omitido: r.omitido }; },
      evento: 'PROVEEDOR_OMITIDO' })) return;
    // Existencias: en cada corrida, al final. Se leen todas las vigentes y se comparan contra lo último que el servidor
    // CONFIRMÓ (estado.existencias); se mandan solo las que cambiaron y, con null, las que dejaron de ser vigentes. Una
    // vez al día (de noche, de día si la última fue antes de ayer, o a mano con --existencias-ahora) se mandan todas. Apagadas mientras el
    // interruptor no sea true: un servidor viejo rechaza la colección y detendría las ventas.
    async function mandarExistencias() {
      if (config.existencias !== true) return true;
      if (!fuente.existenciasDisponibles) { avisarUnaVez('EXISTENCIAS_NO_DISPONIBLES'); return true; }
      // Vuelta completa en la primera corrida del día (1.1.0): tiendas que apagan la PC a las 18:00.
      const completa = deps.existenciasAhora ? true : vueltaPendienteHoy(estado.existencias_dia, hoy);
      // Costos (1.1.0): solo si el servidor anuncia inventario_costos_v1 en ESTA corrida. Si no, el sobre de 1.0.0.
      if (negociacion.costos === null) negociacion.costos = await consultarCapacidades(archivo, estado, config, envio) === true;
      const costos = negociacion.costos;
      if (costos) {
        avisarUnaVez('COSTOS_ACTIVOS');
        if (!fuente.costosDisponibles) avisarUnaVez('COSTOS_SIN_COLUMNAS');
      } else avisarUnaVez('COSTOS_NO_ANUNCIADOS');
      // Inicio de la vuelta: antes de leer la primera página. Va en el marcador si la vuelta se completa.
      const iniciadoEn = new Date(reloj()).toISOString();
      const actuales = new Map();
      const omitidas = new Set();
      for (let cursor = '0'; ;) {
        const filas = await fuente.existencias(cursor, EXISTENCIAS_POR_LOTE, { costos });
        if (!filas.length) break;
        const siguiente = id(filas.at(-1).art_id);
        // El cursor solo avanza: una página que no avanza (SICAR devolviendo basura) no deja el ciclo dando vueltas.
        if (BigInt(siguiente) <= BigInt(cursor)) throw new Error('ID_INVALIDO');
        cursor = siguiente;
        for (const fila of filas) {
          const { existencia, omitido } = existenciaSegura(fila);
          if (omitido) { avisarUnaVez('EXISTENCIA_OMITIDA', omitido.art_id, omitido); omitidas.add(omitido.art_id); continue; }
          // Un art_id repetido lo rechaza el servidor (ID_DUPLICADO, 422) y detendría el agente: se queda el primero.
          if (actuales.has(existencia.art_id)) continue;
          const dato = { existencia: existencia.existencia };
          if (costos) {
            const { costo, aviso } = costoSeguro(fila, fuente.costosDisponibles);
            if (aviso) avisarUnaVez(aviso.codigo, aviso.art_id, aviso);
            dato.costo = costo;
            dato.huella = huellaCosto(costo);
          }
          actuales.set(existencia.art_id, dato);
        }
      }
      // Vuelta completa leída: este es el instante del aviso de vida (solo con el interruptor; un servidor viejo lo rechaza).
      // Lleva las que no se supo leer (el servidor conserva su valor viejo); con más de 500 no hay aviso: falla cerrando.
      const listaOmitidas = [...omitidas].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
      const aviso = config.aviso_de_vida === true && listaOmitidas.length <= 500
        ? { en: new Date(reloj()).toISOString(), omitidas: listaOmitidas } : null;
      const confirmadas = estado.existencias;
      const huellas = estado.existencias_costos;
      // Con costos también sale la que solo cambió de costo (o nunca lo confirmó: la primera vez, todas).
      const items = [...actuales].filter(([art_id, x]) => completa || confirmadas[art_id] !== x.existencia
        || (costos && huellas[art_id] !== x.huella))
        .map(([art_id, x]) => ({ art_id, existencia: x.existencia, ...(costos ? { costo: x.costo } : {}) }));
      // Una omitida (dato que no se sabe leer) no se borra: el servidor conserva lo último confirmado y, si no se vuelve a
      // confirmar, la pantalla la muestra en gris tras 36 h.
      const candidatas = Object.keys(confirmadas).filter(art_id => !actuales.has(art_id) && !omitidas.has(art_id))
        .sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
      // Revisión 2026-12-10: antes de mandar una baja se vuelve a preguntar a SICAR por su número. Si se reactivó mientras
      // el cursor ya había pasado, no es baja: no se manda, queda '?' para reenviarse en la siguiente corrida y esta vuelta
      // no lleva marcador (su conteo quedaría corto).
      const reactivadas = new Set();
      if (candidatas.length && typeof fuente.existenciasIds === 'function') {
        for (const fila of await fuente.existenciasIds(candidatas)) reactivadas.add(id(fila.art_id));
      }
      for (const art_id of reactivadas) avisarUnaVez('BAJA_REACTIVADA', art_id, { art_id });
      const bajas = candidatas.filter(art_id => !reactivadas.has(art_id));
      items.push(...bajas.map(art_id => ({ art_id, existencia: null })));
      if (!items.length && !completa) {
        // Sin cambios: con aviso de vida se manda un lote que solo dice «comparé todo a esta hora».
        return aviso ? transmitir([{ aviso_vida: aviso }], {}, 'incremental') : true;
      }
      // Marcador de vuelta completa (revisión 2026-12-09): solo si se mandan TODAS las vigentes en esta vuelta, sin
      // omitidas. articulos = existencias no nulas mandadas en ella (ceros y negativas incluidas), cada una una vez.
      const marcar = costos && completa && !omitidas.size && !reactivadas.size;
      if (costos && completa && (omitidas.size || reactivadas.size)) avisarUnaVez('VUELTA_SIN_MARCA');
      const recorrido = marcar ? { iniciado_en: iniciadoEn, articulos: actuales.size } : null;
      // Un tramo = un lote: transmitir() aplica sus cambios solo cuando el servidor confirma el último grupo de la llamada,
      // así el mapa local nunca guarda algo que el servidor no recibió.
      let mapa = { ...confirmadas }, firmas;
      // Re-revisión 2026-12-10: cada tramo consulta la negociación VIGENTE (un rechazo la apaga a media vuelta) y sus huellas
      // parten de las que el servidor ya CONFIRMÓ con costo: una página bajada a 1.0.0 no confirma huellas, ni suyas ni de
      // las anteriores. Una vuelta degradada en cualquier punto no lleva marcador.
      let degradada = false, marcada = false;
      // La reactivada se marca '?' (nunca coincide con un valor real): la siguiente corrida la manda con su valor.
      for (const art_id of reactivadas) mapa[art_id] = '?';
      for (let i = 0; i < items.length || (i === 0 && completa); i += EXISTENCIAS_POR_LOTE) {
        const tramo = items.slice(i, i + EXISTENCIAS_POR_LOTE);
        const vigente = costos && negociacion.costos === true;
        if (costos && !vigente) degradada = true;
        mapa = { ...mapa };
        firmas = { ...estado.existencias_costos };
        for (const { art_id, existencia } of tramo) {
          if (existencia === null) { delete mapa[art_id]; delete firmas[art_id]; continue; }
          mapa[art_id] = existencia;
          if (vigente) firmas[art_id] = actuales.get(art_id).huella;
        }
        const ultimo = i + EXISTENCIAS_POR_LOTE >= items.length;
        const cambios = { existencias: mapa, existencias_costos: firmas, ...(ultimo && completa ? { existencias_dia: hoy } : {}) };
        const agente = vigente ? { agente: VERSION } : {};
        const elementos = tramo.map(({ costo, ...existencia }) => ({ existencia: vigente ? { ...existencia, costo } : existencia,
          ...agente }));
        if (ultimo && aviso) elementos.push({ aviso_vida: aviso });
        const conMarca = ultimo && recorrido && vigente && !degradada;
        if (conMarca) elementos.push({ recorrido, ...agente });
        if (!await transmitir(elementos, cambios, 'incremental')) return false;
        // El servidor pudo bajar este mismo tramo a 1.0.0 (sin marcador ni huellas): la vuelta queda degradada.
        if (vigente && negociacion.costos !== true) degradada = true;
        else if (conMarca) marcada = true;
      }
      if (marcada) log('VUELTA_COMPLETA_MANDADA');
      else if (recorrido && degradada) avisarUnaVez('VUELTA_SIN_MARCA');
      return true;
    }
    const existenciasListas = await mandarExistencias();
    await guardarAvisos();
    if (!existenciasListas) return;
    // Cortes de caja: en cada corrida, después de las existencias, por cor_id (nunca se editan y crecen con el tiempo).
    // cortes_cursor avanza solo cuando el servidor confirma el lote. Apagados mientras el interruptor no sea true.
    async function mandarCortes() {
      if (config.cortes !== true) return true;
      if (!fuente.cortesDisponibles) { log('CORTES_NO_DISPONIBLES'); return true; }
      const posterior = (a, b) => BigInt(a) > BigInt(b);
      // Se empieza 50 abajo del cursor: un corte de número menor guardado tarde también sale. Los ya resueltos se saltan.
      let lectura = posterior(estado.cortes_cursor, MARGEN_CORTES) ? String(BigInt(estado.cortes_cursor) - BigInt(MARGEN_CORTES)) : '0';
      while (true) {
        const pagina = await fuente.cortes(lectura, CORTES_POR_LOTE);
        if (!pagina.cortes.length) return true;
        // Horas de la tienda, en el mismo formato que la fecha de SICAR.
        const hace2 = horaLocal(reloj() - ESPERA_CORTE_MS), hace10 = horaLocal(reloj() - ESPERA_INCOMPLETO_MS);
        const futuro = horaLocal(reloj() + ESPERA_INCOMPLETO_MS);
        const resueltos = new Set(estado.cortes_enviados);
        let cursor = estado.cortes_cursor, espera = false;
        const items = [], nuevos = [];
        for (const fila of pagina.cortes) {
          const cor_id = id(fila.cor_id);
          // La lectura solo avanza: una página que no avanza (SICAR devolviendo basura) no deja el ciclo dando vueltas.
          if (!posterior(cor_id, lectura)) throw new Error('ID_INVALIDO');
          lectura = cor_id;
          if (!posterior(cor_id, estado.cortes_cursor) && resueltos.has(cor_id)) continue;
          const fecha = String(fila.fecha).replace(' ', 'T');
          const conCajero = pagina.cajeros.some(h => String(h.id) === cor_id);
          const conResumen = pagina.resumenes.some(r => String(r.cor_id) === cor_id);
          const adelantado = FECHA_SICAR.test(fecha) && fecha > futuro;
          // Recién cerrado o a medias: se espera a la siguiente corrida, junto con todos los posteriores.
          if (FECHA_SICAR.test(fecha) && !adelantado && (fecha > hace2 || ((!conCajero || !conResumen) && fecha > hace10))) {
            espera = true;
            break;
          }
          const { corte, omitido } = corteSeguro({ corte: fila, pagos: pagina.pagos, cajeros: pagina.cajeros, ventas: pagina.ventas });
          if (omitido) avisarUnaVez('CORTE_OMITIDO', cor_id, omitido);
          else {
            if (adelantado) avisarUnaVez('CORTE_FECHA_FUTURA', cor_id, { cor_id });
            if (corte.usu_id === null) avisarUnaVez('CORTE_SIN_CAJERO', cor_id, { cor_id });
            if (!conResumen) avisarUnaVez('CORTE_SIN_RESUMEN', cor_id, { cor_id });
            items.push({ corte });
          }
          // Mandado sin quién lo cerró o sin resumen: no queda resuelto, así la relectura del margen lo vuelve a mandar
          // (el servidor lo reescribe por cor_id, no lo duplica) hasta que SICAR tenga esos datos. El cursor sí lo pasa.
          if (omitido || (conCajero && conResumen)) nuevos.push(cor_id);
          if (posterior(cor_id, cursor)) cursor = cor_id;
        }
        if (items.length || nuevos.length) {
          const enviados = [...new Set([...estado.cortes_enviados, ...nuevos])].sort((x, y) => (posterior(x, y) ? 1 : -1)).slice(-MARGEN_CORTES);
          if (!await transmitir(items, { cortes_cursor: cursor, cortes_enviados: enviados }, 'incremental')) return false;
        }
        if (espera) return true;
      }
    }
    const cortesListos = await mandarCortes();
    await guardarAvisos();
    if (!cortesListos) return;
    // Ventas de mostrador desde 2025 (Cinco Caminos P1): una sola vez, al final de todo, de noche o con --mostrador-ahora.
    // Lee las ventas de (max(mostrador_cursor, desde - 1), cursor de ventas] y manda solo las de público (con su tumba
    // excluida si se habían mandado con cliente); mostrador_cursor avanza solo cuando el servidor confirma. Al alcanzar el
    // cursor de ventas termina y no vuelve a correr: lo nuevo ya sale con el interruptor prendido. Nunca toca ventana.
    // Devuelve false si un envío falló: la corrida se detiene ahí, como en las demás colecciones.
    async function cargarMostrador() {
      if (config.mostrador !== true || estado.mostrador_terminado) return true;
      if (!deps.mostradorAhora && !esHorarioHistorico(new Date(reloj()))) return true;
      const terminar = () => transmitir([], { mostrador_terminado: true }, 'incremental');
      if (estado.mostrador_desde_ven_id === null) {
        const primera = await fuente.mostradorDesde(INICIO_MOSTRADOR);
        if (primera === null) return terminar();
        estado.mostrador_desde_ven_id = id(primera);
        await guardar(archivo, estado);
      }
      for (let n = 0; n < PAGINAS_MOSTRADOR_POR_CORRIDA; n++) {
        const inicio = String(BigInt(estado.mostrador_desde_ven_id) - 1n);
        const desde = BigInt(estado.mostrador_cursor) > BigInt(inicio) ? estado.mostrador_cursor : inicio;
        const pagina = BigInt(desde) < BigInt(estado.ven_id) ? await fuente.ventas(desde, estado.ven_id, fuente.tamano) : { filas: [] };
        if (!pagina.filas.length) return terminar();
        const ultimo = id(pagina.filas.at(-1).ven_id);
        // El cursor solo avanza: una página que no avanza (SICAR devolviendo basura) no deja el ciclo dando vueltas.
        if (BigInt(ultimo) <= BigInt(desde)) throw new Error('ID_INVALIDO');
        // Solo las fechadas desde 2025: un ven_id mayor no garantiza la fecha (reloj de SICAR mal puesto).
        const de2025 = { ...pagina, filas: pagina.filas.filter(v => String(v.fecha).replace('T', ' ') >= INICIO_MOSTRADOR) };
        const items = elementos(de2025, estado, avisar, omitir, config, true);
        if (!await transmitir(items, { mostrador_cursor: ultimo }, 'incremental')) return false;
      }
      return true;
    }
    if (!await cargarMostrador()) return;
    // Traspasos entre sucursales: al final de todo, después de cortes y mostrador. Apagados mientras el interruptor no sea
    // true: un servidor viejo rechaza la colección y detendría las ventas. Tres partes; en las tres el cursor, la vuelta y
    // las huellas avanzan solo cuando el servidor confirma el lote:
    // 1. Vuelta completa (todos desde el primero): de noche si la última terminó hace 7 días o más (o nunca), o a mano con
    //    --traspasos-ahora. Es también la primera carga (unos 2,500 en Ocosingo): mientras no termine, de día no se manda
    //    nada. Si se corta, la siguiente noche sigue donde iba (traspasos_vuelta).
    // 2. Nuevos: los de tra_id mayor al cursor.
    // 3. Relectura: los abiertos (status 1) y los de fecha, aplicado o cancelado en los últimos 30 días; se reenvían solo
    //    los que cambiaron desde lo último confirmado (huella), y se olvidan las huellas de los que salieron de la relectura.
    // En las tres, un traspaso que el contrato no acepta va en traspasos_omitidos ({ tra_id, codigo }) del mismo lote, para
    // que CORPUNISOUND lo muestre como alerta. La vuelta completa los manda todos aunque no cambiaran (tras un respaldo).
    async function mandarTraspasos() {
      if (config.traspasos !== true) return true;
      if (!fuente.traspasosDisponibles) { avisarUnaVez('TRASPASOS_NO_DISPONIBLES'); return true; }
      const posterior = (a, b) => BigInt(a) > BigInt(b);
      // Una página desde el cursor: un elemento por traspaso leído ({ traspaso } si el contrato lo acepta, o
      // { traspaso_omitido: { tra_id, codigo } } si no) y el último tra_id leído (null si no hay más). Los omitidos viajan
      // en el mismo lote que mueve el cursor: ninguno se salta sin que el servidor lo sepa.
      async function leerPagina(cursor, desde) {
        const pagina = await fuente.traspasos(cursor, TRASPASOS_POR_LOTE, desde);
        if (!pagina.traspasos.length) return null;
        const traspasos = [];
        let ultimo = cursor;
        for (const fila of pagina.traspasos) {
          const tra_id = id(fila.tra_id);
          // La lectura solo avanza: una página que no avanza (SICAR devolviendo basura) no deja el ciclo dando vueltas.
          if (!posterior(tra_id, ultimo)) throw new Error('ID_INVALIDO');
          ultimo = tra_id;
          const { traspaso, omitido } = traspasoSeguro({ traspaso: fila, detalles: pagina.detalles });
          if (omitido) {
            if (omitido.codigo === 'TRASPASO_ESQUEMA_ANTERIOR') avisarUnaVez('TRASPASOS_ESQUEMA_ANTERIOR');
            else avisarUnaVez('TRASPASO_OMITIDO', tra_id, omitido);
            traspasos.push({ traspaso_omitido: { tra_id, codigo: omitido.codigo } });
          } else traspasos.push({ traspaso });
        }
        return { traspasos, ultimo };
      }
      const conFirmas = (base, items) => ({ ...base, ...Object.fromEntries(items.map(item => [traId(item), huella(item)])) });
      const noche = esHorarioHistorico(new Date(reloj()));
      const haceUnaSemana = horaLocal(reloj() - DIAS_VUELTA_TRASPASOS * 86400000).slice(0, 10);
      const vencida = estado.traspasos_semana === null || estado.traspasos_semana <= haceUnaSemana;
      // Tiendas que apagan la PC de noche: de día también toca si la vuelta completa nunca se hizo o lleva más de 8 días
      // (una vuelta a medias de día solo sigue si esa semana ya está atrasada).
      const haceOchoDias = horaLocal(reloj() - DIAS_ATRASO_TRASPASOS * 86400000).slice(0, 10);
      const atrasada = estado.traspasos_semana === null || estado.traspasos_semana < haceOchoDias;
      if (deps.traspasosAhora || atrasada || (noche && (vencida || estado.traspasos_vuelta !== null))) {
        while (true) {
          const pagina = await leerPagina(estado.traspasos_vuelta ?? '0', null);
          if (!pagina) {
            if (!await transmitir([], { traspasos_vuelta: null, traspasos_semana: hoy }, 'incremental')) return false;
            break;
          }
          const cursor = posterior(pagina.ultimo, estado.traspasos_cursor) ? pagina.ultimo : estado.traspasos_cursor;
          const cambios = { traspasos_vuelta: pagina.ultimo, traspasos_cursor: cursor,
            traspasos_firmas: conFirmas(estado.traspasos_firmas, pagina.traspasos) };
          if (!await transmitir(pagina.traspasos, cambios, 'incremental')) return false;
        }
      }
      if (estado.traspasos_semana === null) {
        // Defensa: la vuelta de día no pudo completarse y sigue sin primera carga; nada sale hasta la noche (o --traspasos-ahora).
        avisarUnaVez('TRASPASOS_ESPERANDO_NOCHE');
        return true;
      }
      while (true) {
        const pagina = await leerPagina(estado.traspasos_cursor, null);
        if (!pagina) break;
        const cambios = { traspasos_cursor: pagina.ultimo, traspasos_firmas: conFirmas(estado.traspasos_firmas, pagina.traspasos) };
        if (!await transmitir(pagina.traspasos, cambios, 'incremental')) return false;
      }
      const desde = horaLocal(reloj() - DIAS_RELECTURA_TRASPASOS * 86400000).slice(0, 10);
      const releidos = [];
      for (let cursor = '0'; ;) {
        const pagina = await leerPagina(cursor, desde);
        if (!pagina) break;
        cursor = pagina.ultimo;
        releidos.push(...pagina.traspasos);
      }
      const vigentes = new Set(releidos.map(traId));
      let mapa = Object.fromEntries(Object.entries(estado.traspasos_firmas).filter(([tra_id]) => vigentes.has(tra_id)));
      const cambiados = releidos.filter(item => mapa[traId(item)] !== huella(item));
      if (!cambiados.length) {
        // Olvidar huellas es solo local: lo peor que pasa es reenviar un traspaso que no cambió.
        if (Object.keys(mapa).length !== Object.keys(estado.traspasos_firmas).length) {
          estado.traspasos_firmas = mapa;
          await guardar(archivo, estado);
        }
        return true;
      }
      for (let i = 0; i < cambiados.length; i += TRASPASOS_POR_LOTE) {
        const tramo = cambiados.slice(i, i + TRASPASOS_POR_LOTE);
        mapa = conFirmas(mapa, tramo);
        if (!await transmitir(tramo, { traspasos_firmas: mapa }, 'incremental')) return false;
      }
      return true;
    }
    // Compras: primera carga de dia; vuelta semanal nocturna o de dia con mas de ocho dias de atraso.
    // Cada confirmacion guarda cursor, progreso de vuelta y huellas. Relectura por fecha de los ultimos 60 dias.
    async function mandarCompras() {
      if (config.compras !== true) return true;
      if (!fuente.comprasDisponibles) { avisarUnaVez('COMPRAS_NO_DISPONIBLES'); return true; }
      const posterior = (a, b) => BigInt(a) > BigInt(b);
      async function leerPagina(cursor, desde) {
        const pagina = await fuente.compras(cursor, COMPRAS_POR_LOTE, desde);
        if (!pagina.compras.length) return null;
        const compras = [];
        let ultimo = cursor;
        for (const fila of pagina.compras) {
          const com_id = id(fila.com_id);
          if (!posterior(com_id, ultimo)) throw new Error('ID_INVALIDO');
          ultimo = com_id;
          const { compra, omitida } = compraSegura({ compra: fila, detalles: pagina.detalles, cancelaciones: pagina.cancelaciones });
          if (omitida) {
            avisarUnaVez('COMPRA_OMITIDA', com_id, omitida);
            compras.push({ compra_omitida: { com_id, codigo: omitida.codigo } });
          } else compras.push({ compra });
        }
        return { compras, ultimo };
      }
      const conFirmas = (base, items) => ({ ...base, ...Object.fromEntries(items.map(item => [comId(item), huellaCompra(item)])) });
      const noche = esHorarioHistorico(new Date(reloj()));
      const haceUnaSemana = horaLocal(reloj() - DIAS_VUELTA_COMPRAS * 86400000).slice(0, 10);
      const vencida = estado.compras_semana === null || estado.compras_semana <= haceUnaSemana;
      const haceOchoDias = horaLocal(reloj() - DIAS_ATRASO_COMPRAS * 86400000).slice(0, 10);
      const atrasada = estado.compras_semana === null || estado.compras_semana < haceOchoDias;
      if (atrasada || (noche && (vencida || estado.compras_vuelta !== null))) {
        while (true) {
          const pagina = await leerPagina(estado.compras_vuelta ?? '0', null);
          if (!pagina) {
            if (!await transmitir([], { compras_vuelta: null, compras_semana: hoy }, 'incremental')) return false;
            break;
          }
          const cursor = posterior(pagina.ultimo, estado.compras_cursor) ? pagina.ultimo : estado.compras_cursor;
          const cambios = { compras_vuelta: pagina.ultimo, compras_cursor: cursor,
            compras_firmas: conFirmas(estado.compras_firmas, pagina.compras) };
          if (!await transmitir(pagina.compras, cambios, 'incremental')) return false;
        }
      }
      while (true) {
        const pagina = await leerPagina(estado.compras_cursor, null);
        if (!pagina) break;
        const cambios = { compras_cursor: pagina.ultimo, compras_firmas: conFirmas(estado.compras_firmas, pagina.compras) };
        if (!await transmitir(pagina.compras, cambios, 'incremental')) return false;
      }
      const desde = horaLocal(reloj() - DIAS_RELECTURA_COMPRAS * 86400000).slice(0, 10);
      const releidos = [];
      for (let cursor = '0'; ;) {
        const pagina = await leerPagina(cursor, desde);
        if (!pagina) break;
        cursor = pagina.ultimo;
        releidos.push(...pagina.compras);
      }
      const vigentes = new Set(releidos.map(comId));
      let mapa = Object.fromEntries(Object.entries(estado.compras_firmas).filter(([com_id]) => vigentes.has(com_id)));
      const cambiados = releidos.filter(item => mapa[comId(item)] !== huellaCompra(item));
      if (!cambiados.length) {
        if (Object.keys(mapa).length !== Object.keys(estado.compras_firmas).length) {
          estado.compras_firmas = mapa;
          await guardar(archivo, estado);
        }
        return true;
      }
      for (let i = 0; i < cambiados.length; i += COMPRAS_POR_LOTE) {
        const tramo = cambiados.slice(i, i + COMPRAS_POR_LOTE);
        mapa = conFirmas(mapa, tramo);
        if (!await transmitir(tramo, { compras_firmas: mapa }, 'incremental')) return false;
      }
      return true;
    }
    if (await mandarTraspasos()) await mandarCompras();
    await guardarAvisos();
  } finally { await liberar(); }
}
module.exports = { ejecutar, vueltaPendienteHoy };
