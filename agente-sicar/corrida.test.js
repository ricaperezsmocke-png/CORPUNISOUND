const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { inicial, guardar, cargar } = require('./estado');
const { ejecutar } = require('./corrida');
const { sobre } = require('./formato');
const c = { cli_id: '42', nombre: 'José' };
const v = { ven_id: '9', cli_id: '42', fecha: '2015-01-01 10:00:00', status: -1, total: '10' };
const d = { ven_id: '9', art_id: '8', descripcion: 'Cuerda', clave: null, cantidad: '1',
  precioCon: '10', precioSin: '8.6207', importeCon: '10', descTotal: '0' };
const vacia = () => ({ filas: [], clientes: [], detalles: [] });
async function preparar(t, estado = inicial()) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sicar-ciclo-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const archivo = path.join(dir, 'estado.json');
  await guardar(archivo, estado);
  const lotes = [], mensajes = [], pausas = [];
  const fuente = { tamano: 100, validar: async () => {}, tope: async () => '9',
    clientes: async cursor => cursor === '0' ? [c] : [], ventas: async () => vacia(),
    historial: async () => [], clientesIds: async () => [c], porIds: async () => vacia() };
  const deps = { fuente, reloj: () => Date.parse('2026-10-15T03:00:00Z'), esperar: async ms => pausas.push(ms),
    log: m => mensajes.push(m), fetch: async (_, { body, method }) => {
      // GET de estado: servidor anterior a inventario_costos_v1 (sin lista de capacidades).
      if (method === 'GET') return { status: 200, json: async () => ({ schema_version: 1, siguiente_secuencia: '1' }) };
      const lote = JSON.parse(body);
      lotes.push(lote);
      return { status: 200, json: async () => ({ next_sequence: String(BigInt(lote.sequence) + 1n) }) };
    } };
  return { archivo, fuente, deps, lotes, mensajes, pausas };
}
test('públicos por tienda conserva nombres reales, regla por nombre y compatibilidad Ocosingo', async t => {
  for (const config of [{ publicos: ['1'] }, {}]) {
    const p = await preparar(t);
    const clientes = [{ cli_id: '1', nombre: 'Público' }, { cli_id: '2', nombre: 'Ana' },
      { cli_id: '86', nombre: 'PUBLICO EN GENERAL 3' }];
    p.fuente.clientes = async cursor => cursor === '0' ? clientes : [];
    p.fuente.ventas = async cursor => cursor === '0'
      ? { filas: [{ ...v, cli_id: '2' }], clientes, detalles: [d] } : vacia();
    await ejecutar(p.archivo, config, p.deps);
    assert.deepEqual(p.lotes.flatMap(l => l.ventas.map(v => v.cli_id)), config.publicos ? ['2'] : []);
    assert.ok(p.lotes.flatMap(l => l.clientes).every(c => c.cli_id === '2'));
    assert.equal(p.mensajes.filter(x => x === 'PUBLICOS_SIN_CONFIGURAR').length, config.publicos ? 0 : 1);
  }
});

test('reenvía clientes y todas sus ventas canceladas con detalle sin mover cursores', async t => {
  const estado = { ...inicial(), fase: 'ventas', cli_id: '77', ven_id: '800', his_id: '90', tope: '900', siguiente_secuencia: '15' };
  const p = await preparar(t, estado);
  p.deps.reenviarClientes = ['2', '3'];
  p.deps.historicoAhora = true;
  p.deps.reloj = () => Date.parse('2026-10-15T18:00:00Z');
  p.fuente.clientesIds = async ids => ids.map(cli_id => ({ cli_id, nombre: 'Real' }));
  p.fuente.ventasClientes = async (ids, cursor) => cursor === '0' ? {
    filas: ids.map(cli_id => ({ ...v, ven_id: cli_id, cli_id })),
    clientes: await p.fuente.clientesIds(ids), detalles: ids.map(ven_id => ({ ...d, ven_id })),
  } : vacia();
  await ejecutar(p.archivo, { publicos: ['1'] }, p.deps);
  const ventas = p.lotes.flatMap(l => l.ventas);
  assert.deepEqual(ventas.map(v => v.cli_id), ['2', '3']);
  assert.ok(ventas.every(v => v.estado === 'cancelada' && v.detalle.length === 1));
  assert.deepEqual(p.lotes.map(l => l.sequence), ['15', '16']);
  const despues = await cargar(p.archivo);
  for (const k of ['fase', 'cli_id', 'ven_id', 'his_id', 'tope', 'mostrador_cursor']) assert.equal(despues[k], estado[k]);
});

test('reenvío con público por id o nombre aborta antes de cualquier envío incluso pendiente', async t => {
  for (const publico of [{ cli_id: '1', nombre: 'Real' }, { cli_id: '86', nombre: 'PUBLICO EN GENERAL 3' }]) {
    const lote = sobre('1', 'historico', new Date());
    const p = await preparar(t, { ...inicial(), pendiente: { bytes: JSON.stringify(lote), cambios: {} } });
    p.deps.reenviarClientes = ['2', publico.cli_id];
    p.fuente.clientesIds = async () => [{ cli_id: '2', nombre: 'Real' }, publico];
    await assert.rejects(ejecutar(p.archivo, { publicos: ['1'] }, p.deps), /REENVIO_CLIENTE_PUBLICO/);
    assert.equal(p.lotes.length, 0);
  }
});

test('reenvío dividido por detalle retoma un pendiente fallido sin perder ventas ni mover cursores', async t => {
  const p = await preparar(t);
  p.deps.reenviarClientes = ['2'];
  p.fuente.clientesIds = async () => [{ cli_id: '2', nombre: 'Real' }];
  const filas = ['7', '8', '9'].map(ven_id => ({ ...v, ven_id, cli_id: '2' }));
  p.fuente.ventasClientes = async (ids, cursor) => cursor === '0' ? {
    filas, clientes: await p.fuente.clientesIds(),
    detalles: filas.flatMap(f => Array.from({ length: 400 }, () => ({ ...d, ven_id: f.ven_id }))),
  } : vacia();
  const enviar = p.deps.fetch;
  p.deps.fetch = async (url, opciones) => JSON.parse(opciones.body).ventas.length
    ? { status: 503 } : enviar(url, opciones);
  await ejecutar(p.archivo, { publicos: ['1'] }, p.deps);
  const bytes = (await cargar(p.archivo)).pendiente.bytes;
  const cuerpos = [];
  p.deps.fetch = async (url, opciones) => { cuerpos.push(opciones.body); return enviar(url, opciones); };
  await ejecutar(p.archivo, { publicos: ['1'] }, p.deps);
  assert.equal(cuerpos[0], bytes);
  assert.deepEqual([...new Set(p.lotes.flatMap(l => l.ventas.map(v => v.ven_id)))], ['7', '8', '9']);
  assert.equal((await cargar(p.archivo)).ven_id, '0');
  assert.equal((await cargar(p.archivo)).reenvio, null);
  assert.ok(p.mensajes.includes('REENVIO_CLIENTES_COMPLETO'));
});

test('públicos numéricos con ceros iniciales se comparan igual que en MySQL', () => {
  assert.equal(require('./formato').esPublico({ cli_id: '2', nombre: 'Real' }, ['02']), true);
});
test('histórica envía clientes sin compras antes de ventas y respeta tope inicial', async t => {
  const p = await preparar(t);
  let primera = true;
  p.fuente.ventas = async (cursor, tope) => {
    assert.equal(tope, '9');
    if (!primera) return vacia();
    primera = false;
    assert.equal(cursor, '0');
    return { filas: [v], clientes: [c], detalles: [d] };
  };
  await ejecutar(p.archivo, {}, p.deps);
  assert.equal(p.lotes[0].clientes[0].nombre, 'José');
  assert.equal(p.lotes[0].ventas.length, 0);
  assert.equal(p.lotes.find(l => l.ventas.length).ventas[0].estado, 'cancelada');
  assert.equal((await cargar(p.archivo)).fase, 'incremental');
  assert.equal((await cargar(p.archivo)).ven_id, '9');
  assert.ok(p.pausas.includes(1000));
});
test('de día no lee histórica ni transmite su lote pendiente', async t => {
  const p = await preparar(t);
  p.deps.reloj = () => Date.parse('2026-10-15T18:00:00Z');
  p.fuente.clientes = async () => assert.fail('No debe consultar');
  await ejecutar(p.archivo, {}, p.deps);
  assert.equal(p.lotes.length, 0);
  assert.equal((await cargar(p.archivo)).cli_id, '0');
  assert.ok(p.mensajes.includes('FUERA_DE_HORARIO'));
});
test('historial desactivado avisa y conserva su cursor mientras procesa ventas nuevas', async t => {
  const estado = { ...inicial(), fase: 'incremental', his_id: '70' };
  const p = await preparar(t, estado);
  p.fuente.historial = async () => assert.fail('Historial apagado');
  p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
  await ejecutar(p.archivo, {}, p.deps);
  assert.equal((await cargar(p.archivo)).his_id, '70');
  assert.equal((await cargar(p.archivo)).ven_id, '9');
  assert.ok(p.mensajes.includes('HISTORIAL_SIN_CONFIGURAR'));
});
test('historial configurado envía cancelación de 2015 y confirma his_id con 200', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', ven_id: '9', his_id: '70' });
  p.fuente.historial = async cursor => cursor === '70'
    ? [{ his_id: '80', tabla: 'Venta', movimiento: 2, referencia: '9' }] : [];
  p.fuente.porIds = async ids => {
    assert.deepEqual(ids, ['9']);
    return { filas: [v], clientes: [c], detalles: [d] };
  };
  await ejecutar(p.archivo, { historial: { columna_referencia: 'referencia_real' } }, p.deps);
  assert.equal(p.lotes[0].ventas[0].estado, 'cancelada');
  assert.equal((await cargar(p.archivo)).his_id, '80');
});
test('relee 48 horas por ids y excluye venta enviada que pasó a público', async t => {
  const estado = { ...inicial(), fase: 'incremental', ven_id: '9', enviadas: { '9': true },
    ventana: { '9': '2026-10-14T10:00:00', '8': '2015-01-01T10:00:00' } };
  const p = await preparar(t, estado);
  p.fuente.porIds = async ids => {
    assert.deepEqual(ids, ['9']);
    return { filas: [{ ...v, cli_id: '1' }], clientes: [{ cli_id: '1', nombre: 'PÚBLICO EN GENERAL' }], detalles: [] };
  };
  await ejecutar(p.archivo, {}, p.deps);
  assert.deepEqual(p.lotes[0].ventas, [{ ven_id: '9', estado: 'excluida' }]);
  assert.deepEqual(p.lotes[0].clientes, []);
});
test('divide por 1000 renglones sin perder cursor ni artículos repetidos', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  const filas = ['7', '8', '9'].map(ven_id => ({ ...v, ven_id }));
  p.fuente.ventas = async cursor => cursor === '0'
    ? { filas, clientes: [c], detalles: filas.flatMap(f => Array.from({ length: 400 }, () => ({ ...d, ven_id: f.ven_id }))) } : vacia();
  await ejecutar(p.archivo, {}, p.deps);
  assert.deepEqual(p.lotes.map(l => l.ventas.length), [2, 1]);
  assert.equal(p.lotes[0].ventas[0].detalle.length, 400);
  assert.equal((await cargar(p.archivo)).ven_id, '9');
});
test('columna faltante al arrancar bloquea incluso el reenvío pendiente', async t => {
  const estado = { ...inicial(), fase: 'incremental', pendiente: {
    bytes: JSON.stringify(sobre('1', 'incremental', new Date('2026-10-15T03:00:00Z'))), cambios: { ven_id: '9' },
  } };
  const p = await preparar(t, estado);
  p.fuente.validar = async () => { throw new Error('Falta columna detallev.precioSin'); };
  await assert.rejects(ejecutar(p.archivo, {}, p.deps), /Falta columna/);
  assert.equal(p.lotes.length, 0);
  assert.equal((await cargar(p.archivo)).ven_id, '0');
});

function conArticulos(p, filas) {
  p.fuente.articulosDisponibles = true;
  const leidos = [];
  p.fuente.articulos = async (cursor, limite) => { leidos.push(cursor); return filas.filter(a => BigInt(a.art_id) > BigInt(cursor)).slice(0, limite); };
  return leidos;
}
const articulo = n => ({ art_id: String(n), clave: `C-${n}`, descripcion: `Articulo ${n}`, categoria: 'Bafles', departamento: 'Audio' });
test('articulos: de noche manda la lista completa en lotes aparte y marca el dia', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.fuente.tamano = 2;
  conArticulos(p, [articulo(1), articulo(2), articulo(3)]);
  await ejecutar(p.archivo, { articulos: true }, p.deps);
  const lotes = p.lotes.filter(l => l.articulos);
  assert.deepEqual(lotes.map(l => l.articulos.map(a => a.art_id)), [['1', '2', '3']], 'hasta 500 por lote aunque la pagina normal sea chica');
  assert.ok(lotes.every(l => !l.clientes.length && !l.ventas.length));
  const estado = await cargar(p.archivo);
  assert.equal(estado.articulos_dia, '2026-10-14');
  assert.equal(estado.articulos_cursor, '0');
  p.lotes.length = 0;
  await ejecutar(p.archivo, { articulos: true }, p.deps);
  assert.equal(p.lotes.length, 0, 'el mismo dia no se repite');
});
// 1.1.0 (plan 2026-12-04, tarea 9): la vuelta diaria es la de HOY, en la primera corrida del día, no «antes de ayer».
test('articulos: de dia con lista de ayer se manda la vuelta de hoy; con la de hoy solo a mano', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', articulos_dia: '2026-10-14', articulos_ultimo_id: '1' });
  p.deps.reloj = () => Date.parse('2026-10-15T18:00:00Z');
  conArticulos(p, [articulo(1)]);
  await ejecutar(p.archivo, { articulos: true }, p.deps);
  assert.deepEqual(p.lotes.map(l => l.articulos?.length), [1]);
  assert.equal((await cargar(p.archivo)).articulos_dia, '2026-10-15');
  p.lotes.length = 0;
  await ejecutar(p.archivo, { articulos: true }, p.deps);
  assert.equal(p.lotes.length, 0, 'el mismo dia no se repite');
  await ejecutar(p.archivo, { articulos: true }, { ...p.deps, articulosAhora: true });
  assert.deepEqual(p.lotes.map(l => l.articulos?.length), [1]);
});
test('articulos: no se mandan mientras la carga historica no termina', async t => {
  const p = await preparar(t);
  const leidos = conArticulos(p, [articulo(1)]);
  await ejecutar(p.archivo, { articulos: true }, p.deps);
  assert.equal(leidos.length, 0);
  assert.ok(p.lotes.every(l => !l.articulos));
});
test('articulos: sin columnas avisa y las ventas se siguen mandando', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.fuente.articulosDisponibles = false;
  p.fuente.articulos = async () => assert.fail('No debe consultar');
  p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
  await ejecutar(p.archivo, { articulos: true }, p.deps);
  assert.ok(p.mensajes.includes('ARTICULOS_NO_DISPONIBLES'));
  assert.equal(p.lotes.filter(l => l.ventas.length).length, 1);
  assert.equal((await cargar(p.archivo)).articulos_dia, null);
});
test('articulos: uno raro se omite con su id y el resto se manda; cursor solo avanza con 200', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  conArticulos(p, [articulo(1), { ...articulo(2), descripcion: ' ' }, articulo(3)]);
  const fetch = p.deps.fetch;
  p.deps.fetch = async (...args) => JSON.parse(args[1].body).articulos ? { status: 503, json: async () => ({}) } : fetch(...args);
  await ejecutar(p.archivo, { articulos: true }, { ...p.deps, intentos: 1 });
  const atorado = await cargar(p.archivo);
  assert.equal(atorado.articulos_cursor, '0');
  assert.ok(atorado.pendiente);
  p.deps.fetch = fetch;
  await ejecutar(p.archivo, { articulos: true }, p.deps);
  assert.ok(p.mensajes.includes('ARTICULO_OMITIDO'));
  assert.deepEqual(p.lotes.filter(l => l.articulos).at(-1).articulos.map(a => a.art_id), ['1', '3']);
  const estado = await cargar(p.archivo);
  assert.equal(estado.articulos_dia, '2026-10-14');
  assert.equal(estado.pendiente, null);
});test('articulos: sin el interruptor en config no se leen ni se mandan, y los lotes no llevan la llave articulos', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  const leidos = conArticulos(p, [articulo(1)]);
  p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
  await ejecutar(p.archivo, {}, { ...p.deps, articulosAhora: true });
  assert.equal(leidos.length, 0);
  assert.ok(p.lotes.length > 0);
  assert.ok(p.lotes.every(l => !Object.hasOwn(l, 'articulos')), 'un servidor viejo rechazaria la llave');
  assert.equal(p.mensajes.includes('ARTICULOS_NO_DISPONIBLES'), false);
});

function conProveedores(p, filas) {
  p.fuente.proveedoresDisponibles = true;
  const leidos = [];
  p.fuente.proveedores = async (cursor, limite) => { leidos.push(cursor); return filas.filter(x => BigInt(x.prv_id) > BigInt(cursor)).slice(0, limite); };
  return leidos;
}
const proveedor = n => ({ prv_id: String(n), nombre: `Proveedor ${n}` });
for (const [lista, prepararLista, fila, clave] of [
  ['articulos', conArticulos, articulo, 'art_id'],
  ['proveedores', conProveedores, proveedor, 'prv_id'],
]) {
  for (const dia of ['2026-10-13', null]) {
    test(`${lista}: de dia con lista de ${dia ?? 'nunca'} manda la vuelta completa`, async t => {
      const p = await preparar(t, { ...inicial(), fase: 'incremental', [`${lista}_dia`]: dia });
      p.deps.reloj = () => Date.parse('2026-10-15T18:00:00Z');
      const leidos = prepararLista(p, [fila(1), fila(2)]);
      await ejecutar(p.archivo, { [lista]: true }, p.deps);
      assert.deepEqual(p.lotes.flatMap(l => l[lista] ?? []).map(x => x[clave]), ['1', '2']);
      // Artículos (1.1.0): tras el barrido, las altas de cada corrida leen desde el máximo confirmado (2) y no hallan nada.
      const altas = lista === 'articulos' ? ['2'] : [];
      assert.deepEqual(leidos, ['0', '2', ...altas]);
      const estado = await cargar(p.archivo);
      assert.equal(estado[`${lista}_dia`], '2026-10-15');
      assert.equal(estado[`${lista}_cursor`], '0');
      p.lotes.length = 0;
      leidos.length = 0;
      await ejecutar(p.archivo, { [lista]: true }, p.deps);
      assert.deepEqual(leidos, altas, 'hoy ya se completó: no vuelve a recorrer la lista');
      assert.equal(p.lotes.length, 0);
    });
  }
  test(`${lista}: de dia con lista de hoy no la recorre ni manda`, async t => {
    const p = await preparar(t, { ...inicial(), fase: 'incremental', [`${lista}_dia`]: '2026-10-15', articulos_ultimo_id: '1' });
    p.deps.reloj = () => Date.parse('2026-10-15T18:00:00Z');
    const leidos = prepararLista(p, [fila(1)]);
    await ejecutar(p.archivo, { [lista]: true }, p.deps);
    assert.deepEqual(leidos, lista === 'articulos' ? ['1'] : [], 'artículos: solo la consulta de altas desde el máximo');
    assert.equal(p.lotes.length, 0);
    assert.equal((await cargar(p.archivo))[`${lista}_dia`], '2026-10-15');
  });
  test(`${lista}: vuelta atrasada empezada de dia se retoma desde el cursor confirmado`, async t => {
    const p = await preparar(t, { ...inicial(), fase: 'incremental', [`${lista}_dia`]: '2026-10-13' });
    p.deps.reloj = () => Date.parse('2026-10-15T18:00:00Z');
    const leidos = prepararLista(p, [fila(1), fila(2), fila(3)]);
    const leer = p.fuente[lista];
    p.fuente[lista] = async cursor => {
      if (cursor !== '0') throw new Error('CORRIDA_INTERRUMPIDA');
      return leer(cursor, 1);
    };
    await assert.rejects(ejecutar(p.archivo, { [lista]: true }, p.deps), /CORRIDA_INTERRUMPIDA/);
    const parcial = await cargar(p.archivo);
    assert.equal(parcial[`${lista}_cursor`], '1');
    assert.equal(parcial[`${lista}_dia`], '2026-10-13');
    p.lotes.length = 0;
    leidos.length = 0;
    p.fuente[lista] = cursor => leer(cursor, 1);
    await ejecutar(p.archivo, { [lista]: true }, p.deps);
    assert.deepEqual(leidos, ['1', '2', '3', ...(lista === 'articulos' ? ['3'] : [])]);
    assert.deepEqual(p.lotes.flatMap(l => l[lista] ?? []).map(x => x[clave]), ['2', '3']);
    const estado = await cargar(p.archivo);
    assert.equal(estado[`${lista}_dia`], '2026-10-15');
    assert.equal(estado[`${lista}_cursor`], '0');
  });
}

