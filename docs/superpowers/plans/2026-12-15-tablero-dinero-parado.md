# Tablero del Negocio — Dinero parado en inventario: plan de implementación

> **Para quien ejecute:** REQUIRED SUB-SKILL: usar superpowers:subagent-driven-development (recomendado) o
> superpowers:executing-plans, tarea por tarea. Los pasos usan casillas (`- [ ]`). Prueba ROJA antes de implementar, siempre.

**Goal:** mostrar por tienda y en total cuánto dinero, a costo con IVA, lleva 90–179, 180–364 y 365+ días sin moverse, y
qué artículos son, sin inflar la cifra con mercancía recién llegada, sin valuar en $0 lo que no tiene costo y sin decir
«365 días» donde la historia cargada no alcanza.

**Architecture:** cálculo al consultar, sin tablas nuevas. Un módulo puro `backend/tableroParado.js` toma, por tienda, la
base de inventario de fase 2 (`leerBaseInventario` + `valuarArticulo`, misma valuación con IVA), una sola consulta SQL que
devuelve por artículo con existencia > 0 la fecha de su última venta de cliente, venta de mostrador, salida interna, compra y
traspaso de entrada (subconsultas correlacionadas sobre los índices `(sucursal_id, art_id)` existentes), y el arranque de la
historia de la tienda. La frescura sale de `resumirInventario` de fase 2 sin tocarla. Dos rutas de solo lectura junto a las
de inventario y una sección nueva en la pantalla del Tablero con su CSV.

**Tech Stack:** Node.js/CommonJS, Express, better-sqlite3, `node:test` + `node:assert/strict`; React, Tailwind, exportador
CSV existente (`src/reportes/exportarCSV`). Sin dependencias nuevas.

**Spec:** `docs/superpowers/specs/2026-12-15-tablero-dinero-parado-design.md` (APROBADO por Victor 2026-12-15, incluidas
las decisiones §5: camino B, internas como movimiento, «provisional» opción B). No se reabren.

**Base verificada:** `feature/tablero-parado`, HEAD `e56109b` (base `aa4d661` = master = producción), árbol limpio antes
de crear este archivo. Este despacho solo redacta el plan.

---

## Hallazgos verificados en el código (antes de planear)

- **H1 — Todas las fechas SICAR ya son locales.** `sicarIngesta.js:29-36`: `fecha_local` de ventas/mostrador, `fecha` de
  compras y `fecha_aplicado` de traspasos son `AAAA-MM-DDTHH:MM:SS` sin zona (hora de la tienda); `fecha` de traspaso es
  `AAAA-MM-DD` (`:220`). El día local es `SUBSTR(x,1,10)`: no hay conversión de zona salvo «hoy» = `fechaLocal(ahora)`.
- **H2 — Valuación reutilizable tal cual.** `valuarArticulo(fila, criterio)` (`tableroInventario.js:75-89`) ya da
  `estado` (`valuado|sin_costo|iva_pendiente|cero|negativo`), `valor_centavos` y `unitario_centavos` sobre las filas de
  `leerBaseInventario(sucursalId)` (`sicarInventarioRepositorio.js:135-146,224`), que traen `clave`, `descripcion`,
  `departamento`. No se reescribe nada de fase 2.
- **H3 — Frescura de fase 2 reutilizable sin heredar su «valuado».** `resumirInventario` devuelve por tienda
  `motivos` (incluye `recorrido_incompleto`) y `frescura.vieja`. Se leen solo esas dos señales; `estado`/`total_centavos`
  de fase 2 se ignoran a propósito (spec §6.3 opción B: un artículo sin costo que no está parado no vuelve provisional la cifra).
- **H4 — `NO_INTERNA(alias)`** (`sicarVentaReal.js:3-11`) se reutiliza para separar venta de salida interna. Mostrador no
  tiene `cli_id`: nunca es interna.
- **H5 — Arranque del mostrador.** `contextoTienda` (`tableroVentas.js:66-74`) ya calcula `primeraMostrador` = día 1 del mes
  de la primera venta de mostrador, pero **no está exportado** (`tableroVentas.js:449-452`). Se exporta (cambio de una línea)
  para cumplir spec §7 «reutilizar lo que fase 3 ya calcula».
- **H6 — Traspasos.** `movimientos.js` usa `sicar_sucursales_mapa` para traducir `suc_destino`, `estado='recibido'` y
  `fecha_aplicado || fecha`. Aquí además se exige `sicar_traspasos.sucursal_id = tienda` (spec §6.1). Índice de punta
  `sicar_traspasos_punta (folio, suc_origen, suc_destino)` sirve para contar los no ubicados.
- **H7 — Rutas.** Inventario y ventas se registran dentro de `if (repoSicar)` (`server.js:754-765`); fuera de ese bloque un
  503 atrapa `/api/tablero-negocio`. La ruta nueva va en el mismo bloque, con `conexionSqlite` y `repoSicar.inventario`.
- **H8 — `pesosPlanos`** (`src/tablero-negocio/utilInventario.js:32`) no está exportado; el CSV nuevo lo necesita: se exporta.

---

## Global Constraints

Citas de `CLAUDE.md` / `AGENTS.md` y del spec:

- **No agregar dependencias.** Pruebas con `node --test`.
- **Líneas ≤ 200 caracteres** en `.js`/`.jsx` de `src/` y `backend/`. Ni una. `className` largo → constante.
- **No `git add .`** Staging por rutas explícitas. **No push, merge ni rebase** (Victor).
- **Mensajes de commit sin acentos.** En código e interfaz, acentos sí, en UTF-8 sin mojibake («días», «Yajalón», «Dinero parado»).
- **Fechas solas:** `fechaLocal()` de `backend/fechas.js`, zona `America/Mexico_City`. Marcas completas: ISO UTC.
- «Costo **con IVA**, el mismo criterio y la misma función de valuación que fase 2. Costo cero = faltante (regla de fase 2), no $0.»
- «Permiso `ver_tablero_negocio` + alcance global, igual que las otras secciones.» **Sin permiso nuevo** (no se toca
  `permisosCatalogo.js`).
- «Sin tablas nuevas salvo que el constructor demuestre que hace falta (preferido: cálculo al consultar).» Este plan no crea tablas ni índices.
- «la consulta debe resolver con índices, sin cargar toda la historia de ventas en memoria».
- «El módulo **solo lee**»: ninguna escritura a precios, catálogo, existencias ni altas.
- Dinero en centavos enteros (BigInt); por HTTP como texto de centavos o `null`, nunca `0` inventado.
- **Banderas obligatorias en Windows:** `node --preserve-symlinks --preserve-symlinks-main --test <archivo>`. En PowerShell 5
  no hay `&&`: `Push-Location backend`, comando, `Pop-Location`.
- **No correr la suite completa desde el worktree.** Suite completa y commits: Claude.
- Pruebas con SQLite `:memory:` y `prepararDB(t)` local (patrón `tableroVentas.test.js:15-60`); HTTP contra el servidor real
  en puerto efímero (patrón `tableroInventarioRutas.test.js`). No inventar exports de `testHelpers.js`.
- «Si te topas con una decisión de negocio que no está en el spec, en el plan ni en tu contrato: detente y repórtalo.»

## Review Focus

| Riesgo (anti-metas del spec §2 primero) | Prueba que lo fija |
| --- | --- |
| Mercancía recién llegada sale como «parada más de un año» (compra o traspaso recibido nuevos sobre una venta vieja) | T2 `compra y traspaso recibidos reinician el reloj`: A7 venta 2025-03-01 + compra 2026-12-01 y A8 venta 2025-03-01 + traspaso aplicado 2026-11-21 → ninguno aparece. Compra cancelada o con cantidad `0.0000` NO reinicia. |
| Artículo sin costo valuado en $0 en silencio, o total incompleto visto como definitivo | T2 `sin costo cuenta pero no suma`: A10 en grupo 365 con `valor_centavos: null`, grupo `articulos_sin_costo: 1`, tienda `provisional` con `sin_costo: 1`; T3 `total global provisional si una tienda lo es`; T5 `celda sin costo nunca dice $0`. |
| «365 días» con historia corta | T2 `historia corta no llega a 365`: mostrador desde 2026-05-10 → `historia_desde '2026-05-01'`, artículo sin movimiento `al_menos` 228 días en grupo 180, `historia_corta: true`; venta de 2024 anterior a la historia también se rotula «al menos». |
| Traspaso contado con el `art_id` de otro catálogo, o salida de la tienda tomada como entrada | T2 `traspaso solo cuenta la fila del destino`: copia solo del origen no reinicia y suma `traspasos_no_ubicados: 1`; traspaso donde la tienda es origen no reinicia. |
| Opción B rota: un artículo sin costo que SÍ se vende vuelve provisional toda la cifra (o al revés, se esconde frescura) | T3 `sin costo no parado no vuelve provisional`: tienda fresca, un artículo sin costo vendido ayer → `definitivo`; T3 `datos viejos o recorrido incompleto son provisionales`. |

Además: «hoy» en zona de la tienda (T2 `reloj inyectable en zona de la tienda`), consulta con índices (T1
`plan de consulta usa indices`), solo lectura (T4 `consultar no escribe`).

---

## Tareas

Servidor primero (T1–T4), pantalla después (T5–T6), navegador al final (T7). Las firmas son el contrato; los cuerpos los
escribe quien implementa. Cada prueba roja debe fallar por el comportamiento, no por un fixture mal formado.

### Tarea 1 [backend] — Lectura: últimos movimientos por artículo, arranque de historia y traspasos no ubicados

**Files:** crear `backend/tableroParado.js`, `backend/tableroParado.test.js`; modificar `backend/tableroVentas.js`
(solo agregar `contextoTienda` a `module.exports`).

**Interfaces:**
- Consumes: `NO_INTERNA(alias)` de `./sicarVentaReal`; `contextoTienda(sqlite, sucursalId, ahora)` de `./tableroVentas`
  (usa solo `.primeraMostrador`, `'AAAA-MM-01T00:00:00'` o null).
