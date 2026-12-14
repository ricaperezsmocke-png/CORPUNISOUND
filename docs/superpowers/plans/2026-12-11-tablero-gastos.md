# Tablero de gastos y utilidad neta — plan de implementación

> **Para quien ejecute:** usar superpowers:subagent-driven-development o superpowers:executing-plans, tarea por tarea.
> Los pasos usan casillas (`- [ ]`). Prueba ROJA antes de implementar, siempre.

**Goal:** mostrar por tienda y mes los gastos propios, la parte repartida del CEDIS y la utilidad neta
(utilidad bruta − gastos propios − parte CEDIS), sin mostrar jamás una utilidad neta inflada: hasta que los
gastos de la tienda **y** del CEDIS estén cerrados por una persona con permiso, la neta sale "Pendiente de gastos".

**Architecture:** los gastos siguen viviendo en el JSON de estado (`DB.gastos.gastos`). Se agrega (1) un módulo
puro de cálculo `backend/tableroGastos.js` (centavos BigInt, suma por sucursal/mes/grupo, reparto del CEDIS,
combinación con la utilidad bruta ya existente), (2) un módulo `backend/tableroGastosCierres.js` con una bitácora
de cierres/reaperturas **solo de anexar** en `DB.gastos.cierres` (dentro de la colección `gastos`, que ya se
respalda), (3) un candado en `gastos.js` que rechaza crear o cancelar gastos con fecha en un mes cerrado, (4) un
camino nuevo "gasto fuera de caja" para capturar gastos con fecha pasada y sucursal elegida que **nunca entra a
ningún corte**, (5) rutas bajo `/api/tablero-negocio/gastos` y el enriquecimiento de `/api/tablero-negocio/ventas`
con la utilidad neta, y (6) columnas y sección de cierre en la pantalla existente del Tablero.

**Tech Stack:** Node.js/CommonJS, Express, `node:test` + `node:assert/strict`; React, Tailwind, exportador CSV
existente (`src/reportes/exportarCSV`). Sin dependencias nuevas.

**Spec:** `docs/superpowers/specs/2026-12-01-tablero-negocio-design.md` §5-7, §6.3, §6.5, §6.6, §6.7, y las
decisiones congeladas de Victor del despacho 2026-12-11 (reparto CEDIS sin INNOTEC, cierre por tienda y mes,
neta completa solo con bruta completa y gastos cerrados). No se reabren.

**Base verificada:** `feature/tablero-gastos`, `6ed38b9` (merge de tablero-ventas, master en producción), árbol
limpio antes de crear este archivo. Este plan no ejecuta pruebas, servidores, staging ni commits.

---

## Hallazgos verificados en el código (antes de planear)

**H1 — Hoy un gasto no puede llevar fecha pasada, y ponérsela sin más descuadraría a una cajera.**
- `backend/gastos.js:150-151`: `crearGasto` fija `fecha: fechaLocal(ahora)` y `fecha_hora: ahora`. No hay ruta
  para editar monto, fecha ni categoría: solo `cancelarGasto` y `corregirOrigenGasto` (origen/caja).
- `backend/gastos.js:303-316` (`gastosEfectivoDelTurnoLista`, que usa `cortes.js:201-202`) decide qué gastos
  resta el corte por `estatus`, `forma_pago === "EFECTIVO"`, `origen !== "CAJA_FUERTE"`, sucursal, caja,
  `corte_id == null` y `fecha_hora` — **nunca por `fecha`**.
- Consecuencia: si se capturara hoy la nómina de noviembre como EFECTIVO/CAJÓN con `fecha` de noviembre,
  `fecha_hora` sería hoy y `corte_id` null: **el corte abierto de la cajera de hoy la restaría** y le inventaría
  un faltante por dinero que salió hace un mes. Los cortes ya cerrados de noviembre no se mueven (están sellados
  por `corte_id`/`corte_epoca`), pero el de hoy sí.
- Además la sucursal del gasto sale del token (`server.js:2477`): Victor o el contador no pueden cargar la renta
  de Ocosingo si su usuario está asignado a otra sucursal.
- **Salida (Tarea 5):** camino nuevo "gasto fuera de caja": permiso propio, alcance global, sucursal y fecha
  elegidas, comprobante obligatorio, bitácora, y marca `fuera_de_corte: true` que lo excluye de
  `gastosEfectivoDelTurnoLista`. Es un cambio a una regla de dinero existente (el filtro del corte gana una
  condición): **decisión para Victor D-V1**.

**H2 — El rol Administrador recibe todo permiso nuevo y hoy no existe forma de excluir uno.**
- `backend/roles.js:127-132`: `reconciliarRoles` hace la unión de `admin.permisos` con **todas** las claves de
  `PERMISOS`, en cada arranque (`server.js:451`) y tras cada restauración (`reconciliarRestauracion.js:45`).
- Los "precedentes" (`administrar_sucursales`, `cerrar_mes_objetivos`, `administrar_metas_personalizadas`,
  `aplicar_monedero`, `autorizar_monedero`, `roles.js:70-90`) **solo excluyen del rol Gerente sembrado**; el
  Administrador los recibe igual. No hay precedente de exclusión del alta automática del Administrador.
- `server.js:1582-1584` `PERMISOS_SOLO_ALTA_GLOBAL`: lista de permisos que un usuario sin alcance global no
  puede repartir al dar de alta personal.
- **Salida (Tarea 1):** mecanismo nuevo y explícito `PERMISOS_SIN_ALTA_AUTOMATICA` en `permisosCatalogo.js`,
  respetado por `reconciliarRoles` y `sembrarRolesIniciales` (no los agrega; si alguien ya los tiene, no los
  quita), más inclusión en `PERMISOS_SOLO_ALTA_GLOBAL`. Victor los marca a mano en Roles y Personal.

**H3 — Datos de tiendas.** `tipoDeTienda` (`tableroInventario.js:99-102`) clasifica 5 (MercadoLibre) como
`virtual`, 6 como `cedis` y **todo lo demás como `fisica`, INNOTEC (7) incluida**. Las sucursales sembradas
1-4 no tienen `fecha_alta`; las creadas con `crearSucursal` sí (`sucursales.js:73`). No hay campo de razón
social: INNOTEC se identifica por id, como ya hace `seguimientoFactura/config.js:3`.