test('proveedores: de noche manda la lista completa en lotes aparte y marca el dia', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.fuente.tamano = 2;
  conProveedores(p, [proveedor(1), proveedor(2), proveedor(3)]);
  await ejecutar(p.archivo, { proveedores: true }, p.deps);
  const lotes = p.lotes.filter(l => l.proveedores);
  assert.deepEqual(lotes.map(l => l.proveedores.map(x => x.prv_id)), [['1', '2', '3']]);
  assert.ok(lotes.every(l => !l.clientes.length && !l.ventas.length && !Object.hasOwn(l, 'articulos')));
  const estado = await cargar(p.archivo);
  assert.equal(estado.proveedores_dia, '2026-10-14');
  assert.equal(estado.proveedores_cursor, '0');
  p.lotes.length = 0;
  await ejecutar(p.archivo, { proveedores: true }, p.deps);
  assert.equal(p.lotes.length, 0, 'el mismo dia no se repite');
});
test('proveedores: de dia con lista de hoy no se mandan salvo con proveedoresAhora', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', proveedores_dia: '2026-10-15' });
  p.deps.reloj = () => Date.parse('2026-10-15T18:00:00Z');
  conProveedores(p, [proveedor(1)]);
  await ejecutar(p.archivo, { proveedores: true }, p.deps);
  assert.equal(p.lotes.length, 0);
  await ejecutar(p.archivo, { proveedores: true }, { ...p.deps, articulosAhora: true });
  assert.equal(p.lotes.length, 0, 'la bandera de articulos no prende proveedores');
  await ejecutar(p.archivo, { proveedores: true }, { ...p.deps, proveedoresAhora: true });
  assert.deepEqual(p.lotes.map(l => l.proveedores?.length), [1]);
});
test('proveedores: se mandan aunque los articulos esten apagados o sin columnas, y despues de ellos', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  conArticulos(p, [articulo(1)]);
  conProveedores(p, [proveedor(4)]);
  await ejecutar(p.archivo, { articulos: true, proveedores: true }, p.deps);
  assert.deepEqual(p.lotes.map(l => l.articulos ? 'articulos' : l.proveedores ? 'proveedores' : 'otro'), ['articulos', 'proveedores']);
  const q = await preparar(t, { ...inicial(), fase: 'incremental' });
  q.fuente.articulosDisponibles = false;
  conProveedores(q, [proveedor(4)]);
  await ejecutar(q.archivo, { articulos: true, proveedores: true }, q.deps);
  assert.ok(q.mensajes.includes('ARTICULOS_NO_DISPONIBLES'));
  assert.deepEqual(q.lotes.map(l => l.proveedores?.length), [1]);
});
test('proveedores: sin columnas avisa y las ventas se siguen mandando', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.fuente.proveedoresDisponibles = false;
  p.fuente.proveedores = async () => assert.fail('No debe consultar');
  p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
  await ejecutar(p.archivo, { proveedores: true }, p.deps);
  assert.ok(p.mensajes.includes('PROVEEDORES_NO_DISPONIBLES'));
  assert.equal(p.lotes.filter(l => l.ventas.length).length, 1);
  assert.equal((await cargar(p.archivo)).proveedores_dia, null);
});
test('proveedores: uno raro se omite con su id y el resto se manda', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  conProveedores(p, [proveedor(1), { prv_id: '2', nombre: '   ' }, proveedor(3)]);
  await ejecutar(p.archivo, { proveedores: true }, p.deps);
  assert.ok(p.mensajes.includes('PROVEEDOR_OMITIDO'));
  assert.deepEqual(p.lotes.filter(l => l.proveedores).at(-1).proveedores.map(x => x.prv_id), ['1', '3']);
});
test('proveedores: un id repetido en la pagina se manda una sola vez (el primero) y no detiene el agente', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.fuente.proveedores = async cursor => (cursor === '0'
    ? [proveedor(1), { prv_id: 2, nombre: 'Primero' }, { prv_id: '2', nombre: 'Repetido' }, proveedor(3)] : []);
  p.fuente.proveedoresDisponibles = true;
  await ejecutar(p.archivo, { proveedores: true }, p.deps);
  const mandados = p.lotes.filter(l => l.proveedores).flatMap(l => l.proveedores);
  assert.deepEqual(mandados.map(x => [x.prv_id, x.nombre]), [['1', 'Proveedor 1'], ['2', 'Primero'], ['3', 'Proveedor 3']]);
  const estado = await cargar(p.archivo);
  assert.equal(estado.detenido, null);
  assert.equal(estado.proveedores_dia, '2026-10-14');
});
test('proveedores: sin el interruptor en config no se leen ni se mandan, y los lotes no llevan la llave', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  const leidos = conProveedores(p, [proveedor(1)]);
  p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
  await ejecutar(p.archivo, { articulos: false }, { ...p.deps, proveedoresAhora: true });
  assert.equal(leidos.length, 0);
  assert.ok(p.lotes.length > 0);
  assert.ok(p.lotes.every(l => !Object.hasOwn(l, 'proveedores')), 'un servidor viejo rechazaria la llave');
  assert.equal(p.mensajes.includes('PROVEEDORES_NO_DISPONIBLES'), false);
});
test('proveedores: --proveedores-ahora vuelve a mandar la lista aunque hoy ya se haya mandado (tras restaurar un respaldo)', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = () => Date.parse('2026-10-15T18:00:00Z');
  conProveedores(p, [proveedor(1)]);
  await ejecutar(p.archivo, { proveedores: true }, { ...p.deps, proveedoresAhora: true });
  assert.deepEqual(p.lotes.map(l => l.proveedores?.length), [1]);
  p.lotes.length = 0;
  await ejecutar(p.archivo, { proveedores: true }, p.deps);
  assert.equal(p.lotes.length, 0, 'sin la bandera no se repite el mismo dia');
  await ejecutar(p.archivo, { proveedores: true }, { ...p.deps, proveedoresAhora: true });
  assert.deepEqual(p.lotes.map(l => l.proveedores?.length), [1], 'con la bandera a mano si se repite');
});

// Existencias: la fuente falsa lee de un arreglo que la prueba puede cambiar entre corridas.
function conExistencias(p, filas) {
  p.fuente.existenciasDisponibles = true;
  const leidos = [];
  p.fuente.existencias = async (cursor, limite) => {
    leidos.push(cursor);
    return filas.filter(x => BigInt(x.art_id) > BigInt(cursor)).slice(0, Math.min(limite, 500));
  };
  // Recomprobación de bajas por id: las vigentes de ese momento.
  p.fuente.existenciasIds = async ids => filas.filter(x => ids.includes(String(x.art_id)));
  return leidos;
}
const existencia = (n, valor = '3.0000') => ({ art_id: String(n), existencia: valor });
const DE_DIA = () => Date.parse('2026-10-15T18:00:00Z');
const mandadas = p => p.lotes.filter(l => l.existencias).map(l => l.existencias);
test('existencias: la primera corrida de dia manda todas las vigentes y el mapa queda igual a lo leido', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  conExistencias(p, [existencia(1), existencia(2, '-1.0000'), existencia(3, '0')]);
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.deepEqual(mandadas(p), [[{ art_id: '1', existencia: '3.0000' }, { art_id: '2', existencia: '-1.0000' },
    { art_id: '3', existencia: '0.0000' }]]);
  assert.ok(p.lotes.filter(l => l.existencias).every(l => l.mode === 'incremental' && !l.clientes.length && !l.ventas.length));
  const estado = await cargar(p.archivo);
  assert.deepEqual(estado.existencias, { 1: '3.0000', 2: '-1.0000', 3: '0.0000' });
  assert.equal(estado.pendiente, null);
});
test('existencias: sin cambios no manda nada; un cambio y un no vigente mandan exactamente esos dos', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  const filas = [existencia(1), existencia(2), existencia(3)];
  conExistencias(p, filas);
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  p.lotes.length = 0;
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.equal(p.lotes.length, 0, 'sin cambios no gasta envio');
  filas[0] = existencia(1, '5.0000');
  filas.splice(1, 1);
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.deepEqual(mandadas(p), [[{ art_id: '1', existencia: '5.0000' }, { art_id: '2', existencia: null }]]);
  assert.deepEqual((await cargar(p.archivo)).existencias, { 1: '5.0000', 3: '3.0000' });
});
test('existencias: si el envio falla el mapa no cambia y la siguiente corrida reenvia lo mismo', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-15',
    existencias: { 1: '3.0000', 2: '3.0000' } });
  p.deps.reloj = DE_DIA;
  const filas = [existencia(1, '4.0000'), existencia(2)];
  conExistencias(p, filas);
  const fetch = p.deps.fetch;
  p.deps.fetch = async (...args) => JSON.parse(args[1].body).existencias ? { status: 503, json: async () => ({}) } : fetch(...args);
  await ejecutar(p.archivo, { existencias: true }, { ...p.deps, intentos: 1 });
  const atorado = await cargar(p.archivo);
  assert.deepEqual(atorado.existencias, { 1: '3.0000', 2: '3.0000' });
  assert.deepEqual(JSON.parse(atorado.pendiente.bytes).existencias, [{ art_id: '1', existencia: '4.0000' }]);
  p.deps.fetch = fetch;
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.deepEqual(mandadas(p), [[{ art_id: '1', existencia: '4.0000' }]], 'el mismo lote, una sola vez');
  const estado = await cargar(p.archivo);
  assert.deepEqual(estado.existencias, { 1: '4.0000', 2: '3.0000' });
  assert.equal(estado.pendiente, null);
});
test('existencias: de noche una vez al dia, o a mano con existenciasAhora, manda todas aunque no cambiaran', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias: { 1: '3.0000', 2: '3.0000', 9: '1.0000' } });
  conExistencias(p, [existencia(1), existencia(2)]);
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.deepEqual(mandadas(p), [[existencia(1), existencia(2), { art_id: '9', existencia: null }]]);
  let estado = await cargar(p.archivo);
  assert.equal(estado.existencias_dia, '2026-10-14');
  assert.deepEqual(estado.existencias, { 1: '3.0000', 2: '3.0000' });
  p.lotes.length = 0;
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.equal(p.lotes.length, 0, 'la misma noche no se repite');
  p.deps.reloj = DE_DIA;
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.deepEqual(mandadas(p), [[existencia(1), existencia(2)]], 'otro dia: primera corrida del dia manda todas');
  p.lotes.length = 0;
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.equal(p.lotes.length, 0, 'de dia, ya hecha la de hoy, solo cambios');
  await ejecutar(p.archivo, { existencias: true }, { ...p.deps, articulosAhora: true, proveedoresAhora: true });
  assert.equal(p.lotes.length, 0, 'las banderas de otras listas no prenden la vuelta completa');
  await ejecutar(p.archivo, { existencias: true }, { ...p.deps, existenciasAhora: true });
  assert.deepEqual(mandadas(p), [[existencia(1), existencia(2)]]);
  estado = await cargar(p.archivo);
  assert.equal(estado.existencias_dia, '2026-10-15');
});
test('existencias: interruptor apagado no las lee y los lotes no llevan la llave; ventas igual', async t => {
  for (const config of [{}, { existencias: false }, { existencias: 'true' }, { existencias: 1 }]) {
    const p = await preparar(t, { ...inicial(), fase: 'incremental' });
    const leidos = conExistencias(p, [existencia(1)]);
    p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
    await ejecutar(p.archivo, config, { ...p.deps, existenciasAhora: true });
    assert.equal(leidos.length, 0);
    assert.equal(p.lotes.filter(l => l.ventas.length).length, 1);
    assert.ok(p.lotes.every(l => !Object.hasOwn(l, 'existencias')), 'un servidor viejo rechazaria la llave');
    assert.equal(p.mensajes.includes('EXISTENCIAS_NO_DISPONIBLES'), false);
    assert.deepEqual((await cargar(p.archivo)).existencias, {});
  }
});
test('existencias: sin columnas avisa, no las lee y las ventas se siguen mandando', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.fuente.existenciasDisponibles = false;
  p.fuente.existencias = async () => assert.fail('No debe consultar');
  p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.ok(p.mensajes.includes('EXISTENCIAS_NO_DISPONIBLES'));
  assert.equal(p.lotes.filter(l => l.ventas.length).length, 1);
  assert.equal((await cargar(p.archivo)).existencias_dia, null);
});
test('existencias: 1,200 vigentes van en 3 lotes y cada lote confirmado actualiza el mapa con sus filas', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  conExistencias(p, Array.from({ length: 1200 }, (_, i) => existencia(i + 1)));
  const fetch = p.deps.fetch, mapaAlEnviar = [];
  p.deps.fetch = async (...args) => {
    if (JSON.parse(args[1].body).existencias) mapaAlEnviar.push(Object.keys((await cargar(p.archivo)).existencias).length);
    return fetch(...args);
  };
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.deepEqual(mandadas(p).map(l => l.length), [500, 500, 200]);
  assert.deepEqual(mandadas(p).flat().map(x => x.art_id), Array.from({ length: 1200 }, (_, i) => String(i + 1)));
  assert.deepEqual(mapaAlEnviar, [0, 500, 1000]);
  const estado = await cargar(p.archivo);
  assert.equal(Object.keys(estado.existencias).length, 1200);
  assert.equal(estado.existencias_dia, '2026-10-14');
});
test('existencias: una rara se omite con su id, no se manda ni se borra, y lo demas sigue', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias: { 2: '1.0000' } });
  p.deps.reloj = DE_DIA;
  conExistencias(p, [existencia(1), existencia(2, '1.12345'), existencia(3, 4)]);
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.ok(p.mensajes.includes('EXISTENCIA_OMITIDA'));
  assert.deepEqual(mandadas(p), [[existencia(1)]]);
  assert.deepEqual((await cargar(p.archivo)).existencias, { 1: '3.0000', 2: '1.0000' }, 'la rara conserva lo ultimo confirmado');
});
test('existencias: van despues de articulos y proveedores, y no antes de terminar la carga historica', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  conArticulos(p, [articulo(1)]);
  conProveedores(p, [proveedor(4)]);
  conExistencias(p, [existencia(1)]);
  await ejecutar(p.archivo, { articulos: true, proveedores: true, existencias: true }, p.deps);
  assert.deepEqual(p.lotes.map(l => l.articulos ? 'articulos' : l.proveedores ? 'proveedores' : l.existencias ? 'existencias' : 'otro'),
    ['articulos', 'proveedores', 'existencias']);
  const q = await preparar(t);
  const leidos = conExistencias(q, [existencia(1)]);
  await ejecutar(q.archivo, { existencias: true }, { ...q.deps, existenciasAhora: true });
  assert.equal(leidos.length, 0);
});
// Un lote de solo existencias atorado por 5xx o red no frena las ventas: se descarta y la corrida sigue.
function pendienteDe(contenido) {
  const lote = { ...sobre('1', 'incremental', new Date('2026-10-15T18:00:00Z')), ...contenido };
  return { bytes: JSON.stringify(lote), cambios: { enviadas: {}, existencias: { 1: '9.0000' } } };
}
test('existencias: pendiente de solo existencias con 503 persistente se descarta y las ventas nuevas se mandan', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias: { 1: '3.0000' },
    pendiente: pendienteDe({ existencias: [{ art_id: '1', existencia: '9.0000' }] }) });
  p.deps.reloj = DE_DIA;
  p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
  const fetch = p.deps.fetch;
  p.deps.fetch = async (...args) => JSON.parse(args[1].body).existencias ? { status: 503, json: async () => ({}) } : fetch(...args);
  await ejecutar(p.archivo, {}, p.deps);
  assert.ok(p.mensajes.includes('EXISTENCIAS_DESCARTADAS'));
  const conVentas = p.lotes.filter(l => l.ventas.length);
  assert.equal(conVentas.length, 1, 'las ventas salen en la misma corrida');
  assert.equal(conVentas[0].sequence, '1', 'el servidor no lo acepto: se reutiliza el numero');
  const estado = await cargar(p.archivo);
  assert.deepEqual(estado.existencias, { 1: '?' }, 'los cambios no se aplican y el articulo que traia valor queda marcado para reenviarse');
  assert.equal(estado.pendiente, null);
  assert.equal(estado.ven_id, '9');
  assert.equal(estado.siguiente_secuencia, '2');
  assert.equal(estado.detenido, null);
});
test('existencias: pendiente que trae otra coleccion ademas de existencias no se descarta con 503', async t => {
  for (const otra of [{ ventas: [{ ven_id: '5', estado: 'excluida' }] }, { clientes: [{ cli_id: '42', nombre: 'José' }] },
    { articulos: [{ art_id: '1' }] }, { proveedores: [{ prv_id: '4' }] }]) {
    const pendiente = pendienteDe({ existencias: [{ art_id: '1', existencia: '9.0000' }], ...otra });
    const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias: { 1: '3.0000' }, pendiente });
    p.deps.reloj = DE_DIA;
    p.fuente.ventas = async () => assert.fail('No debe leer ventas con un lote atorado');
    p.deps.fetch = async () => ({ status: 503, json: async () => ({}) });
    await ejecutar(p.archivo, {}, p.deps);
    assert.ok(!p.mensajes.includes('EXISTENCIAS_DESCARTADAS'));
    const estado = await cargar(p.archivo);
    assert.deepEqual(estado.pendiente, pendiente);
    assert.deepEqual(estado.existencias, { 1: '3.0000' });
  }
});
test('existencias: si el servidor si acepto el lote descartado, el 409 del siguiente lote se resuelve renumerando', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias: { 1: '3.0000' },
    pendiente: pendienteDe({ existencias: [{ art_id: '1', existencia: '9.0000' }] }) });
  p.deps.reloj = DE_DIA;
  p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
  let servidor = 1n;
  const aceptados = [];
  p.deps.fetch = async (_, { body }) => {
    const lote = JSON.parse(body);
    if (lote.existencias) {
      // Lo acepta, pero la respuesta se pierde en el camino.
      if (BigInt(lote.sequence) === servidor) servidor++;
      throw new Error('socket hang up');
    }
    if (BigInt(lote.sequence) !== servidor) {
      return { status: 409, json: async () => ({ codigo: 'SECUENCIA_INCORRECTA', siguiente_secuencia: String(servidor) }) };
    }
    aceptados.push(lote);
    servidor++;
    return { status: 200, json: async () => ({ next_sequence: String(servidor) }) };
  };
  await ejecutar(p.archivo, {}, p.deps);
  assert.ok(p.mensajes.includes('EXISTENCIAS_DESCARTADAS'));
  assert.equal(aceptados.length, 1);
  assert.equal(aceptados[0].sequence, '2');
  assert.equal(aceptados[0].ventas.length, 1);
  const estado = await cargar(p.archivo);
  assert.equal(estado.siguiente_secuencia, '3');
  assert.equal(estado.detenido, null);
  assert.equal(estado.pendiente, null);
  assert.deepEqual(estado.existencias, { 1: '?' });
});
// Al descartar, los articulos que el lote traia con valor se olvidan del mapa: si el servidor si lo habia aceptado y
// SICAR regresa al valor viejo, la siguiente corrida lo vuelve a mandar. Las bajas (null) se quedan para recalcularse.
test('existencias: lote descartado que el servidor si acepto; SICAR regresa al valor viejo y se reenvia', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-15', existencias: { 1: '3.0000', 2: '3.0000' },
    pendiente: pendienteDe({ existencias: [{ art_id: '1', existencia: '9.0000' }] }) });
  p.deps.reloj = DE_DIA;
  // Mientras tanto, en SICAR el articulo 1 regreso a 3.
  conExistencias(p, [existencia(1, '3.0000'), existencia(2)]);
  let servidor = 1n;
  const servidorVe = {};
  p.deps.fetch = async (_, { body }) => {
    const lote = JSON.parse(body);
    if (BigInt(lote.sequence) !== servidor) {
      return { status: 409, json: async () => ({ codigo: 'SECUENCIA_INCORRECTA', siguiente_secuencia: String(servidor) }) };
    }
    for (const e of lote.existencias || []) servidorVe[e.art_id] = e.existencia;
    servidor++;
    // El servidor acepta el 9, pero la respuesta se pierde en el camino.
    if (lote.existencias?.[0]?.existencia === '9.0000') throw new Error('socket hang up');
    return { status: 200, json: async () => ({ next_sequence: String(servidor) }) };
  };
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.ok(p.mensajes.includes('EXISTENCIAS_DESCARTADAS'));
  assert.equal(servidorVe[1], '3.0000', 'el valor viejo se vuelve a mandar');
  const estado = await cargar(p.archivo);
  assert.deepEqual(estado.existencias, { 1: '3.0000', 2: '3.0000' });
  assert.equal(estado.pendiente, null);
  assert.equal(estado.detenido, null);
});
test('existencias: una baja descartada se vuelve a mandar como null', async t => {
  const pendiente = pendienteDe({ existencias: [{ art_id: '1', existencia: '9.0000' }, { art_id: '7', existencia: null }] });
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-15',
    existencias: { 1: '3.0000', 7: '2.0000' }, pendiente });
  p.deps.reloj = DE_DIA;
  conExistencias(p, [existencia(1, '9.0000')]);
  const fetch = p.deps.fetch;
  let caido = true;
  p.deps.fetch = async (...args) => caido ? { status: 503, json: async () => ({}) } : fetch(...args);
  await ejecutar(p.archivo, {}, { ...p.deps, intentos: 1 });
  assert.ok(p.mensajes.includes('EXISTENCIAS_DESCARTADAS'));
  assert.deepEqual((await cargar(p.archivo)).existencias, { 1: '?', 7: '2.0000' }, 'la baja se queda para recalcularse');
  caido = false;
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.deepEqual(mandadas(p), [[{ art_id: '1', existencia: '9.0000' }, { art_id: '7', existencia: null }]]);
  assert.deepEqual((await cargar(p.archivo)).existencias, { 1: '9.0000' });
});
// El articulo descartado queda marcado con '?', que nunca coincide con un valor real: si sigue vigente se reenvia su valor
// y si dejo de ser vigente se manda su baja.
async function descartarYCorrer(t, vigentes) {
  const pendiente = pendienteDe({ existencias: [{ art_id: '1', existencia: '9.0000' }] });
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-15', existencias: { 1: '3.0000' }, pendiente });
  p.deps.reloj = DE_DIA;
  conExistencias(p, vigentes);
  const fetch = p.deps.fetch;
  let caido = true;
  p.deps.fetch = async (...args) => caido ? { status: 503, json: async () => ({}) } : fetch(...args);
  await ejecutar(p.archivo, {}, { ...p.deps, intentos: 1 });
  assert.ok(p.mensajes.includes('EXISTENCIAS_DESCARTADAS'));
  assert.deepEqual((await cargar(p.archivo)).existencias, { 1: '?' });
  caido = false;
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  return p;
}
test('existencias: descartado y el articulo deja de ser vigente: se manda su baja', async t => {
  const p = await descartarYCorrer(t, []);
  assert.deepEqual(mandadas(p), [[{ art_id: '1', existencia: null }]]);
  assert.deepEqual((await cargar(p.archivo)).existencias, {});
});
test('existencias: descartado y el articulo sigue con el mismo valor: se reenvia', async t => {
  const p = await descartarYCorrer(t, [existencia(1, '9.0000')]);
  assert.deepEqual(mandadas(p), [[{ art_id: '1', existencia: '9.0000' }]]);
  assert.deepEqual((await cargar(p.archivo)).existencias, { 1: '9.0000' });
});
// Tiendas que apagan la PC de noche: de día también toca la vuelta completa si la última fue antes de ayer.
test('existencias: de dia con la ultima vuelta completa de anteayer manda todas y marca hoy', async t => {
  for (const dia of ['2026-10-13', null]) {
    const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: dia,
      existencias: { 1: '3.0000', 2: '3.0000', 9: '1.0000' } });
    p.deps.reloj = DE_DIA;
    conExistencias(p, [existencia(1), existencia(2)]);
    await ejecutar(p.archivo, { existencias: true }, p.deps);
    assert.deepEqual(mandadas(p), [[existencia(1), existencia(2), { art_id: '9', existencia: null }]]);
    const estado = await cargar(p.archivo);
    assert.equal(estado.existencias_dia, '2026-10-15');
    assert.deepEqual(estado.existencias, { 1: '3.0000', 2: '3.0000' });
  }
});
test('existencias: de dia con la ultima vuelta completa de ayer manda todas y marca hoy', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-14',
    existencias: { 1: '3.0000', 2: '3.0000' } });
  p.deps.reloj = DE_DIA;
  conExistencias(p, [existencia(1, '4.0000'), existencia(2)]);
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.deepEqual(mandadas(p), [[existencia(1, '4.0000'), existencia(2)]]);
  assert.equal((await cargar(p.archivo)).existencias_dia, '2026-10-15');
});
test('existencias: de dia con la vuelta completa de hoy manda solo cambios', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-15',
    existencias: { 1: '3.0000', 2: '3.0000' } });
  p.deps.reloj = DE_DIA;
  conExistencias(p, [existencia(1, '4.0000'), existencia(2)]);
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.deepEqual(mandadas(p), [[existencia(1, '4.0000')]]);
  assert.equal((await cargar(p.archivo)).existencias_dia, '2026-10-15');
});

