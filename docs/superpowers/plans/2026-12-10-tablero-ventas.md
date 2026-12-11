# Tablero de ventas y utilidad — plan de implementacion

**Goal:** mostrar ventas reales, crecimiento, utilidad bruta con costo congelado y cobros por forma de pago, por tienda SICAR y mes, sin inventar historia ni costos.

**Architecture:** persistir el costo por `(sucursal_id, ven_id, art_id)` en SQLite dentro de la transacción de ingesta, conservándolo frente a reenvíos y cambios de origen. Calcular el tablero al consultar, compartiendo la definición de venta con Objetivos y la normalización fiscal con Inventario. Exponer dos rutas de lectura global y agregar una sección React sobre el inventario existente.

**Tech Stack:** Node.js/CommonJS, Express, better-sqlite3, `node:test` y `node:assert/strict`; React, Tailwind, Recharts, Vite y exportador CSV existentes.

**Spec:** `docs/superpowers/specs/2026-12-10-tablero-ventas-utilidad-design.md` (aprobado; §5 y llamadas de Claude no se reabren).

**Base verificada:** `feature/tablero-ventas`, `ffaf605`, árbol limpio antes de crear este archivo. Este despacho solo redacta el plan: no ejecuta pruebas, servidores, staging ni commits. Los comandos siguientes son para la implementación futura; los commits y la suite completa corresponden a Claude.

## Contradicciones con el spec

1. **Protección del reloj (§7):** `backend/sicarInventarioRepositorio.js:70-77` rechaza únicamente el inicio adelantado del recorrido; `:196-200` y `:215-224` guardan `capturado_en` del costo sin esa comprobación. La validación de `captured_at` en `backend/sicarIngesta.js:301` solo valida formato. Salida: el congelador comprueba captura contra recepción con la tolerancia existente de 10 minutos; fuera de ella conserva motivo `costo_no_es_del_dia`. No rechazar el lote entero ni alterar F2. Prueba en tarea 2.
2. **Ausencia de datos (§2/§6.2):** `backend/sicarVentaReal.js:37-46` devuelve `sin_dato: true, motivo: 'sin_mostrador'` aun con ventas reales a clientes. Salida: mantener intactos los centavos oficiales y ese aviso de cobertura; distinguir importe observado de ausencia total. No convertir ventas conocidas en cero ni esconderlas por interpretar ese booleano como ausencia absoluta. Tarea 5 fija ambos casos sin cambiar Objetivos.

No se encontró una decisión imposible de implementar. El orden actual ventas→costos (`backend/sicarRepositorio.js:700-737`) es precisamente el cambio requerido, no un bloqueo. `fecha_local` contiene también hora local (`backend/sicarIngesta.js:31-39`), lo que permite probar ventanas horarias exactas. La tabla de costos guarda impuestos como JSON y la normalización devuelve fuentes `preCompraProm`/`precioCompra`: se adaptarán a `promedio`/`ultima`, sin duplicar la regla fiscal.

## Global Constraints

Citas literales de `CLAUDE.md`:

- **No agregar dependencias.** Ninguna. Las pruebas usan el runner integrado de Node (`node --test`).
  Si crees que necesitas una, detente y pregunta.
- **No escribir líneas de más de 200 caracteres** en `.js` ni `.jsx` de `src/` o `backend/`. Ni una.
- **No `git add .`** — el repo tiene ~527 archivos sin seguimiento (`.agents/`, `graphify-out/`,
  `skills-lock.json`). Siempre staging por rutas explícitas.
- **No push, no merge, no rebase.** Eso lo hace Victor, siempre. Commits en la rama de trabajo, sí.
- **No tocar `render.yaml`** salvo que se te pida explícitamente. Durante un mes declaró un plan que
  no era el real y una resincronización habría borrado el disco con toda la base.
- **No subir archivos al disco de Render.** Todo lo que sea archivo va a Drive: el disco de Render se
  llena y apaga los respaldos.
- **Fechas solas** (`fecha`): `fechaLocal()` de `backend/fechas.js`, zona `America/Mexico_City`.
- **Marcas completas** (`fecha_hora`): ISO en UTC, a propósito.
- **Mensajes de commit sin acentos** (el terminal de Windows los rompe). En el código y en la interfaz,
  los acentos sí van.
- **Verifica que la prueba se pone ROJA antes de implementar.** Una prueba que nunca falló no prueba
  nada. Si mutas código para comprobarlo, revierte la mutación **en el mismo turno**: ya van dos
  sesiones muertas dejando código mutado sin commitear, y una costó una sesión entera de diagnóstico.

Citas literales del contrato de este despacho y del spec:

- «No corras la suite completa desde un worktree: se arrastra. La suite completa y los commits los hace Claude.»
- «permiso ver_tablero_negocio sin permiso nuevo».
- «importes en centavos enteros/BigInt donde ya se use».
- «Las dos banderas son obligatorias en Windows.»
- «Si te topas con una decisión de negocio que no está en el spec, en el plan ni en tu contrato: detente y repórtalo. No la inventes.»

Todos los comandos rojos/verdes usan `node --preserve-symlinks --preserve-symlinks-main --test`. La notación `cd backend && ...` es para shells que admiten `&&`; en Windows PowerShell 5 usar `Push-Location backend`, el comando Node y `Pop-Location`, en líneas separadas. Cada bloque parte de la raíz. No ejecutar `node server.js`, conectarse a producción/SICAR ni instalar paquetes para preparar este plan.

Pruebas con SQLite temporal o `:memory:` y dobles locales de Drive; `prepararDB(t)` local siguiendo `sicarInventarioRepositorio.test.js`. No inventar exports de `testHelpers.js`. Las pruebas HTTP futuras pueden usar el servidor de pruebas en puerto efímero como `tableroInventarioRutas.test.js`; no arrancar una instancia operativa.