- Produces:
  - `SQL_MOVIMIENTOS` (texto exportado): parámetro `@suc`; una fila por `sicar_existencias e` con `e.sucursal_id=@suc AND
    e.existencia_diezmilesimas > 0`; columnas `art_id, venta_cliente, venta_mostrador, interna, compra, traspaso` (cada una
    `'AAAA-MM-DD'` o null), cada una como subconsulta `MAX(SUBSTR(fecha,1,10))` correlacionada por `(sucursal_id, art_id)`.
    Alias fijos: `d` (`sicar_detalles`) + `v`, `dm` (`sicar_detalles_mostrador`) + `vm`, `cd` (`sicar_compras_detalle`) +
    `c`, `td` (`sicar_traspasos_detalle`) + `t` + `m` (`sicar_sucursales_mapa`).
  - `leerMovimientos(sqlite, sucursalId): Map<art_id, { venta_cliente, venta_mostrador, interna, compra, traspaso }>`.
  - `historiaDesde(sqlite, sucursalId, ahora): string | null` — `'AAAA-MM-DD'`, la MÁS RECIENTE entre los arranques que la
    tienda tiene: `MIN(fecha_local)` de `sicar_ventas` (cualquier estado), `primeraMostrador` de `contextoTienda`,
    `MIN(fecha)` de `sicar_compras`, `MIN(fecha)` de `sicar_traspasos` con `sucursal_id` = tienda; fuentes sin filas se ignoran;
    ninguna fuente → null.
  - `traspasosNoUbicados(sqlite, sucursalId): number` — puntas distintas `(folio, suc_origen, suc_destino)` cuyo
    `suc_destino` traduce a la tienda, con alguna copia de otra `sucursal_id` en estado `enviado` o `recibido`, y **sin**
    ninguna fila con `sucursal_id` = tienda.

Reglas de cada columna (spec §6.1):
- `venta_cliente`: `v.estado='vigente' AND ${NO_INTERNA('v')}`. `interna`: `v.estado='vigente' AND NOT (${NO_INTERNA('v')})`.
- `venta_mostrador`: `vm.estado='vigente'`.
- `compra`: `c.estado='vigente' AND CAST(cd.cantidad AS REAL) > 0`.
- `traspaso`: `t.sucursal_id = e.sucursal_id AND t.estado='recibido' AND m.sucursal_id = e.sucursal_id AND
  CAST(td.cantidad AS REAL) > 0`, fecha `SUBSTR(COALESCE(t.fecha_aplicado, t.fecha),1,10)`, mapa por `m.sicar_sucursal = t.suc_destino`.

- [ ] Escribir en `tableroParado.test.js` un `prepararDB(t)` local con sembradores por SQL directo (copiar estilo de
  `tableroVentas.test.js:15-60`): `tienda`, `articulo`, `existencia(suc, art, diezmilesimas)`, `costo(suc, art, prom, ultima,
  impuestos)` (JSON en `sicar_inventario_costos`, `estado 'disponible'`), `venta(suc, {cli, fecha, estado, detalles})`,
  `mostrador(...)`, `interna(suc, cli)`, `compra(suc, {fecha, estado, detalles:[{art, cantidad}]})`,
  `traspaso(suc, {tra, folio, origen, destino, fecha, aplicado, estado, detalles})`, `mapa(sicarSuc, sucursalId)`, y
  `fresca(suc, ahora, { horas = 0.5 } = {})` que deja `sicar_inventario_agentes` con recorrido completo (iniciado `horas + 1`
  antes, recibido `horas` antes, `recorrido_articulos` = existencias) y confirmaciones de `horas` antes para cada existencia.
- [ ] Escribir `ultimos movimientos por fuente`: art `'1'` con venta cliente `2026-09-16T10:00:00` y venta cliente
  cancelada `2026-12-10T10:00:00` → `venta_cliente '2026-09-16'`; venta de cliente interno `2026-09-01T09:00:00` →
  `interna '2026-09-01'` y no cambia `venta_cliente`; mostrador vigente `2026-10-01T12:00:00` y cancelado `2026-12-01T12:00:00`
  → `venta_mostrador '2026-10-01'`; compra vigente `2026-11-02T08:00:00` cantidad `'2.0000'` → `'2026-11-02'`, compra cancelada
  `2026-12-01T08:00:00` y compra vigente con `'0.0000'` posterior no cuentan; artículo con existencia 0 o −1 no aparece en el Map.
- [ ] Escribir `traspaso solo de la fila del destino`: mapa `'10'→1`, `'60'→6`. Fila propia de 1 (`sucursal_id 1`,
  origen `'60'`, destino `'10'`, `recibido`, fecha `2026-11-20`, aplicado `2026-11-21T09:00:00`) → `traspaso '2026-11-21'`;
  sin `fecha_aplicado` → `'2026-11-20'`; `enviado` o `cancelado` → null; fila propia de 1 donde 1 es ORIGEN (destino `'20'`→2)
  → null. Copia solo del origen (`sucursal_id 6`, folio `'F9'`, destino `'10'`, `recibido`) → no aparece en la tienda 1 y
  `traspasosNoUbicados(sqlite, 1) === 1`; si después existe la fila de 1 para `F9` → `0`.
- [ ] Escribir `arranque de historia`: tienda con venta cliente `2024-01-10T10:00:00`, compra `2023-05-02T10:00:00`,
  traspaso propio `2024-02-01`, mostrador `2025-01-03T11:00:00` → `'2025-01-01'`; con mostrador `2026-05-10T11:00:00` →
  `'2026-05-01'`; tienda sin mostrador ni compras → arranque de ventas de cliente; tienda sin ninguna fuente → `null`.
