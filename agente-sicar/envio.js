const { randomUUID } = require('node:crypto');
const { setTimeout: esperarReal } = require('node:timers/promises');
const { guardar } = require('./estado');
const { id, esHorarioHistorico } = require('./formato');
const DESTINO = 'https://punto-de-venta-backend.onrender.com/api/integraciones/sicar/v1/lotes';
const ESTADO = 'https://punto-de-venta-backend.onrender.com/api/integraciones/sicar/v1/estado';
const CAPACIDAD_COSTOS = 'inventario_costos_v1';
// Mismo ritmo que los lotes (6 s entre peticiones, 10 por minuto, bajo el tope de 12), también entre procesos y reinicios.
async function turno(archivo, estado, esperar, reloj) {
  if (estado.ultimo_envio !== null) await esperar(Math.max(0, estado.ultimo_envio + 6000 - reloj()));
  estado.ultimo_envio = reloj();
  await guardar(archivo, estado);
}
// ¿El servidor anuncia inventario_costos_v1? (1.1.0, plan 2026-12-04 tarea 11). true: sí; false: respondió y no la anuncia
// (servidor anterior, 404/405); null: no se supo (red, 401, 429, mantenimiento, 5xx). Con false o null el agente manda el
// sobre de 1.0.0 y la sincronización sigue: una llave inválida la detiene el siguiente lote como siempre.
async function consultarCapacidades(archivo, estado, config, deps = {}) {
  const { fetch = globalThis.fetch, esperar = esperarReal, reloj = Date.now, log = () => {} } = deps;
  await turno(archivo, estado, esperar, reloj);
  let res;
  try {
    res = await fetch(ESTADO, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { Authorization: `Bearer ${config.llave}` } });
  } catch { log('CAPACIDADES_NO_DISPONIBLES'); return null; }
  if (res.status === 404 || res.status === 405) return false;
  if (res.status !== 200) {
    log(res.status === 401 || res.status === 429 || res.status === 503 ? `HTTP_${res.status}`
      : res.status >= 500 && res.status <= 599 ? 'HTTP_5XX' : 'CAPACIDADES_NO_DISPONIBLES');
    return null;
  }
  let datos;
  try { datos = await res.json(); } catch { log('CAPACIDADES_NO_DISPONIBLES'); return null; }
  return Array.isArray(datos?.capacidades) && datos.capacidades.includes(CAPACIDAD_COSTOS);
}
// Lote de solo existencias (con su aviso de vida) que trae lo de 1.1.0: el único que se puede bajar a formato 1.0.0.
const LLAVES_EXISTENCIAS = new Set(['schema_version', 'mapping_version', 'batch_id', 'sequence', 'captured_at', 'mode', 'window',
  'clientes', 'ventas', 'existencias', 'existencias_comparadas_en', 'existencias_omitidas', 'inventario_agente']);