**H4 — Respaldo.** `respaldos.js:76-78` respalda la colección `gastos` entera: lo que viva en `DB.gastos.*`
viaja en el respaldo sin tocar `respaldos.js`. Al arrancar, `server.js:393-395` hace `Object.assign` sobre la
semilla (una clave nueva sembrada sobrevive a una base persistida vieja); al **restaurar** se reemplaza la
colección y hay que completarla en `reconciliarTrasRestaurar` (regla del encabezado de ese archivo).

**H5 — Rutas del tablero.** Las rutas de inventario/ventas se registran solo si hay `repoSicar`; si no, un
`app.use("/api/tablero-negocio", 503)` (`server.js:760`) atrapa todo el prefijo. Las rutas de gastos no dependen
de SICAR: se registran **antes** de ese bloque.

---

## Global Constraints

Citas literales de `CLAUDE.md`/`AGENTS.md` y del despacho:

- **No agregar dependencias.** Pruebas con `node --test`.
- **Líneas ≤ 200 caracteres** en `.js`/`.jsx` de `src/` y `backend/`. Ni una.
- **No `git add .`** Staging por rutas explícitas. **No push, merge ni rebase** (Victor).
- **Mensajes de commit sin acentos.** En código e interfaz, acentos sí. Archivos en **UTF-8 sin mojibake**:
  revisar que "Utilidad neta", "Parte CEDIS", "Pendiente de gastos" no salgan como `Ã`.
- **Fechas solas** (`fecha`, `mes`): `fechaLocal()` de `backend/fechas.js` (America/Mexico_City). **Marcas**
  (`fecha_hora`): ISO UTC.
- **Dinero nuevo en centavos enteros BigInt**; por HTTP viaja como texto de centavos o `null`, nunca `0`
  inventado. `gasto.monto` (pesos con 2 decimales) se convierte con una sola función (`centavosDeMonto`).
- **Banderas obligatorias en Windows:** `node --preserve-symlinks --preserve-symlinks-main --test <archivo>`.
  En PowerShell 5 no hay `&&`: `Push-Location backend`, comando, `Pop-Location`.
- **No correr la suite completa desde el worktree.** Suite completa y commits: Claude.
- **Permisos según `CONVENCION-PERMISOS.md`:** registrar en `PERMISOS`, proteger ruta con `requierePermiso` +
  `requiereAlcanceGlobal`, ocultar el botón en el frontend con `puede(clave)`, probar 403 directo.
- **Respaldo y restauración** de todo dato nuevo: `DB.gastos.cierres` y `DB.gastos.ultimo_id_cierre` sembrados
  en `server.js`, completados en `reconciliarTrasRestaurar`, con prueba de ida y vuelta.
- **Modales con scroll** (`max-h-[92vh] flex flex-col`, cuerpo `flex-1 min-h-0 overflow-y-auto`) y botón de
  envío `type="submit"` explícito con `form="<id>"`, como `src/Gastos.jsx:481-601`.
- **El servidor valida todo lo que mueve dinero o cierra meses**; la pantalla solo oculta.
- Pruebas HTTP contra el servidor real con `DB_PATH` temporal (patrón `gastosRutaCaja.test.js` /
  `tableroVentasRutas.test.js`), Drive con doble local. No inventar exports de `testHelpers.js`.
- «Si te topas con una decisión de negocio que no está en el spec, en el plan ni en tu contrato: detente y
  repórtalo. No la inventes.»

## Review Focus

| Riesgo | Prueba que lo fija |
| --- | --- |
| Un gasto con fecha pasada le resta a la cajera del corte abierto de hoy | T5 `fuera de caja no entra al corte abierto`: gasto EFECTIVO/CAJON fuera de caja de $500 en Ocosingo caja 1 → `gastosEfectivoDelTurno` sigue en `0`; `calcularCorteEnCurso` no lo lista en `movimientos_incluidos.gastos`. |
| Se cierra un mes sin capturar gastos para inflar la utilidad, o se mueven gastos a un mes ya cerrado | T3 `cierre guarda foto y queda en bitacora`, `cierre sin gastos exige confirmacion`; T4 `mes cerrado rechaza crear y cancelar`; T3 `cierre desfasado vuelve a pendiente`. |
| El reparto del CEDIS no suma exacto o le toca a INNOTEC / CEDIS / MercadoLibre | T2 `reparto exacto con centavos a la primera tienda`: $1,000.01 entre 1,2,3,4 → `25001,25000,25000,25000`; INNOTEC 7 y CEDIS 6 → 0. |
| La utilidad neta sale como cifra con gastos abiertos o bruta incompleta | T6 `neta pendiente si tienda o cedis abiertos`, `neta pendiente de costos con bruta incompleta`; T8 `presentar neta nunca muestra cifra pendiente`. |
| El permiso de cierre le llega en silencio al rol Administrador o se reparte sin alcance global | T1 `reconciliar no agrega permisos sin alta automatica`, `reconciliar conserva el permiso si ya lo tenia`; T7 `cerrar exige permiso y alcance global`. |

---

## Tareas

Backend primero (T1–T7), pantalla después (T8–T10), navegador al final (T11). Las firmas son el contrato; los
cuerpos los escribe quien implementa.

### Tarea 1 [backend] — Permisos nuevos fuera del alta automática

**Files:** modificar `backend/permisosCatalogo.js`, `backend/roles.js`, `backend/server.js` (solo
`PERMISOS_SOLO_ALTA_GLOBAL`), `backend/rolesReconciliacion.test.js`; crear `backend/permisoCierreGastos.test.js`.

**Interfaces:**
- `PERMISOS` gana:
  `{ clave: "cerrar_gastos_mes", etiqueta: "Cerrar y Reabrir Gastos del Mes", modulo: "tablero_negocio", implementado: true }`
  `{ clave: "registrar_gasto_fuera_de_caja", etiqueta: "Registrar Gasto Fuera de Caja (otra tienda o fecha pasada)", modulo: "gastos", implementado: true }`
- `permisosCatalogo.js` exporta `PERMISOS_SIN_ALTA_AUTOMATICA = ["cerrar_gastos_mes", "registrar_gasto_fuera_de_caja"]`
  con comentario: "Solo los asigna Victor en Roles y Personal; ni el Administrador los recibe solo (2026-12-11)".