- [ ] Escribir `plan de consulta usa indices`: `EXPLAIN QUERY PLAN` de `SQL_MOVIMIENTOS` → ningún renglón `detail` cumple
  `/^SCAN (d|dm|cd|td|v|vm|c|t)\b/`, y aparecen `sicar_detalles_articulo`, `sicar_detalles_mostrador_articulo`,
  `sicar_compras_articulo`, `sicar_traspasos_detalle_articulo`.
- [ ] Rojo: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test tableroParado.test.js`
- [ ] Implementar las firmas. Agregar `contextoTienda` al `module.exports` de `tableroVentas.js` sin tocar nada más.
- [ ] Verde: el rojo más `tableroVentas.test.js`.
- [ ] Commit (Claude): `git add backend/tableroParado.js backend/tableroParado.test.js backend/tableroVentas.js`;
  `git commit -m "feat: ultimos movimientos por articulo para dinero parado"`.

### Tarea 2 [backend] — Reloj por artículo y detalle de una tienda

**Files:** modificar `backend/tableroParado.js`, `backend/tableroParado.test.js`.

**Interfaces:**
- Consumes: T1; `valuarArticulo(fila, criterio)`, `CRITERIO_SICAR4` de `./tableroInventario`; `fechaLocal` de `./fechas`.
- Produces:
  - `GRUPOS = Object.freeze([{ clave: '90', desde: 90, hasta: 179 }, { clave: '180', desde: 180, hasta: 364 },
    { clave: '365', desde: 365, hasta: null }])`; `grupoDe(dias): '90' | '180' | '365' | null`.
  - `diasEntre(desde, hasta): number` — días calendario entre dos `'AAAA-MM-DD'` (aritmética UTC de medianoches).
  - `relojArticulo({ mov, historiaDesde, hoy }): { dias_parado, al_menos, ultima_venta, ultimo_movimiento: { tipo, fecha } }`
    - `ultima_venta` = máx(`venta_cliente`, `venta_mostrador`) o null (la interna NO es venta).
    - `ultimo_movimiento` = máx de las cinco; `tipo ∈ 'venta' | 'salida_interna' | 'compra' | 'traspaso_entrada' | null`;
      empate del mismo día se resuelve en ese orden.
    - Sin movimiento, o movimiento anterior a `historiaDesde` → `al_menos: true`, `dias_parado = diasEntre(historiaDesde, hoy)`
      (no se presume más de lo cargado; `ultimo_movimiento` y `ultima_venta` se informan igual). `historiaDesde` null y sin
      movimiento → `dias_parado: null`.
  - `paradoDeTienda({ sqlite, filas, sucursal, ahora, criterio }): TiendaParado` — `filas` = `leerBaseInventario(id)`. Devuelve
    `{ sucursal_id, nombre, historia_desde, historia_corta, traspasos_no_ubicados, grupos: { '90'|'180'|'365': { articulos,
    valor_centavos, articulos_sin_costo } }, total: { articulos, valor_centavos, articulos_sin_costo }, sin_costo, iva_pendiente,
    articulos: [Detalle] }`.
  - `Detalle = { art_id, clave, descripcion, grupo, existencia_diezmilesimas, costo_unitario_centavos | null,
    valor_centavos | null, dias_parado, al_menos, ultima_venta, ultimo_movimiento: { tipo, fecha } }`.
    Solo existencia > 0 y `dias_parado >= 90`. Orden: `valor_centavos` desc (BigInt), sin costo al final; empate por
    `dias_parado` desc y luego `art_id`. `historia_corta = historia_desde !== null && diasEntre(historia_desde, hoy) < 365`.
    `articulos_sin_costo` y `sin_costo`/`iva_pendiente` cuentan artículos PARADOS con `valuarArticulo` en `sin_costo` o
    `iva_pendiente`; cuentan en `articulos`, no suman centavos.

Fixture principal (tienda 1, `ahora = 2026-12-15T18:00:00Z`, hoy `2026-12-15`, historia como en T1 → `'2025-01-01'`, 713
días; costo `pre_compra_prom '100.000'`, IVA 16 Tasa → unitario `'11600'` salvo donde se diga; existencias en piezas):

| Art | Exist. | Movimientos | Esperado |
| --- | --- | --- | --- |
| A1 | 3 | venta 2026-09-16 | grupo 90, 90 días, valor `'34800'` |
| A2 | 1 | venta 2026-09-17 | no aparece (89) |
| A3 | 2 | venta 2026-06-18; compra vigente `0.0000` 2026-12-01 | grupo 180, 180 días, `'23200'` |
| A4 | 1 | venta 2026-06-19; traspaso propio donde 1 es origen 2026-12-01 | grupo 90, 179 días, `'11600'` |
| A5 | 1 | venta 2025-12-15; venta cancelada 2026-12-10 | grupo 365, 365 días, `'11600'` |
| A6 | 1 | venta 2025-12-16; mostrador cancelado 2026-12-01 | grupo 180, 364 días |
| A7 | 5 | venta 2025-03-01; compra 2026-12-01 | no aparece |
| A8 | 1 | venta 2025-03-01; traspaso recibido propio aplicado 2026-11-21 | no aparece |
| A9 | 1 | venta 2026-03-01; interna 2026-09-01 | grupo 90, 105 días, `ultima_venta '2026-03-01'`, movimiento `salida_interna` |
| A10 | 1 | venta 2025-06-01; costo `'0'`/`'0.000'` | grupo 365, `valor_centavos null`, `costo_unitario_centavos null` |
| A11 | 2 | ninguno | grupo 365, `al_menos true`, 713 días, movimiento `{ tipo: null, fecha: null }`, `'23200'` |
| A12 | 1.5 | venta 2026-01-01; costo `'150.125'` | grupo 180, 348 días, unitario `'17415'`, valor `'26122'` |
| A13 | −1 y A14 0 | — | no aparecen |

- [ ] Escribir `grupos y fronteras exactas`: con el fixture, grupo 90 `{ articulos: 3, valor_centavos: '58000',
  articulos_sin_costo: 0 }`; grupo 180 `{ 3, '60922', 0 }`; grupo 365 `{ 3, '34800', 1 }`; total `{ 9, '153722', 1 }`;
  `sin_costo: 1`, `iva_pendiente: 0`; `historia_desde '2025-01-01'`, `historia_corta false`.
- [ ] Escribir `compra y traspaso recibidos reinician el reloj` (A7, A8 ausentes; A3 y A4 presentes con sus días) e
  `interna reinicia sin ser venta` (A9).
- [ ] Escribir `sin costo cuenta pero no suma` (A10) y `orden por valor con sin costo al final`: orden de `art_id` =
  `A1, A12, A11, A3, A5, A6, A4, A9, A10` (empate `'23200'`: A11 713 días antes que A3 180; empate `'11600'`: A5 365,
  A6 364, A4 179, A9 105).
- [ ] Escribir `historia corta no llega a 365`: tienda 3 con mostrador desde `2026-05-10T11:00:00` y venta cliente
  `2024-03-01T10:00:00` del art B1 → `historia_desde '2026-05-01'`, `historia_corta true`; B1 → `al_menos true`, 228 días,
  grupo `'180'`, `ultima_venta '2024-03-01'`; B2 sin movimiento → igual 228, grupo `'180'`; grupo 365 `{ 0, '0', 0 }`.
- [ ] Escribir `reloj inyectable en zona de la tienda`: `ahora = 2026-12-16T05:30:00Z` (23:30 del 15 local) da el mismo
  resultado que el fixture; `ahora = 2026-12-16T06:00:00Z` (00:00 del 16 local) hace aparecer A2 con 90 días.
- [ ] Rojo: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test tableroParado.test.js`
- [ ] Implementar las firmas. Sumas en BigInt; ninguna suma de `null`. No volver a redondear: usar `valor_centavos` y
  `unitario_centavos` de `valuarArticulo`.