const enriquecido = lote => lote.inventario_agente !== undefined || (lote.existencias || []).some(e => Object.hasOwn(e, 'costo'));
const soloExistencias = lote => !lote.clientes?.length && !lote.ventas?.length && Object.keys(lote).every(k => LLAVES_EXISTENCIAS.has(k));
// Servidor revertido (rechazó lo de 1.1.0 y ya no anuncia la capacidad): el mismo lote sin costos ni inventario_agente,
// con batch_id nuevo y la MISMA secuencia. Las huellas de costo no se marcan: al volver el servidor nuevo se reenvían.
function bajarALegado(pendiente) {
  const lote = JSON.parse(pendiente.bytes);
  delete lote.inventario_agente;
  if (lote.existencias) lote.existencias = lote.existencias.map(({ costo, ...e }) => e);
  lote.batch_id = randomUUID();
  const { existencias_costos: _sinMarcar, ...cambios } = pendiente.cambios || {};
  return { ...pendiente, bytes: JSON.stringify(lote), cambios };
}
const AVISOS_INVENTARIO = new Set(['RELOJ_TIENDA_ADELANTADO', 'VUELTA_ANTERIOR_IGNORADA']);
// Avisos del recibo: el lote entró, pero el servidor no registró algo (la vuelta completa o el aviso de vida).
function registrarAvisos(datos, log) {
  const inventario = datos.aviso_inventario, vida = datos.aviso_vida;
  if (inventario !== undefined) log(AVISOS_INVENTARIO.has(inventario) ? inventario : 'AVISO_INVENTARIO_DESCONOCIDO');
  if (vida !== undefined) log(vida === 'RELOJ_ADELANTADO' ? 'AVISO_VIDA_RELOJ_ADELANTADO' : 'AVISO_VIDA_DESCONOCIDO');
}
async function enviarPendiente(archivo, estado, config, deps = {}) {
  const { fetch = globalThis.fetch, esperar = esperarReal, reloj = Date.now, intentos = 3, log = () => {} } = deps;
  if (estado.detenido) throw new Error(estado.detenido);
  for (let intento = 0; estado.pendiente && intento < intentos; intento++) {
    // También se conserva el ritmo entre procesos y entre reinicios.
    if (estado.ultimo_envio !== null) await esperar(Math.max(0, estado.ultimo_envio + 6000 - reloj()));
    if (JSON.parse(estado.pendiente.bytes).mode === 'historico' && !deps.historicoAhora && !esHorarioHistorico(new Date(reloj()))) {
      log('FUERA_DE_HORARIO');
      return false;
    }
    estado.ultimo_envio = reloj();
    await guardar(archivo, estado);
    let res, datos;
    try {
      res = await fetch(DESTINO, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { Authorization: `Bearer ${config.llave}`, 'Content-Type': 'application/json' }, body: estado.pendiente.bytes });
    } catch {
      log('RED_NO_DISPONIBLE');
      if (intento + 1 < intentos) await esperar([5000, 15000, 30000][intento]);
      continue;
    }
    try { datos = await res.json(); } catch { datos = {}; }
    if (res.status === 200 && !datos.next_sequence) {
      log('RED_NO_DISPONIBLE');
      continue;
    }
    if (res.status === 200) {
      const siguiente = id(datos.next_sequence);
      if (BigInt(siguiente) !== BigInt(JSON.parse(estado.pendiente.bytes).sequence) + 1n) {
        estado.detenido = 'HTTP_INESPERADO';
        await guardar(archivo, estado);
        throw new Error(estado.detenido);
      }
      Object.assign(estado, estado.pendiente.cambios, { siguiente_secuencia: siguiente, pendiente: null });
      await guardar(archivo, estado);
      log('LOTE_CONFIRMADO');
      registrarAvisos(datos, log);
      return true;
    }
    if (res.status === 409 && datos.codigo === 'SECUENCIA_INCORRECTA') {
      const lote = JSON.parse(estado.pendiente.bytes);
      // El servidor pide una secuencia MENOR: perdió lotes ya confirmados (por ejemplo, restauró un respaldo).
      // Seguir como si nada dejaría huecos que nadie vuelve a mandar: se detiene y avisa.
      if (BigInt(id(datos.siguiente_secuencia)) < BigInt(lote.sequence)) {
        estado.detenido = 'SECUENCIA_RETROCEDIO';
        await guardar(archivo, estado);
        log(estado.detenido);
        throw new Error(estado.detenido);
      }
      lote.sequence = id(datos.siguiente_secuencia);
      lote.batch_id = randomUUID();
      estado.pendiente.bytes = JSON.stringify(lote);
      await guardar(archivo, estado);
      continue;
    }
    // 5xx es pasajero (Render reiniciando, servidor caído): se reenvían los mismos bytes, nunca se detiene.
    if (res.status === 429 || (res.status >= 500 && res.status <= 599)) {
      log(res.status === 429 || res.status === 503 ? `HTTP_${res.status}` : 'HTTP_5XX');
      if (intento + 1 < intentos) await esperar(res.status === 429 ? 60000 : 15000);
      continue;
    }
    if (res.status === 400 && datos?.codigo === 'PROPIEDAD_NO_DECLARADA') {
      const lote = JSON.parse(estado.pendiente.bytes);
      if (enriquecido(lote) && soloExistencias(lote)) {
        const capacidad = await consultarCapacidades(archivo, estado, config, deps);
        // Confirmado (ya no anuncia la capacidad) o ambiguo (la sigue anunciando o no se pudo preguntar; por ejemplo, un
        // despliegue a medias): en los dos casos se baja ESTE lote a formato 1.0.0, con batch_id nuevo y la misma secuencia,
        // sin marcar huellas de costo, y los costos se apagan por el resto de la corrida. Así cortes, traspasos y compras
        // siguen; la siguiente corrida vuelve a negociar y reenvía los costos. Una sola bajada: el lote legado ya no trae
        // nada de 1.1.0, así que no puede volver a entrar aquí (sin bucle).
        estado.pendiente = bajarALegado(estado.pendiente);
        if (deps.negociacion) deps.negociacion.costos = false;
        await guardar(archivo, estado);
        log(capacidad === false ? 'COSTOS_DEGRADADOS' : 'COSTOS_RECHAZADOS');
        continue;
      }
    }
    estado.detenido = [400, 401, 409, 413, 422].includes(res.status) ? `HTTP_${res.status}` : 'HTTP_INESPERADO';
    await guardar(archivo, estado);
    log(estado.detenido);
    throw new Error(estado.detenido);
  }
  return !estado.pendiente;
}
module.exports = { enviarPendiente, consultarCapacidades, CAPACIDAD_COSTOS, bajarALegado, enriquecido };