// Cortes de caja: la fuente falsa lee de arreglos que la prueba puede cambiar entre corridas.
function conCortes(p, datos) {
  p.fuente.cortesDisponibles = true;
  const leidos = [];
  p.fuente.cortes = async (cursor, limite) => {
    leidos.push(cursor);
    const cortes = datos.cortes.filter(x => BigInt(x.cor_id) > BigInt(cursor)).slice(0, Math.min(limite, 100));
    const ids = new Set(cortes.map(x => x.cor_id));
    // Sin lista de resumenes, cada corte tiene el suyo (el caso normal).
    const resumenes = datos.resumenes || datos.cortes.map(x => ({ cor_id: x.cor_id, rcc_id: x.cor_id }));
    return { cortes, pagos: (datos.pagos || []).filter(x => ids.has(x.cor_id)), cajeros: datos.cajeros.filter(x => ids.has(x.id)),
      resumenes: resumenes.filter(x => ids.has(x.cor_id)), ventas: (datos.ventas || []).filter(x => ids.has(x.cor_id)) };
  };
  return leidos;
}
const corteDe = (n, fecha = '2026-10-14 09:00:00') => ({ cor_id: String(n), fecha, contado: '10.00', calculado: '10.00',
  diferencia: '0.00', retiro: '10.00', caj_id: '1' });
const cerroDe = (n, usu_id = '7') => ({ id: String(n), usu_id });
const cortesMandados = p => p.lotes.filter(l => l.cortes).map(l => l.cortes);
test('cortes: van en lotes de hasta 100 y el cursor avanza solo con cada lote confirmado', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  const n = Array.from({ length: 250 }, (_, i) => i + 1);
  conCortes(p, { cortes: n.map(i => corteDe(i)), cajeros: n.map(i => cerroDe(i)),
    ventas: [{ cor_id: '1', ven_id: '5', total: '10.00', status: '1', usu_id: '52' }] });
  const fetch = p.deps.fetch, cursorAlEnviar = [];
  p.deps.fetch = async (...args) => {
    if (JSON.parse(args[1].body).cortes) cursorAlEnviar.push((await cargar(p.archivo)).cortes_cursor);
    return fetch(...args);
  };
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.deepEqual(cortesMandados(p).map(l => l.length), [100, 100, 50]);
  assert.deepEqual(cursorAlEnviar, ['0', '100', '200']);
  assert.ok(p.lotes.filter(l => l.cortes).every(l => l.mode === 'incremental' && !l.clientes.length && !l.ventas.length));
  assert.deepEqual(cortesMandados(p)[0][0], { cor_id: '1', caj_id: '1', fecha_local: '2026-10-14T09:00:00', usu_id: '7',
    contado: '10.00', calculado: '10.00', diferencia: '0.00', retiro: '10.00', pagos: [],
    cobros: [{ usu_id: '52', ventas: 1, total: '10.00', canceladas: 0, total_canceladas: '0.00' }] });
  const estado = await cargar(p.archivo);
  assert.equal(estado.cortes_cursor, '250');
  assert.equal(estado.pendiente, null);
  p.lotes.length = 0;
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.equal(p.lotes.length, 0, 'sin cortes nuevos no gasta envio');
});
test('cortes: uno sin cajero de hace 3 minutos espera; 15 minutos despues sale con usu_id null y queda en el registro', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA; // 12:00:00 en la tienda
  const registro = [];
  p.deps.log = (evento, datos) => registro.push(require('./estado').registrar(x => x)(evento, datos));
  conCortes(p, { cortes: [corteDe(1), corteDe(2), corteDe(3, '2026-10-15 11:57:00'), corteDe(4, '2026-10-15 11:58:00')],
    cajeros: [cerroDe(1), cerroDe(2), cerroDe(4)] });
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.deepEqual(cortesMandados(p).map(l => l.map(x => x.cor_id)), [['1', '2']]);
  assert.equal((await cargar(p.archivo)).cortes_cursor, '2', 'queda en el anterior al que espera');
  assert.equal(registro.some(r => r.startsWith('CORTE_SIN_CAJERO')), false);
  p.lotes.length = 0;
  p.deps.reloj = () => DE_DIA() + 15 * 60000;
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.deepEqual(cortesMandados(p).map(l => l.map(x => [x.cor_id, x.usu_id])), [[['3', null], ['4', '7']]]);
  assert.ok(registro.includes('CORTE_SIN_CAJERO cor_id=3'));
  assert.equal((await cargar(p.archivo)).cortes_cursor, '4');
});
test('cortes: lote de solo cortes con 503 persistente se descarta, salen las ventas, el cursor no se mueve y se reenvian despues', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  conCortes(p, { cortes: [corteDe(1)], cajeros: [cerroDe(1)] });
  const fetch = p.deps.fetch;
  p.deps.fetch = async (...args) => JSON.parse(args[1].body).cortes ? { status: 503, json: async () => ({}) } : fetch(...args);
  await ejecutar(p.archivo, { cortes: true }, { ...p.deps, intentos: 1 });
  let estado = await cargar(p.archivo);
  assert.equal(estado.cortes_cursor, '0');
  assert.deepEqual(JSON.parse(estado.pendiente.bytes).cortes.map(x => x.cor_id), ['1']);
  p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
  await ejecutar(p.archivo, { cortes: true }, { ...p.deps, intentos: 1 });
  assert.ok(p.mensajes.includes('CORTES_DESCARTADOS'));
  assert.ok(!p.mensajes.includes('EXISTENCIAS_DESCARTADAS'), 'no traia existencias');
  const conVentas = p.lotes.filter(l => l.ventas.length);
  assert.equal(conVentas.length, 1, 'las ventas salen en la misma corrida');
  estado = await cargar(p.archivo);
  assert.equal(estado.ven_id, '9');
  assert.equal(estado.cortes_cursor, '0', 'los cambios del lote descartado no se aplican');
  assert.deepEqual(estado.cortes_enviados, []);
  assert.deepEqual(JSON.parse(estado.pendiente.bytes).cortes.map(x => x.cor_id), ['1'], 'se volvio a leer y a intentar');
  assert.equal(estado.detenido, null);
  p.deps.fetch = fetch;
  p.lotes.length = 0;
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  estado = await cargar(p.archivo);
  assert.deepEqual(cortesMandados(p).map(l => l.map(x => x.cor_id)), [['1']]);
  assert.equal(estado.cortes_cursor, '1');
  assert.deepEqual(estado.cortes_enviados, ['1']);
  assert.equal(estado.pendiente, null);
});
test('cortes: pendiente con cortes y existencias juntos tambien se descarta con 503 y avisa ambos', async t => {
  const pendiente = pendienteDe({ existencias: [{ art_id: '1', existencia: '9.0000' }], cortes: [{ cor_id: '1' }] });
  pendiente.cambios.cortes_cursor = '1';
  pendiente.cambios.cortes_enviados = ['1'];
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias: { 1: '3.0000', 2: '3.0000' }, pendiente });
  p.deps.reloj = DE_DIA;
  p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
  const fetch = p.deps.fetch;
  p.deps.fetch = async (...args) => JSON.parse(args[1].body).ventas.length ? fetch(...args) : { status: 503, json: async () => ({}) };
  await ejecutar(p.archivo, {}, p.deps);
  assert.ok(p.mensajes.includes('EXISTENCIAS_DESCARTADAS'));
  assert.ok(p.mensajes.includes('CORTES_DESCARTADOS'));
  assert.equal(p.lotes.filter(l => l.ventas.length).length, 1);
  const estado = await cargar(p.archivo);
  assert.equal(estado.pendiente, null);
  assert.equal(estado.cortes_cursor, '0');
  assert.deepEqual(estado.cortes_enviados, []);
  assert.deepEqual(estado.existencias, { 1: '?', 2: '3.0000' });
});
test('cortes: pendiente con cortes y ventas, clientes, articulos o proveedores no se descarta con 503', async t => {
  for (const otra of [{ ventas: [{ ven_id: '5', estado: 'excluida' }] }, { clientes: [{ cli_id: '42', nombre: 'José' }] },
    { articulos: [{ art_id: '1' }] }, { proveedores: [{ prv_id: '4' }] }]) {
    const pendiente = pendienteDe({ cortes: [{ cor_id: '1' }], ...otra });
    const p = await preparar(t, { ...inicial(), fase: 'incremental', pendiente });
    p.deps.reloj = DE_DIA;
    p.fuente.ventas = async () => assert.fail('No debe leer ventas con un lote atorado');
    p.deps.fetch = async () => ({ status: 503, json: async () => ({}) });
    await ejecutar(p.archivo, {}, p.deps);
    assert.ok(!p.mensajes.includes('CORTES_DESCARTADOS'));
    assert.deepEqual((await cargar(p.archivo)).pendiente, pendiente);
  }
});
test('cortes: interruptor apagado no los lee y los lotes no llevan la llave; ventas igual', async t => {
  for (const config of [{}, { cortes: false }, { cortes: 'true' }, { cortes: 1 }]) {
    const p = await preparar(t, { ...inicial(), fase: 'incremental' });
    const leidos = conCortes(p, { cortes: [corteDe(1)], cajeros: [cerroDe(1)] });
    p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
    await ejecutar(p.archivo, config, p.deps);
    assert.equal(leidos.length, 0);
    assert.equal(p.lotes.filter(l => l.ventas.length).length, 1);
    assert.ok(p.lotes.every(l => !Object.hasOwn(l, 'cortes')), 'un servidor viejo rechazaria la llave');
    assert.equal(p.mensajes.includes('CORTES_NO_DISPONIBLES'), false);
    assert.equal((await cargar(p.archivo)).cortes_cursor, '0');
  }
});
test('cortes: sin columnas avisa, no los lee y las ventas se siguen mandando', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.fuente.cortesDisponibles = false;
  p.fuente.cortes = async () => assert.fail('No debe consultar');
  p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.ok(p.mensajes.includes('CORTES_NO_DISPONIBLES'));
  assert.equal(p.lotes.filter(l => l.ventas.length).length, 1);
});
test('cortes: van despues de existencias, tambien con existencias apagadas o sin cambios, y no antes de la carga historica', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  conExistencias(p, [existencia(1)]);
  conCortes(p, { cortes: [corteDe(1)], cajeros: [cerroDe(1)] });
  await ejecutar(p.archivo, { existencias: true, cortes: true }, p.deps);
  assert.deepEqual(p.lotes.map(l => l.existencias ? 'existencias' : l.cortes ? 'cortes' : 'otro'), ['existencias', 'cortes']);
  for (const config of [{ cortes: true }, { existencias: true, cortes: true }]) {
    const q = await preparar(t, { ...inicial(), fase: 'incremental', existencias: { 1: '3.0000' }, existencias_dia: '2026-10-15' });
    q.deps.reloj = DE_DIA;
    conExistencias(q, [existencia(1)]);
    conCortes(q, { cortes: [corteDe(1)], cajeros: [cerroDe(1)] });
    await ejecutar(q.archivo, config, q.deps);
    assert.deepEqual(cortesMandados(q).map(l => l.length), [1]);
  }
  const h = await preparar(t);
  const leidos = conCortes(h, { cortes: [corteDe(1)], cajeros: [cerroDe(1)] });
  await ejecutar(h.archivo, { cortes: true }, h.deps);
  assert.equal(leidos.length, 0);
});
test('cortes: uno raro se omite con su cor_id, el cursor lo pasa y los demas se mandan', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  const registro = [];
  p.deps.log = (evento, datos) => registro.push(require('./estado').registrar(x => x)(evento, datos));
  conCortes(p, { cortes: [corteDe(1), { ...corteDe(2), contado: '1.001' }, corteDe(3)], cajeros: [cerroDe(1), cerroDe(2), cerroDe(3)] });
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.ok(registro.includes('CORTE_OMITIDO cor_id=2 codigo=PRECISION_NO_PACTADA'));
  assert.deepEqual(cortesMandados(p).map(l => l.map(x => x.cor_id)), [['1', '3']]);
  assert.equal((await cargar(p.archivo)).cortes_cursor, '3');
});
// Fix round 1: usu_id raro, fecha adelantada y cortes confirmados tarde (margen como MARGEN_VENTAS).
function registroDe(p) {
  const registro = [];
  p.deps.log = (evento, datos) => registro.push(require('./estado').registrar(x => x)(evento, datos));
  return registro;
}
test('cortes: quien cerro con usu_id raro se manda con null y CORTE_SIN_CAJERO; no se omite', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  const registro = registroDe(p);
  conCortes(p, { cortes: [corteDe(1), corteDe(2)], cajeros: [cerroDe(1, '0'), cerroDe(2)] });
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.deepEqual(cortesMandados(p).map(l => l.map(x => [x.cor_id, x.usu_id])), [[['1', null], ['2', '7']]]);
  assert.ok(registro.includes('CORTE_SIN_CAJERO cor_id=1'));
  assert.equal(registro.some(r => r.startsWith('CORTE_OMITIDO')), false);
});
test('cortes: uno sin cajero con fecha mas de 10 minutos adelantada no congela los siguientes', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA; // 12:00:00 en la tienda
  const registro = registroDe(p);
  conCortes(p, { cortes: [corteDe(1, '2099-01-01 00:00:00'), corteDe(2, '2026-10-15 12:11:00'), corteDe(3)],
    cajeros: [cerroDe(2), cerroDe(3)] });
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.deepEqual(cortesMandados(p).map(l => l.map(x => [x.cor_id, x.usu_id])), [[['1', null], ['2', '7'], ['3', '7']]]);
  assert.ok(registro.includes('CORTE_FECHA_FUTURA cor_id=1'));
  assert.equal((await cargar(p.archivo)).cortes_cursor, '3');
  const q = await preparar(t, { ...inicial(), fase: 'incremental' });
  q.deps.reloj = DE_DIA;
  conCortes(q, { cortes: [corteDe(1, '2026-10-15 12:09:00'), corteDe(2)], cajeros: [cerroDe(2)] });
  await ejecutar(q.archivo, { cortes: true }, q.deps);
  assert.equal(q.lotes.length, 0, 'adelantado 9 minutos todavia se espera');
});
test('cortes: uno de numero menor que aparece despues de que el cursor lo paso se manda en la siguiente corrida, sin reenviar', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  const datos = { cortes: [corteDe(1), corteDe(2), corteDe(4)], cajeros: [cerroDe(1), cerroDe(2), cerroDe(3), cerroDe(4)] };
  conCortes(p, datos);
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  let estado = await cargar(p.archivo);
  assert.equal(estado.cortes_cursor, '4');
  assert.deepEqual(estado.cortes_enviados, ['1', '2', '4']);
  datos.cortes.splice(2, 0, corteDe(3));
  p.lotes.length = 0;
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.deepEqual(cortesMandados(p).map(l => l.map(x => x.cor_id)), [['3']]);
  estado = await cargar(p.archivo);
  assert.equal(estado.cortes_cursor, '4');
  assert.deepEqual(estado.cortes_enviados, ['1', '2', '3', '4']);
  p.lotes.length = 0;
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.equal(p.lotes.length, 0, 'los confirmados no se reenvian');
});
test('cortes: el tardio solo queda como enviado cuando el servidor confirma', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', cortes_cursor: '4', cortes_enviados: ['1', '2', '4'] });
  p.deps.reloj = DE_DIA;
  conCortes(p, { cortes: [corteDe(1), corteDe(2), corteDe(3), corteDe(4)], cajeros: [1, 2, 3, 4].map(n => cerroDe(n)) });
  const fetch = p.deps.fetch;
  p.deps.fetch = async () => ({ status: 503, json: async () => ({}) });
  await ejecutar(p.archivo, { cortes: true }, { ...p.deps, intentos: 1 });
  assert.deepEqual((await cargar(p.archivo)).cortes_enviados, ['1', '2', '4']);
  p.deps.fetch = fetch;
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.deepEqual((await cargar(p.archivo)).cortes_enviados, ['1', '2', '3', '4']);
});
test('cortes: uno omitido no se vuelve a leer como tardio ni a registrar', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  const registro = registroDe(p);
  conCortes(p, { cortes: [corteDe(1), { ...corteDe(2), contado: '1.001' }], cajeros: [cerroDe(1), cerroDe(2)] });
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.equal(registro.filter(r => r.startsWith('CORTE_OMITIDO')).length, 1);
  p.lotes.length = 0;
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.equal(registro.filter(r => r.startsWith('CORTE_OMITIDO')).length, 1);
  assert.equal(p.lotes.length, 0);
});
test('cortes: se recuerdan solo los 50 mas altos y la relectura empieza 50 abajo del cursor', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  const n = Array.from({ length: 120 }, (_, i) => i + 1);
  const leidos = conCortes(p, { cortes: n.map(i => corteDe(i)), cajeros: n.map(i => cerroDe(i)) });
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  const estado = await cargar(p.archivo);
  assert.deepEqual(estado.cortes_enviados, n.slice(70).map(String));
  leidos.length = 0;
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.equal(leidos[0], '70');
});
// Item 6: SICAR escribe el renglón CorteCaja de historial y enseguida el resumen; un corte de segundos puede estar a medias.
test('cortes: ninguno de menos de 2 minutos se manda aunque ya tenga cajero y resumen; sale en la siguiente corrida', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA; // 12:00:00 en la tienda
  conCortes(p, { cortes: [corteDe(1), corteDe(2, '2026-10-15 11:59:00'), corteDe(3)], cajeros: [1, 2, 3].map(n => cerroDe(n)) });
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.deepEqual(cortesMandados(p).map(l => l.map(x => x.cor_id)), [['1']]);
  assert.equal((await cargar(p.archivo)).cortes_cursor, '1');
  p.lotes.length = 0;
  p.deps.reloj = () => DE_DIA() + 5 * 60000;
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.deepEqual(cortesMandados(p).map(l => l.map(x => x.cor_id)), [['2', '3']]);
});
test('cortes: sin resumen y de menos de 10 minutos se espera; pasado eso sale con cobros vacios y CORTE_SIN_RESUMEN', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  const registro = registroDe(p);
  conCortes(p, { cortes: [corteDe(1), corteDe(2, '2026-10-15 11:55:00'), corteDe(3)], cajeros: [1, 2, 3].map(n => cerroDe(n)),
    resumenes: [{ cor_id: '1', rcc_id: '10' }, { cor_id: '3', rcc_id: '30' }],
    ventas: [{ cor_id: '1', ven_id: '5', total: '10.00', status: '1', usu_id: '52' }] });
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.deepEqual(cortesMandados(p).map(l => l.map(x => x.cor_id)), [['1']]);
  assert.equal(registro.some(r => r.startsWith('CORTE_SIN_RESUMEN')), false);
  p.lotes.length = 0;
  p.deps.reloj = () => DE_DIA() + 15 * 60000;
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  const [lote] = cortesMandados(p);
  assert.deepEqual(lote.map(x => [x.cor_id, x.cobros]), [['2', []], ['3', []]]);
  assert.ok(registro.includes('CORTE_SIN_RESUMEN cor_id=2'));
  assert.equal(registro.includes('CORTE_SIN_RESUMEN cor_id=3'), false, 'con resumen y sin ventas no es falta de resumen');
});
test('cortes: fechado mas de 10 minutos en el futuro no se espera ni por la regla de 2 minutos ni por falta de resumen', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  const registro = registroDe(p);
  conCortes(p, { cortes: [corteDe(1, '2026-10-15 12:30:00'), corteDe(2)], cajeros: [cerroDe(1), cerroDe(2)],
    resumenes: [{ cor_id: '2', rcc_id: '20' }] });
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.deepEqual(cortesMandados(p).map(l => l.map(x => x.cor_id)), [['1', '2']]);
  assert.ok(registro.includes('CORTE_FECHA_FUTURA cor_id=1'));
  assert.ok(registro.includes('CORTE_SIN_RESUMEN cor_id=1'));
});