- [ ] Verde: repetir el rojo.
- [ ] Commit (Claude): `git add backend/tableroParado.js backend/tableroParado.test.js`;
  `git commit -m "feat: reloj por articulo y detalle de dinero parado por tienda"`.

### Tarea 3 [backend] — Resumen del negocio y estado provisional (opción B)

**Files:** modificar `backend/tableroParado.js`, `backend/tableroParado.test.js`.

**Interfaces:**
- Consumes: T2; `resumirInventario`, `tipoDeTienda`, `CRITERIO_SICAR4` de `./tableroInventario`.
- Produces: `resumirParado({ sqlite, inventario, sucursales, ahora, criterio = CRITERIO_SICAR4, conDetalle = false })` →
  `{ fecha, calculado_en, tiendas: [TiendaResumen], total }`, donde `inventario` es el repo de fase 2 (`leerBaseInventario`,
  `leerAgentes`).
  - Tiendas: las de `sucursales` con `tipoDeTienda(id) !== 'virtual'` (solo MercadoLibre fuera; CEDIS es `'cedis'` y entra; Innotec
    entra), ordenadas por id. Prueba en T3: CEDIS (6) con existencias aparece.
  - Por tienda: lo de `paradoDeTienda` (sin `articulos` salvo `conDetalle`) más `estado` y `motivos`:
    - Sin filas de inventario → `estado 'sin_datos'`, grupos y total con `valor_centavos: null`.
    - `historia_desde === null` con existencias → `estado 'sin_historia'` (ver Pregunta abierta P1), sin grupos (`null`).
    - Si no: `motivos` en este orden, solo los que apliquen: `'recorrido_incompleto'` (si los `motivos` de fase 2 lo traen),
      `'vieja'` (si `frescura.vieja` de fase 2), `'sin_costo'` (si `sin_costo > 0`), `'iva_pendiente'` (si `iva_pendiente > 0`);
      `estado = motivos.length ? 'provisional' : 'definitivo'`.
    - `valor_centavos` de grupos y total es siempre la suma conocida; el estado dice si es definitiva.
  - `total`: por grupo y ≥ 90 suma de tiendas con datos; `estado 'provisional'` si alguna tienda no es `definitivo`, con
    `pendientes: [sucursal_id]`; `traspasos_no_ubicados` sumados.

- [ ] Escribir `sin costo no parado no vuelve provisional`: tienda 2 fresca (`fresca(2, ahora)`), art C1 parado con costo y
  art C2 sin costo vendido `2026-12-14` → `estado 'definitivo'`, `motivos []` (fase 2 la marcaría pendiente: aserción explícita
  de que `resumirInventario` da `estado 'pendiente'` para la misma tienda).