## Review Focus

| Riesgo | Prueba que lo fija |
| --- | --- |
| Reordenar renglones, repetir artículo o excluir y restaurar cambia el costo histórico | T3, `reenvio conserva costo por articulo`: artículos 7/8, costo 11600/23200; cambiar orden y costo actual no cambia ninguna fila congelada; repetir 7 conserva dos renglones, una llave. |
| Mostrador pasa a cliente y se cuenta o congela dos veces | T3, `mostrador pasa a cliente sin perder costo`: venta 90 mantiene 11600, desaparece mostrador, suma oficial 20000 una sola vez. |
| Costo llega en el mismo lote o después; un fallo deja media venta | T3, `costo del mismo lote y reintento atomico`: nuevo costo 11600 gana al anterior 5800; motivo se resuelve sin reenviar venta; fallo revierte costos, venta, recibo y secuencia. |
| Reenvío de venta vieja o reinicio rellena diciembre con costo de hoy | T2/T4, `ventana exacta` y `arranque no rellena historia`: noviembre queda `costo_no_es_del_dia`; reapertura no reevalúa motivos ya creados. |
| Diez días se comparan con mes completo; tienda nueva produce porcentaje ficticio | T5, `comparacion parcial e historia`: diciembre 1–10 suma 12000 frente a noviembre 1–10 de 10000 → 2000 y 20%; tienda cuya primera fecha es noviembre 1 → sin historia. |

## Contratos y decisiones técnicas para revisión de Claude

- **Persistencia:** una sola tabla nueva, `sicar_ventas_costos`; generación base 77, conservando explícitamente la generación 76 y ambas variantes con bandeja. Sin FK a detalles, ventas ni artículos: cambian de tabla o desaparecen. Solo FK a `sicar_tiendas`.
- **Evaluación inicial:** la existencia de una fila, incluso con motivo, es el marcador persistente por artículo/venta. Al abrir repositorio se evalúan únicamente llaves ausentes; no hace falta tabla de migración ni marcador fuera del respaldo. Los reintentos posteriores solo nacen de ingesta.
- **Ventana:** usar el instante de `fecha_local` en `America/Mexico_City`, incluyendo su hora; límites inclusivos de −36 h y +24 h. Convertir usando zona IANA y comprobar ida y vuelta con `Intl`, sin depender de TZ del proceso ni fijar −06 para toda la historia. No ensanchar la ventana sin evidencia. No deducir una fecha histórica de instalación a partir de `costos_recibidos_en`, que se sobrescribe; noviembre no recibe costo de diciembre y diciembre queda incompleto según los renglones disponibles.
- **Dinero:** costo unitario congelado en TEXT de centavos; cantidades de detalle siguen como decimal de cuatro posiciones. Multiplicar con BigInt y redondear medio hacia arriba por renglón después de multiplicar el unitario congelado. Se usa `normalizarCostoConIva`, no `valuarArticulo`: este último excluye cantidades cero/negativas de inventario y multiplica el racional original, que no es el contrato de costo unitario congelado del spec.
- **Representación:** todo importe HTTP nuevo es texto de centavos o `null`; porcentajes son texto con dos decimales o `null`, calculados en servidor. Datos observados con `sin_mostrador` mantienen importe y aviso; un periodo sin filas de ventas de ninguna clase se muestra sin datos. Una referencia vacía con primera venta anterior a su inicio sí permite el caso aprobado «antes $0». No afirmar cobertura histórica a partir de costos o cortes.
- **Totales:** suma oficial observada separada de estado/cobertura de tiendas. Si falta una tienda, mostrar subtotal conocido, total definitivo `null`; comparación global solo si todas las tiendas incluidas tienen referencias utilizables. Utilidad conocida se suma aun incompleta, con estado y cobertura inseparables; margen global se recalcula con sumas, nunca promedia porcentajes.
- **Serie:** implementar la ruta opcional porque la pantalla aprobada pide gráfica. Últimos 12 meses terminando en el mes seleccionado; máximo 24 en API, inclusivo. Sin filas, punto `null`; un cero observado sigue siendo cero.

Estas son decisiones de construcción, no cambios a §5. No queda una pregunta de negocio para Victor; Claude debe revisar especialmente ventana, redondeo, cobertura y compatibilidad del respaldo antes de implementar.

## Agregados aprobados por Victor (2026-12-10, después de la consulta a asesores financieros)

Forman parte de las tareas indicadas; no reabren el spec.

- **T5 — número de ventas y ticket promedio:** por tienda y total, `numero_ventas` = ventas a cliente vigentes no
  internas + ventas de mostrador vigentes (la misma población que `ventaSicarTienda`), y `ticket_promedio_centavos`
  = `venta_centavos / numero_ventas` redondeado medio hacia arriba, `null` si no hay ventas. Ambos llevan las dos
  comparaciones (mes anterior y año anterior) con las mismas reglas de parcial y "sin historia".
  Prueba `numero de ventas y ticket`: 3 ventas (2 cliente 10000 y 5000 + 1 mostrador 3000), una interna y una
  cancelada → `numero_ventas` 3, ticket `'6000'`; sin ventas → 0 y ticket null.
- **T6 — peso de los descuentos:** sobre los mismos renglones de venta real, `descuento_centavos` = Σ
  `descuento_centavos` y `descuento_porcentaje` = descuento / (Σ importe + descuento), texto con dos decimales.
  No depende del costo: sale aunque la utilidad esté incompleta. Prueba `peso del descuento`: importes 9600 y
  10000 con descuentos 400 y 0 → `'400'`, `'2.00'`; internas y canceladas no cuentan.