// Ventas de público en general como mostrador (Cinco Caminos P1).
const PUBLICO = { cli_id: '1', nombre: 'PÚBLICO EN GENERAL' };
const ventaDe = (n, publico, extra = {}) => ({ ven_id: String(n), cli_id: publico ? '1' : '42', fecha: '2025-02-01 10:00:00', status: 1,
  total: '10', ...extra });
const renglonDe = n => ({ ...d, ven_id: String(n), clave: 'CLV', descripcion: 'Cuerda' });
// Ventas de SICAR por rango (cursor, tope], como la consulta real; anota cada lectura.
function conVentas(p, filas) {
  const leidas = [];
  p.fuente.ventas = async (cursor, tope, limite) => {
    leidas.push([cursor, tope]);
    const elegidas = filas.filter(f => BigInt(f.ven_id) > BigInt(cursor) && BigInt(f.ven_id) <= BigInt(tope)).slice(0, limite);
    return { filas: elegidas, clientes: [c, PUBLICO], detalles: elegidas.map(f => renglonDe(f.ven_id)) };
  };
  p.fuente.porIds = async ids => {
    const elegidas = filas.filter(f => ids.includes(f.ven_id));
    return { filas: elegidas, clientes: [c, PUBLICO], detalles: elegidas.map(f => renglonDe(f.ven_id)) };
  };
  return leidas;
}
test('mostrador: con el interruptor apagado ningun lote trae mostrador y las ventas salen como hoy', async t => {
  for (const config of [{}, { mostrador: 'true' }, { mostrador: 1 }]) {
    const p = await preparar(t, { ...inicial(), fase: 'incremental', ven_id: '0' });
    p.fuente.tope = async () => '11';
    conVentas(p, [ventaDe(10, true), ventaDe(11, false)]);
    p.fuente.mostradorDesde = async () => assert.fail('Sin interruptor no hay carga desde 2025');
    await ejecutar(p.archivo, config, p.deps);
    assert.ok(p.lotes.length);
    assert.ok(p.lotes.every(l => !('mostrador' in l)));
    assert.deepEqual(p.lotes.flatMap(l => l.ventas.map(x => x.ven_id)), ['11']);
    assert.deepEqual((await cargar(p.archivo)).mostrador_enviadas, {});
  }
});
test('mostrador: prendido, una pagina mezclada manda ventas y mostrador en el mismo lote', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', ven_id: '0', mostrador_terminado: true });
  p.fuente.tope = async () => '12';
  conVentas(p, [ventaDe(10, true), ventaDe(11, false), ventaDe(12, true, { status: -1 })]);
  await ejecutar(p.archivo, { mostrador: true }, p.deps);
  const lote = p.lotes[0];
  assert.deepEqual(lote.ventas.map(x => x.ven_id), ['11']);
  assert.deepEqual(lote.mostrador.map(m => [m.ven_id, m.estado]), [['10', 'vigente'], ['12', 'cancelada']]);
  assert.deepEqual(lote.clientes.map(x => x.cli_id), ['42'], 'el publico nunca va como cliente');
  assert.doesNotMatch(JSON.stringify(lote.mostrador), /cli_id|nombre|descripcion|clave|precio_/);
  assert.doesNotThrow(() => require('../backend/sicarIngesta').validarLoteSicar(lote), 'el servidor acepta el lote tal cual');
  const estado = await cargar(p.archivo);
  assert.deepEqual(estado.mostrador_enviadas, { 10: true, 12: true });
  assert.equal(estado.enviadas['10'], undefined, 'enviadas solo decide la tumba excluida de ventas');
  assert.equal(estado.ven_id, '12');
});
test('mostrador: venta de publico cancelada dentro de 48 h se manda cancelada', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', ven_id: '20', mostrador_terminado: true,
    mostrador_enviadas: { 20: true }, ventana: { 20: '2026-10-14T10:00:00' } });
  p.fuente.tope = async () => '20';
  conVentas(p, [ventaDe(20, true, { status: -1, fecha: '2026-10-14 10:00:00' })]);
  await ejecutar(p.archivo, { mostrador: true }, p.deps);
  const mandadas = p.lotes.flatMap(l => l.mostrador || []);
  assert.ok(mandadas.length);
  assert.ok(mandadas.every(m => m.ven_id === '20' && m.estado === 'cancelada'));
});
test('mostrador: cancelada de publico sin renglones ya enviada (historial) sale como cancelacion corta', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', ven_id: '9', his_id: '70', mostrador_terminado: true,
    mostrador_enviadas: { 9: true } });
  p.fuente.historial = async cursor => (cursor === '70' ? [{ his_id: '80', tabla: 'Venta', movimiento: 2, referencia: '9' }] : []);
  p.fuente.porIds = async () => ({ filas: [{ ...v, cli_id: '1' }], clientes: [PUBLICO], detalles: [] });
  await ejecutar(p.archivo, { mostrador: true, historial: { columna_referencia: 'ref' } }, p.deps);
  assert.deepEqual(p.lotes[0].mostrador, [{ ven_id: '9', estado: 'cancelada' }]);
  assert.deepEqual(p.lotes[0].ventas, []);
  assert.equal((await cargar(p.archivo)).his_id, '80');
});
test('mostrador: venta de cliente que pasa a publico va excluida y como mostrador en el mismo lote; la inversa va como venta', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', ven_id: '31', mostrador_terminado: true,
    enviadas: { 30: true }, mostrador_enviadas: { 31: true },
    ventana: { 30: '2026-10-14T10:00:00', 31: '2026-10-14T11:00:00' } });
  p.fuente.tope = async () => '31';
  conVentas(p, [ventaDe(30, true, { fecha: '2026-10-14 10:00:00' }), ventaDe(31, false, { fecha: '2026-10-14 11:00:00' })]);
  await ejecutar(p.archivo, { mostrador: true }, p.deps);
  const lote = p.lotes.find(l => l.mostrador);
  assert.deepEqual(lote.ventas.map(x => [x.ven_id, x.estado, x.cli_id]), [['30', 'excluida', undefined], ['31', 'vigente', '42']]);
  assert.deepEqual(lote.mostrador.map(m => m.ven_id), ['30']);
  assert.doesNotThrow(() => require('../backend/sicarIngesta').validarLoteSicar(lote));
});
test('mostrador: un lote de existencias que trae mostrador nunca se descarta', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', mostrador_terminado: true,
    pendiente: pendienteDe({ existencias: [{ art_id: '1', existencia: '9.0000' }],
      mostrador: [{ ven_id: '5', estado: 'cancelada' }] }) });
  p.deps.reloj = DE_DIA;
  p.deps.fetch = async () => ({ status: 503, json: async () => ({}) });
  await ejecutar(p.archivo, { mostrador: true }, p.deps);
  assert.equal(p.mensajes.includes('EXISTENCIAS_DESCARTADAS'), false);
  assert.ok((await cargar(p.archivo)).pendiente, 'se queda para reenviarse');
});
// Carga desde 2025: ventas 10..60 (las pares de publico) con el cursor de ventas en 300 (la relectura de 200 lee desde 100).
const historia = () => Array.from({ length: 51 }, (_, i) => ventaDe(10 + i, (10 + i) % 2 === 0));
async function prepararCarga(t, estado = {}) {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', ven_id: '300', ...estado });
  p.fuente.tope = async () => '300';
  const leidas = conVentas(p, historia());
  const desdes = [];
  p.fuente.mostradorDesde = async fecha => { desdes.push(fecha); return '20'; };
  return { p, leidas, desdes };
}
test('mostrador: carga desde 2025 de noche, al final de todo, solo publico, y no vuelve a correr', async t => {
  const { p, leidas, desdes } = await prepararCarga(t);
  p.fuente.tamano = 10;
  conCortes(p, { cortes: [corteDe(1)], cajeros: [cerroDe(1)] });
  await ejecutar(p.archivo, { mostrador: true, cortes: true }, p.deps);
  assert.deepEqual(desdes, ['2025-01-01 00:00:00']);
  const orden = p.lotes.map(l => (l.cortes ? 'cortes' : l.mostrador ? 'mostrador' : 'otro'));
  assert.equal(orden.indexOf('cortes'), 0, 'la carga va despues de los cortes');
  assert.ok(orden.slice(1).every(x => x === 'mostrador'));
  const mandadas = p.lotes.flatMap(l => l.mostrador || []).map(m => Number(m.ven_id));
  assert.deepEqual(mandadas, Array.from({ length: 21 }, (_, i) => 20 + 2 * i), 'desde la primera de 2025 (20), solo las de publico');
  assert.ok(p.lotes.every(l => !l.ventas.length && !l.clientes.length), 'las de cliente no se reenvian');
  const cargas = leidas.filter(([cursor, tope]) => tope === '300' && cursor !== '100');
  assert.equal(cargas[0][0], '19', 'empieza en desde - 1');
  const estado = await cargar(p.archivo);
  assert.equal(estado.mostrador_desde_ven_id, '20');
  assert.equal(estado.mostrador_terminado, true);
  assert.equal(estado.mostrador_cursor, '60');
  assert.equal(Object.keys(estado.mostrador_enviadas).length, 21);
  assert.deepEqual(estado.ventana, {}, 'la carga no llena la relectura de 48 h');
  p.lotes.length = 0;
  leidas.length = 0;
  await ejecutar(p.archivo, { mostrador: true }, p.deps);
  assert.equal(p.lotes.length, 0);
  assert.deepEqual(leidas.filter(([cursor]) => cursor === '19' || cursor === '60'), [], 'terminada no se vuelve a leer');
});
test('mostrador: carga de dia solo con mostradorAhora; retoma de max(cursor, desde - 1)', async t => {
  const { p, desdes } = await prepararCarga(t, { mostrador_cursor: '40', mostrador_desde_ven_id: '20' });
  p.deps.reloj = DE_DIA;
  await ejecutar(p.archivo, { mostrador: true }, p.deps);
  assert.equal(p.lotes.length, 0);
  assert.deepEqual(desdes, []);
  await ejecutar(p.archivo, { mostrador: true }, { ...p.deps, mostradorAhora: true });
  assert.deepEqual(desdes, [], 'el desde ya guardado no se vuelve a consultar');
  assert.deepEqual(p.lotes.flatMap(l => l.mostrador).map(m => m.ven_id), ['42', '44', '46', '48', '50', '52', '54', '56', '58', '60']);
});
test('mostrador: venta de 2025 que ya se habia mandado con cliente y hoy es publico sale excluida junto con su mostrador', async t => {
  const { p } = await prepararCarga(t, { mostrador_cursor: '55', mostrador_desde_ven_id: '20', enviadas: { 56: true } });
  await ejecutar(p.archivo, { mostrador: true }, p.deps);
  assert.deepEqual(p.lotes[0].ventas, [{ ven_id: '56', estado: 'excluida' }]);
  assert.deepEqual(p.lotes[0].mostrador.map(m => m.ven_id), ['56', '58', '60']);
});
test('mostrador: un fallo de envio no mueve el cursor de la carga', async t => {
  const { p } = await prepararCarga(t, { mostrador_desde_ven_id: '20' });
  p.deps.fetch = async () => ({ status: 503, json: async () => ({}) });
  await ejecutar(p.archivo, { mostrador: true }, p.deps);
  const estado = await cargar(p.archivo);
  assert.equal(estado.mostrador_cursor, '0');
  assert.equal(estado.mostrador_terminado, false);
  assert.deepEqual(estado.mostrador_enviadas, {});
});
test('mostrador: la carga avanza a lo mas 10 paginas por corrida para no alentar las ventas', async t => {
  const { p, leidas } = await prepararCarga(t, { mostrador_desde_ven_id: '1' });
  p.fuente.tamano = 2;
  await ejecutar(p.archivo, { mostrador: true }, p.deps);
  assert.equal(leidas.filter(([cursor, tope]) => tope === '300' && cursor !== '100').length, 10, 'sin contar la relectura de 200');
  const estado = await cargar(p.archivo);
  assert.equal(estado.mostrador_cursor, '29');
  assert.equal(estado.mostrador_terminado, false);
});
test('mostrador: sin ventas desde 2025 la carga termina sin mandar nada', async t => {
  const { p } = await prepararCarga(t);
  p.fuente.mostradorDesde = async () => null;
  await ejecutar(p.archivo, { mostrador: true }, p.deps);
  assert.equal(p.lotes.length, 0);
  assert.equal((await cargar(p.archivo)).mostrador_terminado, true);
});
test('mostrador: la carga desde 2025 salta las de publico con fecha anterior a 2025 aunque su ven_id sea mayor', async t => {
  const { p } = await prepararCarga(t, { mostrador_cursor: '55', mostrador_desde_ven_id: '20' });
  const filas = historia().map(f => (f.ven_id === '58' ? { ...f, fecha: '2024-12-31 23:59:59' } : f));
  conVentas(p, filas);
  await ejecutar(p.archivo, { mostrador: true }, p.deps);
  assert.deepEqual(p.lotes.flatMap(l => l.mostrador).map(m => m.ven_id), ['56', '60']);
  assert.equal((await cargar(p.archivo)).mostrador_cursor, '60');
});