- [ ] Escribir `datos viejos o recorrido incompleto son provisionales`: misma tienda con `fresca(2, ahora, { horas: 40 })`
  (recorrido iniciado hace 41 h y recibido hace 40 h, confirmaciones hace 40 h: vuelta completa pero vieja) →
  `motivos ['vieja']`; sin agente de recorrido → contiene `'recorrido_incompleto'`; fixture de T2 fresco → `motivos ['sin_costo']`.
- [ ] Escribir `total global provisional si una tienda lo es`: tiendas 1 (provisional) y 2 (definitiva), 5 MercadoLibre con
  existencias propias → 5 no aparece; total grupo 90 = suma exacta de ambas; `total.estado 'provisional'`, `pendientes [1]`.
  Con solo la tienda 2 → `total.estado 'definitivo'`. Tienda 4 sin filas → `sin_datos` y total `provisional` con `pendientes [4]`.
- [ ] Rojo / implementar / verde: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test tableroParado.test.js tableroInventario.test.js`
- [ ] Commit (Claude): `git add backend/tableroParado.js backend/tableroParado.test.js`;
  `git commit -m "feat: resumen de dinero parado con estado provisional por tienda"`.

### Tarea 4 [backend] — Rutas con permiso y alcance global

**Files:** crear `backend/tableroParadoRutas.js`, `backend/tableroParadoRutas.test.js`; modificar `backend/server.js`
(dentro de `if (repoSicar)`, junto a `registrarRutasTableroInventario`, `server.js:754-765`).

**Interfaces:**
- `registrarRutasTableroParado(app, { obtenerSqlite, repo, obtenerSucursales, requiereLogin, permiso, global,
  reloj = () => new Date() })`
  - `GET /api/tablero-negocio/inventario/parado` → `resumirParado(...)` sin `articulos`.
  - `GET /api/tablero-negocio/inventario/parado/:sucursal_id` → la tienda con `articulos` completos (sin tope: el CSV
    trae todo; la pantalla recorta). `:sucursal_id` se normaliza con `Number`; no entero → 400; virtual o inexistente → 404.
  - Ambas: `requiereLogin, permiso, global`; `Cache-Control: no-store`; excepción → 503
    `{ error: 'No se pudo calcular el dinero parado. Intenta de nuevo.' }` y `console.error('TABLERO_PARADO_FALLO', ...)`.
    Ningún `?sucursal_id` ni encabezado cambia el resultado.
- `server.js`: `require("./tableroParadoRutas").registrarRutasTableroParado(app, { obtenerSqlite: () => conexionSqlite,
  repo: () => repoSicar.inventario, obtenerSucursales: () => DB.pos.sucursales, requiereLogin,
  permiso: requierePermiso("ver_tablero_negocio", resolverPermisosDeRol), global: requiereAlcanceGlobal(resolverPermisosDeRol) })`.
  Comentario de una línea como los vecinos.

- [ ] Escribir `tableroParadoRutas.test.js` (servidor real, roles como `tableroInventarioRutas.test.js:27-47`: autorizado,
  sinPermiso con vecinos del módulo + global, sinGlobal, cajera). Sembrar tienda 1 con `repo.aplicarLote` (existencias + costo
  fresco, como `sembrarOcosingo`) e insertar por SQL una venta de cliente vieja del art `'7'` a 200 días de hoy.
  - `sin sesion 401, cajera vecinos y sin global 403` en ambas rutas; con `?sucursal_id=1&caja_id=1` igual.
  - `resumen sin detalle`: 200, `cache-control` `no-store`, `tiendas[0]` sin clave `articulos`, grupo 180 con
    `articulos 1`; MercadoLibre no aparece.
  - `detalle de una tienda`: `/parado/1` trae `articulos[0].art_id === '7'`, `dias_parado` 200; `/parado/abc` → 400;
    `/parado/5` y `/parado/99` → 404.
  - `consultar no escribe`: `sqlite.prepare('SELECT total_changes() n').get().n` igual antes y después de las dos rutas.
- [ ] Rojo: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test tableroParadoRutas.test.js`
- [ ] Implementar y registrar.
- [ ] Verde: el rojo más `tableroInventarioRutas.test.js tableroVentasRutas.test.js tableroGastosRutas.test.js`.
- [ ] Commit (Claude): `git add backend/tableroParadoRutas.js backend/tableroParadoRutas.test.js backend/server.js`;
  `git commit -m "feat: rutas de dinero parado en el tablero"`.

### Tarea 5 [frontend] — Presentación pura y CSV

**Files:** crear `src/tablero-negocio/utilParado.js`, `src/tablero-negocio/utilParado.test.js`; modificar
`src/tablero-negocio/utilInventario.js` (solo `export` a `pesosPlanos`).

**Interfaces:** (sin JSX, sin sumar ni redondear: todo el dinero viene del servidor)
- `GRUPOS_PARADO = [{ clave: '90', titulo: '90–179 días' }, { clave: '180', titulo: '180–364 días' }, { clave: '365', titulo: '365+ días' }]`.
- `presentarGrupo(g): { texto, sinCosto }` — `'$348.00 (3)'`; `valor_centavos null` → `'Sin datos'`; `sinCosto` =
  `'1 sin costo'` / `'N sin costo'` o null.