- `reconciliarRoles(DB)`: une con `PERMISOS` **menos** `PERMISOS_SIN_ALTA_AUTOMATICA`; nunca quita nada.
- `sembrarRolesIniciales(DB)`: Administrador y Gerente tampoco los reciben.
- `PERMISOS_SOLO_ALTA_GLOBAL` (server.js) incluye las dos claves.

- [ ] Escribir en `rolesReconciliacion.test.js`:
  - `reconciliar no agrega permisos sin alta automatica`: Administrador legado sin las dos claves → tras
    `reconciliarRoles` no tiene `cerrar_gastos_mes` ni `registrar_gasto_fuera_de_caja`, y sí tiene todas las demás
    claves de `PERMISOS`.
  - `reconciliar conserva el permiso si ya lo tenia`: Administrador con `cerrar_gastos_mes` → sigue teniéndolo,
    sin duplicados, idempotente en dos corridas.
  - Ajustar la prueba existente `el Administrador persistido recupera TODOS…` para recorrer
    `PERMISOS` filtrando `PERMISOS_SIN_ALTA_AUTOMATICA` (no relajarla para nada más).
- [ ] Escribir `permisoCierreGastos.test.js`:
  - `catalogo registra los permisos nuevos`: ambas claves en `PERMISOS` con módulos `tablero_negocio`/`gastos`;
    `validarPermisos` no lanza.
  - `semilla fresca no los da a nadie`: `sembrarRolesIniciales` sobre DB vacío → ningún rol los contiene.
  - `alta sin alcance global no los reparte`: POST `/api/usuarios` con usuario sin `ver_todas_las_sucursales` y
    rol destino con `cerrar_gastos_mes` → 403 "No puedes dar de alta con ese rol".
- [ ] Rojo: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test rolesReconciliacion.test.js permisoCierreGastos.test.js`
- [ ] Implementar. Revisar que pruebas existentes que asumen "Administrador tiene todo" (p. ej.
  `respaldosRutas.test.js:43`, `sicarRutas.test.js:93`) no dependan de estas dos claves; si alguna lo hace,
  detenerse y reportar.
- [ ] Verde: repetir el rojo y además `validarPermisos` vía `node --preserve-symlinks --preserve-symlinks-main --test permisosCatalogo*.test.js` si existe.
- [ ] Commit (Claude): `git add backend/permisosCatalogo.js backend/roles.js backend/server.js backend/rolesReconciliacion.test.js backend/permisoCierreGastos.test.js`; `git commit -m "feat: permisos de cierre y gasto fuera de caja sin alta automatica"`.

### Tarea 2 [backend] — Cálculo puro: centavos, gastos por tienda y reparto del CEDIS

**Files:** crear `backend/tableroGastos.js`, `backend/tableroGastos.test.js`.

**Interfaces (todas puras, sin Express ni SQLite):**
- `SUCURSAL_CEDIS = 6`, `SUCURSALES_SIN_REPARTO = [7]` (INNOTEC, otra razón social; comentario con la decisión
  de Victor 2026-12-11).
- `centavosDeMonto(monto): bigint` — acepta number o texto finito ≥ 0 con a lo más 2 decimales efectivos;
  lanza si no es finito.
- `rangoDelMes(mes): { desde: 'AAAA-MM-01', hasta: 'AAAA-MM-DD' }` (último día incluido).
- `gastosDelMes(DB, mes): Map<sucursal_id, { propios: bigint, numero: number, ids: number[], grupos: Array<{ grupo_id, nombre, centavos: bigint }> }>`
  — solo `estatus === "activo"` y `fecha` dentro del mes; grupo = `categoria_padre_id` de la hoja
  (`listarCategorias`); hoja sin padre o borrada → grupo `null` "Sin grupo".
- `tiendasConReparto(sucursales, mes): number[]` — ids ordenados ascendentes con `tipoDeTienda(id) === 'fisica'`,
  fuera de `SUCURSALES_SIN_REPARTO`, y `fecha_alta` ausente o `≤ rangoDelMes(mes).hasta`. (**Decisión de Claude
  D-C1**: "activa en ese mes" = tienda física Unisound dada de alta a más tardar el último día del mes; las
  sembradas 1-4 sin `fecha_alta` cuentan siempre.)
- `repartirCedis(totalCentavos: bigint, ids: number[]): Map<number, bigint>` — partes iguales, el residuo a
  `ids[0]`; lanza si `ids` está vacío y total > 0.

- [ ] Escribir:
  - `centavos de monto sin error de flotante`: `0.1+0.2` redondeado a `0.3` → `30n`; `19999.99` → `1999999n`;
    `"1500.5"` → `150050n`; `NaN` lanza.
  - `suma solo activos del mes por sucursal y grupo`: Ocosingo (1) gastos 2026-11-03 $1,000 (Renta) y
    2026-11-30 $250.50 (Luz), uno cancelado de $999 y uno del 2026-12-01 → `propios 125050n`, `numero 2`,
    dos grupos con sus centavos; el cancelado y el de diciembre no cuentan.
  - `tiendas con reparto excluye innotec cedis y virtual`: sucursales 1..7 sin `fecha_alta` → `[1,2,3,4]`.
  - `tienda nueva entra el mes de su alta`: id 8 con `fecha_alta: '2026-11-20'` → entra en `2026-11`, no en
    `2026-10`.
  - `reparto exacto con centavos a la primera tienda`: `100001n` entre `[1,2,3,4]` → `25001n,25000n,25000n,25000n`,
    suma `100001n`; `0n` → todos `0n`.
- [ ] Rojo: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test tableroGastos.test.js`
- [ ] Implementar firmas.
- [ ] Verde: repetir.
- [ ] Commit (Claude): `git add backend/tableroGastos.js backend/tableroGastos.test.js`; `git commit -m "feat: gastos por tienda y reparto del cedis en centavos"`.

### Tarea 3 [backend] — Cierre y reapertura de gastos con bitácora y respaldo

**Files:** crear `backend/tableroGastosCierres.js`, `backend/tableroGastosCierres.test.js`; modificar
`backend/server.js` (semilla `DB.gastos`), `backend/reconciliarRestauracion.js`,
`backend/reconciliarRestauracion.test.js`.