- **T9 — rótulos:** la utilidad en pesos se rotula **"Utilidad bruta (con IVA)"** en tabla, detalle y CSV (decisión
  de Victor: se queda con IVA, con su rótulo). Columnas nuevas: número de ventas, ticket promedio y % de descuento,
  con sus flechas de cambio. Prueba en `utilVentas.test.js`: encabezado CSV contiene `Utilidad bruta (con IVA)`.

## Tareas

Se separa la evaluación pura (T2) de la conexión a ingesta (T3) para probar primero ventana y criterio fiscal; el resto conserva el orden solicitado. Las firmas indicadas son el contrato propuesto; los nombres existentes se conservan donde se señala. Cada prueba roja debe fallar por el comportamiento esperado, no por un fixture mal formado.

### Tarea 1 [backend] — Tabla y respaldo compatible

**Files:** crear `backend/sicarVentasCostos.js`, `backend/sicarVentasCostos.test.js`; modificar `backend/sicarRepositorio.js`, `backend/sicarRespaldo.js`, `backend/sicarRespaldo.test.js`.

**Interfaces:** Consumes `sqlite` de better-sqlite3 y `crearRepositorioSicar(sqlite, { clientesNativos, alGuardarCompras } = {})`. Produces `migrarCostosVentas(sqlite): void`, `TABLAS_COSTOS_VENTAS = ['sicar_ventas_costos']`; conserva `crearSnapshotSicar(repo, drive, contexto)` y `prepararRestauracionSicar(repo, drive, manifiesto)`.

- [ ] Escribir `tabla aditiva conserva filas y esquema`: dos migraciones conservan costo `'11600'` y `sicar_esquema` con exactamente versiones 1/2; misma llave duplicada falla y art_id `'9007199254740993'` se conserva como texto. La eliminación de detalles no elimina costo.
- [ ] Escribir `copia 76 restaura sobre 77`: fixture local auténtico de 76 tablas, con y sin las 21 de bandeja, restaura ventas/costos de inventario y deja **vacía** `sicar_ventas_costos`, aunque destino tenga filas. `copia 77 conserva congelados y motivos` recupera `'11600'` y `iva_pendiente` exactos; hash alterado no modifica destino. Sembrar solo un congelado con tienda, sin inventario, y comprobar selección de generación 77.
- [ ] Rojo: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test sicarVentasCostos.test.js sicarRespaldo.test.js`.
- [ ] Implementar `migrarCostosVentas(sqlite)`: PK triple; campos `costo_unitario_centavos TEXT`, `fuente TEXT`, `criterio TEXT`, `costo_capturado_en TEXT`, `congelado_en TEXT`, `motivo TEXT`. CHECK exclusivo costo positivo/fuente/criterio/fechas y motivo nulo, o costo/fuente/criterio/congelado nulos y motivo permitido; captura puede conservar evidencia en filas con motivo. Índice parcial `(sucursal_id, art_id, ven_id) WHERE motivo IS NOT NULL`. Ejecutar migración antes de preparar sentencias del repositorio.
- [ ] Congelar `TABLAS_76` antes de ampliar `TABLAS`; agregar 76/76+bandeja a `GENERACIONES`. Actualizar selección de generación, `tieneDatosSicar`, preparación y limpieza para incluir la nueva tabla aunque no existan costos actuales. Conservar orden/FKs y generaciones viejas; no incrementar `version_esquema` ni cambiar columnas antiguas. La restauración no dispara aquí la evaluación inicial: T4 cubre reapertura.
- [ ] Verde: repetir el comando rojo.
- [ ] Commit futuro de Claude: `git add backend/sicarVentasCostos.js backend/sicarVentasCostos.test.js backend/sicarRepositorio.js backend/sicarRespaldo.js backend/sicarRespaldo.test.js`; `git commit -m "feat: persistir costos de ventas y respaldo compatible"`.

### Tarea 2 [backend] — Evaluación pura del costo y ventana

**Files:** modificar `backend/sicarVentasCostos.js`, `backend/sicarVentasCostos.test.js`.

**Interfaces:** Consumes `normalizarCostoConIva(costo, criterio)`, `CRITERIO_SICAR4` y fila actual con impuestos ya parseados. Produces `evaluarCostoVenta({ fechaLocalVenta, costo, agenteConCostos, recibidoEn, ahora }): Evaluacion`; resultado con los seis campos de costo/motivo y `congelado_en`. `ahora` es Date inyectado; `recibidoEn` es la recepción original del costo, no el reloj de consulta.

- [ ] Escribir `normaliza con IVA y motivos`: promedio `'100.000'`, última `'80.000'`, impuesto 16 vigente → `'11600'`, `promedio`, criterio `sicar4-sin-iva-v1`; promedio cero → `'9280'`, `ultima`; ambos cero → `articulo_sin_costo`; impuestos null → `iva_pendiente`; sin fila ni evidencia de agente con costos → `sin_costo_agente`; sin fila con evidencia → `articulo_sin_costo`. Nunca congelar cero.
- [ ] Escribir `ventana exacta`: venta `2026-12-10T12:00:00` local; captura `2026-12-09T06:00:00Z` y `2026-12-11T18:00:00Z` aceptadas; un milisegundo fuera de cada extremo → `costo_no_es_del_dia`. Captura diciembre 10 para venta noviembre 10 → mismo motivo. Captura inválida/nula no usa el fallback a hoy de `fechaLocal`.
- [ ] Escribir `reloj adelantado no congela`: recepción `2026-12-10T18:00:00Z`, captura `18:10:00Z` aceptada si cae en ventana; `18:10:00.001Z` → motivo. Probar equivalencia de captura con Z y con offset, y venta a las 23:30 locales que ya es otro día UTC.
- [ ] Rojo: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test sicarVentasCostos.test.js`.
- [ ] Implementar firma anterior. Prioridad: ausencia/estado no disponible → motivo de costo; captura no utilizable/fuera de ventana → motivo temporal; normalización fiscal → motivo o congelado. Mapear fuentes existentes, no recalcular IVA ni inferir 16%. La guarda de reloj solo impide congelar; conserva evidencia y recepción operativa.
- [ ] Verde: repetir el comando rojo.
- [ ] Commit futuro de Claude: `git add backend/sicarVentasCostos.js backend/sicarVentasCostos.test.js`; `git commit -m "feat: evaluar costo de venta con ventana temporal"`.