// Pulido de pendientes SICAR, Task 1.
test('cortes: sin resumen a los 11 minutos sale con cobros vacios, no queda resuelto y se reenvia completo una sola vez', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA; // 12:00:00 en la tienda
  const datos = { cortes: [corteDe(1), corteDe(2, '2026-10-15 11:49:00')], cajeros: [cerroDe(1), cerroDe(2)],
    resumenes: [{ cor_id: '1', rcc_id: '10' }], ventas: [{ cor_id: '2', ven_id: '5', total: '10.00', status: '1', usu_id: '52' }] };
  conCortes(p, datos);
  // Sin resumen, SICAR no liga las ventas al corte: la consulta no las trae.
  const leer = p.fuente.cortes;
  p.fuente.cortes = async (...args) => {
    const pagina = await leer(...args);
    const conResumen = new Set(pagina.resumenes.map(r => r.cor_id));
    return { ...pagina, ventas: pagina.ventas.filter(x => conResumen.has(x.cor_id)) };
  };
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.deepEqual(cortesMandados(p).map(l => l.map(x => [x.cor_id, x.cobros])), [[['1', []], ['2', []]]]);
  let estado = await cargar(p.archivo);
  assert.equal(estado.cortes_cursor, '2');
  assert.deepEqual(estado.cortes_enviados, ['1'], 'el incompleto no queda como resuelto');
  // SICAR ya escribió el resumen: la relectura del margen lo manda completo.
  datos.resumenes.push({ cor_id: '2', rcc_id: '20' });
  p.lotes.length = 0;
  p.deps.reloj = () => DE_DIA() + 5 * 60000;
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.deepEqual(cortesMandados(p).map(l => l.map(x => [x.cor_id, x.cobros.length])), [[['2', 1]]]);
  estado = await cargar(p.archivo);
  assert.equal(estado.cortes_cursor, '2', 'el cursor no se mueve hacia atras');
  assert.deepEqual(estado.cortes_enviados, ['1', '2']);
  p.lotes.length = 0;
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.equal(p.lotes.length, 0, 'completo ya no se reenvia');
});
test('cortes: sin quien lo cerro se reenvia cuando SICAR ya tiene el renglon de historial', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  const datos = { cortes: [corteDe(1), corteDe(2)], cajeros: [cerroDe(1)] };
  conCortes(p, datos);
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.deepEqual(cortesMandados(p).map(l => l.map(x => [x.cor_id, x.usu_id])), [[['1', '7'], ['2', null]]]);
  assert.deepEqual((await cargar(p.archivo)).cortes_enviados, ['1']);
  datos.cajeros.push(cerroDe(2, '9'));
  p.lotes.length = 0;
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.deepEqual(cortesMandados(p).map(l => l.map(x => [x.cor_id, x.usu_id])), [[['2', '9']]]);
  assert.deepEqual((await cargar(p.archivo)).cortes_enviados, ['1', '2']);
});
test('registro: CORTE_SIN_RESUMEN de un corte que se reenvia sale una vez por dia', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  const registro = registroDe(p);
  conCortes(p, { cortes: [corteDe(1)], cajeros: [cerroDe(1)], resumenes: [] });
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.equal(p.lotes.filter(l => l.cortes).length, 2, 'se sigue reenviando');
  assert.equal(registro.filter(r => r === 'CORTE_SIN_RESUMEN cor_id=1').length, 1);
  p.deps.reloj = () => DE_DIA() + 24 * 3600000;
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.equal(registro.filter(r => r === 'CORTE_SIN_RESUMEN cor_id=1').length, 2, 'al dia siguiente se vuelve a anotar');
});
test('registro: EXISTENCIA_OMITIDA sale una vez por dia por articulo', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  const registro = registroDe(p);
  const filas = [existencia(1), existencia(2, '1.12345')];
  conExistencias(p, filas);
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.equal(registro.filter(r => r.startsWith('EXISTENCIA_OMITIDA art_id=2')).length, 1);
  filas.push(existencia(3, '1.12345'));
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.equal(registro.filter(r => r.startsWith('EXISTENCIA_OMITIDA art_id=3')).length, 1, 'otro articulo si se anota');
  assert.equal(registro.filter(r => r.startsWith('EXISTENCIA_OMITIDA art_id=2')).length, 1);
  p.deps.reloj = () => DE_DIA() + 24 * 3600000;
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.equal(registro.filter(r => r.startsWith('EXISTENCIA_OMITIDA art_id=2')).length, 2, 'al dia siguiente se vuelve a anotar');
});
test('registro: EXISTENCIAS_NO_DISPONIBLES sale una vez por dia y las ventas siguen', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  p.fuente.existenciasDisponibles = false;
  p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.equal(p.mensajes.filter(m => m === 'EXISTENCIAS_NO_DISPONIBLES').length, 1);
  assert.equal(p.lotes.filter(l => l.ventas.length).length, 1);
  p.deps.reloj = () => DE_DIA() + 24 * 3600000;
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.equal(p.mensajes.filter(m => m === 'EXISTENCIAS_NO_DISPONIBLES').length, 2);
});
test('registro: CORTE_OMITIDO sale una vez por dia aunque el corte se vuelva a leer', async t => {
  // Sin el recuerdo de resueltos (estado.json recortado a mano), el omitido se vuelve a leer.
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  const registro = registroDe(p);
  conCortes(p, { cortes: [{ ...corteDe(1), contado: '1.001' }], cajeros: [cerroDe(1)] });
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  const estado = await cargar(p.archivo);
  await guardar(p.archivo, { ...estado, cortes_cursor: '0', cortes_enviados: [] });
  await ejecutar(p.archivo, { cortes: true }, p.deps);
  assert.equal(registro.filter(r => r.startsWith('CORTE_OMITIDO cor_id=1')).length, 1);
});
test('existencias: una pagina cuyo cursor no avanza detiene con ID_INVALIDO', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  p.fuente.existenciasDisponibles = true;
  p.fuente.existencias = async () => [existencia(5)];
  await assert.rejects(ejecutar(p.archivo, { existencias: true }, p.deps), /ID_INVALIDO/);
});
test('estado podado: enviadas y mostrador_enviadas olvidan las de mas de 90 dias fuera de la ventana y del margen', async t => {
  // Reloj: 2026-10-14 21:00 en la tienda. Cursor de ventas en 1000: el margen cubre de la 801 a la 1000.
  const ventana = { 10: '2026-01-05T10:00:00', 11: '2026-07-01T10:00:00', 12: '2026-08-01T10:00:00',
    850: '2026-01-05T10:00:00', 999: '2026-10-13T10:00:00', 13: 'basura' };
  const enviadas = { 10: true, 11: true, 12: true, 850: true, 999: true, 13: true, 14: true };
  const p = await preparar(t, { ...inicial(), fase: 'incremental', ven_id: '1000', ventana, enviadas,
    mostrador_terminado: true, mostrador_enviadas: { 10: true, 12: true, 14: true } });
  p.fuente.tope = async () => '1000';
  await ejecutar(p.archivo, {}, p.deps);
  const estado = await cargar(p.archivo);
  assert.deepEqual(Object.keys(estado.enviadas).sort(), ['12', '13', '14', '850', '999'],
    'se van solo las de mas de 90 dias por fecha y fuera del margen; sin fecha valida no se adivina');
  assert.deepEqual(Object.keys(estado.mostrador_enviadas).sort(), ['12', '14']);
  assert.deepEqual(estado.ventana, { 12: '2026-08-01T10:00:00', 850: '2026-01-05T10:00:00', 999: '2026-10-13T10:00:00', 13: 'basura' },
    'la ventana olvida con la misma regla: la de hace 1 dia, la del margen y la sin fecha valida se quedan');
  assert.equal(p.lotes.length, 0, 'podar no manda nada');
});
test('estado podado: la ventana no se poda mientras la carga de mostrador esta prendida y sin terminar', async t => {
  const ventana = { 10: '2026-01-05T10:00:00', 999: '2026-10-13T10:00:00' };
  const p = await preparar(t, { ...inicial(), fase: 'incremental', ven_id: '1000', ventana, enviadas: { 10: true } });
  p.fuente.tope = async () => '1000';
  p.deps.reloj = DE_DIA;
  await ejecutar(p.archivo, { mostrador: true }, p.deps);
  assert.deepEqual((await cargar(p.archivo)).ventana, ventana);
});
test('estado podado: una venta podada de la ventana que se cancela via historial vuelve a mandarse completa', async t => {
  const ventana = { 9: '2026-01-05T10:00:00' };
  const p = await preparar(t, { ...inicial(), fase: 'incremental', ven_id: '1000', his_id: '70', ventana, enviadas: { 9: true },
    mostrador_terminado: true });
  p.fuente.tope = async () => '1000';
  p.fuente.historial = async cursor => (cursor === '70' ? [{ his_id: '80', tabla: 'Venta', movimiento: 2, referencia: '9' }] : []);
  p.fuente.porIds = async ids => (ids.includes('9') ? { filas: [{ ...v, fecha: '2026-01-05 10:00:00' }], clientes: [c], detalles: [d] }
    : vacia());
  await ejecutar(p.archivo, { historial: { columna_referencia: 'ref' } }, p.deps);
  const ventas = p.lotes.flatMap(l => l.ventas);
  assert.equal(ventas.length, 1);
  assert.equal(ventas[0].estado, 'cancelada');
  assert.equal(ventas[0].detalle.length, 1, 'sale completa, con sus renglones, no como cancelacion corta');
  const estado = await cargar(p.archivo);
  assert.equal(estado.his_id, '80');
  assert.equal(estado.ventana['9'], '2026-01-05T10:00:00', 'el historial la vuelve a anotar con su fecha');
  assert.equal(estado.enviadas['9'], true);
});
test('estado podado: la cancelacion de una venta de hace 1 dia sigue saliendo como antes', async t => {
  const ventana = { 10: '2026-01-05T10:00:00', 999: '2026-10-13T10:00:00' };
  const p = await preparar(t, { ...inicial(), fase: 'incremental', ven_id: '1000', ventana, enviadas: { 10: true, 999: true },
    mostrador_terminado: true, mostrador_enviadas: { 999: true } });
  p.fuente.tope = async () => '1000';
  // Cancelada, de público y sin renglones: solo sale (corta) si se recuerda como enviada.
  p.fuente.porIds = async ids => (ids.includes('999')
    ? { filas: [{ ...v, ven_id: '999', cli_id: '1', fecha: '2026-10-13 10:00:00' }], clientes: [PUBLICO], detalles: [] } : vacia());
  await ejecutar(p.archivo, { mostrador: true }, p.deps);
  const ventas = p.lotes.flatMap(l => l.ventas), mostrador = p.lotes.flatMap(l => l.mostrador || []);
  assert.deepEqual(ventas, [{ ven_id: '999', estado: 'excluida' }]);
  assert.deepEqual(mostrador, [{ ven_id: '999', estado: 'cancelada' }]);
  assert.deepEqual(Object.keys((await cargar(p.archivo)).enviadas), ['999']);
});

// Traspasos (Seguimiento de facturas, 2026-10-25). Filas como las devuelve SICAR (dateStrings, decimales en texto).
const traspasoSicar = (n, extra = {}) => ({ tra_id: String(n), folio: `T-${n}`, sucOri: '6', sucDes: '2', fecha: '2026-10-10',
  total: '116.00', status: 2, fechaApl: '2026-10-11 09:00:00', fechaCan: null, ...extra });
const renglonTraspaso = n => ({ tra_id: String(n), art_id: '7', cantidad: '2.0000', precioSin: '50.00', precioCon: '58.00' });
function conTraspasos(p, filas) {
  p.fuente.traspasosDisponibles = true;
  const leidos = [];
  p.fuente.traspasos = async (cursor, limite, desde) => {
    leidos.push([cursor, desde ?? null]);
    const recientes = t => String(t.status) === '1' || [t.fecha, t.fechaApl, t.fechaCan].some(f => f && f >= desde);
    const traspasos = filas.filter(t => BigInt(t.tra_id) > BigInt(cursor) && (!desde || recientes(t))).slice(0, Math.min(limite, 100));
    const ids = new Set(traspasos.map(t => t.tra_id));
    return { traspasos, detalles: filas.filter(t => ids.has(t.tra_id)).map(t => renglonTraspaso(t.tra_id)) };
  };
  return leidos;
}
const traspasosMandados = p => p.lotes.filter(l => l.traspasos).map(l => l.traspasos);
const NOCHE = () => Date.parse('2026-10-15T03:00:00Z'); // 21:00 del 14 en la tienda
test('traspasos: la primera vuelta es de noche, completa, en lotes de 100, y deja cursor, semana y firmas', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  const n = Array.from({ length: 150 }, (_, i) => i + 1);
  conTraspasos(p, n.map(i => traspasoSicar(i, i === 150 ? { status: 1, fechaApl: null } : {})));
  const fetch = p.deps.fetch, cursorAlEnviar = [];
  p.deps.fetch = async (...args) => {
    if (JSON.parse(args[1].body).traspasos) cursorAlEnviar.push((await cargar(p.archivo)).traspasos_cursor);
    return fetch(...args);
  };
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  assert.deepEqual(traspasosMandados(p).map(l => l.length), [100, 50], 'la relectura no repite lo que ya se mando');
  assert.deepEqual(cursorAlEnviar, ['0', '100']);
  assert.ok(p.lotes.filter(l => l.traspasos).every(l => l.mode === 'incremental' && !l.clientes.length && !l.ventas.length));
  assert.deepEqual(traspasosMandados(p)[0][0], { tra_id: '1', folio: 'T-1', suc_origen: '6', suc_destino: '2', fecha: '2026-10-10',
    estado: 'recibido', fecha_aplicado: '2026-10-11T09:00:00', fecha_cancelado: null, total: '116.00',
    detalle: [{ art_id: '7', cantidad: '2.0000', precio_sin: '50.00', precio_con: '58.00' }] });
  assert.equal(traspasosMandados(p)[1].at(-1).estado, 'enviado');
  const estado = await cargar(p.archivo);
  assert.equal(estado.traspasos_cursor, '150');
  assert.equal(estado.traspasos_semana, '2026-10-14');
  assert.equal(estado.traspasos_vuelta, null);
  assert.equal(Object.keys(estado.traspasos_firmas).length, 150, 'todos dentro de los 30 dias');
  assert.equal(estado.pendiente, null);
  p.lotes.length = 0;
  p.deps.reloj = DE_DIA;
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  assert.equal(p.lotes.length, 0, 'sin cambios no gasta envio');
});
test('traspasos: de dia con la vuelta de la semana al corriente no se hace la vuelta completa; con traspasosAhora si', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', traspasos_semana: '2026-10-14' });
  p.deps.reloj = DE_DIA;
  const leidos = conTraspasos(p, [traspasoSicar(1)]);
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  assert.deepEqual(traspasosMandados(p).map(l => l.map(x => x.tra_id)), [['1']], 'solo el nuevo por cursor');
  p.lotes.length = 0;
  await ejecutar(p.archivo, { traspasos: true }, { ...p.deps, traspasosAhora: true });
  assert.equal((await cargar(p.archivo)).traspasos_semana, '2026-10-15');
});
// Tiendas que apagan la PC de noche: de dia la vuelta completa toca si la ultima tiene mas de 8 dias (7 + 1 de gracia) o nunca se hizo.
const filasVuelta = () => [traspasoSicar(1, { fecha: '2024-05-01', fechaApl: '2024-05-02 09:00:00' }), traspasoSicar(2)];
test('traspasos: de dia con la vuelta de hace 9 dias o sin primera carga hace la vuelta completa', async t => {
  for (const semana of ['2026-10-06', null]) {
    const p = await preparar(t, { ...inicial(), fase: 'incremental', traspasos_semana: semana });
    p.deps.reloj = DE_DIA;
    conTraspasos(p, filasVuelta());
    await ejecutar(p.archivo, { traspasos: true }, p.deps);
    assert.deepEqual(traspasosMandados(p).flat().map(x => x.tra_id), ['1', '2'], String(semana));
    const estado = await cargar(p.archivo);
    assert.deepEqual([estado.traspasos_semana, estado.traspasos_vuelta], ['2026-10-15', null]);
    assert.equal(p.mensajes.includes('TRASPASOS_ESPERANDO_NOCHE'), false);
  }
});
test('traspasos: de dia con la vuelta de hace 3 u 8 dias no hace la vuelta completa', async t => {
  for (const semana of ['2026-10-12', '2026-10-07']) {
    const p = await preparar(t, { ...inicial(), fase: 'incremental', traspasos_cursor: '2', traspasos_semana: semana });
    p.deps.reloj = DE_DIA;
    const leidos = conTraspasos(p, filasVuelta());
    await ejecutar(p.archivo, { traspasos: true }, p.deps);
    assert.equal(leidos.some(([cursor, desde]) => cursor === '0' && !desde), false, semana);
    assert.deepEqual(traspasosMandados(p).flat().map(x => x.tra_id), ['2'], 'solo la relectura de 30 dias');
    assert.equal((await cargar(p.archivo)).traspasos_semana, semana);
  }
});
test('traspasos: de dia con una vuelta a medias y la semana atrasada la sigue donde iba', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', traspasos_cursor: '3', traspasos_semana: '2026-10-01',
    traspasos_vuelta: '1' });
  p.deps.reloj = DE_DIA;
  conTraspasos(p, [1, 2, 3].map(n => traspasoSicar(n, { fecha: '2024-05-01', fechaApl: '2024-05-02 09:00:00' })));
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  assert.deepEqual(traspasosMandados(p).flat().map(x => x.tra_id), ['2', '3']);
  const estado = await cargar(p.archivo);
  assert.deepEqual([estado.traspasos_vuelta, estado.traspasos_semana], [null, '2026-10-15']);
});
test('traspasos: uno nuevo sale por cursor; uno enviado que pasa a recibido o cancelado se reenvia; el resto no', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  const filas = [traspasoSicar(1), traspasoSicar(2, { status: 1, fechaApl: null }), traspasoSicar(3, { status: 1, fechaApl: null }),
    traspasoSicar(4, { status: 1, fechaApl: null, fecha: '2025-01-10' })];
  conTraspasos(p, filas);
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  assert.equal(traspasosMandados(p).flat().length, 4);
  p.lotes.length = 0;
  p.deps.reloj = DE_DIA;
  filas[1] = traspasoSicar(2, { status: 2, fechaApl: '2026-10-15 10:00:00' });
  filas[2] = traspasoSicar(3, { status: -1, fechaApl: null, fechaCan: '2026-10-15 11:00:00' });
  filas[3] = traspasoSicar(4, { status: 2, fecha: '2025-01-10', fechaApl: '2026-10-15 11:30:00' });
  filas.push(traspasoSicar(5, { status: 1, fechaApl: null, fecha: '2026-10-15' }));
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  const mandados = traspasosMandados(p).flat().map(x => [x.tra_id, x.estado, x.fecha_aplicado, x.fecha_cancelado]);
  assert.deepEqual(mandados, [['5', 'enviado', null, null], ['2', 'recibido', '2026-10-15T10:00:00', null],
    ['3', 'cancelado', null, '2026-10-15T11:00:00'], ['4', 'recibido', '2026-10-15T11:30:00', null]]);
  const estado = await cargar(p.archivo);
  assert.equal(estado.traspasos_cursor, '5');
  p.lotes.length = 0;
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  assert.equal(p.lotes.length, 0, 'ya confirmados no se repiten');
});
test('traspasos: la relectura pide los de los ultimos 30 dias y olvida las firmas de los que ya salieron de ella', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', traspasos_cursor: '2', traspasos_semana: '2026-10-14',
    traspasos_firmas: { 1: '0123456789abcdef', 2: '0123456789abcdef' } });
  p.deps.reloj = DE_DIA;
  const leidos = conTraspasos(p, [traspasoSicar(1, { fecha: '2026-08-01', fechaApl: '2026-08-02 09:00:00' }), traspasoSicar(2)]);
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  assert.deepEqual(leidos.filter(([, desde]) => desde), [['0', '2026-09-15'], ['2', '2026-09-15']]);
  assert.deepEqual(traspasosMandados(p).flat().map(x => x.tra_id), ['2'], 'firma distinta: se manda');
  assert.deepEqual(Object.keys((await cargar(p.archivo)).traspasos_firmas), ['2']);
});
test('traspasos: el cursor y las firmas avanzan solo con la confirmacion del servidor', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', traspasos_semana: '2026-10-14' });
  p.deps.reloj = DE_DIA;
  conTraspasos(p, [traspasoSicar(1)]);
  const fetch = p.deps.fetch;
  p.deps.fetch = async (...args) => JSON.parse(args[1].body).traspasos ? { status: 503, json: async () => ({}) } : fetch(...args);
  await ejecutar(p.archivo, { traspasos: true }, { ...p.deps, intentos: 1 });
  const estado = await cargar(p.archivo);
  assert.equal(estado.traspasos_cursor, '0');
  assert.deepEqual(estado.traspasos_firmas, {});
  assert.deepEqual(JSON.parse(estado.pendiente.bytes).traspasos.map(x => x.tra_id), ['1']);
});
test('traspasos: lote de solo traspasos con 503 persistente se descarta, salen las ventas y se reenvian despues', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', traspasos_semana: '2026-10-14' });
  p.deps.reloj = DE_DIA;
  conTraspasos(p, [traspasoSicar(1)]);
  const fetch = p.deps.fetch;
  p.deps.fetch = async (...args) => JSON.parse(args[1].body).traspasos ? { status: 503, json: async () => ({}) } : fetch(...args);
  await ejecutar(p.archivo, { traspasos: true }, { ...p.deps, intentos: 1 });
  p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
  await ejecutar(p.archivo, { traspasos: true }, { ...p.deps, intentos: 1 });
  assert.ok(p.mensajes.includes('TRASPASOS_DESCARTADOS'));
  assert.ok(!p.mensajes.includes('CORTES_DESCARTADOS') && !p.mensajes.includes('EXISTENCIAS_DESCARTADAS'));
  assert.equal(p.lotes.filter(l => l.ventas.length).length, 1, 'las ventas salen en la misma corrida');
  let estado = await cargar(p.archivo);
  assert.equal(estado.ven_id, '9');
  assert.equal(estado.traspasos_cursor, '0');
  assert.equal(estado.detenido, null);
  p.deps.fetch = fetch;
  p.lotes.length = 0;
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  estado = await cargar(p.archivo);
  assert.deepEqual(traspasosMandados(p).map(l => l.map(x => x.tra_id)), [['1']]);
  assert.equal(estado.traspasos_cursor, '1');
  assert.equal(estado.pendiente, null);
});
test('traspasos: pendiente con traspasos y ventas, clientes, articulos, proveedores o mostrador no se descarta con 503', async t => {
  for (const otra of [{ ventas: [{ ven_id: '5', estado: 'excluida' }] }, { clientes: [{ cli_id: '42', nombre: 'José' }] },
    { articulos: [{ art_id: '1' }] }, { proveedores: [{ prv_id: '4' }] }, { mostrador: [{ ven_id: '5', estado: 'cancelada' }] }]) {
    const pendiente = pendienteDe({ traspasos: [{ tra_id: '1' }], ...otra });
    const p = await preparar(t, { ...inicial(), fase: 'incremental', pendiente });
    p.deps.reloj = DE_DIA;
    p.fuente.ventas = async () => assert.fail('No debe leer ventas con un lote atorado');
    p.deps.fetch = async () => ({ status: 503, json: async () => ({}) });
    await ejecutar(p.archivo, {}, p.deps);
    assert.ok(!p.mensajes.includes('TRASPASOS_DESCARTADOS'));
    assert.deepEqual((await cargar(p.archivo)).pendiente, pendiente);
  }
});
test('traspasos: interruptor apagado no los lee y los lotes no llevan la llave; ventas igual', async t => {
  for (const config of [{}, { traspasos: false }, { traspasos: 'true' }, { traspasos: 1 }]) {
    const p = await preparar(t, { ...inicial(), fase: 'incremental' });
    const leidos = conTraspasos(p, [traspasoSicar(1)]);
    p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
    await ejecutar(p.archivo, config, p.deps);
    assert.equal(leidos.length, 0);
    assert.equal(p.lotes.filter(l => l.ventas.length).length, 1);
    assert.ok(p.lotes.every(l => !Object.hasOwn(l, 'traspasos')), 'un servidor viejo rechazaria la llave');
    assert.equal(p.mensajes.includes('TRASPASOS_NO_DISPONIBLES'), false);
    const estado = await cargar(p.archivo);
    assert.deepEqual([estado.traspasos_cursor, estado.traspasos_semana], ['0', null]);
  }
});
test('traspasos: sin columnas avisa una vez, no los lee y las ventas se siguen mandando', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.fuente.traspasosDisponibles = false;
  p.fuente.traspasos = async () => assert.fail('No debe consultar');
  p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  assert.equal(p.mensajes.filter(m => m === 'TRASPASOS_NO_DISPONIBLES').length, 1);
  assert.equal(p.lotes.filter(l => l.ventas.length).length, 1);
});
test('traspasos: fechas imposibles o status raro se omiten con su tra_id, el cursor los pasa y los demas se mandan', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  const registro = [];
  p.deps.log = (evento, datos) => registro.push(require('./estado').registrar(x => x)(evento, datos));
  conTraspasos(p, [traspasoSicar(1, { fecha: '0000-00-00' }), traspasoSicar(2, { fechaApl: '2026-02-30 10:00:00' }),
    traspasoSicar(3, { status: 5 }), traspasoSicar(4)]);
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  assert.deepEqual(traspasosMandados(p).flat().map(x => x.tra_id), ['4']);
  assert.ok(registro.includes('TRASPASO_OMITIDO tra_id=1 codigo=FECHA_INVALIDA'));
  assert.ok(registro.includes('TRASPASO_OMITIDO tra_id=2 codigo=FECHA_INVALIDA'));
  assert.ok(registro.includes('TRASPASO_OMITIDO tra_id=3 codigo=ESTADO_TRASPASO_DESCONOCIDO'));
  assert.equal(registro.filter(r => r.startsWith('TRASPASO_OMITIDO tra_id=4')).length, 0);
  assert.equal(registro.filter(r => r.startsWith('TRASPASO_OMITIDO tra_id=3')).length, 1, 'una vez por dia aunque se relea');
  const estado = await cargar(p.archivo);
  assert.equal(estado.traspasos_cursor, '4');
  assert.equal(estado.detenido, null);
});
test('traspasos: vuelta completa semanal de noche; antes de 7 dias solo cambios', async t => {
  const filas = [traspasoSicar(1, { fecha: '2024-05-01', fechaApl: '2024-05-02 09:00:00' }), traspasoSicar(2)];
  for (const [semana, vuelta] of [['2026-10-07', true], ['2026-10-08', false]]) {
    const p = await preparar(t, { ...inicial(), fase: 'incremental', traspasos_cursor: '2', traspasos_semana: semana });
    conTraspasos(p, filas);
    await ejecutar(p.archivo, { traspasos: true }, p.deps);
    await ejecutar(p.archivo, { traspasos: true }, p.deps);
    // El 2 esta en los ultimos 30 dias y sin firma: la relectura lo manda si la vuelta no lo hizo.
    assert.deepEqual(traspasosMandados(p).flat().map(x => x.tra_id), vuelta ? ['1', '2'] : ['2'], semana);
    assert.equal((await cargar(p.archivo)).traspasos_semana, vuelta ? '2026-10-14' : semana);
  }
});
test('traspasos: una vuelta cortada sigue donde iba la siguiente noche, no de dia', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', traspasos_cursor: '3', traspasos_semana: '2026-10-10',
    traspasos_vuelta: '1' });
  const leidos = conTraspasos(p, [1, 2, 3].map(n => traspasoSicar(n, { fecha: '2024-05-01', fechaApl: '2024-05-02 09:00:00' })));
  p.deps.reloj = DE_DIA;
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  assert.equal(leidos.some(([cursor, desde]) => cursor === '1' && !desde), false);
  p.deps.reloj = NOCHE;
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  assert.deepEqual(traspasosMandados(p).flat().map(x => x.tra_id), ['2', '3']);
  const estado = await cargar(p.archivo);
  assert.deepEqual([estado.traspasos_vuelta, estado.traspasos_semana, estado.traspasos_cursor], [null, '2026-10-14', '3']);
});
test('traspasos: van al final, despues de cortes y de la carga de mostrador', async t => {
  const { p } = await prepararCarga(t);
  p.fuente.tamano = 10;
  conCortes(p, { cortes: [corteDe(1)], cajeros: [cerroDe(1)] });
  conTraspasos(p, [traspasoSicar(1)]);
  await ejecutar(p.archivo, { mostrador: true, cortes: true, traspasos: true }, p.deps);
  const orden = p.lotes.map(l => (l.cortes ? 'cortes' : l.mostrador ? 'mostrador' : l.traspasos ? 'traspasos' : 'otro'));
  assert.equal(orden[0], 'cortes');
  assert.equal(orden.at(-1), 'traspasos');
  assert.equal(orden.filter(x => x === 'traspasos').length, 1);
  assert.ok(orden.includes('mostrador'));
});
test('traspasos: un fallo de la carga de mostrador detiene antes de los traspasos', async t => {
  const { p } = await prepararCarga(t);
  const leidos = conTraspasos(p, [traspasoSicar(1)]);
  const fetch = p.deps.fetch;
  p.deps.fetch = async (...args) => JSON.parse(args[1].body).mostrador ? { status: 503, json: async () => ({}) } : fetch(...args);
  await ejecutar(p.archivo, { mostrador: true, traspasos: true }, { ...p.deps, intentos: 1 });
  assert.deepEqual(leidos, []);
});
test('traspasos: una pagina cuyo cursor no avanza detiene con ID_INVALIDO', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', traspasos_cursor: '5', traspasos_semana: '2026-10-14' });
  p.fuente.traspasosDisponibles = true;
  p.fuente.traspasos = async () => ({ traspasos: [traspasoSicar(5)], detalles: [renglonTraspaso(5)] });
  await assert.rejects(ejecutar(p.archivo, { traspasos: true }, p.deps), /ID_INVALIDO/);
});