**Modelo:** `DB.gastos.cierres` es una lista **solo de anexar**; cada evento:
`{ id, sucursal_id, mes, accion: 'cierre'|'reapertura', fecha_hora, usuario_id, usuario, motivo, total_centavos, numero_gastos, gastos_ids }`
(`total_centavos` texto). El estado vigente de `(sucursal, mes)` es el último evento. Nada se edita ni se borra.

**Interfaces:**
- `asegurarCierresGastos(db): void` — completa `cierres: []` y `ultimo_id_cierre: 0` si faltan; idempotente.
- `estadoCierre(DB, sucursalId, mes): { estado: 'abierto'|'cerrado'|'desfasado', ultimo: Evento|null }` —
  `desfasado` si el último evento es cierre pero los `ids` activos del mes o el total actual ya no coinciden con
  la foto (defensa ante restauraciones o datos tocados a mano).
- `mesCerrado(DB, sucursalId, fecha): boolean` — `true` si el mes de `fecha` está `cerrado` o `desfasado`.
- `cerrarGastosMes(DB, { sucursal_id, mes, confirmar_sin_gastos }, usuario, ahora): Evento`
- `reabrirGastosMes(DB, { sucursal_id, mes, motivo }, usuario, ahora): Evento`
- `historialCierres(DB, { mes, sucursal_id? }): Evento[]` — orden cronológico.
- Reglas de `cerrarGastosMes`: `mes` AAAA-MM válido y **estrictamente anterior** al mes local de `ahora`
  (**Decisión de Claude D-C2**: nunca se cierra el mes en curso ni uno futuro, así la captura diaria de una cajera
  jamás choca con un mes cerrado); sucursal existente y no virtual; no cerrado ya; si `numero_gastos === 0` exige
  `confirmar_sin_gastos === true` ("Esta tienda no tiene gastos en <mes>. Confirma que de verdad no hubo
  gastos."). Reglas de `reabrirGastosMes`: estado `cerrado` o `desfasado`; `motivo` sin espacios ≥ 5 caracteres.

- [ ] Escribir en `tableroGastosCierres.test.js`:
  - `cierre guarda foto y queda en bitacora`: Ocosingo 2026-11 con 2 gastos ($1,250.50) cerrado el
    2026-12-11 por "Victor" → evento `accion 'cierre'`, `total_centavos '125050'`, `numero_gastos 2`,
    `gastos_ids [1,2]`, `estadoCierre` = `cerrado`.
  - `no se cierra el mes en curso ni el futuro`: `2026-12` y `2027-01` con `ahora` 2026-12-11 → lanza
    "Solo se pueden cerrar meses terminados".
  - `cierre sin gastos exige confirmacion`: Yajalón sin gastos → lanza sin confirmar; con
    `confirmar_sin_gastos: true` cierra con `total_centavos '0'`.
  - `reapertura exige motivo y conserva historia`: motivo vacío o "   " lanza; con "Faltó la renta" → dos
    eventos en `historialCierres`, estado `abierto`; volver a cerrar → tres eventos.
  - `cierre desfasado vuelve a pendiente`: tras cerrar, empujar a mano un gasto activo del mes en
    `DB.gastos.gastos` → `estadoCierre` = `desfasado`, `mesCerrado` = `true`.
  - `no cierra virtual ni sucursal inexistente`: 5 y 99 lanzan.
- [ ] Escribir en `reconciliarRestauracion.test.js`: `restaurar respaldo sin cierres los completa`: db con
  `gastos` sin `cierres` → tras `reconciliarTrasRestaurar` hay `cierres: []` y `ultimo_id_cierre: 0`;
  `restaurar conserva cierres existentes` (2 eventos intactos).
- [ ] Rojo: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test tableroGastosCierres.test.js reconciliarRestauracion.test.js`
- [ ] Implementar. Sembrar `cierres: []` y `ultimo_id_cierre: 0` en `DB.gastos` (`server.js:351-356`); llamar
  `asegurarCierresGastos(db)` en `reconciliarTrasRestaurar`. `tableroGastosCierres.js` usa `tableroGastos.js`, **no**
  requiere `gastos.js` (evita ciclo con T4).
- [ ] Verde: repetir el rojo más `respaldos.test.js` (la colección `gastos` sigue respaldándose completa).
- [ ] Commit (Claude): `git add backend/tableroGastosCierres.js backend/tableroGastosCierres.test.js backend/server.js backend/reconciliarRestauracion.js backend/reconciliarRestauracion.test.js`; `git commit -m "feat: cierre y reapertura de gastos por tienda y mes con bitacora"`.

### Tarea 4 [backend] — Candado: un mes cerrado no acepta gastos nuevos ni cancelaciones

**Files:** modificar `backend/gastos.js`, crear `backend/gastosMesCerrado.test.js`.

**Decisión de Claude D-C3 (recomendada en el despacho):** se **bloquea** el registro o la cancelación con un
mensaje claro; no se reabre solo. Quien tenga `cerrar_gastos_mes` reabre con motivo y luego se captura.

**Interfaces:**
- `exigirMesAbierto(DB, sucursalId, fecha): void` (en `gastos.js`, usa `mesCerrado`) — lanza
  `"Los gastos de <mes> de <tienda> ya están cerrados. Pide que se reabra el mes (con motivo) antes de registrar o cancelar."`
- Se llama en `crearGasto` **después** de validar y **antes** de reservar folio y subir a Drive (no quedan
  folios ni archivos huérfanos), y en `cancelarGasto` antes de mutar.
- `corregirOrigenGasto` no cambia montos ni fechas: **no** se bloquea (no altera totales del tablero).

- [ ] Escribir:
  - `mes cerrado rechaza crear y cancelar`: cerrar Ocosingo 2026-11; `cancelarGasto` de un gasto con
    `fecha '2026-11-10'` lanza el mensaje y el gasto sigue `activo`, sin movimiento nuevo en bitácora.
  - `rechazo no sube a drive ni gasta folio`: crear con fecha en mes cerrado (vía opciones de T5) → doble de
    Drive con 0 llamadas y `DB.gastos.ultimo_id` sin cambio.
  - `mes abierto sigue igual`: gasto de hoy se crea como antes (fecha de hoy, folio `GA-0001`).
  - `reabrir permite cancelar`: tras `reabrirGastosMes` con motivo, `cancelarGasto` funciona.
- [ ] Rojo: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test gastosMesCerrado.test.js`
- [ ] Implementar.
- [ ] Verde: el rojo más `gastos.test.js gastosCorteCaja.test.js gastosRutaCaja.test.js gastosCajaFuerte.test.js`.
- [ ] Commit (Claude): `git add backend/gastos.js backend/gastosMesCerrado.test.js`; `git commit -m "feat: bloquear gastos y cancelaciones en mes cerrado"`.

### Tarea 5 [backend] — Gasto fuera de caja (fecha pasada o sucursal elegida) que no toca ningún corte

**Files:** modificar `backend/gastos.js`, `backend/server.js` (ruta nueva); crear
`backend/gastoFueraDeCaja.test.js`, `backend/gastoFueraDeCajaRuta.test.js`.

**Decisión para Victor D-V1 (recomendación incluida):** el gasto fuera de caja lo captura quien tenga
`registrar_gasto_fuera_de_caja` y alcance global; elige sucursal (cualquiera no virtual, CEDIS incluido) y fecha
(hoy o hasta 24 meses atrás — **Decisión de Claude D-C4**, mismo tope que la serie del tablero, para atajar
errores de año); forma de pago cualquiera de las tres; comprobante obligatorio igual que hoy (**D-C5**); `caja_id`
null; `fuera_de_corte: true`. **Nunca entra a un corte**, ni siquiera si fue en efectivo: el dinero no salió de
ningún cajón de hoy. El corte de caja actual gana una condición de exclusión que solo afecta a estos gastos nuevos.

**Interfaces:**
- `crearGasto(DB, datos, sucursalId, usuario, drive, cajaId, opciones = {})` — `opciones.fueraDeCaja = { fecha }`
  y `opciones.ahora` (Date, para pruebas). Con `fueraDeCaja`: valida `fecha` AAAA-MM-DD real, `≤ hoy` y
  `≥ hoy − 24 meses`; sucursal existente y no virtual; ignora `origen`/`cajaId`; guarda `fecha`, `fecha_hora`
  = ahora (cuándo se registró), `fuera_de_corte: true`; llama `exigirMesAbierto` con esa fecha; bitácora
  `"Registrado fuera de caja con fecha <fecha> por <usuario>; no entra a ningún corte"`. Sin `fueraDeCaja`,
  comportamiento idéntico al actual.
- `gastosEfectivoDelTurnoLista`: agrega `.filter((g) => g.fuera_de_corte !== true)` con comentario.
- `corregirOrigenGasto`: rechaza `fuera_de_corte` con "Este gasto se registró fuera de caja: no tiene origen de caja que corregir".
- Ruta: `POST /api/gastos/fuera-de-caja`, `requiereLogin, pantalla("gastos_caja"), requierePermiso("registrar_gasto_fuera_de_caja"), requiereAlcanceGlobal`;
  `sucursal_id` y `fecha` del cuerpo (aquí sí, porque el permiso es global y es lo que se declara).

- [ ] Escribir `gastoFueraDeCaja.test.js`:
  - `fuera de caja no entra al corte abierto`: Ocosingo caja predeterminada, gasto fuera de caja EFECTIVO $500
    con fecha 2026-11-15 → `gastosEfectivoDelTurno(DB, 1, null, caja)` = `0`; la lista no lo contiene; un gasto
    normal EFECTIVO/CAJON de $100 sí resta `100`.
  - `guarda fecha elegida y marca`: `fecha '2026-11-15'`, `fecha_hora` = ahora inyectado, `caja_id null`,
    `fuera_de_corte true`, folio consecutivo con los gastos normales.
  - `fecha fuera de ventana se rechaza`: mañana, `2024-11-30` (más de 24 meses) y `2026-02-30` lanzan.
  - `sucursal virtual se rechaza`: 5 lanza; 6 (CEDIS) se acepta.
  - `mes cerrado lo rechaza`: con 2026-11 de Ocosingo cerrado → mensaje de T4, Drive sin llamadas.
  - `origen no se corrige`: `corregirOrigenGasto` sobre él lanza.
- [ ] Escribir `gastoFueraDeCajaRuta.test.js` (servidor real, `DB_PATH` temporal):
  - `exige permiso y alcance global`: sin permiso → 403; con permiso sin `ver_todas_las_sucursales` → 403.
  - `con permiso crea en la sucursal pedida`: token de sucursal 3, cuerpo `sucursal_id 1` → gasto con
    `sucursal_id 1`.
  - `POST /api/gastos normal ignora fecha del cuerpo`: enviar `fecha '2026-11-01'` a la ruta normal → el gasto
    queda con la fecha de hoy y sin `fuera_de_corte`.
- [ ] Rojo: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test gastoFueraDeCaja.test.js gastoFueraDeCajaRuta.test.js`
- [ ] Implementar.
- [ ] Verde: el rojo más `gastosCorteCaja.test.js gastos.test.js gastoOrigenAlcance.test.js corteSellado.test.js cancelacionTrasCorte.test.js`.
- [ ] Commit (Claude): `git add backend/gastos.js backend/server.js backend/gastoFueraDeCaja.test.js backend/gastoFueraDeCajaRuta.test.js`; `git commit -m "feat: gasto fuera de caja con fecha pasada que no toca cortes"`.

### Tarea 6 [backend] — Gastos del mes y utilidad neta combinada

**Files:** modificar `backend/tableroGastos.js`, `backend/tableroGastos.test.js`.

**Interfaces:**
- `consultarGastosMes(DB, { mes, ahora }): ResumenGastos` →
  `{ mes, parcial, cierre_permitido, tiendas: [{ sucursal_id, nombre, tipo, recibe_reparto, propios_centavos, parte_cedis_centavos, grupos, numero_gastos, cierre: { estado, por, en, motivo } }], cedis: {...igual + repartido_entre: ids}, total: { gastos_centavos, estado_cierres: 'completo'|'pendiente', pendientes: ids } }`
  — incluye toda sucursal no virtual existente en el mes y toda sucursal (aun virtual o desconocida) con gastos
  activos en el mes; centavos como texto.
- `estadoGastosTienda({ cierreTienda, cierreCedis, recibeReparto }): 'cerrados'|'pendiente'` — INNOTEC solo
  depende de su propio cierre; las que reciben reparto, del suyo y del CEDIS.
- `utilidadNetaTienda({ tienda, utilidad, gastos }): { estado, utilidad_neta_centavos, rotulo }` con estados:
  - `completa` — bruta `completa` (o tienda `con_datos` con bruta `sin_ventas`, que cuenta como `0n`, **D-C6**)
    y gastos `cerrados`; cifra = bruta − propios − parte CEDIS.
  - `pendiente_gastos` — gastos no cerrados (prioridad sobre costos: es lo que el usuario puede resolver).
  - `pendiente_costos` — gastos cerrados pero bruta `incompleta`/`sin_costos`/`sin_detalle` → cifra `null`
    (**Decisión para Victor D-V2**, recomendación: no mostrar parcial).
  - `sin_datos` — tienda sin datos de ventas.
  - `no_aplica` — CEDIS (se reparte) y virtuales.
- `agregarUtilidadNeta(resumenVentas, resumenGastos): resumenVentas & { gastos, tiendas[i].neta, total.neta }` —
  total = bruta total − **todos** los gastos activos del mes (CEDIS y virtuales incluidos, **D-C7**); `completa`
  solo si bruta total `completa` y `estado_cierres === 'completo'`. El reparto no cambia el total.
- Rótulo único `ROTULO_NETA = "Utilidad neta (con IVA en ventas y costo)"` y `AVISO_GASTOS = "Los gastos van tal como se capturaron (con o sin IVA según el comprobante)."`

- [ ] Escribir:
  - `neta completa con todo cerrado`: Ocosingo bruta completa `'500000'`, propios `125050n`, CEDIS `100001n`
    repartido → Ocosingo neta `'349949'` (500000 − 125050 − 25001), estado `completa`.
  - `neta pendiente si tienda o cedis abiertos`: mismo caso con CEDIS abierto → `pendiente_gastos`, cifra
    `null`; con tienda abierta y CEDIS cerrado → igual.
  - `innotec no depende del cedis`: INNOTEC cerrado, CEDIS abierto, bruta completa → `completa`, parte CEDIS `'0'`.
  - `neta pendiente de costos con bruta incompleta`: gastos cerrados, bruta `incompleta` `'300000'` →
    `pendiente_costos`, cifra `null`.
  - `mes en curso siempre pendiente`: `mes` = mes de `ahora` → `cierre_permitido false`, todas `pendiente_gastos`.
  - `total resta todos los gastos y no cambia con el reparto`: bruta total completa `'2000000'`, gastos propios
    1-4 `400000n`, CEDIS `100001n`, todo cerrado → total neta `'1499999'`; suma de partes CEDIS por tienda =
    `'100001'`.
  - `cedis no tiene neta propia`: renglón 6 → `no_aplica`.
- [ ] Rojo / Verde: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test tableroGastos.test.js`
- [ ] Commit (Claude): `git add backend/tableroGastos.js backend/tableroGastos.test.js`; `git commit -m "feat: utilidad neta por tienda con estados honestos"`.

### Tarea 7 [backend] — Rutas: consulta, cierre, reapertura y neta en ventas

**Files:** crear `backend/tableroGastosRutas.js`, `backend/tableroGastosRutas.test.js`; modificar
`backend/tableroVentasRutas.js` (opción `obtenerGastosMes`), `backend/server.js` (registro antes de
`server.js:760`).

**Interfaces:**
- `registrarRutasTableroGastos(app, { obtenerDB, guardar, requiereLogin, permisoVer, permisoCerrar, global, reloj = () => new Date() })`
  - `GET /api/tablero-negocio/gastos?mes=AAAA-MM` — `permisoVer` (`ver_tablero_negocio`) + `global` →
    `consultarGastosMes` + `historialCierres` del mes. `Cache-Control: no-store`.
  - `POST /api/tablero-negocio/gastos/cierres` — cuerpo `{ sucursal_id, mes, confirmar_sin_gastos }`;
    `permisoCerrar` (`cerrar_gastos_mes`) + `permisoVer` + `global`; usuario del token; `guardar(DB)` tras éxito.
  - `POST /api/tablero-negocio/gastos/reaperturas` — cuerpo `{ sucursal_id, mes, motivo }`; mismos guardias.
  - Errores de regla → 400 con el mensaje; nada se escribe si falla.
- `registrarRutasTableroVentas(app, { ..., obtenerGastosMes })` — si viene, `/ventas` responde
  `agregarUtilidadNeta(ventas, obtenerGastosMes(mes, ahora))`; si no, igual que hoy (compatibilidad de pruebas).

- [ ] Escribir `tableroGastosRutas.test.js` (servidor real):
  - `consulta exige ver tablero y alcance global`: sin permiso 403, sin global 403, cajera 403; `?sucursal_id=1`
    no cambia nada.
  - `cerrar exige permiso y alcance global`: con `ver_tablero_negocio` sin `cerrar_gastos_mes` → 403 con la clave
    en el error; con ambos sin `ver_todas_las_sucursales` → 403.
  - `cerrar y reabrir por http queda en historial`: cerrar 2026-11 de 1 → 200, GET muestra `cerrado` con
    `por`; reabrir sin motivo → 400; con motivo → 200 y dos eventos.
  - `mes invalido`: `mes=2026-13`, `mes[]=x` → 400.
  - `ventas trae utilidad neta`: con SICAR temporal (patrón `tableroVentasRutas.test.js`), `/ventas?mes=2026-11`
    trae `tiendas[i].neta.estado` y `total.neta`, y `gastos.mes === '2026-11'`.
- [ ] Rojo: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test tableroGastosRutas.test.js`
- [ ] Implementar y registrar en `server.js` con
  `permisoCerrar: requierePermiso("cerrar_gastos_mes", resolverPermisosDeRol)`.
- [ ] Verde: el rojo más `tableroVentasRutas.test.js tableroInventarioRutas.test.js`.
- [ ] Commit (Claude): `git add backend/tableroGastosRutas.js backend/tableroGastosRutas.test.js backend/tableroVentasRutas.js backend/server.js`; `git commit -m "feat: rutas de gastos y cierre del tablero y neta en ventas"`.

### Tarea 8 [frontend] — Presentación pura y CSV

**Files:** crear `src/tablero-negocio/utilGastos.js`, `src/tablero-negocio/utilGastos.test.js`; modificar
`src/tablero-negocio/utilVentas.js` (`ENCABEZADOS_CSV_VENTAS`, `filaCSV`), `src/tablero-negocio/utilVentas.test.js`.

**Interfaces:**
- `ROTULO_NETA`, `AVISO_GASTOS` (mismos textos que backend).
- `presentarNeta(neta): { texto, titulo, conocida }` — `completa` → pesos; `pendiente_gastos` →
  "Pendiente de gastos"; `pendiente_costos` → "Pendiente de costos"; `sin_datos` → "Sin datos de ventas";
  `no_aplica` → "No aplica (se reparte)"; desconocido → "Sin dato".
- `presentarGastosTienda(t): { propios, parteCedis, grupos: [{ nombre, texto }], cierre: { texto, detalle } }` —
  cierre: "Cerrado por <por> el <fecha>", "Abierto", "Cambió después del cierre: hay que revisar y volver a cerrar".
- `filasCierre(resumenGastos, permisos): Array<{ sucursal_id, nombre, estado, accion: 'cerrar'|'reabrir'|null }>`
  — `accion` null si no tiene `cerrar_gastos_mes` o el mes no se puede cerrar.
- CSV: nuevas columnas al final: "Gastos propios", "Parte CEDIS", `ROTULO_NETA`, "Estado de gastos",
  "Estado utilidad neta".

- [ ] Escribir:
  - `presentar neta nunca muestra cifra pendiente`: `{ estado: 'pendiente_gastos', utilidad_neta_centavos: '1000' }`
    → texto "Pendiente de gastos", sin "$".
  - `presentar neta completa en pesos`: `'349949'` → "$3,499.49".
  - `cierre desfasado se rotula`: estado `desfasado` → texto contiene "Cambió después del cierre".
  - `sin permiso no hay boton`: `filasCierre` con permisos `['ver_tablero_negocio']` → todas `accion null`.
  - En `utilVentas.test.js`: `csv trae utilidad neta`: encabezados contienen
    "Utilidad neta (con IVA en ventas y costo)" y "Parte CEDIS"; renglón pendiente lleva celda vacía en la cifra y
    "Pendiente de gastos" en el estado.
- [ ] Rojo/Verde: `node --preserve-symlinks --preserve-symlinks-main --test src/tablero-negocio/utilGastos.test.js src/tablero-negocio/utilVentas.test.js`
- [ ] Commit (Claude): `git add src/tablero-negocio/utilGastos.js src/tablero-negocio/utilGastos.test.js src/tablero-negocio/utilVentas.js src/tablero-negocio/utilVentas.test.js`; `git commit -m "feat: presentacion de gastos y utilidad neta y csv"`.

### Tarea 9 [frontend] — Pantalla: columnas, detalle y sección de cierre

**Files:** modificar `src/tablero-negocio/VentasTiendas.jsx`, `src/tablero-negocio/VentasUtilidad.jsx`,
`src/tablero-negocio/TableroNegocio.jsx`, `src/App.jsx` (pasar `permisos={usuario.permisos}` a `<TableroNegocio />`,
`App.jsx:178`); crear `src/tablero-negocio/GastosCierre.jsx`.

**Interfaces:**
- `TableroNegocio({ permisos })` → `VentasUtilidad({ onDenegado, permisos })` → `VentasTiendas({ resumen })` y
  `GastosCierre({ resumen, permisos, onCambio })`.
- `VentasTiendas`: columnas nuevas "Gastos propios", "Parte CEDIS", `ROTULO_NETA` en tabla y tarjetas; detalle
  con desglose por grupo y estado de cierre; `AVISO_GASTOS` bajo la tabla.
- `GastosCierre`: lista de sucursales del mes con estado (tienda + CEDIS); botón "Cerrar gastos de <mes>" /
  "Reabrir" solo con `puede("cerrar_gastos_mes")`; modal de reapertura con motivo obligatorio y modal de
  confirmación de "sin gastos", ambos con scroll y `type="submit"` + `form`; tras éxito llama `onCambio()` para
  recargar ventas+gastos; muestra el historial (quién, cuándo, motivo). Mes en curso: texto "El mes en curso no se
  puede cerrar; la utilidad neta queda pendiente hasta cerrarlo".
- Sin lógica de dinero en JSX: todo sale de `utilGastos.js`.

- [ ] Sin runner JSX: verificar con `npm run lint:errores` y `npm run build`; el comportamiento se comprueba en T11.
- [ ] Commit (Claude): `git add src/tablero-negocio/VentasTiendas.jsx src/tablero-negocio/VentasUtilidad.jsx src/tablero-negocio/TableroNegocio.jsx src/tablero-negocio/GastosCierre.jsx src/App.jsx`; `git commit -m "feat: columnas de gastos y cierre en el tablero"`.

### Tarea 10 [frontend] — Gastos: captura fuera de caja y mensaje de mes cerrado

**Files:** modificar `src/Gastos.jsx` (o extraer `src/GastoFueraDeCajaModal.jsx` si `Gastos.jsx` se vuelve
inmanejable).

- Botón "Gasto fuera de caja" solo con `puede("registrar_gasto_fuera_de_caja")`; modal con sucursal (lista sin
  MercadoLibre), fecha (máx. hoy), categoría, concepto, monto, forma de pago, comprobante; aviso fijo en el modal:
  "Este gasto no se descuenta de ningún corte de caja. Úsalo para gastos que no salieron del cajón de hoy:
  renta, nómina o pagos de meses pasados." Envía a `POST /api/gastos/fuera-de-caja`.
- Los errores del servidor (incluido mes cerrado) se muestran tal cual en el modal; la lista marca los gastos
  `fuera_de_corte` con la etiqueta "Fuera de caja".
- **Hallazgo de T5 (2026-12-14):** `src/Gastos.jsx:195,200-201,444` convierte `origen` null en CAJON: un gasto
  fuera de caja saldría bajo "Cajón" y se sumaría al total del filtro Cajón; el formulario de corrección
  (`:308-309`) propone Cajón. Corregir aquí: filtro y etiqueta "Fuera de caja" propios, sin sumarse a Cajón, y sin
  botón de corregir origen para `fuera_de_corte`. Solo pantalla: el corte ya lo excluye en el servidor.
- [ ] `npm run lint:errores` y `npm run build`.
- [ ] Commit (Claude): `git add src/Gastos.jsx` (y el modal si se crea); `git commit -m "feat: captura de gasto fuera de caja"`.

### Tarea 11 [Claude] — Prueba en navegador (no la hace quien implementó)

Con base de pruebas local (nunca producción), dos usuarios: Victor-prueba (Administrador + los dos permisos
marcados a mano) y Contador-prueba (`ver_tablero_negocio` + global, sin cerrar). Comprobar y anotar con capturas:

- [ ] Tras arrancar, el rol Administrador **no** tiene los dos permisos nuevos; en Roles aparecen para marcarlos.
- [ ] Sin gastos y sin cierres: la tabla muestra "Pendiente de gastos" en cada tienda y en total; nunca una cifra.
- [ ] Capturar como fuera de caja la renta de Ocosingo de noviembre ($1,000) y un gasto del CEDIS ($1,000.01);
  el corte en curso de Ocosingo no cambia (abrir Corte de Caja antes y después).
- [ ] Cerrar noviembre de Ocosingo: sigue "Pendiente de gastos" hasta cerrar el CEDIS; luego muestra cifra (si la
  bruta de noviembre no es completa, "Pendiente de costos" — esperado hasta que haya un mes completo con costos).
- [ ] Cerrar Yajalón sin gastos pide confirmación. Intentar cancelar la renta con el mes cerrado → mensaje claro.
- [ ] Reabrir sin motivo → no deja; con motivo → historial muestra cierre, reapertura y quién.
- [ ] Contador-prueba ve todo y no ve botones de cierre; llamada directa a la ruta de cierre → 403.
- [ ] Mes en curso: sin botón de cierre y con el texto explicativo. CSV descargado trae las columnas nuevas y
  acentos correctos. Modales hacen scroll en ventana baja (alto 600 px).

---

## Lente de pérdidas (spec 6.7)

- **Quién puede abusar:** quien tenga `cerrar_gastos_mes` podría cerrar un mes sin capturar gastos (utilidad
  inflada) o reabrir para mover un gasto de mes. Quien tenga `registrar_gasto_fuera_de_caja` podría cargar un
  gasto falso a otra tienda o a un mes pasado.
- **Qué lo frena:** ambos permisos fuera del alta automática y solo con alcance global; cierre con foto (total,
  número e ids de gastos) y confirmación explícita si no hay gastos; un mes cerrado no acepta cambios; la
  reapertura exige motivo; cierres, reaperturas y gastos quedan con nombre, fecha y hora, sin borrado; si los
  gastos cambian después de un cierre por cualquier vía, el estado pasa a "Cambió después del cierre" y la neta
  vuelve a pendiente. El gasto fuera de caja exige comprobante en Drive y queda rotulado.
- **Riesgo que este plan no cierra:** quien tenga `administrar_roles` con alcance global puede darse estos
  permisos editando un rol, y hoy los cambios de rol no se registran en bitácora (`roles.js:40-50`). El spec 6.6
  dice que el sistema no amarra permisos a personas; se deja anotado para Victor.
- **A quién le aparece el faltante si sale mal:** a ninguna cajera. El corte sigue igual para todo gasto
  capturado en caja; el gasto fuera de caja nunca entra a un corte, y nunca se puede cerrar el mes en curso, así
  que la captura diaria de una cajera jamás choca con un candado.

## Decisiones de Claude a confirmar

- **D-C1** "Tienda activa en el mes" = física Unisound (no 5, 6 ni 7) con alta a más tardar el último día del mes;
  1-4 cuentan siempre. Una tienda que abre el día 28 recibe una cuarta/quinta parte completa del CEDIS ese mes.
- **D-C2** Solo se cierran meses terminados (nunca el mes en curso ni futuros).
- **D-C3** Mes cerrado: se bloquea crear/cancelar con mensaje; no se reabre solo.
- **D-C4** Gasto fuera de caja: fecha entre hoy y 24 meses atrás.
- **D-C5** El gasto fuera de caja también exige comprobante.
- **D-C6** Tienda con datos SICAR y sin ventas en el mes: bruta = $0 real, la neta es negativa por sus gastos.
- **D-C7** El total del negocio resta todos los gastos activos del mes (incluidos CEDIS, INNOTEC y cualquier
  gasto de MercadoLibre), y el total solo es completo si todas las sucursales no virtuales están cerradas.
- **D-C8** `registrar_gasto_fuera_de_caja` también queda fuera del alta automática (mismo criterio que el cierre).
- **D-C9** Se agrega un "cierre desfasado" (foto de ids y total) como defensa; no estaba en el despacho.

## APROBADO por Victor 2026-12-14

Plan aprobado completo: D-V1 opción (a) gasto fuera de caja, D-V2 "Pendiente de costos" sin cifra, y las
decisiones de Claude D-C1 a D-C9 tal como están. Los dos permisos nuevos quedan fuera del alta automática del
Administrador; Victor los marca a mano.

## Decisiones para Victor (con recomendación; no bloquean empezar)

- **D-V1 — Gasto fuera de caja que no entra a ningún corte.** Opciones: (a) *recomendada*: camino nuevo con
  permiso propio, sucursal y fecha elegidas, sin tocar cortes aunque haya sido en efectivo; cambia el filtro del
  corte solo para estos gastos nuevos. (b) Permitir fecha pasada solo con transferencia/tarjeta o caja fuerte:
  no toca el código del corte, pero no hay forma honesta de capturar una nómina pagada en efectivo fuera de la caja.
  (c) No permitir fechas pasadas: las rentas y nóminas atrasadas caerían en el mes equivocado.
- **D-V2 — Bruta incompleta con gastos cerrados.** Recomendado: "Pendiente de costos", sin cifra (restar gastos
  completos de una bruta parcial da una neta falsamente baja). Alternativa: mostrar parcial rotulada. Efecto
  práctico: no habrá utilidad neta con cifra antes de enero 2027 (costos desde el 10-11 dic 2026).

## Preguntas para Victor

Ninguna bloquea el plan. Al activar, conviene saber **si alguien más usa el rol "Administrador"**: si sí,
marcar los dos permisos nuevos en ese rol se los daría también a esa persona; en ese caso se clona un rol solo
para Victor desde Roles y Personal (no requiere código).