- `presentarTiendaParado(t): { nombre, celdas: [3 × presentarGrupo], total, provisional: boolean, estado, avisoHistoria,
  noUbicados }` — `estado`: `definitivo` → null; `provisional` → `'Provisional: ' + motivos` con textos
  `recorrido_incompleto` «recorrido incompleto», `vieja` «datos de más de 36 horas», `sin_costo` «1 artículo parado sin costo» /
  «N artículos parados sin costo», `iva_pendiente` «N con IVA por confirmar», unidos por `', '`; `sin_datos` «Sin datos de inventario»; `sin_historia`
  «Sin historia de movimientos». `avisoHistoria` (si `historia_corta`): `'<nombre>: historia cargada desde dd/mm/aaaa — los grupos
  largos pueden quedarse cortos'`. `noUbicados` (si > 0): `'N traspasos hacia esta tienda no aparecen en su SICAR (no cuentan para el reloj)'`.
- `textoDias(a, historiaDesde)`: `al_menos` → `'al menos 228 días (desde que hay registro, 01/05/2026)'`; si no `'105 días'`.
- `TEXTO_MOVIMIENTO = { venta: 'Venta', salida_interna: 'Salida interna', compra: 'Compra', traspaso_entrada: 'Traspaso recibido' }`,
  null → `'Sin movimiento registrado'`.
- `filtrarDetalle(articulos, grupo|null)`, `TOPE_PANTALLA = 200`.
- `ENCABEZADOS_CSV_PARADO = ['Tienda', 'Clave', 'Artículo', 'Existencia', 'Costo unitario con IVA', 'Valor con IVA', 'Días parado',
  'Al menos (historia corta)', 'Grupo', 'Última venta', 'Último movimiento', 'Fecha último movimiento', 'Estado de la tienda']`;
  `filasCSVParado(tienda): { encabezados, filas }` — pesos con `pesosPlanos`, sin costo → celdas vacías y «Sin costo» en `Valor`.

- [ ] Escribir:
  - `celda sin costo nunca dice $0`: `{ articulos: 3, valor_centavos: '34800', articulos_sin_costo: 1 }` →
    `{ texto: '$348.00 (3)', sinCosto: '1 sin costo' }`; `valor_centavos: null` → texto sin `$`.
  - `provisional con motivos`: `motivos ['vieja', 'sin_costo'], sin_costo: 2` → estado contiene `'datos de más de 36 horas'` y
    `'2 artículos parados sin costo'`; `definitivo` → `estado null`, `provisional false`.
  - `aviso de historia corta`: `{ nombre: 'San Cristóbal', historia_corta: true, historia_desde: '2026-02-03' }` → `'San Cristóbal:
    historia cargada desde 03/02/2026 — los grupos largos pueden quedarse cortos'`.
  - `texto de dias`: los dos casos de arriba.
  - `csv completo y sin costo vacio`: tienda con 250 artículos → 250 filas (sin tope); artículo sin costo → `Valor con IVA`
    `'Sin costo'`, costo vacío; `'1150000'` de valor → `'11500.00'`; encabezado con «Artículo» y «Días» sin mojibake.
- [ ] Rojo/Verde: `node --preserve-symlinks --preserve-symlinks-main --test src/tablero-negocio/utilParado.test.js src/tablero-negocio/utilInventario.test.js`
- [ ] Commit (Claude): `git add src/tablero-negocio/utilParado.js src/tablero-negocio/utilParado.test.js src/tablero-negocio/utilInventario.js`;
  `git commit -m "feat: presentacion y csv de dinero parado"`.

### Tarea 6 [frontend] — Sección «Dinero parado en inventario»

**Files:** crear `src/tablero-negocio/DineroParado.jsx`; modificar `src/tablero-negocio/TableroNegocio.jsx` (montar la sección
debajo de «Historial», con `onDenegado={negar}`).

**Interfaces:** `DineroParado({ onDenegado })`.
- Carga `/tablero-negocio/inventario/parado` con el mismo `pedir` que `VentasUtilidad.jsx:32-42` (401/403 → `onDenegado()`).
  Encabezado «Dinero parado en inventario» y «calculado el <fechaHora(calculado_en)>», botón «Actualizar».
- Tabla (tarjetas en celular) Tienda × `GRUPOS_PARADO` × «Total ≥90», fila Total; marca ⚠ con el `estado` de
  `presentarTiendaParado` cuando `provisional`; avisos de historia corta y de traspasos no ubicados debajo.
- Al abrir una tienda: pide `/tablero-negocio/inventario/parado/:id`, filtro por grupo (Todos/90/180/365), tabla con
  Clave, Artículo, Existencia, Costo unitario, Valor, Días (`textoDias`), Última venta, Último movimiento; muestra
  `TOPE_PANTALLA` renglones y «Mostrando 200 de N; descarga el CSV para verlos todos»; botón «Descargar CSV» con
  `descargarCSV('dinero-parado-<tienda>-<fecha>.csv', ...filasCSVParado(detalle))`.