### Tarea 3 [backend] — Ingesta atómica y reintentos

**Files:** modificar `backend/sicarVentasCostos.js`, `backend/sicarRepositorio.js`; crear `backend/sicarVentasCostosIngesta.test.js`.

**Interfaces:** Consumes `repo.aplicarLote({ sucursalId, lote, hash })` e `inventario.aplicarExistencias({ sucursalId, lote, recibidoEn })`. Produces `crearRepositorioCostosVentas(sqlite)` con `evaluarVenta({ sucursalId, venId, ahora }): void` y `reintentarArticulos({ sucursalId, artIds, ahora }): void`. No abren transacción propia: participan de `aplicar`.

- [ ] Escribir los tres casos T3 de Review Focus. Añadir: mismos art_id/ven_id en tienda 1 y 2 congelan `'11600'`/`'23200'` independientes; costo nuevo de `'17400'` no altera ninguno. Excluir borra detalles pero no congelados; restaurar recupera `'11600'`.
- [ ] Escribir `motivo reintenta por costo y por venta`: sin costo crea motivo; lote solo con costo del día resuelve; IVA pendiente se resuelve con impuestos; costo de hoy para venta noviembre permanece temporal. Artículo que desaparece del detalle no contribuye al cálculo y su congelado reaparece intacto al volver.
- [ ] Escribir `baja y legado no inventan costo`: existencia null borra costo actual; venta nueva queda sin costo, venta congelada conserva `'11600'`. Lote legado sin campo costo no rejuvenece captura ni invalida congelado. ACK perdido reenviado no duplica ni modifica fechas.
- [ ] Escribir `rollback de congelado`: provocar fallo SQLite después de escribir costo y venta; no queda ninguno, no queda recibo y `siguiente_secuencia` sigue `'2'`. Cubrir un lote con mostrador y cliente de la misma venta: prevalece cliente como hoy.
- [ ] Rojo: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test sicarVentasCostosIngesta.test.js`.
- [ ] Implementar firmas. Mover bloque de catálogo/proveedores/existencias y sus observadores antes de mostrador/ventas, manteniendo `artIdsDelLote`/`marcarPendientes` antes de mutar. Aplicar costo antes de venta; mantener mostrador antes de cliente y las reglas `seExcluyen`/públicos. Tras resolver ambos orígenes, evaluar las ventas afectadas **desde las filas persistidas**, no las descartadas del payload. Crear costo o motivo para cada artículo existente, incluidos detalles cancelados conservados; la vigencia se filtra al consultar.
- [ ] Reintentar motivos de artículos con costo recibido, usando fecha de su venta vigente en la base; no escanear toda la historia en cada lote. No reevaluar filas congeladas; actualización SQL condicionada a `motivo IS NOT NULL`. Reenvío de venta puede crear llaves nuevas y reintentar las existentes sin costo. No añadir DELETE en el congelado a exclusión, cancelación, traslado ni baja.
- [ ] Verde: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test sicarVentasCostosIngesta.test.js sicarInventarioRepositorio.test.js sicarRepositorio.test.js`.
- [ ] Commit futuro de Claude: `git add backend/sicarVentasCostos.js backend/sicarRepositorio.js backend/sicarVentasCostosIngesta.test.js`; `git commit -m "feat: congelar costos en ingesta y reintentar pendientes"`.

### Tarea 4 [backend] — Evaluación inicial sin relleno histórico

**Files:** modificar `backend/sicarVentasCostos.js`, `backend/sicarRepositorio.js`; crear `backend/sicarVentasCostosInicio.test.js`; ampliar `backend/sicarRespaldo.test.js`.

**Interfaces:** Consumes conexión ya migrada y `evaluarCostoVenta(...)`. Produces `evaluarVentasExistentes(sqlite, { ahora }): { evaluadas, congeladas, pendientes }`; se llama al construir repositorio, después de migrar, antes de aceptar lotes.