// Traspasos omitidos (Task 7, decision de Victor 2026-10-25): el agente manda { tra_id, codigo } al servidor para que se vean
// como alerta roja en CORPUNISOUND, en el mismo envio de traspasos.
function conRenglonesDe(p, tra_id, n) {
  const leer = p.fuente.traspasos;
  p.fuente.traspasos = async (...args) => {
    const pagina = await leer(...args);
    if (!pagina.traspasos.some(t => t.tra_id === tra_id) || !p.renglonesExtra) return pagina;
    const extra = Array.from({ length: n }, (_, i) => ({ ...renglonTraspaso(tra_id), art_id: String(100 + i) }));
    return { ...pagina, detalles: [...pagina.detalles, ...extra] };
  };
}
const omitidosMandados = p => p.lotes.filter(l => l.traspasos_omitidos).map(l => l.traspasos_omitidos);
test('esquema anterior: viaja junto al válido, avanza cursor y huellas con un solo aviso', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  conTraspasos(p, [traspasoSicar(1), traspasoSicar(2, { status: -4 }), traspasoSicar(3, { status: '-2' })]);
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  const lotes = p.lotes.filter(l => l.traspasos || l.traspasos_omitidos);
  assert.equal(lotes.length, 1);
  assert.deepEqual(lotes[0].traspasos.map(x => x.tra_id), ['1']);
  assert.deepEqual(lotes[0].traspasos_omitidos, ['2', '3'].map(tra_id => ({ tra_id, codigo: 'TRASPASO_ESQUEMA_ANTERIOR' })));
  const estado = await cargar(p.archivo);
  assert.equal(estado.traspasos_cursor, '3');
  assert.deepEqual(Object.keys(estado.traspasos_firmas).sort(), ['1', '2', '3']);
  assert.equal(p.mensajes.filter(m => m === 'TRASPASOS_ESQUEMA_ANTERIOR').length, 1);
  assert.equal(p.mensajes.filter(m => m === 'TRASPASO_OMITIDO').length, 0);
});
test('traspasos omitidos: uno de mas de 500 renglones sale en traspasos_omitidos con su codigo, junto a los validos', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  const filas = [traspasoSicar(1), traspasoSicar(2), traspasoSicar(3, { status: 7 })];
  conTraspasos(p, filas);
  conRenglonesDe(p, '2', 500);
  p.renglonesExtra = true;
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  const lotes = p.lotes.filter(l => l.traspasos || l.traspasos_omitidos);
  assert.equal(lotes.length, 1, 'un solo envio: los validos y los omitidos juntos');
  assert.deepEqual(lotes[0].traspasos.map(x => x.tra_id), ['1']);
  assert.deepEqual(lotes[0].traspasos_omitidos, [{ tra_id: '2', codigo: 'DETALLE_FUERA_DE_LIMITE' },
    { tra_id: '3', codigo: 'ESTADO_TRASPASO_DESCONOCIDO' }]);
  assert.ok(!lotes[0].clientes.length && !lotes[0].ventas.length);
  let estado = await cargar(p.archivo);
  assert.equal(estado.traspasos_cursor, '3');
  assert.deepEqual(Object.keys(estado.traspasos_firmas).sort(), ['1', '2', '3'], 'el omitido confirmado tambien deja huella');
  p.lotes.length = 0;
  p.deps.reloj = DE_DIA;
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  assert.equal(p.lotes.length, 0, 'la relectura no reenvia un omitido que no cambio');
  // Corregido en SICAR (ya sin los 500 renglones extra): la relectura lo manda como traspaso valido.
  p.renglonesExtra = false;
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  assert.deepEqual(traspasosMandados(p).flat().map(x => x.tra_id), ['2']);
  assert.deepEqual(omitidosMandados(p), []);
  estado = await cargar(p.archivo);
  assert.equal(estado.pendiente, null);
});
test('traspasos omitidos: la vuelta semanal los vuelve a mandar aunque no cambiaron (tras restaurar un respaldo)', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  conTraspasos(p, [traspasoSicar(1, { fecha: '2024-05-01', fechaApl: '2024-05-02 09:00:00' }),
    traspasoSicar(2, { status: 9, fecha: '2024-05-01' })]);
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  assert.deepEqual(omitidosMandados(p), [[{ tra_id: '2', codigo: 'ESTADO_TRASPASO_DESCONOCIDO' }]]);
  p.lotes.length = 0;
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  assert.equal(p.lotes.length, 0, 'antes de 7 dias, nada');
  p.deps.reloj = () => NOCHE() + 7 * 86400000;
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  assert.deepEqual(omitidosMandados(p), [[{ tra_id: '2', codigo: 'ESTADO_TRASPASO_DESCONOCIDO' }]], 'la vuelta completa los reenvia');
  assert.deepEqual(traspasosMandados(p).flat().map(x => x.tra_id), ['1']);
});
test('traspasos omitidos: uno que se omite en la relectura se manda; si cambia el motivo, se reenvia', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  const filas = [traspasoSicar(1, { status: 1, fechaApl: null })];
  conTraspasos(p, filas);
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  p.lotes.length = 0;
  p.deps.reloj = DE_DIA;
  filas[0] = traspasoSicar(1, { status: 4, fechaApl: null });
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  assert.deepEqual(omitidosMandados(p), [[{ tra_id: '1', codigo: 'ESTADO_TRASPASO_DESCONOCIDO' }]]);
  assert.deepEqual(traspasosMandados(p), []);
  p.lotes.length = 0;
  filas[0] = traspasoSicar(1, { status: 1, fechaApl: '2026-02-30 10:00:00' });
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  assert.deepEqual(omitidosMandados(p), [[{ tra_id: '1', codigo: 'FECHA_INVALIDA' }]]);
});
test('traspasos omitidos: lote atorado de solo omitidos se descarta, salen las ventas y se reenvian despues', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', traspasos_semana: '2026-10-14' });
  p.deps.reloj = DE_DIA;
  conTraspasos(p, [traspasoSicar(1, { status: 3 })]);
  const fetch = p.deps.fetch;
  const atorar = async (...args) => (JSON.parse(args[1].body).traspasos_omitidos ? { status: 503, json: async () => ({}) } : fetch(...args));
  p.deps.fetch = atorar;
  await ejecutar(p.archivo, { traspasos: true }, { ...p.deps, intentos: 1 });
  const atorado = JSON.parse((await cargar(p.archivo)).pendiente.bytes);
  assert.deepEqual(Object.keys(atorado).filter(k => Array.isArray(atorado[k]) && atorado[k].length), ['traspasos_omitidos']);
  p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
  await ejecutar(p.archivo, { traspasos: true }, { ...p.deps, intentos: 1 });
  assert.ok(p.mensajes.includes('TRASPASOS_DESCARTADOS'));
  assert.equal(p.lotes.filter(l => l.ventas.length).length, 1, 'las ventas salen en la misma corrida');
  let estado = await cargar(p.archivo);
  assert.equal(estado.ven_id, '9');
  assert.equal(estado.traspasos_cursor, '0', 'el cursor no paso al omitido sin confirmacion');
  assert.equal(estado.detenido, null);
  p.deps.fetch = fetch;
  p.lotes.length = 0;
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  estado = await cargar(p.archivo);
  assert.deepEqual(omitidosMandados(p), [[{ tra_id: '1', codigo: 'ESTADO_TRASPASO_DESCONOCIDO' }]]);
  assert.equal(estado.traspasos_cursor, '1');
  assert.equal(estado.pendiente, null);
});
test('traspasos omitidos: pendiente con omitidos y ventas no se descarta con 503', async t => {
  const pendiente = pendienteDe({ traspasos_omitidos: [{ tra_id: '1', codigo: 'OTRO' }], ventas: [{ ven_id: '5', estado: 'excluida' }] });
  const p = await preparar(t, { ...inicial(), fase: 'incremental', pendiente });
  p.deps.reloj = DE_DIA;
  p.fuente.ventas = async () => assert.fail('No debe leer ventas con un lote atorado');
  p.deps.fetch = async () => ({ status: 503, json: async () => ({}) });
  await ejecutar(p.archivo, {}, p.deps);
  assert.ok(!p.mensajes.includes('TRASPASOS_DESCARTADOS'));
  assert.deepEqual((await cargar(p.archivo)).pendiente, pendiente);
});
test('traspasos omitidos: con el interruptor apagado ningun lote lleva la llave', async t => {
  for (const config of [{}, { traspasos: false }, { traspasos: 'true' }]) {
    const p = await preparar(t, { ...inicial(), fase: 'incremental' });
    conTraspasos(p, [traspasoSicar(1, { status: 3 })]);
    p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
    await ejecutar(p.archivo, config, p.deps);
    assert.ok(p.lotes.every(l => !Object.hasOwn(l, 'traspasos_omitidos')));
    assert.equal(p.lotes.filter(l => l.ventas.length).length, 1);
  }
});
test('traspasos: la vuelta de dia completa no deja el aviso de esperar la noche', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  conTraspasos(p, [traspasoSicar(1)]);
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  await ejecutar(p.archivo, { traspasos: true }, p.deps);
  assert.equal(p.mensajes.includes('TRASPASOS_ESPERANDO_NOCHE'), false);
  assert.equal((await cargar(p.archivo)).traspasos_semana, '2026-10-15');
});


const compraSicar = (n, extra = {}) => ({ com_id: String(n), pro_id: '7', fecha: '2026-10-10 12:00:00',
  folio: `C-${n}`, comentario: '', status: '1', ...extra });
function conCompras(p, filas) {
  p.fuente.comprasDisponibles = true;
  const leidos = [];
  p.fuente.compras = async (cursor, limite, desde) => {
    leidos.push([cursor, desde]);
    const compras = filas.filter(c => BigInt(c.com_id) > BigInt(cursor) && (!desde || c.fecha >= desde)).slice(0, limite);
    return { compras, detalles: compras.map(c => ({ com_id: c.com_id, art_id: '8', cantidad: '1',
      precioSin: '50.00', precioCon: '58.00', importeCon: '58.00' })), cancelaciones: [] };
  };
  return leidos;
}
const comprasMandadas = p => p.lotes.flatMap(l => l.compras ?? []);
test('compras: primera carga y atraso mayor a ocho dias corren de dia en paginas de 100', async t => {
  for (const semana of [null, '2026-10-06']) {
    const p = await preparar(t, { ...inicial(), fase: 'incremental', compras_semana: semana });
    p.deps.reloj = DE_DIA;
    conCompras(p, Array.from({ length: 150 }, (_, i) => compraSicar(i + 1)));
    await ejecutar(p.archivo, { compras: true }, p.deps);
    assert.deepEqual(p.lotes.filter(l => l.compras).map(l => l.compras.length), [100, 50]);
    const estado = await cargar(p.archivo);
    assert.deepEqual([estado.compras_cursor, estado.compras_semana, estado.compras_vuelta], ['150', '2026-10-15', null]);
    assert.equal(Object.keys(estado.compras_firmas).length, 150);
  }
});
test('compras: semana reciente o de ocho dias solo nuevas y relectura de 60 dias; cancelada se reenvia', async t => {
  for (const semana of ['2026-10-14', '2026-10-07']) {
    const p = await preparar(t, { ...inicial(), fase: 'incremental', compras_cursor: '1', compras_semana: semana });
    p.deps.reloj = DE_DIA;
    const filas = [compraSicar(1, { fecha: '2024-01-01 12:00:00' }), compraSicar(2, { fecha: '2026-09-01 12:00:00' })];
    const leidos = conCompras(p, filas);
    await ejecutar(p.archivo, { compras: true }, p.deps);
    assert.deepEqual(comprasMandadas(p).map(c => c.com_id), ['2']);
    assert.ok(leidos.some(([, desde]) => desde === '2026-08-16'));
    assert.equal((await cargar(p.archivo)).compras_semana, semana);
    p.lotes.length = 0;
    await ejecutar(p.archivo, { compras: true }, p.deps);
    assert.equal(comprasMandadas(p).length, 0);
    filas[1].status = '-1';
    await ejecutar(p.archivo, { compras: true }, p.deps);
    assert.deepEqual(comprasMandadas(p).map(c => c.estado), ['cancelada']);
  }
});
test('compras: proveedor nulo viaja omitido y la siguiente compra avanza el cursor', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  conCompras(p, [compraSicar(1, { pro_id: null }), compraSicar(2)]);
  await ejecutar(p.archivo, { compras: true }, p.deps);
  assert.deepEqual(p.lotes.flatMap(l => l.compras_omitidas ?? []), [{ com_id: '1', codigo: 'PROVEEDOR_INVALIDO' }]);
  assert.deepEqual(comprasMandadas(p).map(c => c.com_id), ['2']);
  assert.equal((await cargar(p.archivo)).compras_cursor, '2');
  p.lotes.length = 0;
  await ejecutar(p.archivo, { compras: true }, p.deps);
  assert.equal(p.lotes.length, 0);
});