- Ninguna cifra se calcula en JSX. 375 px sin desborde horizontal de página (tabla ancha en contenedor `overflow-x-auto`).
- [ ] Sin runner JSX: `npm run lint:errores` y `npm run build` sin errores; líneas ≤ 200.
- [ ] Commit (Claude): `git add src/tablero-negocio/DineroParado.jsx src/tablero-negocio/TableroNegocio.jsx`;
  `git commit -m "feat: seccion de dinero parado en el tablero"`.

### Tarea 7 [Claude] — Prueba en navegador (no la hace quien implementó)

Base local de pruebas (nunca producción), backend `:4000` y vite `:5173`. Sembrar por SQL en la base local un escenario
como el fixture de T2 en Ocosingo, uno de historia corta en San Cristóbal (mostrador desde 2026-02) y una tienda fresca.
Dos usuarios: Contador-prueba (`ver_tablero_negocio` + `ver_todas_las_sucursales`) y Cajera-prueba.

- [ ] Grupos: Ocosingo muestra 90–179 `$580.00 (3)`, 180–364 `$609.22 (3)`, 365+ `$348.00 (3)` con «1 sin costo» y total
  `$1,537.22`; cuadra contra el CSV.
- [ ] Provisional: Ocosingo ⚠ «Provisional: 1 artículo parado sin costo»; la tienda fresca sin parados
  sin costo sale sin ⚠ aunque tenga otro artículo sin costo que sí se vende; total global con ⚠.
- [ ] Historia corta: aviso «San Cristóbal: historia cargada desde 01/02/2026 — …»; su 365+ vacío; artículos «al menos N días».
- [ ] Sin costo: A10 en el detalle como «Sin costo», al final, sin `$0.00` en ninguna parte.
- [ ] Interna reinicia: A9 con «Salida interna 01/09/2026» y última venta 01/03/2026; agregar una interna de hoy a otro
  artículo parado y, al Actualizar, desaparece de la lista.
- [ ] Traspaso: insertar solo la copia del CEDIS de un traspaso recibido hacia Ocosingo → el artículo sigue parado y sale el
  aviso de 1 traspaso no ubicado; insertar la fila de Ocosingo → el artículo deja de estar parado.
- [ ] Celular 375 px: sin scroll horizontal de página; detalle con filtro y botón CSV usables.
- [ ] Contador ve todo; Cajera no ve la sección y `curl` a las dos rutas con su token → 403; con `?sucursal_id=1` también 403.

---

## Lente de pérdidas (spec §6.6)

- Solo lectura: no mueve dinero ni inventario; T4 prueba que consultar no escribe. Nadie puede «sacar» nada con esto.
- Riesgo de decisión equivocada por cifra falsa: inflada por mercancía nueva (cerrado por T1/T2), escondida por falta de costo
  o datos (T2/T3/T5), «365» inventado (T2). Un traspaso mal ubicado deja la mercancía como parada (falla hacia mostrar, no
  hacia esconder) y queda contado.
- No atribuye nada a personas: ninguna cajera puede cargar con estas cifras.

## Decisiones de construcción (para revisión de Claude, no de negocio)

- **D-C1** Movimiento anterior al arranque de la historia se trata como «al menos» desde `historia_desde` (no se presume
  más antigüedad de la cargada). Extiende spec §6.2 al caso de una venta de cliente vieja con mostrador corto.
- **D-C2** Ventas sin filtro de cantidad (spec no lo pide); compras y traspasos exigen cantidad > 0 (spec sí).
- **D-C3** «No ubicados» cuenta copias de otra tienda en `enviado` o `recibido` sin fila del destino: SICAR del origen podría
  no pasar a `recibido`; contar también `enviado` incluye mercancía en camino (el texto dice «no aparecen en su SICAR»).
- **D-C4** El valor de tienda y de grupo siempre es la suma conocida; «definitivo/provisional» va en `estado` (la pantalla
  del spec §6.5 muestra cifra con ⚠).
- **D-C5** Una tienda sin filas de inventario vuelve provisional el total global (mismo criterio que fase 2).
- **D-C6** Detalle sin tope en la API; la pantalla muestra 200 y el CSV todo.

## Preguntas abiertas (resueltas por Claude 2026-12-15, sin cambio de negocio)

- P1: se queda `sin_historia` como está. P2: opción (a), lo que dice el spec.

- **P1 — Tienda con existencias pero sin ninguna fuente de historia** (ni ventas, ni mostrador, ni compras, ni traspasos).
  El spec no la cubre: no se puede decir cuántos días lleva nada. El plan la marca `sin_historia`, no calcula grupos y vuelve
  provisional el total. Hoy no debería pasar (las 6 tiendas con agente tienen ventas); confirmar o cambiar.
- **P2 — Tienda cuyo mostrador todavía no carga nada.** Spec §6.2 toma solo «las fuentes que la tienda tiene»: si la carga
  de mostrador aún no empezó, `historia_desde` sale de ventas de cliente y compras, y artículos que sí se venden de mostrador
  saldrían como parados (anti-meta 1) sin aviso. No hay forma de distinguirlo de una tienda que no vende de mostrador (CEDIS).
  Opciones: (a) dejarlo como dice el spec (recomendado; hoy todas las tiendas físicas ya tienen mostrador desde 2025);
  (b) marcar provisional toda tienda física con ventas de cliente y cero mostrador — CEDIS e Innotec quedarían excluidas
  por tipo, regla nueva que decide Victor.