- [ ] Escribir `arranque no rellena historia`: sembrar base anterior con dos ventas, noviembre 10 y diciembre 10 a las 12:00, costo capturado diciembre 10 a las 18:00Z; al abrir, noviembre queda temporal y diciembre `'11600'`. Comprobar en cliente y mostrador, también un artículo repetido: una evaluación por llave.
- [ ] Escribir `segunda apertura no reevalua motivos`: crear motivo por IVA, corregir solo inventario vía SQL y reabrir; el motivo sigue. Solo un lote posterior de T3 lo resuelve. Congelado y `congelado_en` permanecen idénticos tras reinicio; fallo inducido revierte todo el barrido, siguiente apertura lo completa.
- [ ] Ampliar `copia 76 restaura sobre 77`: tras aplicar, tabla nueva vacía; al reabrir se evalúan las llaves restauradas con costos **de la copia**, nunca con los borrados del destino. Copia 77 conserva motivos/congelados al abrir, sin recalcularlos. GET no ejecuta este proceso.
- [ ] Rojo: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test sicarVentasCostosInicio.test.js sicarRespaldo.test.js`.
- [ ] **Corrección de Claude (revisión del plan):** la evaluación al arrancar se limita a ventas con `fecha_local`
  dentro de los **últimos 3 días** locales. La historia vieja (cientos de miles de renglones desde 2025) **no** recibe
  fila: escribir un motivo por cada renglón histórico inflaría la base y alargaría cada arranque en Render. T6 ya
  clasifica al consultar un renglón sin fila como faltante sin escribir; su motivo visible será
  `anterior_a_costos`. Prueba adicional `arranque solo mira 3 dias`: venta de hace 4 días queda sin fila y T6 la
  reporta `anterior_a_costos`; venta de ayer sí se evalúa.
- [ ] Implementar firma con selección de llaves ausentes mediante ambas tablas de detalle y anti-join; iterar resultados sin cargar toda la historia en memoria, una transacción de evaluación. No usar `costos_recibidos_en` como fecha de primera instalación ni rellenar costos anteriores con constantes. Restauración en proceso deja pendientes visibles hasta reapertura o reenvío: ninguna consulta escribe ni fabrica costo faltante.
- [ ] Verde: repetir comando rojo.
- [ ] Commit futuro de Claude: `git add backend/sicarVentasCostos.js backend/sicarRepositorio.js backend/sicarVentasCostosInicio.test.js backend/sicarRespaldo.test.js`; `git commit -m "feat: evaluar ventas existentes una vez por identidad"`.

### Tarea 5 [backend] — Ventas, periodos, comparaciones y serie

**Files:** crear `backend/tableroVentas.js`, `backend/tableroVentas.test.js`.

**Interfaces:** Consumes `ventaSicarTienda(sqlite, { sucursal_id, desde, hasta })`, `rangoDelMes(mes)`, `fechaLocal(ahora)` y nombres del catálogo. Produces `periodosVentas(mes, ahora)`, `consultarVentasMes(sqlite, { mes, ahora, sucursales })`, `consultarSerieVentas(sqlite, { desde, hasta, ahora, sucursales })`.

Contrato de resumen: `{ mes, desde, hasta, parcial, dia_corte, consultado_en, leyenda, tiendas, total }`. Cada tienda incluye `sucursal_id`, `nombre`, `venta_centavos`, `cliente_centavos`, `mostrador_centavos`, `estado`, `avisos`, `primera_fecha`, `comparaciones: { anterior, anual }`; cada comparación `{ desde, hasta, estado, referencia_centavos, cambio_centavos, porcentaje }`. Total agrega `subtotal_centavos`, `tiendas_sin_datos`; sin tiendas, total nulo. Serie: `{ meses, tiendas, series: [{ sucursal_id, puntos: [{ mes, venta_centavos, estado, parcial }] }] }`.

- [ ] Escribir `ventas iguales a Objetivos`: cliente 10000 + mostrador 5000, interna 9000, cancelada 7000, excluida 3000 → `'15000'`, exactamente `ventaSicarDelMes(...).venta_centavos`; repetir sin mostrador → `'10000'` con aviso `sin_mostrador`. Solo filas canceladas con historia → cero observado; ninguna fila → `sin_datos`, importe null.
- [ ] Escribir `comparacion parcial e historia` de Review Focus con reloj diciembre 10; venta noviembre 11 de 90000 queda fuera. Referencia anual 8000 → cambio 4000, `'50.00'`. Mes cerrado noviembre usa mes completo. Primera fecha octubre 31 habilita noviembre; noviembre 1 a las 00:00 no: exige ser anterior al inicio. Historia se obtiene de MIN de ambas cabeceras, incluyendo canceladas/excluidas/internas, como evidencia de carga, sin sumar sus importes.
- [ ] Escribir `referencia cero y calendario`: historia desde octubre, noviembre sin ventas → referencia `'0'`, cambio `'12000'`, porcentaje null. Marzo 31 de 2028 compara con febrero hasta el 29 inclusive; marzo 2027 hasta el 28; enero compara diciembre del año previo. Reloj `2027-01-01T02:00:00Z` todavía selecciona diciembre 2026.
- [ ] Escribir `tiendas y huecos`: filas de `sicar_tiendas` 1/6/7 aparecen aunque 7 no tenga ventas; catálogo sin agente no aparece y ML se excluye por identificador existente. Doce puntos por tienda; mes vacío null, cero observado `'0'`. Total conocido 15000 y tienda sin datos → subtotal `'15000'`, definitivo null; referencia ausente en una tienda → comparación global `sin_historia`.
- [ ] Rojo: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test tableroVentas.test.js`.
- [ ] Implementar las tres firmas; límites `[desde, hasta)` locales. La cifra principal usa el mes oficial de `ventaSicarTienda`; para el mes actual las comparaciones usan día 1–hoy y lo declaran, con referencias recortadas al último día disponible. Preservar advertencia de mostrador y exponer periodos comparados. Nunca sumar internas ni datos nativos/web. Porcentaje global sobre importes sumados comparables, no promedio de tiendas.
- [ ] Verde: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test tableroVentas.test.js objetivosAvance.test.js sicarVentaReal.test.js`.
- [ ] Commit futuro de Claude: `git add backend/tableroVentas.js backend/tableroVentas.test.js`; `git commit -m "feat: calcular ventas y comparaciones por tienda"`.

### Tarea 6 [backend] — Utilidad, margen y cobertura

**Files:** modificar `backend/tableroVentas.js`, `backend/tableroVentas.test.js`.

**Interfaces:** Consumes `NO_INTERNA(alias)`, detalles de ambas fuentes y congelados unidos por llave triple. Produces `consultarUtilidadTienda(sqlite, { sucursal_id, desde, hasta })`; integrar en `consultarVentasMes`. Resultado `utilidad: { estado, utilidad_centavos, costo_centavos, vendido_con_costo_centavos, vendido_sin_costo_centavos, renglones_con_costo, renglones_sin_costo, margen_porcentaje, cobertura_porcentaje, motivos, diferencias }`; motivos `{ motivo, renglones, vendido_centavos }`; diferencias `{ ven_id, origen, total_centavos, detalles_centavos, diferencia_centavos, cuadra }`.

- [ ] Escribir `utilidad incompleta no resta descuento dos veces`: detalle con importe 20000, descuento 400, cantidad `'1.5000'`, costo `'11600'` → costo `'17400'`, utilidad `'2600'`, margen `'13.00'`; otro detalle 5000 sin costo → cobertura `'80.00'`, vendido sin costo `'5000'`, un renglón y estado incompleto. No descontar otra vez 400 ni restar notas de crédito ausentes.
- [ ] Escribir `articulo repetido conserva renglones`: dos detalles mismo artículo, cantidades `'1.0000'`/`'0.5000'`, importes 15000/8000 → costo 17400, utilidad 5600, dos renglones con costo y una fila congelada. Cambiar costo actual a 20000 no cambia utilidad. Cantidad `'0.5000'` por unitario `'101'` → costo `'51'`.
- [ ] Escribir `sin costos no es utilidad cero`: todos sin costo → utilidad/margen null, vendido sin costo 25000, cobertura `'0.00'`; sin ventas → cobertura null. Venta observada de importe cero con costo 100 → utilidad `'-100'`, margen null. Canceladas, excluidas e internas no aportan ni utilidad ni motivos; congelado huérfano no aporta nada.
- [ ] Escribir `diferencias y total`: diferencia absoluta 100 no se lista, 101 sí, para cliente y mostrador; `cuadra` cliente es informativa, no sustituye la comparación. Total con tienda completa y otra incompleta sigue incompleto; margen global = utilidad conocida / vendido con costo. Cabecera con importe y sin detalles no produce utilidad completa ni margen cero: expone diferencia y ausencia de base de utilidad.
- [ ] Rojo: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test tableroVentas.test.js`.
- [ ] Implementar firma y contrato: LEFT JOIN de costo para no perder faltantes; filtro de venta real idéntico al compartido. Renglón sin fila tras restauración se clasifica con evidencia disponible como faltante, sin escribir. Cobertura usa vendido con costo / venta oficial; no ocultar discrepancias recortándola artificialmente a 100%. Sumar BigInt; nunca usar costo actual para utilidad.
- [ ] Verde: repetir comando rojo.
- [ ] Commit futuro de Claude: `git add backend/tableroVentas.js backend/tableroVentas.test.js`; `git commit -m "feat: calcular utilidad y cobertura de costo congelado"`.