test('compras: lote de solo compras con 503 persistente se descarta, salen las ventas y se reenvian despues', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', compras_semana: '2026-10-14' });
  p.deps.reloj = DE_DIA;
  conCompras(p, [compraSicar(1)]);
  const fetch = p.deps.fetch;
  p.deps.fetch = async (...args) => JSON.parse(args[1].body).compras ? { status: 503, json: async () => ({}) } : fetch(...args);
  await ejecutar(p.archivo, { compras: true }, { ...p.deps, intentos: 1 });
  p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
  await ejecutar(p.archivo, { compras: true }, { ...p.deps, intentos: 1 });
  assert.ok(p.mensajes.includes('COMPRAS_DESCARTADAS'));
  assert.ok(!p.mensajes.includes('CORTES_DESCARTADOS') && !p.mensajes.includes('EXISTENCIAS_DESCARTADAS'));
  assert.equal(p.lotes.filter(l => l.ventas.length).length, 1, 'las ventas salen en la misma corrida');
  let estado = await cargar(p.archivo);
  assert.equal(estado.ven_id, '9');
  assert.equal(estado.compras_cursor, '0');
  assert.equal(estado.detenido, null);
  p.deps.fetch = fetch;
  p.lotes.length = 0;
  await ejecutar(p.archivo, { compras: true }, p.deps);
  estado = await cargar(p.archivo);
  assert.deepEqual([comprasMandadas(p).map(x => x.com_id)], [['1']]);
  assert.equal(estado.compras_cursor, '1');
  assert.equal(estado.pendiente, null);
});
test('compras: pendiente con compras y ventas, clientes, articulos, proveedores o mostrador no se descarta con 503', async t => {
  for (const otra of [{ ventas: [{ ven_id: '5', estado: 'excluida' }] }, { clientes: [{ cli_id: '42', nombre: 'José' }] },
    { articulos: [{ art_id: '1' }] }, { proveedores: [{ prv_id: '4' }] }, { mostrador: [{ ven_id: '5', estado: 'cancelada' }] }]) {
    const pendiente = pendienteDe({ compras: [{ com_id: '1' }], ...otra });
    const p = await preparar(t, { ...inicial(), fase: 'incremental', pendiente });
    p.deps.reloj = DE_DIA;
    p.fuente.ventas = async () => assert.fail('No debe leer ventas con un lote atorado');
    p.deps.fetch = async () => ({ status: 503, json: async () => ({}) });
    await ejecutar(p.archivo, {}, p.deps);
    assert.ok(!p.mensajes.includes('COMPRAS_DESCARTADAS'));
    assert.deepEqual((await cargar(p.archivo)).pendiente, pendiente);
  }
});
test('compras: interruptor apagado no los lee y los lotes no llevan la llave; ventas igual', async t => {
  for (const config of [{}, { compras: false }, { compras: 'true' }, { compras: 1 }]) {
    const p = await preparar(t, { ...inicial(), fase: 'incremental' });
    const leidos = conCompras(p, [compraSicar(1)]);
    p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
    await ejecutar(p.archivo, config, p.deps);
    assert.equal(leidos.length, 0);
    assert.equal(p.lotes.filter(l => l.ventas.length).length, 1);
    assert.ok(p.lotes.every(l => !Object.hasOwn(l, 'compras')), 'un servidor viejo rechazaria la llave');
    assert.equal(p.mensajes.includes('COMPRAS_NO_DISPONIBLES'), false);
    const estado = await cargar(p.archivo);
    assert.deepEqual([estado.compras_cursor, estado.compras_semana], ['0', null]);
  }
});
test('compras: sin columnas avisa una vez, no los lee y las ventas se siguen mandando', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.fuente.comprasDisponibles = false;
  p.fuente.compras = async () => assert.fail('No debe consultar');
  p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
  await ejecutar(p.archivo, { compras: true }, p.deps);
  await ejecutar(p.archivo, { compras: true }, p.deps);
  assert.equal(p.mensajes.filter(m => m === 'COMPRAS_NO_DISPONIBLES').length, 1);
  assert.equal(p.lotes.filter(l => l.ventas.length).length, 1);
});
test('compras omitidos: lote atorado de solo omitidos se descarta, salen las ventas y se reenvian despues', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', compras_semana: '2026-10-14' });
  p.deps.reloj = DE_DIA;
  conCompras(p, [compraSicar(1, { status: 3 })]);
  const fetch = p.deps.fetch;
  const atorar = async (...args) => (JSON.parse(args[1].body).compras_omitidas ? { status: 503, json: async () => ({}) } : fetch(...args));
  p.deps.fetch = atorar;
  await ejecutar(p.archivo, { compras: true }, { ...p.deps, intentos: 1 });
  const atorado = JSON.parse((await cargar(p.archivo)).pendiente.bytes);
  assert.deepEqual(Object.keys(atorado).filter(k => Array.isArray(atorado[k]) && atorado[k].length), ['compras_omitidas']);
  p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
  await ejecutar(p.archivo, { compras: true }, { ...p.deps, intentos: 1 });
  assert.ok(p.mensajes.includes('COMPRAS_DESCARTADAS'));
  assert.equal(p.lotes.filter(l => l.ventas.length).length, 1, 'las ventas salen en la misma corrida');
  let estado = await cargar(p.archivo);
  assert.equal(estado.ven_id, '9');
  assert.equal(estado.compras_cursor, '0', 'el cursor no paso al omitido sin confirmacion');
  assert.equal(estado.detenido, null);
  p.deps.fetch = fetch;
  p.lotes.length = 0;
  await ejecutar(p.archivo, { compras: true }, p.deps);
  estado = await cargar(p.archivo);
  assert.deepEqual(p.lotes.filter(l => l.compras_omitidas).map(l => l.compras_omitidas), [[{ com_id: '1', codigo: 'STATUS_DESCONOCIDO' }]]);
  assert.equal(estado.compras_cursor, '1');
  assert.equal(estado.pendiente, null);
});
test('compras: vuelta interrumpida conserva progreso confirmado y reanuda de dia', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  conCompras(p, Array.from({ length: 101 }, (_, i) => compraSicar(i + 1)));
  const fetch = p.deps.fetch;
  p.deps.fetch = async (...args) => JSON.parse(args[1].body).compras?.[0].com_id === '101'
    ? { status: 503, json: async () => ({}) } : fetch(...args);
  await ejecutar(p.archivo, { compras: true }, { ...p.deps, intentos: 1 });
  const estado = await cargar(p.archivo);
  assert.deepEqual([estado.compras_cursor, estado.compras_vuelta, estado.compras_semana], ['100', '100', null]);
  assert.equal(Object.keys(estado.compras_firmas).length, 100);
  p.deps.fetch = fetch;
  p.lotes.length = 0;
  await ejecutar(p.archivo, { compras: true }, p.deps);
  assert.deepEqual(comprasMandadas(p).map(c => c.com_id), ['101']);
  const final = await cargar(p.archivo);
  assert.deepEqual([final.compras_cursor, final.compras_vuelta, final.compras_semana], ['101', null, '2026-10-15']);
});
test('compras: vuelta semanal nocturna reenvia antiguas y poda sus firmas', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', compras_cursor: '1', compras_semana: '2026-10-07' });
  p.deps.reloj = NOCHE;
  conCompras(p, [compraSicar(1, { fecha: '2024-01-01 12:00:00' })]);
  await ejecutar(p.archivo, { compras: true }, p.deps);
  assert.deepEqual(comprasMandadas(p).map(c => c.com_id), ['1']);
  const estado = await cargar(p.archivo);
  assert.equal(estado.compras_semana, '2026-10-14');
  assert.deepEqual(estado.compras_firmas, {});
});
test('compras: renglon con art_id nulo viaja omitido ARTICULO_INVALIDO y la siguiente compra avanza el cursor', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  conCompras(p, [compraSicar(1), compraSicar(2)]);
  const leer = p.fuente.compras;
  p.fuente.compras = async (...args) => {
    const pagina = await leer(...args);
    return { ...pagina, detalles: pagina.detalles.map(d => (d.com_id === '1' ? { ...d, art_id: null } : d)) };
  };
  await ejecutar(p.archivo, { compras: true }, p.deps);
  assert.deepEqual(p.lotes.flatMap(l => l.compras_omitidas ?? []), [{ com_id: '1', codigo: 'ARTICULO_INVALIDO' }]);
  assert.deepEqual(comprasMandadas(p).map(c => c.com_id), ['2']);
  const estado = await cargar(p.archivo);
  assert.equal(estado.compras_cursor, '2');
  assert.equal(estado.detenido, null);
});

// Aviso de vida (venta en línea E2, Tarea 2): con aviso_de_vida, cada corrida que termina de leer TODAS las existencias
// dice cuándo terminó, aunque no haya cambios. Sin el interruptor, el agente se comporta como siempre.
const AVISO = { existencias: true, aviso_de_vida: true };
const conAviso = p => p.lotes.filter(l => Object.hasOwn(l, 'existencias_comparadas_en'));
test('aviso de vida: sin cambios manda un lote con solo existencias_comparadas_en', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-15', existencias: { 1: '3.0000' } });
  p.deps.reloj = DE_DIA;
  conExistencias(p, [existencia(1)]);
  await ejecutar(p.archivo, AVISO, p.deps);
  const avisos = conAviso(p);
  assert.equal(avisos.length, 1);
  assert.equal(avisos[0].existencias_comparadas_en, new Date(DE_DIA()).toISOString());
  assert.equal(Object.hasOwn(avisos[0], 'existencias'), false, 'no inventa existencias');
  assert.deepEqual((await cargar(p.archivo)).existencias, { 1: '3.0000' });
});
test('aviso de vida: con cambios en dos lotes, el aviso va solo en el ultimo', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-15' });
  p.deps.reloj = DE_DIA;
  conExistencias(p, Array.from({ length: 501 }, (_, i) => existencia(i + 1)));
  await ejecutar(p.archivo, AVISO, p.deps);
  assert.deepEqual(mandadas(p).map(l => l.length), [500, 1]);
  const conExist = p.lotes.filter(l => l.existencias);
  assert.deepEqual(conExist.map(l => Object.hasOwn(l, 'existencias_comparadas_en')), [false, true]);
});
test('aviso de vida: sin el interruptor ningun lote lo trae y sin cambios no se manda nada', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-15', existencias: { 1: '3.0000' } });
  p.deps.reloj = DE_DIA;
  conExistencias(p, [existencia(1)]);
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.equal(p.lotes.length, 0);
  await ejecutar(p.archivo, { existencias: true, aviso_de_vida: false }, p.deps);
  assert.equal(conAviso(p).length, 0);
});
test('aviso de vida: si la lectura de existencias falla a media vuelta no se manda aviso', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-15' });
  p.deps.reloj = DE_DIA;
  conExistencias(p, []);
  p.fuente.existencias = async cursor => {
    if (cursor === '0') return Array.from({ length: 500 }, (_, i) => existencia(i + 1));
    throw new Error('SICAR_CAIDO');
  };
  await ejecutar(p.archivo, AVISO, p.deps).catch(() => {});
  assert.equal(conAviso(p).length, 0);
});
test('aviso de vida: un pendiente con solo el aviso se descarta con 503 y las ventas siguen', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias: { 1: '3.0000' },
    pendiente: pendienteDe({ existencias_comparadas_en: '2026-10-15T17:55:00.000Z' }) });
  p.deps.reloj = DE_DIA;
  p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
  const fetch = p.deps.fetch;
  p.deps.fetch = async (...args) => Object.hasOwn(JSON.parse(args[1].body), 'existencias_comparadas_en')
    ? { status: 503, json: async () => ({}) } : fetch(...args);
  await ejecutar(p.archivo, {}, p.deps);
  assert.equal(p.lotes.filter(l => l.ventas.length).length, 1, 'las ventas salen en la misma corrida');
  assert.equal((await cargar(p.archivo)).pendiente, null);
});
test('aviso de vida: lleva las existencias omitidas de esa vuelta, o [] si no hubo', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-15', existencias: { 1: '3.0000' } });
  p.deps.reloj = DE_DIA;
  const filas = [existencia(1), existencia(2, '1.12345')];
  conExistencias(p, filas);
  await ejecutar(p.archivo, AVISO, p.deps);
  assert.deepEqual(conAviso(p).map(l => l.existencias_omitidas), [['2']]);
  filas.pop();
  await ejecutar(p.archivo, AVISO, p.deps);
  assert.deepEqual(conAviso(p).map(l => l.existencias_omitidas), [['2'], []]);
});
test('aviso de vida: con mas de 500 omitidas no se manda aviso', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-15' });
  p.deps.reloj = DE_DIA;
  conExistencias(p, Array.from({ length: 501 }, (_, i) => existencia(i + 1, '1.12345')));
  await ejecutar(p.archivo, AVISO, p.deps);
  assert.equal(conAviso(p).length, 0);
});

// ---- Tarea 9 (plan 2026-12-04): vuelta diaria de hoy y altas de artículos en cada corrida ----
const { vueltaPendienteHoy } = require('./corrida');
const A_LAS_9 = () => Date.parse('2026-10-15T15:00:00Z');
test('vueltaPendienteHoy: sin fecha o de otro dia toca; de hoy no', () => {
  assert.equal(vueltaPendienteHoy(null, '2026-10-15'), true);
  assert.equal(vueltaPendienteHoy(undefined, '2026-10-15'), true);
  assert.equal(vueltaPendienteHoy('2026-10-14', '2026-10-15'), true);
  assert.equal(vueltaPendienteHoy('2026-10-13', '2026-10-15'), true);
  assert.equal(vueltaPendienteHoy('2026-10-15', '2026-10-15'), false);
});
test('a las 09:00 con la vuelta de ayer: catalogo, proveedores y existencias completas; la segunda corrida no las repite', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', articulos_dia: '2026-10-14', proveedores_dia: '2026-10-14',
    existencias_dia: '2026-10-14', articulos_ultimo_id: '2', existencias: { 1: '3.0000', 2: '3.0000' } });
  p.deps.reloj = A_LAS_9;
  conArticulos(p, [articulo(1), articulo(2)]);
  conProveedores(p, [proveedor(4)]);
  conExistencias(p, [existencia(1), existencia(2)]);
  const config = { articulos: true, proveedores: true, existencias: true };
  await ejecutar(p.archivo, config, p.deps);
  assert.deepEqual(p.lotes.map(l => l.articulos ? 'articulos' : l.proveedores ? 'proveedores' : l.existencias ? 'existencias' : 'otro'),
    ['articulos', 'proveedores', 'existencias']);
  assert.deepEqual(mandadas(p), [[existencia(1), existencia(2)]]);
  const estado = await cargar(p.archivo);
  for (const lista of ['articulos', 'proveedores', 'existencias']) assert.equal(estado[`${lista}_dia`], '2026-10-15');
  p.lotes.length = 0;
  await ejecutar(p.archivo, config, p.deps);
  assert.equal(p.lotes.length, 0, 'ya hecha hoy');
});
test('altas: articulos 101-110 creados despues del barrido salen en la siguiente corrida antes de la compra 1413', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', articulos_dia: '2026-10-15', articulos_ultimo_id: '100',
    compras_semana: '2026-10-15' });
  p.deps.reloj = DE_DIA;
  const leidos = conArticulos(p, Array.from({ length: 110 }, (_, i) => articulo(i + 1)));
  conCompras(p, [compraSicar(1413)]);
  await ejecutar(p.archivo, { articulos: true, compras: true }, p.deps);
  const orden = p.lotes.map(l => l.articulos ? 'articulos' : l.compras ? 'compras' : 'otro');
  assert.deepEqual(orden.filter(x => x !== 'otro'), ['articulos', 'compras']);
  assert.deepEqual(p.lotes.find(l => l.articulos).articulos.map(a => a.art_id), Array.from({ length: 10 }, (_, i) => String(i + 101)));
  assert.ok(leidos.every(cursor => BigInt(cursor) >= 100n), 'no vuelve a leer el catalogo completo');
  const estado = await cargar(p.archivo);
  assert.equal(estado.articulos_ultimo_id, '110');
  assert.equal(estado.articulos_dia, '2026-10-15');
  p.lotes.length = 0;
  await ejecutar(p.archivo, { articulos: true }, p.deps);
  assert.equal(p.lotes.filter(l => l.articulos).length, 0, 'sin altas nuevas no manda nada');
});
test('altas: al terminar el catalogo diario el maximo queda en el ultimo articulo y no vuelve a cero', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  conArticulos(p, [articulo(1), articulo(7), articulo(30)]);
  await ejecutar(p.archivo, { articulos: true }, p.deps);
  const estado = await cargar(p.archivo);
  assert.equal(estado.articulos_cursor, '0');
  assert.equal(estado.articulos_ultimo_id, '30');
  assert.equal(p.lotes.filter(l => l.articulos).length, 1, 'el barrido ya cubrio las altas: no las repite');
});
test('altas: 1,200 nuevas van en paginas de 500; el maximo solo avanza con ACK y retoma donde quedo', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', articulos_dia: '2026-10-15', articulos_ultimo_id: '0' });
  p.deps.reloj = DE_DIA;
  conArticulos(p, Array.from({ length: 1200 }, (_, i) => articulo(i + 1)));
  const fetch = p.deps.fetch;
  let n = 0;
  p.deps.fetch = async (...args) => {
    if (JSON.parse(args[1].body).articulos && ++n === 2) return { status: 503, json: async () => ({}) };
    return fetch(...args);
  };
  await ejecutar(p.archivo, { articulos: true }, { ...p.deps, intentos: 1 });
  let estado = await cargar(p.archivo);
  assert.equal(estado.articulos_ultimo_id, '500', 'la pagina sin ACK no mueve el maximo');
  assert.ok(estado.pendiente);
  p.deps.fetch = fetch;
  await ejecutar(p.archivo, { articulos: true }, p.deps);
  estado = await cargar(p.archivo);
  assert.equal(estado.articulos_ultimo_id, '1200');
  assert.equal(estado.pendiente, null);
  const ids = p.lotes.filter(l => l.articulos).flatMap(l => l.articulos.map(a => a.art_id));
  assert.equal(new Set(ids).size, 1200);
});
test('altas: rechazo 422 detiene sin mover el maximo', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', articulos_dia: '2026-10-15', articulos_ultimo_id: '5' });
  p.deps.reloj = DE_DIA;
  conArticulos(p, [articulo(6)]);
  p.deps.fetch = async () => ({ status: 422, json: async () => ({ codigo: 'DATOS_INVALIDOS' }) });
  await assert.rejects(ejecutar(p.archivo, { articulos: true }, p.deps), /HTTP_422/);
  assert.equal((await cargar(p.archivo)).articulos_ultimo_id, '5');
});
test('altas: un id enorme se compara sin perder precision', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', articulos_dia: '2026-10-15',
    articulos_ultimo_id: '9007199254740993' });
  p.deps.reloj = DE_DIA;
  conArticulos(p, [articulo('9007199254740993'), articulo('9007199254740994')]);
  await ejecutar(p.archivo, { articulos: true }, p.deps);
  assert.deepEqual(p.lotes.flatMap(l => (l.articulos ?? []).map(a => a.art_id)), ['9007199254740994']);
  assert.equal((await cargar(p.archivo)).articulos_ultimo_id, '9007199254740994');
});
test('altas: una rara se registra y no detiene; el maximo la pasa y el barrido diario la vuelve a intentar', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', articulos_dia: '2026-10-15', articulos_ultimo_id: '10' });
  p.deps.reloj = DE_DIA;
  const filas = [articulo(11), { ...articulo(12), descripcion: '  ' }];
  conArticulos(p, filas);
  await ejecutar(p.archivo, { articulos: true }, p.deps);
  assert.ok(p.mensajes.includes('ARTICULO_OMITIDO'));
  assert.deepEqual(p.lotes.flatMap(l => (l.articulos ?? []).map(a => a.art_id)), ['11']);
  assert.equal((await cargar(p.archivo)).articulos_ultimo_id, '12');
});
test('altas: con el catalogo apagado o sin columnas no se leen', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', articulos_dia: '2026-10-15', articulos_ultimo_id: '1' });
  p.fuente.articulos = async () => assert.fail('No debe consultar');
  await ejecutar(p.archivo, {}, p.deps);
  p.fuente.articulosDisponibles = false;
  await ejecutar(p.archivo, { articulos: true }, p.deps);
  assert.ok(p.lotes.every(l => !Object.hasOwn(l, 'articulos')));
});
test('altas: una corrida fallida del catalogo diario no marca el dia', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', articulos_dia: '2026-10-14' });
  p.deps.reloj = DE_DIA;
  conArticulos(p, [articulo(1)]);
  p.deps.fetch = async () => ({ status: 503, json: async () => ({}) });
  await ejecutar(p.archivo, { articulos: true }, { ...p.deps, intentos: 1 });
  const estado = await cargar(p.archivo);
  assert.equal(estado.articulos_dia, '2026-10-14');
  assert.equal(estado.articulos_ultimo_id, '0');
});

// ---- Tarea 11 (plan 2026-12-04): negociacion de costos, cambios de costo, marcador de vuelta completa ----
const { huellaCosto } = require('./formato');
const VERSION = require('./package.json').version;
const IVA = { imp_id: '1', tasa: '16.000000', tras: 1, status: 1, tipoFactor: 'Tasa' };
const conCosto = (n, valor = '3.0000', prom = '100.000', ultima = '110.000', impuestos = [IVA]) =>
  ({ art_id: String(n), existencia: valor, preCompraProm: prom, precioCompra: ultima, impuestos });
const costoDe = (prom = '100.000', ultima = '110.000', impuestos = [IVA]) => ({ estado: 'disponible', pre_compra_prom: prom,
  precio_compra: ultima, impuestos: impuestos === null ? null : impuestos.map(i => ({ imp_id: i.imp_id, tasa: i.tasa, tras: i.tras,
    status: i.status, tipo_factor: i.tipoFactor })) });
