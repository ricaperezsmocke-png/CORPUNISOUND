const { setTimeout: pausa } = require('node:timers/promises');
const { leerConfiguracion } = require('./configuracion');
const path = require('node:path');
const { registrar, bloquear, describirFallo, crearEscritor } = require('./estado');
const { conectar } = require('./conexion');
const { crearLector } = require('./seguridad');
const { crearFuente } = require('./mapeo');
const { ejecutar } = require('./corrida');
const { clienteSeguro, ventaSegura, esPublico, id, compraSegura, costoSeguro, seleccionarCosto } = require('./formato');
// --verificar-costos (1.1.0, plan 2026-12-04 tarea 10): diagnóstico corto, sin importes ni secretos, sin enviar nada y sin
// tocar estado.json. Separa «hay columnas» de «IVA confirmado»: lo segundo no lo prueba el agente.
async function verificarCostos(fuente, imprimir) {
  await fuente.validar();
  const { costos, impuestos, muestra } = await fuente.diagnosticoCostos(20);
  const columnas = c => (c.faltantes.length ? 'FALTAN ' + JSON.stringify(c.faltantes) : 'disponibles');
  imprimir('Columnas de costo: ' + columnas(costos)
    + (costos.faltantes.length ? ' (se mandará «sin columnas»; ventas, cortes y existencias siguen igual)' : ''));
  imprimir('Columnas de impuesto: ' + columnas(impuestos)
    + (impuestos.faltantes.length ? ' (los artículos de esta tienda quedarán con IVA por confirmar)' : ''));
  const cuenta = { promedio: 0, ultima: 0, sin: 0, invalido: 0, vigente: 0, sinVigente: 0, ilegibles: 0 };
  const tasas = new Set();
  for (const fila of muestra) {
    const { costo } = costoSeguro(fila, !costos.faltantes.length);
    if (costo.estado === 'invalido') cuenta.invalido++;
    else if (costo.estado === 'disponible') {
      const fuenteCosto = seleccionarCosto(fila);
      if (fuenteCosto === 'preCompraProm') cuenta.promedio++; else if (fuenteCosto === 'precioCompra') cuenta.ultima++; else cuenta.sin++;
    }
    if (costo.impuestos === null) { cuenta.ilegibles++; continue; }
    const vigentes = costo.impuestos.filter(i => i.tras === 1 && i.status === 1 && i.tipo_factor === 'Tasa');
    if (vigentes.length) cuenta.vigente++; else cuenta.sinVigente++;
    for (const i of vigentes) tasas.add(String(Number(i.tasa)));
  }
  imprimir(`Muestra: ${muestra.length} artículos (a lo más 20, con existencia).`);
  if (!costos.faltantes.length) {
    imprimir(`  Costo: promedio positivo: ${cuenta.promedio}; ultima compra: ${cuenta.ultima}; `
      + `sin costo (cero o vacío): ${cuenta.sin}; formato inválido: ${cuenta.invalido}`);
  }
  imprimir(`  Impuestos: con impuesto vigente: ${cuenta.vigente}; sin impuesto vigente: ${cuenta.sinVigente}; `
    + `no legibles: ${cuenta.ilegibles}; tasas vigentes: ${[...tasas].join(', ') || 'ninguna'}`);
  if (impuestos.faltantes.length || costos.faltantes.length) {
    imprimir('IVA confirmado: NO. Faltan columnas: esta tienda no tendrá valor con IVA hasta revisarlo.');
  } else {
    imprimir('IVA confirmado: NO lo confirma esta revisión. Que existan las columnas no prueba que el costo venga sin IVA. '
      + 'La regla «costo SICAR sin IVA» se comprobó en Innotec (SICAR 4.0): compare 2 o 3 artículos contra su última compra en SICAR.');
  }
}
// Solo lectura: las últimas 50 compras de los últimos 60 días pasan por las mismas reglas que al mandarlas.
async function probarCompras(fuente, imprimir, esperar) {
  const desde = new Date(Date.now() - 60 * 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
  let ultimas = [];
  for (let cursor = '0'; ;) {
    const pagina = await fuente.compras(cursor, 50, desde);
    if (!pagina.compras.length) break;
    for (const fila of pagina.compras) {
      ultimas.push(compraSegura({ compra: fila, detalles: pagina.detalles, cancelaciones: pagina.cancelaciones }).omitida);
    }
    ultimas = ultimas.slice(-50);
    cursor = id(pagina.compras.at(-1).com_id);
    await esperar(1000);
  }
  const codigos = {};
  for (const omitida of ultimas) if (omitida) codigos[omitida.codigo] = (codigos[omitida.codigo] || 0) + 1;
  const omitidas = ultimas.filter(Boolean).length;
  imprimir(`Compras de prueba: ${ultimas.length} leídas, ${omitidas} se omitirían: ${JSON.stringify(codigos)}`);
}
async function verificar(fuente, imprimir, esperar, log, config) {
  await fuente.validar();
  const info = await fuente.verificar();
  if (/\b(FILE|GRANT OPTION)\b/i.test(JSON.stringify(info.grants))) log('PRIVILEGIOS_AMPLIOS');
  imprimir('Columnas de historial (solo pantalla local): ' + JSON.stringify(info.columnas));
  imprimir('Tres cancelaciones recientes (solo pantalla local): ' + JSON.stringify(info.ventas));
  imprimir('Tres movimientos de cliente (solo pantalla local): ' + JSON.stringify(info.clientes));
  const articulos = info.articulos || { columnas: [], faltantes: ['articulo'], total: null };
  imprimir('Columnas de artículo, categoría y departamento: ' + JSON.stringify(articulos.columnas));
  if (articulos.faltantes.length) {
    imprimir('Artículos APAGADOS, faltan columnas: ' + JSON.stringify(articulos.faltantes));
    log('ARTICULOS_NO_DISPONIBLES');
  } else imprimir(`Artículos en SICAR: ${articulos.total}`);
  const proveedores = info.proveedores || { columnas: [], faltantes: ['proveedor'], total: null };
  imprimir('Columnas de proveedor: ' + JSON.stringify(proveedores.columnas));
  if (proveedores.faltantes.length) {
    imprimir('Proveedores APAGADOS, faltan columnas: ' + JSON.stringify(proveedores.faltantes));
    log('PROVEEDORES_NO_DISPONIBLES');
  } else imprimir(`Proveedores vigentes en SICAR (sin los borrados): ${proveedores.total}`);
  const compras = info.compras || { columnas: [], faltantes: ['compra'], total: null };
  imprimir('Columnas de compra: ' + JSON.stringify(compras.columnas));
  if (compras.faltantes.length) {
    imprimir('Compras APAGADAS, faltan columnas: ' + JSON.stringify(compras.faltantes));
    log('COMPRAS_NO_DISPONIBLES');
  } else {
    imprimir(`Compras en SICAR: ${compras.total}`);
    if (typeof fuente.compras === 'function') {
      // Es solo diagnóstico: si la lectura falla, se avisa y el resto de --verificar sigue.
      try { await probarCompras(fuente, imprimir, esperar); } catch { imprimir('Compras de prueba: no se pudieron leer'); }
    }
  }
  const existencias = info.existencias || { columnas: [], faltantes: ['articulo'], total: null, ms: null };
  imprimir('Columnas de existencias: ' + JSON.stringify(existencias.columnas));
  if (existencias.faltantes.length) {
    imprimir('Existencias APAGADAS, faltan columnas: ' + JSON.stringify(existencias.faltantes));
    log('EXISTENCIAS_NO_DISPONIBLES');
  } else imprimir(`Existencias: ${existencias.total} artículos vigentes, lectura en ${existencias.ms} ms`);
  const cortes = info.cortes || { columnas: [], faltantes: ['cortecaja'], total: null };
  imprimir('Columnas de cortes: ' + JSON.stringify(cortes.columnas));
  if (cortes.faltantes.length) {
    imprimir('Cortes APAGADOS, faltan columnas: ' + JSON.stringify(cortes.faltantes));
    log('CORTES_NO_DISPONIBLES');
  } else imprimir(`Cortes en SICAR: ${cortes.total}, lectura de ventas de 100 cortes en ${cortes.ms} ms`);
  const traspasos = info.traspasos || { columnas: [], faltantes: ['traspaso'], total: null, abiertos: null };
  imprimir('Columnas de traspasos: ' + JSON.stringify(traspasos.columnas));
  if (traspasos.faltantes.length) {
    imprimir('Traspasos APAGADOS, faltan columnas: ' + JSON.stringify(traspasos.faltantes));
    log('TRASPASOS_NO_DISPONIBLES');
  } else {
    // Cuántos enviados sin recibir se omitirían por fecha inválida (no llegarían a CORPUNISOUND más que como alerta).
    const invalidos = traspasos.abiertos_fecha_invalida;
    imprimir(`Traspasos en SICAR: ${traspasos.total}, ${traspasos.abiertos} enviados sin recibir`
      + (invalidos == null ? '' : `; ${invalidos} de ellos se omitirían por fecha inválida`));
  }
  // Ventas de mostrador (público en general) desde 2025: por número de cliente en SQL y, abajo, con la regla completa.
  const mostrador = info.mostrador;
  if (!mostrador) imprimir('Ventas de público en general desde 2025: sin dato');
  else {
    imprimir(`Ventas de público en general desde 2025: ${mostrador.total_publico_desde_2025} por número de cliente, `
      + `desde la venta ${mostrador.desde_ven_id ?? 'ninguna'}`);
  }
  let cursor = '0', clientes = 0, ventas = 0, publico = 0;
  const clientesRaros = [];
  while (true) {
    const filas = await fuente.clientes(cursor, fuente.tamano);
    if (!filas.length) break;
    for (const c of filas) {
      const { cliente, omitido } = clienteSeguro(c, undefined, config.publicos);
      if (cliente) clientes++;
      if (omitido) clientesRaros.push(omitido);
    }
    cursor = String(filas.at(-1).cli_id);
    await esperar(1000);
  }
  cursor = '0';
  const tope = await fuente.tope();
  const raras = [];
  while (true) {
    const pagina = await fuente.ventas(cursor, tope, fuente.tamano);
    if (!pagina.filas.length) break;
    const personas = new Set(pagina.clientes.filter(c => clienteSeguro(c, undefined, config.publicos).cliente).map(c => String(c.cli_id)));
    const conNombre = pagina.filas.filter(v => personas.has(String(v.cli_id)));
    ventas += conNombre.length;
    const clientes = new Map(pagina.clientes.map(c => [String(c.cli_id), c]));
    if (mostrador?.desde_ven_id) {
      publico += pagina.filas.filter(v => BigInt(v.ven_id) >= BigInt(mostrador.desde_ven_id)
        && esPublico(clientes.get(String(v.cli_id)), config.publicos)).length;
    }
    for (const v of conNombre) {
      const detalles = pagina.detalles.filter(d => String(d.ven_id) === String(v.ven_id));
      const { omitida } = ventaSegura(v, clientes.get(String(v.cli_id)), detalles, false, undefined, undefined, config.publicos);
      if (omitida) raras.push(omitida);
    }
    cursor = String(pagina.filas.at(-1).ven_id);
    await esperar(1000);
  }
  imprimir(`Clientes con nombre: ${clientes}`);
  imprimir(`Clientes que se saltarían por datos raros: ${clientesRaros.length}`);
  for (const r of clientesRaros.slice(0, 20)) imprimir(`  cli_id=${r.cli_id} codigo=${r.codigo}`);
  imprimir(`Ventas con nombre: ${ventas}`);
  imprimir(`Ventas que se saltarían por datos raros: ${raras.length}`);
  for (const r of raras.slice(0, 20)) imprimir(`  ven_id=${r.ven_id} codigo=${r.codigo}`);
  if (mostrador?.desde_ven_id) {
    imprimir(`Ventas de público en general desde 2025 revisando también el nombre: ${publico}`);
    // Las dos cifras se cuentan distinto a propósito: que no se lea como falla.
    imprimir('  Las dos cifras de público pueden diferir: la primera cuenta en SICAR solo los números de cliente de público '
      + 'y las fechas desde 2025; la segunda usa la regla del agente, que además cuenta como público al cliente sin nombre '
      + 'y al que se llama PÚBLICO EN GENERAL, y toma las ventas desde ese número de venta (una con la '
      + 'fecha de SICAR mal puesta cae distinto). La segunda es la más cercana a lo que manda el agente.');
  }
}
function rutaRegistro(configPath) {
  return typeof configPath === 'string' && path.isAbsolute(configPath) ? path.join(path.dirname(configPath), 'agente-sicar.log') : null;
}
async function main(args = process.argv.slice(2), deps = {}) {
  const configPath = deps.configPath || process.env.SICAR_CONFIG;
  const ruta = rutaRegistro(configPath);
  const escribir = ruta ? crearEscritor(ruta, Date.now, deps.eco || console.log) : (deps.eco || console.log);
  const log = deps.log || registrar(escribir);
  const imprimir = deps.imprimir || console.log;
  const esperar = deps.esperar || pausa;
  let liberar = null, conexion;
  try {
    const conocidos = ['--verificar', '--verificar-costos', '--historico-ahora', '--articulos-ahora', '--proveedores-ahora', '--existencias-ahora',
      '--mostrador-ahora', '--traspasos-ahora', '--reenviar-clientes'];
    if (args.some(a => !conocidos.includes(a.split('=')[0])) || args.length > 1) throw new Error('CONFIGURACION_INVALIDA');
    let reenviarClientes;
    if (args[0]?.startsWith('--reenviar-clientes')) {
      try {
        reenviarClientes = args[0].slice('--reenviar-clientes='.length).split(',').map(id);
        if (!args[0].startsWith('--reenviar-clientes=') || new Set(reenviarClientes).size !== reenviarClientes.length) throw new Error();
      } catch { throw new Error('CONFIGURACION_INVALIDA'); }
    } else if (args.some(a => a.includes('='))) throw new Error('CONFIGURACION_INVALIDA');
    // Carga histórica fuera de 20:00-07:00: solo a mano y solo esta corrida (Victor, 2026-10-15). La tarea programada no la usa.
    const historicoAhora = args.includes('--historico-ahora') || !!reenviarClientes;
    if (reenviarClientes) log('REENVIO_CLIENTES_AUTORIZADO_DE_DIA');
    if (historicoAhora) log('HISTORICO_AUTORIZADO_DE_DIA');
    // Igual para la lista de artículos: la primera carga se puede hacer de día, a mano.
    const articulosAhora = args.includes('--articulos-ahora');
    if (articulosAhora) log('ARTICULOS_AUTORIZADOS_DE_DIA');
    // Y para la de proveedores.
    const proveedoresAhora = args.includes('--proveedores-ahora');
    if (proveedoresAhora) log('PROVEEDORES_AUTORIZADOS_DE_DIA');
    // Y la vuelta completa de existencias (todas aunque no cambiaran), por ejemplo tras restaurar un respaldo.
    const existenciasAhora = args.includes('--existencias-ahora');
    if (existenciasAhora) log('EXISTENCIAS_AUTORIZADAS_DE_DIA');
    // Y la carga de ventas de mostrador desde 2025, de día y solo esta corrida.
    const mostradorAhora = args.includes('--mostrador-ahora');
    if (mostradorAhora) log('MOSTRADOR_AUTORIZADO_DE_DIA');
    // Y la vuelta completa de traspasos (la primera carga o tras restaurar un respaldo), de día y solo esta corrida.
    const traspasosAhora = args.includes('--traspasos-ahora');
    const config = await leerConfiguracion(configPath);
    // Solo queda en el registro si de verdad va a correr: con el interruptor apagado la vuelta no se hace.
    if (traspasosAhora && config.traspasos === true) log('TRASPASOS_AUTORIZADOS_DE_DIA');
    liberar = await bloquear(config.estado);
    if (!liberar) { log('OTRA_CORRIDA_ACTIVA'); return; }
    conexion = await (deps.conectar || conectar)(config.mysql);
    const fuente = deps.crearFuente ? await deps.crearFuente(conexion, config)
      : crearFuente(await crearLector(conexion, { avisar: log }), config);
    if (args.includes('--verificar-costos')) await verificarCostos(fuente, imprimir);
    else if (args.includes('--verificar')) {
      if (config.publicos === undefined) log('PUBLICOS_SIN_CONFIGURAR');
      if (!config.historial?.columna_referencia) log('HISTORIAL_SIN_CONFIGURAR');
      await verificar(fuente, imprimir, esperar, log, config);
    } else await ejecutar(config.estado, config, { ...deps, fuente, esperar, log, bloqueado: true, historicoAhora, articulosAhora,
      proveedoresAhora, existenciasAhora, mostradorAhora, traspasosAhora, reenviarClientes });
  } catch (e) {
    // Solo códigos conocidos, ids y nombres de columna: nunca el mensaje de MySQL (puede traer usuario o datos).
    escribir(describirFallo(e));
    throw e;
  } finally {
    try { if (conexion) await conexion.end(); }
    finally {
      if (liberar) await liberar();
      if (escribir.terminar) await escribir.terminar();
    }
  }
}
if (require.main === module) {
  main().catch(() => { process.exitCode = 1; });
}
module.exports = { main };