### Tarea 7 [backend] — Cobros desde cortes

**Files:** modificar `backend/tableroVentas.js`; crear `backend/tableroVentasPagos.test.js`.

**Interfaces:** Consumes `sicar_cortes` y `sicar_cortes_pagos`, unión por `(sucursal_id, cor_id)`. Produces `consultarPagosTienda(sqlite, { sucursal_id, desde, hasta }): { estado, cortes, total_centavos, formas }`, `formas: [{ tpa_id, calculado_centavos, porcentaje }]`; añadir `pagos` por tienda y total al resumen.

- [ ] Escribir `suma calculado no contado ni ventas`: dos cortes con efectivo 6000+2000, tarjeta 2000, contado distinto → total `'10000'`, efectivo `'8000'`/`'80.00'`, tarjeta `'2000'`/`'20.00'`; venta oficial 15000 permanece intacta. Mismo cor_id en otra tienda no se mezcla. Corte del mes siguiente queda fuera.
- [ ] Escribir `ocho formas y sin cortes`: incluir IDs 1–8 sin perder Cheque; ninguna fila de corte → sin datos y total null. Corte con pagos de cero → total `'0'`, porcentajes null. Importes con signo se conservan; total no positivo → porcentajes null, sin convertir cobros negativos a positivos. Reenvío de corte reemplaza pagos, no duplica.
- [ ] Rojo: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test tableroVentasPagos.test.js`.
- [ ] Implementar firma usando `calculado_centavos`, nunca contado/retiro ni joins a cobradores que multipliquen pagos. No importar el módulo ESM de pantalla al backend; devolver IDs. La pantalla reutiliza `nombreFormaPago(id)` de `src/sicar/cortesSicar.js`, incluido su fallback. Total sin cobertura completa de cortes se presenta parcial, con tiendas faltantes.
- [ ] Verde: repetir comando rojo.
- [ ] Commit futuro de Claude: `git add backend/tableroVentas.js backend/tableroVentasPagos.test.js`; `git commit -m "feat: resumir formas de pago de cortes sicar"`.

### Tarea 8 [backend] — API y permisos reales

**Files:** crear `backend/tableroVentasRutas.js`, `backend/tableroVentasRutas.test.js`; modificar `backend/server.js`.

**Interfaces:** Consumes funciones T5–T7 y middleware existente. Produces `registrarRutasTableroVentas(app, { obtenerSqlite, obtenerSucursales, requiereLogin, permiso, global, reloj = () => new Date() })`; GET `/api/tablero-negocio/ventas?mes=AAAA-MM` y `/api/tablero-negocio/ventas/serie?desde=AAAA-MM&hasta=AAAA-MM`. `obtenerSqlite()` entrega la conexión usada por SICAR; no abre otra base ni muta repositorio.

- [ ] Escribir `permiso y alcance global`: sin sesión 401; cajera 403; rol con permisos vecinos de cuentas y alcance global pero sin `ver_tablero_negocio` 403; con tablero pero sin global 403; ambos permisos 200 en las dos rutas. `sucursal_id=1` y caja inyectada no limitan ni amplían acceso global. Seguir fixtures reales de `tableroInventarioRutas.test.js`.
- [ ] Escribir `validacion cerrada`: `2026-13`, `2026-1`, vacío, espacios, salto final, arreglo/objeto → 400; mes omitido usa fecha local. Serie rango invertido, extremo ausente, 25 meses → 400; 24 meses → 200; ambos ausentes → últimos 12 meses. Validar calendario/rango representable antes de calcular siguiente mes.
- [ ] Escribir `lectura sin mutacion`: dos GET iguales con reloj inyectado devuelven centavos string/null y `Cache-Control: no-store`; snapshot de tablas de costo, ventas y secuencias permanece idéntico. Error de consulta → 503 sin SQL ni importes en error; detalle de datos no se entrega tras 403.
- [ ] Rojo: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test tableroVentasRutas.test.js`.
- [ ] Implementar firma y registrar junto a `server.js:752-754`, con `requierePermiso('ver_tablero_negocio', resolverPermisosDeRol)` y `requiereAlcanceGlobal(resolverPermisosDeRol)`. No crear permisos ni consultar alcance del selector. Validación devuelve 400 antes del catch operativo de 503.
- [ ] Verde: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test tableroVentasRutas.test.js tableroInventarioRutas.test.js`.
- [ ] Commit futuro de Claude: `git add backend/tableroVentasRutas.js backend/tableroVentasRutas.test.js backend/server.js`; `git commit -m "feat: publicar consultas autorizadas de ventas del tablero"`.

### Tarea 9 [pantalla] — Ventas y utilidad, detalle, CSV y 375 px

**Files:** crear `src/tablero-negocio/VentasUtilidad.jsx`, `src/tablero-negocio/VentasTiendas.jsx`, `src/tablero-negocio/SerieVentas.jsx`, `src/tablero-negocio/utilVentas.js`, `src/tablero-negocio/utilVentas.test.js`; modificar `src/tablero-negocio/TableroNegocio.jsx`.

**Interfaces:** Consumes resumen/serie HTTP, `apiFetch`, `pesosDeCentavos`, `nombreFormaPago`, `descargarCSV(nombreArchivo, encabezados, filas)`. Produces componentes `VentasUtilidad({ onDenegado })`, `VentasTiendas({ resumen })`, `SerieVentas({ serie })`; helpers `presentarVenta(tienda)`, `filasCSVVentas(resumen)`, `prepararSerieVentas(serie)`, `crearControlCargaVentas()` con métodos `iniciar(mes)`, `aceptar(turno, resultado)`, `cerrar()` y `estado()`.

- [ ] Escribir `presentacion conserva desconocidos`: 25000 vendido, utilidad conocida 2600 y cobertura 80 → `$250.00`, utilidad parcial `$26.00`, `80.00% con costo`; null se rotula «sin datos», «sin historia» o «sin costos», nunca `$0.00`. Comparación 20% → flecha verde; −10% → roja; cero → sin flecha; referencia cero → «antes $0», cambio visible y sin porcentaje.
- [ ] Escribir `csv reproduce tabla`: columnas mes/periodo parcial, tienda/total, ventas, ambas referencias/cambios/%/estados, utilidad/estado, margen, cobertura, vendido sin costo/renglones, efectivo/tarjeta y avisos. Centavos `'12345'` → `'123.45'`; null → celda vacía con estado; incompleta nunca exportada como completa. Probar nombre con coma/comillas/fórmula mediante exportador existente, sin duplicar escape.
- [ ] Escribir `serie y peticiones viejas`: puntos 10000/null/0 producen 100/null/0 para dibujo y tooltip exacto; serie vacía no inventa puntos. Carga A noviembre, B diciembre; resolver B y después A conserva diciembre. Tras 401/403 o cerrar, borrar resumen/serie, invalidar todos los turnos; respuesta exitosa tardía no restaura datos. Error limpia el periodo anterior y permite reintentar.
- [ ] Rojo: desde raíz, `node --preserve-symlinks --preserve-symlinks-main --test src/tablero-negocio/utilVentas.test.js` (equivalente desde backend: `cd backend && node --preserve-symlinks --preserve-symlinks-main --test ../src/tablero-negocio/utilVentas.test.js`).
- [ ] Implementar firmas y conectar **el control probado** a las peticiones reales. Insertar sección antes de inventario; `onDenegado` activa el cierre de todo el tablero. El padre invalida también consultas pendientes de inventario/historial al negar acceso. Mantener carga, vacío, error/reintento; al cambiar mes no mostrar cifras del anterior bajo título nuevo. Actualizar pie a «Gastos: siguiente fase».
- [ ] Tabla desktop y tarjetas móvil; detalle expandible con cliente/mostrador, motivos y montos sin costo, diferencia >$1, cobertura y las ocho formas. Mostrar «sin restar devoluciones» y «Dinero que entró por forma de pago (cortes SICAR)» con nota de abonos/anticipos y diferencia respecto a ventas. El 4% no se valida ni se convierte en estimación de margen por pago.
- [ ] Gráfica Recharts de 12 meses, leyenda por tienda, `connectNulls={false}`, tooltip con cifras exactas; convertir a Number solo para dibujo. Botones táctiles, detalle y selector legibles a 375 px, sin desplazamiento horizontal del documento. CSV del mes visible, deshabilitado sin datos o al cambiar periodo.
- [ ] Verde: `node --preserve-symlinks --preserve-symlinks-main --test src/tablero-negocio/utilVentas.test.js src/tablero-negocio/utilInventario.test.js`. No instalar runner JSX; montaje, concurrencia real y ancho se verifican por Claude en navegador.
- [ ] Commit futuro de Claude: `git add src/tablero-negocio/VentasUtilidad.jsx src/tablero-negocio/VentasTiendas.jsx src/tablero-negocio/SerieVentas.jsx src/tablero-negocio/utilVentas.js src/tablero-negocio/utilVentas.test.js src/tablero-negocio/TableroNegocio.jsx`; `git commit -m "feat: mostrar ventas utilidad y exportacion por tienda"`.

### Tarea 10 [backend] [pantalla] — Revisión independiente y verificación final

**Files:** no crear archivos; si hay hallazgos, modificar únicamente los archivos y pruebas de T1–T9 afectados.

**Interfaces:** Consumes contratos y fixtures T1–T9. Produces evidencia de suite, lint, build, revisión de líneas y navegador. No introduce firmas de producción: es una puerta de aceptación, no una función ficticia para fabricar TDD.

- [ ] Claude revisa los cinco Review Focus y las decisiones técnicas. Si detecta fallo, primero añade un caso concreto al test dueño: por ejemplo `restaurar 76 elimina costo del futuro` debe esperar tabla vacía antes de reapertura, nunca `'99900'` del destino. Ejecuta rojo con `cd backend && node --preserve-symlinks --preserve-symlinks-main --test sicarRespaldo.test.js`; corrige solo la firma responsable y repite verde. Si no hay hallazgo, no fabricar una prueba roja artificial.
- [ ] Implementador entrega resultados de pruebas acotadas; Claude ejecuta **fuera del worktree**, sobre la misma revisión integrada en un entorno de verificación acordado, `cd backend && node --preserve-symlinks --preserve-symlinks-main --test`. No mover, hacer merge ni modificar otra rama para eludir la regla sin autorización.
- [ ] Desde raíz de esa revisión: `npm run lint` (script `eslint src backend`) y `npm run build` (script `vite build`); cero errores nuevos, suite sin fallas. Usar paquetes instalados, sin `npx` que pueda descargar herramientas. Verificar también los tests de presentación de T9.
- [ ] Revisar todos los `.js`/`.jsx` tocados: ninguna línea >200 caracteres, UTF-8 correcto, dinero sin float, ningún cambio a agente/contrato/spec/dependencias/render. `git diff --check` y staging por rutas explícitas. Repetir solo verificaciones afectadas si hay correcciones.
- [ ] Commit futuro **solo si hubo ajustes** y por Claude: para el ejemplo anterior, `git add backend/sicarRespaldo.js backend/sicarRespaldo.test.js`; `git commit -m "fix: cerrar hallazgos del tablero de ventas"`. Para otros hallazgos enumerar las rutas reales de T1–T9; no usar comodines ni añadir archivos ajenos. Sin cambios no hay commit de aceptación.

## Prueba en navegador (la hace Claude, no el implementador)

- [ ] Usar datos locales de prueba con tienda completa, incompleta y sin historia; iniciar sesión autorizada y esperar el GPS del login si corresponde. Ventas y utilidad aparece arriba del inventario; inventario conserva su consulta y CSV.
- [ ] Seleccionar diciembre con reloj/datos al día 10: rótulo parcial y referencias del 1 al 10; noviembre cerrado usa todo el mes. Cotejar misma tienda/mes con Objetivos: centavos idénticos y nota «sin restar devoluciones» visible.
- [ ] Abrir detalle del fixture 25000/2600: vendido sin costo `$50.00`, un renglón, cobertura 80%, utilidad `$26.00` incompleta y margen 13% sobre lo costeado; total también incompleto. Todos sin costo no muestra utilidad cero.
- [ ] Ver primera venta dentro del mes de referencia: «sin historia», sin flecha/% inventado; referencia cero con historia: «antes $0» y cambio en pesos. Tienda sin ventas cargadas sigue visible; MercadoLibre no aparece en esta sección.
- [ ] Revisar efectivo 80% y tarjeta 20%, Cheque y demás formas en detalle; nota de abonos/anticipos visible. Diferencia de 101 centavos aparece y la de 100 no; cifras de cortes no sustituyen ventas.
- [ ] Reenviar localmente venta con orden distinto y mover mostrador→cliente; actualizar costo actual. Refrescar: venta no duplicada, utilidad congelada idéntica. Caso pendiente con costo tardío válido sí se resuelve.
- [ ] Cambiar mes rápidamente con red lenta y resolver respuestas fuera de orden: título, tabla, detalle, CSV y gráfica pertenecen al último periodo. Simular fallo: no quedan datos anteriores bajo el nuevo título; reintento recupera. Logout/401/403 borra todos los importes y respuestas tardías no los recuperan.
- [ ] Cajera y rol con permisos vecinos: navegación y llamadas HTTP a ambas rutas denegadas; rol con tablero sin alcance global también 403 aunque envíe `sucursal_id`. No basta esconder menú.
- [ ] Gráfica con hueco y cero real: hueco sin conexión ni caída a cero; tooltip exacto y leyenda táctil. Descargar CSV, abrirlo y cotejar importes, campos desconocidos vacíos, estados, cobertura y periodo; no confundir parcial con total definitivo.
- [ ] Desktop y ancho **375 px**: tarjetas, selector, flechas, advertencias, botón CSV y detalle utilizables; `scrollWidth` del documento no supera su ancho visible. Inventario e historial conservan su comportamiento. Claude documenta evidencia y hallazgos; Victor conserva autorización de merge/publicación.