// Servidor nuevo: anuncia la capacidad en el GET de estado y acepta lotes como el falso de siempre.
function servidorNuevo(p, { capacidades = ['inventario_costos_v1'] } = {}) {
  const anterior = p.deps.fetch;
  const gets = [];
  p.deps.fetch = async (url, opciones) => {
    if (opciones.method === 'GET') { gets.push(url); return { status: 200, json: async () => ({ schema_version: 1, capacidades }) }; }
    return anterior(url, opciones);
  };
  return gets;
}
function conCostos(p, filas) {
  const leidos = conExistencias(p, filas);
  p.fuente.costosDisponibles = true;
  const leer = p.fuente.existencias;
  const opciones = [];
  p.fuente.existencias = async (cursor, limite, extra) => { opciones.push(extra); return leer(cursor, limite); };
  return { leidos, opciones };
}
const lotesExistencias = p => p.lotes.filter(l => l.existencias);
test('costos: servidor viejo (sin capacidad) recibe exactamente el sobre de antes y no se piden costos a SICAR', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  const { opciones } = conCostos(p, [conCosto(1)]);
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.deepEqual(mandadas(p), [[{ art_id: '1', existencia: '3.0000' }]]);
  assert.ok(p.lotes.every(l => !Object.hasOwn(l, 'inventario_agente')));
  assert.ok(opciones.every(o => !o?.costos));
  assert.deepEqual((await cargar(p.archivo)).existencias_costos, {});
});
test('costos: servidor nuevo, primera vez manda el costo de todas, con version y marcador en el ultimo lote', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-15', existencias: { 1: '3.0000', 2: '-1.0000' } });
  p.deps.reloj = DE_DIA;
  const gets = servidorNuevo(p);
  const { opciones } = conCostos(p, [conCosto(1), conCosto(2, '-1.0000', '0.000', '0.000', [])]);
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.equal(gets.length, 1);
  assert.ok(gets[0].endsWith('/api/integraciones/sicar/v1/estado'));
  assert.ok(opciones.every(o => o?.costos === true));
  assert.deepEqual(mandadas(p), [[{ art_id: '1', existencia: '3.0000', costo: costoDe() },
    { art_id: '2', existencia: '-1.0000', costo: costoDe('0.000', '0.000', []) }]], 'cantidades iguales: el costo nuevo igual sale');
  const [lote] = lotesExistencias(p);
  assert.deepEqual(lote.inventario_agente, { version: VERSION }, 'sin vuelta completa no hay marcador');
  const estado = await cargar(p.archivo);
  assert.deepEqual(estado.existencias_costos, { 1: huellaCosto(costoDe()), 2: huellaCosto(costoDe('0.000', '0.000', [])) });
});
test('costos: mismo costo y cantidad no se repite; cambio de costo, impuesto o estado si, aunque la cantidad no cambie', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-15' });
  p.deps.reloj = DE_DIA;
  servidorNuevo(p);
  const filas = [conCosto(1), conCosto(2), conCosto(3)];
  conCostos(p, filas);
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  p.lotes.length = 0;
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.equal(p.lotes.length, 0, 'nada cambio: no gasta envio');
  filas[0] = conCosto(1, '3.0000', '101.000');
  filas[1] = conCosto(2, '3.0000', '100.000', '110.000', [IVA, { ...IVA, imp_id: '6', tasa: '8.000000' }]);
  filas[2] = conCosto(3, '3.0000', '-5.000');
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.deepEqual(mandadas(p).flat().map(e => [e.art_id, e.existencia, e.costo.estado]),
    [['1', '3.0000', 'disponible'], ['2', '3.0000', 'disponible'], ['3', '3.0000', 'invalido']]);
  assert.ok(p.mensajes.includes('COSTO_INVALIDO'));
  p.lotes.length = 0;
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.equal(p.lotes.length, 0);
});
test('costos: la huella solo avanza con ACK; si el lote falla la siguiente corrida lo vuelve a mandar', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-15', existencias: { 1: '3.0000' } });
  p.deps.reloj = DE_DIA;
  servidorNuevo(p);
  conCostos(p, [conCosto(1)]);
  const fetch = p.deps.fetch;
  p.deps.fetch = async (url, o) => (o.method !== 'GET' ? { status: 503, json: async () => ({}) } : fetch(url, o));
  await ejecutar(p.archivo, { existencias: true }, { ...p.deps, intentos: 1 });
  let estado = await cargar(p.archivo);
  assert.deepEqual(estado.existencias_costos, {});
  assert.ok(estado.pendiente);
  p.deps.fetch = fetch;
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  estado = await cargar(p.archivo);
  assert.deepEqual(estado.existencias_costos, { 1: huellaCosto(costoDe()) });
  assert.equal(estado.pendiente, null);
});
test('marcador: vuelta completa de 1,200 en 3 lotes; solo el ultimo lo trae, con articulos = no nulas (ceros y negativas)', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-14',
    existencias: { 5000: '1.0000' } });
  let ahora = DE_DIA();
  p.deps.reloj = () => (ahora += 1000);
  servidorNuevo(p);
  const filas = Array.from({ length: 1200 }, (_, i) => conCosto(i + 1, i % 3 === 0 ? '0.0000' : i % 3 === 1 ? '-2.0000' : '4.0000'));
  conCostos(p, filas);
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  const lotes = lotesExistencias(p);
  assert.deepEqual(lotes.map(l => l.existencias.length), [500, 500, 201]);
  assert.ok(lotes.slice(0, -1).every(l => !l.inventario_agente.recorrido_completo));
  const ultimo = lotes.at(-1);
  const r = ultimo.inventario_agente.recorrido_completo;
  assert.equal(r.articulos, 1200, 'la baja (null) no cuenta');
  assert.deepEqual(ultimo.existencias.at(-1), { art_id: '5000', existencia: null });
  assert.ok(Date.parse(r.iniciado_en) <= Date.parse(lotes[0].captured_at), 'empezo antes del primer lote');
  assert.ok(Date.parse(r.iniciado_en) <= Date.parse(ultimo.captured_at));
  assert.match(r.iniciado_en, /Z$/);
  const estado = await cargar(p.archivo);
  assert.equal(estado.existencias_dia, '2026-10-15');
  assert.equal(Object.keys(estado.existencias_costos).length, 1200);
  assert.equal(Object.hasOwn(estado.existencias_costos, '5000'), false);
});
test('marcador: vuelta que termina justo en pagina llena va en un lote con existencias []', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-14' });
  p.deps.reloj = DE_DIA;
  servidorNuevo(p);
  conCostos(p, Array.from({ length: 500 }, (_, i) => conCosto(i + 1)));
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  const lotes = lotesExistencias(p);
  const marcados = lotes.filter(l => l.inventario_agente?.recorrido_completo);
  assert.equal(marcados.length, 1);
  assert.equal(marcados[0], lotes.at(-1));
  assert.equal(marcados[0].inventario_agente.recorrido_completo.articulos, 500);
  assert.ok(Array.isArray(marcados[0].existencias));
});
test('marcador: con una existencia omitida por formato, sin vuelta completa o con servidor viejo, no se manda', async t => {
  const omitida = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-14' });
  omitida.deps.reloj = DE_DIA;
  servidorNuevo(omitida);
  conCostos(omitida, [conCosto(1), conCosto(2, '1.12345')]);
  await ejecutar(omitida.archivo, { existencias: true }, omitida.deps);
  assert.ok(lotesExistencias(omitida).length);
  assert.ok(lotesExistencias(omitida).every(l => !l.inventario_agente?.recorrido_completo));
  const parcial = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-15', existencias: { 1: '1.0000' } });
  parcial.deps.reloj = DE_DIA;
  servidorNuevo(parcial);
  conCostos(parcial, [conCosto(1), conCosto(2)]);
  await ejecutar(parcial.archivo, { existencias: true }, parcial.deps);
  assert.ok(lotesExistencias(parcial).every(l => !l.inventario_agente?.recorrido_completo), 'solo cambios: no es vuelta completa');
  const viejo = await preparar(t, { ...inicial(), fase: 'incremental' });
  viejo.deps.reloj = DE_DIA;
  conCostos(viejo, [conCosto(1)]);
  await ejecutar(viejo.archivo, { existencias: true }, viejo.deps);
  assert.ok(lotesExistencias(viejo).every(l => !Object.hasOwn(l, 'inventario_agente')));
});
test('marcador: si una pagina falla a media vuelta no se manda y el dia no se marca', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-14' });
  p.deps.reloj = DE_DIA;
  servidorNuevo(p);
  conCostos(p, Array.from({ length: 700 }, (_, i) => conCosto(i + 1)));
  const leer = p.fuente.existencias;
  p.fuente.existencias = async (cursor, limite, extra) => { if (cursor !== '0') throw new Error('MYSQL_CAIDO'); return leer(cursor, limite, extra); };
  await assert.rejects(ejecutar(p.archivo, { existencias: true }, p.deps), /MYSQL_CAIDO/);
  assert.equal(p.lotes.length, 0);
  assert.equal((await cargar(p.archivo)).existencias_dia, '2026-10-14');
});
test('marcador: un lote de la vuelta que no llega corta la vuelta; la siguiente corrida rehace la vuelta con marcador nuevo', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-14' });
  let ahora = DE_DIA();
  p.deps.reloj = () => (ahora += 1000);
  servidorNuevo(p);
  conCostos(p, Array.from({ length: 700 }, (_, i) => conCosto(i + 1)));
  const fetch = p.deps.fetch;
  let n = 0;
  p.deps.fetch = async (url, o) => (o.method !== 'GET' && JSON.parse(o.body).existencias && ++n === 2
    ? { status: 503, json: async () => ({}) } : fetch(url, o));
  await ejecutar(p.archivo, { existencias: true }, { ...p.deps, intentos: 1 });
  assert.ok(lotesExistencias(p).every(l => !l.inventario_agente.recorrido_completo));
  p.lotes.length = 0;
  p.deps.fetch = async (url, o) => (o.method !== 'GET' ? { status: 503, json: async () => ({}) } : fetch(url, o));
  await ejecutar(p.archivo, { existencias: true }, { ...p.deps, intentos: 1 });
  assert.ok(p.mensajes.includes('EXISTENCIAS_DESCARTADAS'));
  p.deps.fetch = fetch;
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  const lotes = lotesExistencias(p).slice(-2);
  assert.deepEqual(lotes.map(l => l.existencias.length), [500, 200]);
  assert.equal(lotes[0].inventario_agente.recorrido_completo, undefined);
  assert.equal(lotes[1].inventario_agente.recorrido_completo.articulos, 700);
  assert.equal((await cargar(p.archivo)).existencias_dia, '2026-10-15');
});
test('costos: GET de estado caido, 404 o en mantenimiento: sobre legado y la sincronizacion sigue', async t => {
  for (const respuesta of [null, { status: 404 }, { status: 405 }, { status: 503 }, { status: 500 }, { status: 200, datos: { capacidades: 'x' } }]) {
    const p = await preparar(t, { ...inicial(), fase: 'incremental' });
    p.deps.reloj = DE_DIA;
    conCostos(p, [conCosto(1)]);
    p.fuente.ventas = async cursor => cursor === '0' ? { filas: [v], clientes: [c], detalles: [d] } : vacia();
    const fetch = p.deps.fetch;
    p.deps.fetch = async (url, o) => {
      if (o.method !== 'GET') return fetch(url, o);
      if (!respuesta) throw new Error('red');
      return { status: respuesta.status, json: async () => respuesta.datos ?? {} };
    };
    await ejecutar(p.archivo, { existencias: true }, p.deps);
    assert.deepEqual(mandadas(p), [[{ art_id: '1', existencia: '3.0000' }]], JSON.stringify(respuesta));
    assert.equal(p.lotes.filter(l => l.ventas.length).length, 1);
    assert.equal((await cargar(p.archivo)).detenido, null);
  }
});
test('costos: el GET respeta el ritmo compartido de 6 s con los lotes', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-15' });
  const instante = DE_DIA();
  p.deps.reloj = () => instante;
  servidorNuevo(p);
  conCostos(p, [conCosto(1)]);
  await guardar(p.archivo, { ...(await cargar(p.archivo)), ultimo_envio: instante - 1000 });
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.deepEqual(p.pausas.filter(ms => ms >= 5000).slice(0, 2), [5000, 6000], 'el GET espera su turno y el lote espera al GET');
});
test('costos: sin columnas de costo con servidor nuevo manda sin_columnas y la existencia', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-15' });
  p.deps.reloj = DE_DIA;
  servidorNuevo(p);
  conExistencias(p, [existencia(1)]);
  p.fuente.costosDisponibles = false;
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.deepEqual(mandadas(p), [[{ art_id: '1', existencia: '3.0000',
    costo: { estado: 'sin_columnas', pre_compra_prom: null, precio_compra: null, impuestos: null } }]]);
  assert.ok(p.mensajes.includes('COSTOS_SIN_COLUMNAS'));
});
test('costos: una baja borra su huella; si vuelve a ser vigente se manda con su costo', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-15' });
  p.deps.reloj = DE_DIA;
  servidorNuevo(p);
  const filas = [conCosto(1), conCosto(2)];
  conCostos(p, filas);
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  filas.pop();
  p.lotes.length = 0;
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.deepEqual(mandadas(p), [[{ art_id: '2', existencia: null }]], 'la baja nunca lleva costo');
  assert.deepEqual(Object.keys((await cargar(p.archivo)).existencias_costos), ['1']);
  filas.push(conCosto(2));
  p.lotes.length = 0;
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.deepEqual(mandadas(p), [[{ art_id: '2', existencia: '3.0000', costo: costoDe() }]]);
});
test('costos: logs sin importes', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental' });
  p.deps.reloj = DE_DIA;
  servidorNuevo(p);
  conCostos(p, [conCosto(1, '3.0000', '-777.123')]);
  const { registrar } = require('./estado');
  const lineas = [];
  p.deps.log = registrar(x => lineas.push(x));
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.ok(lineas.includes('COSTO_INVALIDO art_id=1 codigo=COSTO_INVALIDO'), JSON.stringify(lineas));
  assert.ok(lineas.every(x => !x.includes('777') && !x.includes('110.000')));
});

// ---- Revisión 2026-12-10, hallazgo ALTO: un rechazo ambiguo de costos no debe bloquear cortes, traspasos ni compras ----
test('rechazo persistente de costos con capacidad anunciada: ventas, cortes y compras llegan en cada corrida, sin duplicar', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-15', compras_semana: '2026-10-15' });
  p.deps.reloj = DE_DIA;
  const ventas = [], cortes = [], compras = [], cajeros = [];
  p.fuente.tope = async () => String(ventas.length ? ventas.at(-1).ven_id : 0);
  p.fuente.ventas = async (cursor, tope) => {
    const filas = ventas.filter(x => BigInt(x.ven_id) > BigInt(cursor) && BigInt(x.ven_id) <= BigInt(tope));
    return { filas, clientes: [c], detalles: filas.map(x => ({ ...d, ven_id: x.ven_id })) };
  };
  conCortes(p, { cortes, cajeros });
  conCompras(p, compras);
  const filas = [conCosto(1)];
  conCostos(p, filas);
  const aceptados = [];
  const fetch = p.deps.fetch;
  let gets = 0;
  p.deps.fetch = async (url, o) => {
    if (o.method === 'GET') { gets++; return { status: 200, json: async () => ({ capacidades: ['inventario_costos_v1'] }) }; }
    const lote = JSON.parse(o.body);
    if (lote.inventario_agente !== undefined || (lote.existencias || []).some(e => e.costo)) {
      return { status: 400, json: async () => ({ codigo: 'PROPIEDAD_NO_DECLARADA' }) };
    }
    aceptados.push(lote);
    return fetch(url, o);
  };
  for (let corrida = 1; corrida <= 3; corrida++) {
    ventas.push({ ...v, ven_id: String(100 + corrida), status: 1 });
    cortes.push(corteDe(corrida));
    cajeros.push(cerroDe(corrida));
    compras.push(compraSicar(1410 + corrida));
    filas[0] = conCosto(1, `${corrida}.0000`);
    const antes = gets;
    await ejecutar(p.archivo, { existencias: true, cortes: true, compras: true }, p.deps);
    assert.equal(gets - antes, 2, 'una negociacion y una confirmacion del rechazo; sin bucle');
    const estado = await cargar(p.archivo);
    assert.equal(estado.detenido, null);
    assert.equal(estado.pendiente, null, `corrida ${corrida}`);
    assert.deepEqual(estado.existencias_costos, {}, 'costos sin confirmar: se reintentan en la siguiente corrida');
    assert.equal(estado.existencias[1], `${corrida}.0000`);
  }
  const ids = campo => aceptados.flatMap(l => (l[campo] ?? []).map(x => x.ven_id ?? x.cor_id ?? x.com_id));
  assert.deepEqual(ids('ventas'), ['101', '102', '103']);
  assert.deepEqual(ids('cortes'), ['1', '2', '3']);
  assert.deepEqual(ids('compras'), ['1411', '1412', '1413']);
  const secuencias = aceptados.map(l => BigInt(l.sequence));
  assert.ok(secuencias.every((s, i) => i === 0 || s === secuencias[i - 1] + 1n), secuencias.join(','));
  assert.ok(p.mensajes.includes('COSTOS_RECHAZADOS'));
});

// ---- Revisión 2026-12-10, hallazgo MEDIO: artículo reactivado durante el barrido ----
test('baja falsa: un articulo que se reactiva cuando el cursor ya lo paso no se manda como baja ni hay marcador', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-14',
    existencias: { 1: '3.0000', 2: '3.0000' } });
  p.deps.reloj = DE_DIA;
  servidorNuevo(p);
  const filas = [conCosto(2)];
  conCostos(p, filas);
  const leer = p.fuente.existencias;
  const ids = [];
  p.fuente.existencias = async (cursor, limite, extra) => {
    const r = await leer(cursor, limite, extra);
    if (cursor === '0') filas.unshift(conCosto(1));
    return r;
  };
  const recomprobar = p.fuente.existenciasIds;
  p.fuente.existenciasIds = async lista => { ids.push(...lista); return recomprobar(lista); };
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.deepEqual(ids, ['1']);
  const mandadasAhora = mandadas(p).flat();
  assert.equal(mandadasAhora.some(e => e.art_id === '1' && e.existencia === null), false, 'no hay baja falsa');
  assert.ok(lotesExistencias(p).every(l => !l.inventario_agente?.recorrido_completo), 'sin marcador esta vuelta');
  assert.ok(p.mensajes.includes('BAJA_REACTIVADA'));
  const estado = await cargar(p.archivo);
  assert.equal(estado.existencias[1], '?', 'se reenvia en la siguiente corrida');
  p.lotes.length = 0;
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.deepEqual(mandadas(p).flat().map(e => [e.art_id, e.existencia]), [['1', '3.0000']]);
});
test('baja verdadera: la recomprobacion la confirma y la vuelta lleva marcador', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-14',
    existencias: { 1: '3.0000', 2: '3.0000' } });
  p.deps.reloj = DE_DIA;
  servidorNuevo(p);
  conCostos(p, [conCosto(2)]);
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.deepEqual(mandadas(p).flat().map(e => [e.art_id, e.existencia]), [['2', '3.0000'], ['1', null]]);
  assert.equal(lotesExistencias(p).at(-1).inventario_agente.recorrido_completo.articulos, 1);
});

// ---- Re-revisión 2026-12-10, hallazgo ALTO: una página posterior confirmaba costos rechazados en páginas anteriores ----
test('rechazo de costos en la pagina 1 de 501: la pagina 2 va sin costos, nada de la 1 queda confirmado y se reenvia', async t => {
  const p = await preparar(t, { ...inicial(), fase: 'incremental', existencias_dia: '2026-10-14' });
  p.deps.reloj = DE_DIA;
  const gets = servidorNuevo(p);
  const filas = Array.from({ length: 501 }, (_, i) => conCosto(i + 1));
  conCostos(p, filas);
  const fetch = p.deps.fetch;
  let rechazos = 0;
  p.deps.fetch = async (url, o) => {
    // Respuestas mixtas: el primer lote con costos se rechaza; después el servidor acepta todo (con o sin costos).
    if (o.method !== 'GET' && rechazos === 0) {
      const lote = JSON.parse(o.body);
      if (lote.inventario_agente !== undefined || (lote.existencias || []).some(e => e.costo)) {
        rechazos++;
        return { status: 400, json: async () => ({ codigo: 'PROPIEDAD_NO_DECLARADA' }) };
      }
    }
    return fetch(url, o);
  };
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.equal(rechazos, 1);
  const lotes = lotesExistencias(p);
  assert.equal(lotes.length, 2, 'las dos paginas llegan');
  assert.ok(lotes.every(l => l.inventario_agente === undefined), 'con costos apagados no viaja inventario_agente ni marcador');
  assert.ok(lotes.every(l => l.existencias.every(e => e.costo === undefined)), 'la pagina 2 ya va en formato 1.0.0');
  assert.ok(p.mensajes.includes('VUELTA_SIN_MARCA'));
  assert.equal(p.mensajes.includes('VUELTA_COMPLETA_MANDADA'), false);
  let estado = await cargar(p.archivo);
  assert.equal(estado.pendiente, null);
  assert.equal(Object.keys(estado.existencias).length, 501);
  assert.deepEqual(estado.existencias_costos, {}, 'ninguna huella de costo de la pagina 1 (ni de la 2) queda confirmada');
  // Siguiente corrida: el servidor ya acepta costos; se reenvían los 501 costos que nunca se confirmaron.
  p.lotes.length = 0;
  const antes = gets.length;
  await ejecutar(p.archivo, { existencias: true }, p.deps);
  assert.equal(gets.length - antes, 1);
  const reenviadas = lotesExistencias(p).flatMap(l => l.existencias);
  assert.equal(reenviadas.length, 501);
  assert.ok(reenviadas.every(e => e.costo), 'cada articulo vuelve a mandar su costo');
  estado = await cargar(p.archivo);
  assert.equal(Object.keys(estado.existencias_costos).length, 501);
});
