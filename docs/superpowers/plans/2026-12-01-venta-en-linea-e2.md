# Venta en línea — Entrega 2 (alta y existencia en la página) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** CORPUNISOUND da de alta en unisoundimusa.com (PrestaShop 9.1.3) los productos autorizados en la Entrega 1, apagados; los prende solo cuando cumplen todo y cada 5 minutos les pone la existencia publicable de CEDIS.

**Architecture:** El agente SICAR de CEDIS manda un aviso de vida en cada corrida; el servidor calcula si la lectura de CEDIS sirve para internet. Un ciclo en `server.js` (cada 5 min, sin traslapes) lee el catálogo de la Entrega 1, los pedidos abiertos de la página y el estado actual de cada producto en PrestaShop, decide con una función pura qué debe estar prendido, con qué precio y cuántas piezas, y escribe solo las diferencias por el webservice, dejando bitácora y avisos. Parte 2a (aviso de vida, secciones, alta apagada) va a producción antes que 2b (prender, existencia, precio, pausa).

**Tech Stack:** Node 20 (`fetch` nativo), better-sqlite3, `fast-xml-parser` (ya en `backend/package.json`), React/Vite en `src/venta-en-linea/`, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-01-venta-en-linea-e2-negocio.md` (decisiones congeladas de Victor, 1-dic). Antecedentes: `docs/superpowers/plans/2026-11-29-venta-en-linea-negocio-v3.md` y `docs/superpowers/plans/2026-11-29-venta-en-linea-e1.md`.

## Global Constraints

- Ninguna dependencia nueva. XML con `fast-xml-parser` (XMLParser y XMLBuilder); HTTP con `fetch` nativo.
- Ninguna línea de más de 200 caracteres en `.js`/`.jsx` de `src/` o `backend/`.
- Nada escribe en SICAR. Nada sube archivos a Render. Nada borra productos ni categorías en PrestaShop (ningún DELETE).
- Fuente única de existencia: CEDIS = sucursal 6 (`backend/ventaEnLinea/constantes.js`). MercadoLibre fuera.
- Publicable = existencia CEDIS − piezas comprometidas en pedidos web − colchón; colchón = 1 pieza si precio web > 500000 centavos; nunca negativo; existencia con decimales ⇒ 0.
- Prender solo si: autorizado vigente (`autorizacion.efectiva` de la E1) Y precio web Y al menos 1 foto en PrestaShop Y publicable > 0 Y CEDIS fresco Y sin pausa.
- Frescura CEDIS: en horario laboral, 30 min sin aviso de vida ⇒ todo a 0; fuera de horario vale la lectura de cierre (decisión 1 del spec).
- Nombre solo al crear; después CORPUNISOUND controla únicamente precio, existencia, activo y sección (decisión 3).
- Precio distinto en la página ⇒ se regresa al precio web y se registra aviso `PRECIO_REGRESADO` (decisión 4).
- Secciones automáticas departamento > categoría de SICAR (decisión 2); solo se tocan las que CORPUNISOUND creó.
- La llave de escritura sale solo de `process.env.PRESTASHOP_LLAVE`; la URL de `process.env.PRESTASHOP_URL`. Nunca en base, logs, respuestas HTTP, bitácora ni Sentry. Se manda por cabecera `Authorization: Basic`, nunca como `ws_key` en la URL.
- Fallo cerrado: si una lectura o escritura a PrestaShop falla o no se confirma, el producto afectado queda con cantidad 0 y apagado en el siguiente intento; un estado de pedido desconocido compromete piezas.
- Permiso nuevo `pausar_venta_en_linea` en `backend/permisosCatalogo.js` (módulo `venta_en_linea`); ningún permiso prestado.
- Tablas nuevas `venta_web_*` entran a las listas fijas de `backend/sicarRespaldo.js` con prueba de respaldo y restauración.
- Mensajes de commit sin acentos; staging por rutas explícitas; nada de push/merge/rebase.
- Pruebas: `backend/testHelpers.js` exporta solo `construirDBPrueba` y `sembrarCuentas`; patrón `prepararDB()` local copiado de `backend/cajas.test.js`. Toda prueba nueva debe verse ROJA antes de implementar.
- Las pruebas nunca tocan la página real: usan el doble `backend/ventaEnLinea/prestashop/falso.js` (Tarea 4).

## Datos verificados en la página real (1-dic, llave de solo lectura, solo GET)

- PrestaShop responde JSON con `output_format=JSON`; `products?schema=blank` funciona; el producto trae `associations.images` y `associations.stock_availables`.
- Los productos existentes usan `id_tax_rules_group = 9` y precio sin IVA con 6 decimales (`"23.900000"`).
- Estados de pedido (`order_states`): 2 Pago aceptado, 3 Preparación en curso, 4 Enviado, 5 Entregado, 6 Cancelado, 7 Reembolsado, 8 Error en pago, 9/12 Bajo pedido, 10 Transferencia, 11 Pago remoto, 13 Contra entrega, 1 Cheque, 14-35 estados de módulos de pago (PayPal, Stripe, OXXO, SEPA…). Total 35.

## Review Focus

1. **CEDIS apagada en horario laboral** → a los 30 min toda la página en 0 y apagada; al volver el aviso, se recupera sola en el siguiente ciclo. (Prueba en Tarea 3 y Tarea 11.)
2. **Timeout al crear un producto que sí se creó** → el siguiente ciclo lo encuentra por referencia y lo adopta; nunca dos productos con la misma clave. (Tarea 7.)
3. **Pedido con un estado nuevo que instaló un módulo de pago** → compromete piezas y deja aviso `ESTADO_PEDIDO_DESCONOCIDO`. (Tarea 9.)
4. **Render reinicia a media escritura o dos ciclos se encimarían** → candado en base con vencimiento; un ciclo nunca corre dos veces a la vez. (Tarea 12.)
5. **Respuesta de error de PrestaShop que trae la URL o el XML** → nunca llega al navegador, a la bitácora ni a Sentry; solo el código. (Tarea 4.)

## Correcciones de la revisión independiente (1-dic) — obligatorias

Revisión de un agente Claude independiente sobre d12a826. Claude verificó en código las marcadas ✔. Cada corrección manda
sobre el texto original de su tarea.

- **G1 (Tareas 7, 11) — ventas sin existencia.** Al dar de alta y en cada ciclo, `stock_available.out_of_stock = 0` y
  `depends_on_stock = 0`; si se encuentran distintos, apagar el producto y aviso `VENTA_SIN_EXISTENCIA_PERMITIDA`. Prueba en
  la Tarea 11. En la lista de Victor: "Permitir pedidos fuera de stock" = No en la configuración general de la tienda.
- **G2 (Tareas 5, 11, 12) — interruptores que fallan abriendo.** Con `ps_activo` falso, ausente o ilegible, el ciclo pone en 0
  y apaga todo lo mapeado que esté prendido (no "no hace nada"). `pausa` ausente o ilegible cuando ya hay productos mapeados
  = pausa activa hasta que alguien reanude. Pruebas: restaurar una base sin `venta_web_config` apaga todo.
- ✔ **M1 (Tarea 5) — respaldos.** `backend/sicarRespaldo.js` reconoce cada copia por su lista exacta (`TABLAS_15` …
  `TABLAS_58`, `GENERACIONES`). Antes de agregar tablas, congelar la lista actual como su propia generación (con y sin
  `TABLAS_LEADS`) y probar "una copia de hoy restaura".
- ✔ **M2 (Tarea 9) — pedidos por producto, no por texto.** `normalizarClave` distingue mayúsculas a propósito
  (`ventaEnLinea/identidad.js:3-5`): no cambiarla. Cada renglón de pedido se ata por `product_id` contra
  `venta_web_ps_productos`; la `reference` es respaldo solo si coincide exacta. Quitar el caso "minúsculas" de la prueba. En
  todo PUT, `reference` vuelve a ser la clave.
- **M3 (Tarea 9) — pedidos viejos.** Leer TODOS los pedidos cuyo estado no libera (consulta ligera `display=[id,current_state]`
  sin filtro de fecha, paginada) y luego sus renglones. Un pedido abierto nunca deja de apartar por antigüedad.
- **M4 (Tarea 11) — precios por regla.** La llave también lee `specific_prices` y `combinations`. Producto mapeado con
  precio específico, regla o combinaciones = apagado con aviso `PRECIO_POR_REGLA` / `TIENE_COMBINACIONES`.
- **M5 (Tarea 11) — PUT.** Leer el producto en XML y devolver el mismo documento modificado (no JSON→XML). Corregir sección
  solo cambia `id_category_default` y agrega esa sección si falta; nunca quita categorías puestas por la administradora.
  Antes de prender `ps_activo`, prueba manual de PUT contra un producto de prueba en la tienda real (lista de Victor).
- **M6 (Tarea 12) — candado.** Tope total del ciclo 8 minutos (al llegar, deja de escribir prendidos y sale); el candado se
  renueva antes de cada escritura; lecturas por lotes con `filter[id]=[a|b|…]`.
- ✔ **M7 (Tareas 1, 3) — reloj de CEDIS.** Hecho en la Tarea 1: se guarda `toISOString()` de `min(comparadas_en, recibido)`.
- ✔ **M8 (nueva Tarea 2.1) — existencias omitidas.** `corrida.js` salta las que no sabe leer (`omitidas`) y el servidor
  conserva el valor viejo, pero el aviso dice "todo comparado". Ver Tarea 2.1.
- ✔ **M9 (Tarea 8) — mantenimiento.** `iniciarCiclo` recibe `mantenimiento` y no corre mientras `estaActivo()`.
- **M10 (Tarea 7) — claves raras.** Claves con `|`, `[`, `]`, `%`, `,` o espacios internos no se dan de alta (aviso
  `CLAVE_NO_PUBLICABLE`); el filtro va codificado en la URL y se confirma que la coincidencia sea exacta.
- **Menores:** clasificación en conflicto o sin departamento ⇒ no se da de alta, aviso `SIN_SECCION` (Tarea 7); releer la
  pausa antes de cada escritura que prenda (Tarea 11); reanudar usa el mismo permiso que pausar y queda en bitácora (decirlo
  a Victor); `sicar_envios` crecerá ~105,000 filas/año con avisos: tarea aparte de poda, no bloquea.

---

## Parte 2a — aviso de vida, secciones y alta apagada (no prende nada)

### Task 1: Aviso de vida en el servidor

**Files:**
- Modify: `backend/sicarIngesta.js` (`validarSobreSicar`, `validarLoteSicar`)
- Modify: `backend/sicarRepositorio.js` (esquema y aplicación del lote)
- Modify: `backend/sicarRepositorio.test.js:69` (la foto de tablas `sicar_%` incluye la nueva)
- Test: `backend/sicarAvisoVida.test.js`

**Interfaces:**
- Produces: campo opcional del sobre `existencias_comparadas_en` (ISO UTC). Tabla `sicar_avisos_vida(sucursal_id INTEGER PRIMARY KEY, comparadas_en TEXT NOT NULL, recibido_en TEXT NOT NULL)`. Función `leerAvisoVida(sqlite, sucursalId) -> { comparadas_en, recibido_en } | null` exportada de `sicarRepositorio.js`.

- [ ] **Step 1: Write the failing tests** en `backend/sicarAvisoVida.test.js`:
  - `lote sin cambios con solo existencias_comparadas_en se acepta y guarda el aviso` — sobre con `clientes: [], ventas: []` y `existencias_comparadas_en` = `captured_at`; tras aplicar, `leerAvisoVida(sqlite, 6).comparadas_en` es ese valor y `sicar_tiendas.ultima_recepcion` avanzó.
  - `un aviso mas viejo no pisa uno mas nuevo` — aplicar 10:05 y luego 10:00 (otro lote) ⇒ queda 10:05.
  - `fecha invalida o futura mas de 10 minutos se rechaza` ⇒ código `FECHA_INVALIDA` (reusar el validador `fecha()` y comparar contra la hora del servidor).
  - `comparadas_en posterior a captured_at se rechaza` ⇒ `FECHA_INVALIDA`.
  - `lote viejo sin el campo sigue igual` — un lote de Ocosingo sin el campo se acepta y no crea fila en `sicar_avisos_vida`.
- [ ] **Step 2: Run** `cd backend && node --test sicarAvisoVida.test.js` — Expected: FAIL (`PROPIEDAD_NO_DECLARADA` en el primero).
- [ ] **Step 3: Implement**: agregar `'existencias_comparadas_en'` a la lista de `objeto()` en `validarSobreSicar`; validarla en `validarLoteSicar`; crear la tabla en el esquema de `sicarRepositorio.js` y hacer `INSERT ... ON CONFLICT(sucursal_id) DO UPDATE SET ... WHERE excluded.comparadas_en > sicar_avisos_vida.comparadas_en` dentro de la misma transacción que aplica el lote. Actualizar la lista esperada de `foto()` en `sicarRepositorio.test.js` si alguna prueba compara nombres de tablas.
- [ ] **Step 4: Run** `node --test sicarAvisoVida.test.js sicarIngesta.test.js sicarRepositorio.test.js` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(venta-en-linea-e2): servidor acepta aviso de vida de existencias`

### Task 2: Aviso de vida en el agente

**Files:**
- Modify: `agente-sicar/corrida.js` (`vacio`, `descartable`, `mandarExistencias`, ~líneas 56-62 y 387-436)
- Modify: `agente-sicar/configuracion.js` (interruptor `aviso_de_vida`)
- Modify: `agente-sicar/LEEME.md` (sección de existencias)
- Test: `agente-sicar/corrida.test.js`, `agente-sicar/contrato.test.js`

**Interfaces:**
- Consumes: campo `existencias_comparadas_en` de la Tarea 1.
- Produces: con `config.aviso_de_vida === true` (y `config.existencias === true`), cada corrida que termina de leer TODAS las existencias manda en el último lote de existencias `existencias_comparadas_en` = instante en que terminó la lectura; si no hubo cambios, manda un lote que solo trae ese campo. Con el interruptor apagado el agente se comporta exactamente como hoy.

- [ ] **Step 1: Write the failing tests** en `corrida.test.js` (con la fuente falsa que ya usa el archivo):
  - `sin cambios y con aviso_de_vida manda un lote con solo existencias_comparadas_en`.
  - `con cambios el aviso va solo en el ultimo tramo` (501 cambios ⇒ 2 lotes; solo el segundo trae el campo).
  - `sin aviso_de_vida y sin cambios no manda nada` (regresión de hoy).
  - `si la lectura de existencias falla a medias no manda aviso`.
  - `lote atorado con solo aviso es descartable`.
  - En `contrato.test.js`: el lote con el campo pasa `validarLoteSicar` del servidor.
- [ ] **Step 2: Run** `cd agente-sicar && node --test corrida.test.js contrato.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement**: `vacio` cuenta `existencias_comparadas_en` como contenido; `descartable` lo acepta; en `mandarExistencias` tomar `terminada = new Date(reloj()).toISOString()` al salir del ciclo de lectura y ponerlo en el último tramo (o en un tramo vacío si `items` está vacío). Documentar el interruptor en LEEME: se prende solo en CEDIS y solo con un servidor que ya tenga la Tarea 1.
- [ ] **Step 4: Run** los dos archivos — Expected: PASS.
- [ ] **Step 5: Commit** `feat(agente-sicar): aviso de vida en cada corrida de existencias`

### Task 2.1: Existencias omitidas en el aviso de vida

**Files:** `agente-sicar/corrida.js`, `backend/sicarIngesta.js`, `backend/sicarRepositorio.js`; tests en
`agente-sicar/corrida.test.js`, `agente-sicar/contrato.test.js`, `backend/sicarAvisoVida.test.js`.

**Interfaces:**
- Produces: campo opcional `existencias_omitidas` (arreglo de `art_id` texto, hasta 500, únicos) que solo viaja junto con
  `existencias_comparadas_en`; columna `sicar_avisos_vida.omitidas_json TEXT NOT NULL DEFAULT '[]'` que se reemplaza con cada
  aviso aceptado; `leerAvisoVida` devuelve también `omitidas: string[]`. Más de 500 omitidas ⇒ el agente no manda aviso
  (CEDIS no fresca, falla cerrando).
- La decisión (Tarea 10) trata un `art_id` de CEDIS en `omitidas` como `SIN_DATO_CEDIS`.

- [ ] **Step 1: Tests**: el aviso lleva las omitidas de esa vuelta; sin omitidas va `[]`; 501 omitidas ⇒ sin aviso; el
  servidor rechaza `existencias_omitidas` sin `existencias_comparadas_en` (`DATOS_INVALIDOS`) y ids repetidos (`ID_DUPLICADO`).
- [ ] **Step 2-4:** rojo, implementar, verde. **Step 5: Commit** `feat(venta-en-linea-e2): omitidas de CEDIS en el aviso de vida`

### Task 3: Frescura de CEDIS para internet

**Files:**
- Create: `backend/ventaEnLinea/frescura.js`
- Test: `backend/ventaEnLinea/frescura.test.js`

**Interfaces:**
- Consumes: `leerAvisoVida` (Tarea 1); `venta_web_config` clave `horario_cedis`.
- Produces: `HORARIO_DEFAULT = { dias: [1,2,3,4,5,6], inicio: '09:00', fin: '18:00', umbral_min: 30 }` (días: 0 domingo … 6 sábado, zona `America/Mexico_City`); `frescuraCedis(sqlite, ahora: Date) -> { fresca: boolean, motivo: 'SIN_AVISO'|'VENCIDA'|'CIERRE_VALIDO'|'AL_DIA', comparadas_en: string|null }`.

Regla: "lectura de cierre válida" = `comparadas_en ≥ (último cierre laboral − umbral)`, donde el "último cierre" es el `fin` del día laboral más reciente ya terminado. Fuera de horario: fresca si la lectura de cierre es válida (`CIERRE_VALIDO`). En horario: fresca si `ahora − comparadas_en ≤ umbral` (`AL_DIA`), o si todavía no pasan `umbral` minutos desde el `inicio` de hoy y la lectura de cierre es válida (gracia de apertura, `CIERRE_VALIDO`). Sin aviso o configuración ilegible ⇒ no fresca.

- [ ] **Step 1: Write the failing tests** (tabla de casos, horas locales de Ciudad de México):
  - martes 11:00, aviso 10:45 ⇒ fresca `AL_DIA`; aviso 10:29 ⇒ `VENCIDA`.
  - martes 22:00, aviso 17:50 ⇒ `CIERRE_VALIDO`; aviso 17:00 ⇒ `VENCIDA`.
  - miércoles 08:30 (antes de abrir), aviso martes 17:45 ⇒ `CIERRE_VALIDO`.
  - domingo 14:00, aviso sábado 17:40 ⇒ `CIERRE_VALIDO`.
  - martes 09:20, aviso lunes 17:45 ⇒ `CIERRE_VALIDO` (gracia de apertura); martes 09:31 con el mismo aviso ⇒ `VENCIDA`.
  - sin fila ⇒ `SIN_AVISO`; `horario_cedis` con JSON roto ⇒ no fresca.
- [ ] **Step 2: Run** `node --test ventaEnLinea/frescura.test.js` — Expected: FAIL (módulo no existe).
- [ ] **Step 3: Implement** con `Intl.DateTimeFormat('es-MX', { timeZone: 'America/Mexico_City', ... })` para obtener día y hora local (como hace `backend/fechas.js`).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(venta-en-linea-e2): frescura de CEDIS con horario y lectura de cierre`

### Task 4: Cliente de PrestaShop y su doble

**Files:**
- Create: `backend/ventaEnLinea/prestashop/cliente.js`
- Create: `backend/ventaEnLinea/prestashop/falso.js`
- Test: `backend/ventaEnLinea/prestashop/cliente.test.js`

**Interfaces:**
- Produces: `crearCliente({ url, llave, fetchImpl = fetch, timeoutMs = 15000 }) -> { get(recurso, query), post(recurso, objeto), put(recurso, id, objeto) }` que devuelve objetos JS; `clienteDesdeEntorno() -> cliente | null` (null si falta `PRESTASHOP_URL` o `PRESTASHOP_LLAVE`). `class ErrorPrestaShop extends Error { codigo: 'PS_TIEMPO'|'PS_HTTP_401'|'PS_HTTP_4XX'|'PS_HTTP_5XX'|'PS_RESPUESTA' }` cuyo `message` es solo el código.
- GET usa `output_format=JSON`; POST/PUT mandan XML `<prestashop><recurso>…</recurso></prestashop>` armado con `XMLBuilder` y leen la respuesta con `XMLParser`.
- `crearPrestaShopFalso() -> { url, llave, cerrar(), datos: { products, stock_availables, categories, orders, order_details }, fallarSiguiente(codigo) }`: servidor `http` en puerto aleatorio que implementa solo los recursos y filtros usados en este plan (`filter[reference]`, `filter[link_rewrite]`, `filter[id_parent]`, `display=full`), rechaza llave incorrecta con 401 y crea `stock_availables` al crear un producto como lo hace PrestaShop.

- [ ] **Step 1: Write the failing tests**:
  - `get manda Authorization Basic y nunca ws_key en la URL` (el falso registra la URL y cabeceras recibidas).
  - `post de producto devuelve el id creado`.
  - `timeout da PS_TIEMPO`; `401 da PS_HTTP_401`; `500 da PS_HTTP_5XX`.
  - `el mensaje de error nunca contiene la llave, la URL ni el cuerpo` (assert sobre `String(err)` y `err.stack`).
  - `clienteDesdeEntorno sin variables devuelve null`.
- [ ] **Step 2: Run** `node --test ventaEnLinea/prestashop/cliente.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** ambos archivos.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(venta-en-linea-e2): cliente del webservice de PrestaShop y doble para pruebas`

### Task 5: Tablas de la Entrega 2 y su respaldo

**Files:**
- Modify: `backend/ventaEnLinea/migracion.js` (versión 2 del esquema)
- Modify: `backend/sicarRespaldo.js:23-24` y `:88-89` (listas fijas)
- Test: `backend/ventaEnLinea/migracionE2.test.js`, `backend/sicarRespaldo.test.js`

**Interfaces:**
- Produces tablas:
  - `venta_web_ps_categorias(selector TEXT PRIMARY KEY, departamento TEXT NOT NULL, categoria TEXT, id_category INTEGER NOT NULL UNIQUE, link_rewrite TEXT NOT NULL UNIQUE, creada_en TEXT NOT NULL)`; `selector` = `JSON.stringify([departamento, categoria|null])`.
  - `venta_web_ps_productos(clave TEXT PRIMARY KEY REFERENCES venta_web_productos(clave), id_product INTEGER NOT NULL UNIQUE, id_stock_available INTEGER, creado_en TEXT NOT NULL, origen TEXT NOT NULL CHECK (origen IN ('creado','adoptado')), ultimo_estado_json TEXT, revisado_en TEXT)`.
  - `venta_web_ps_escrituras(id INTEGER PRIMARY KEY, ciclo_id TEXT NOT NULL, clave TEXT, recurso TEXT NOT NULL, id_externo INTEGER, accion TEXT NOT NULL, antes_json TEXT, despues_json TEXT, resultado TEXT NOT NULL, fecha TEXT NOT NULL)` — bitácora de cada escritura; actor = sistema, o quien pausó.
  - `venta_web_ps_avisos(id INTEGER PRIMARY KEY, codigo TEXT NOT NULL, clave TEXT, detalle_json TEXT, primera_vez TEXT NOT NULL, ultima_vez TEXT NOT NULL, veces INTEGER NOT NULL, atendido INTEGER NOT NULL DEFAULT 0, UNIQUE(codigo, clave))`.
  - `venta_web_config` claves nuevas: `horario_cedis`, `pausa` (`{ activa, actor_id, actor_login, fecha }`), `estados_que_liberan` (ver Tarea 9), `ps_id_lang`, `ps_id_tax_rules_group`, `ps_id_categoria_raiz`, `ps_activo` (interruptor 2b, default `false`), `ciclo_candado`.

- [ ] **Step 1: Write the failing tests**: migrar dos veces es idempotente y deja `venta_web_esquema` con versiones 1 y 2; `CHECK` de `origen` rechaza otro valor; en `sicarRespaldo.test.js`, respaldar y restaurar conserva filas de las cuatro tablas nuevas, y un respaldo viejo sin ellas restaura sin fallar y deja las tablas vacías.
- [ ] **Step 2: Run** `node --test ventaEnLinea/migracionE2.test.js sicarRespaldo.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement**: agregar el esquema 2 a `migrarVentaEnLinea` y las cuatro tablas a las dos listas de `sicarRespaldo.js` (las tres de decisiones/registro también a `DECISIONES_WEB` si la restauración separa decisiones de catálogo; seguir el criterio que la E1 usó para `venta_web_bitacora`).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(venta-en-linea-e2): tablas de la pagina con respaldo`

### Task 6: Secciones desde SICAR

**Files:**
- Create: `backend/ventaEnLinea/pagina/categorias.js`
- Test: `backend/ventaEnLinea/pagina/categorias.test.js`

**Interfaces:**
- Consumes: cliente (Tarea 4), `venta_web_ps_categorias` y `ps_id_categoria_raiz`, `ps_id_lang` (Tarea 5).
- Produces: `asegurarCategoria(cliente, sqlite, { departamento, categoria }, cicloId) -> Promise<id_category>`.

Reglas: el departamento cuelga de `ps_id_categoria_raiz`; la categoría cuelga del departamento. `link_rewrite` determinista `cu-` + primeros 10 hex de sha256 del selector. Antes de crear se busca por `filter[link_rewrite]`; si existe exactamente una se adopta (si el mapeo se perdió en una restauración). Nombre visible = texto de SICAR tal cual. Nunca se modifica ni borra una categoría que no esté en la tabla. Una categoría que se queda sin productos no se borra.

- [ ] **Step 1: Write the failing tests** contra el falso: crea departamento y categoría la primera vez (2 POST, 2 filas, 2 escrituras en bitácora); la segunda vez no hace POST; con la tabla vacía y la categoría ya en el falso, adopta sin POST; dos categorías con el mismo `link_rewrite` en el falso ⇒ lanza error con código `CATEGORIA_AMBIGUA` y registra aviso.
- [ ] **Step 2: Run** `node --test ventaEnLinea/pagina/categorias.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(venta-en-linea-e2): secciones de la pagina desde SICAR`

### Task 7: Alta apagada de productos autorizados

**Files:**
- Create: `backend/ventaEnLinea/pagina/alta.js`
- Create: `backend/ventaEnLinea/pagina/precio.js`
- Test: `backend/ventaEnLinea/pagina/alta.test.js`, `backend/ventaEnLinea/pagina/precio.test.js`

**Interfaces:**
- Consumes: `construirCatalogo(sqlite, ahora)` de `catalogo.js` (usa `p.autorizacion.efectiva`, `p.clave`, `p.descripcion`, `p.departamento`, `p.categoria`, `p.precio_centavos`), `asegurarCategoria` (Tarea 6).
- Produces: `precioSinIva(centavosConIva) -> string` con 6 decimales (`centavos / 116`, redondeo a 6 decimales); `darDeAltaPendientes(cliente, sqlite, ahora, cicloId, { maximo = 50 }) -> Promise<{ creados, adoptados, omitidos }>`.

Reglas: candidatos = productos con `autorizacion.efectiva` y precio web y sin fila en `venta_web_ps_productos`. Por cada uno: `GET products?filter[reference]=[clave]`; 0 resultados ⇒ POST con `reference` = clave, `name` = descripción de SICAR en `ps_id_lang`, `link_rewrite` = slug de la descripción, `price` = `precioSinIva`, `id_tax_rules_group` = `ps_id_tax_rules_group`, `id_category_default` = sección, `associations.categories` = [sección], `active` = 0, `state` = 1, `available_for_order` = 1, `show_price` = 1, `visibility` = `both`; 1 resultado ⇒ adoptar (`origen = 'adoptado'`, aviso `PRODUCTO_ADOPTADO`); más de 1 ⇒ aviso `REFERENCIA_REPETIDA`, no se toca. Después del POST, poner en 0 su `stock_available`. Tope de 50 altas por ciclo.

- [ ] **Step 1: Write the failing tests**:
  - `precioSinIva(99900)` = `'861.206897'`, y `Math.round(Number(precioSinIva(c)) * 1.16 * 100) === c` para `c` en [1, 99, 100, 1234, 99900, 500001, 100000000].
  - Alta crea un producto apagado con la referencia, la sección y el precio sin IVA, y la cantidad en 0.
  - `timeout despues de crear` (el falso guarda y luego falla con `fallarSiguiente('PS_TIEMPO')`) ⇒ el ciclo siguiente lo adopta y no hay dos productos con esa referencia.
  - Producto no autorizado, excluido, sin precio o con identidad sin observar ⇒ no se da de alta.
  - Con 60 candidatos solo se crean 50.
  - Producto ya mapeado cuyo nombre cambió en la página ⇒ la alta no lo toca (el nombre es de la administradora).
- [ ] **Step 2: Run** `node --test ventaEnLinea/pagina/alta.test.js ventaEnLinea/pagina/precio.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(venta-en-linea-e2): alta apagada de productos autorizados`

### Task 8: Pantalla y ciclo de la Parte 2a

**Files:**
- Create: `backend/ventaEnLinea/pagina/ciclo.js`
- Modify: `backend/ventaEnLinea/rutas.js` (rutas de solo lectura)
- Modify: `backend/server.js` (arranque del ciclo junto a `registrarRutasVentaEnLinea`, ~línea 737)
- Create: `src/venta-en-linea/Pagina.jsx`; Modify: `src/venta-en-linea/VentaEnLinea.jsx` (pestaña "En la página"), `src/venta-en-linea/api.js`, `src/venta-en-linea/modelo.js`
- Test: `backend/ventaEnLinea/pagina/ciclo.test.js`, `backend/ventaEnLinea/rutasPagina.test.js`, `src/venta-en-linea/modelo.test.js`

**Interfaces:**
- Produces: `correrCiclo({ sqlite, cliente, ahora }) -> Promise<{ cicloId, resumen }>` (en 2a: lee fotos de los productos mapeados, asegura secciones y da de alta; no prende nada); `iniciarCiclo({ sqlite, clienteDesdeEntorno, intervaloMs = 300000 })` con `setInterval(...).unref()` y primera corrida a los 60 s.
- Rutas (todas `requiereLogin` + `ver_venta_en_linea`, `Cache-Control: no-store`): `GET /api/venta-en-linea/pagina` (por clave: `id_product`, `tiene_foto`, `activo_en_pagina`, `cantidad_en_pagina`, `motivo_apagado`, `revisado_en`; más `conexion: 'sin_llave'|'ok'|'error'`, `cedis: frescuraCedis(...)`, `pausa`, `ultimo_ciclo`), `GET /api/venta-en-linea/pagina/avisos`, `GET /api/venta-en-linea/pagina/escrituras?clave=`.

- [ ] **Step 1: Write the failing tests**: sin variables de entorno el ciclo no llama a la red y la ruta responde `conexion: 'sin_llave'`; con el falso, un ciclo da de alta un autorizado y la ruta lo lista con `tiene_foto: false` y `motivo_apagado: 'SIN_FOTO'`; la ruta sin `ver_venta_en_linea` (rol con `capturar_precio_web` pero sin ver) ⇒ 403; ninguna respuesta contiene la llave ni la URL de la tienda (assert sobre el JSON serializado).
- [ ] **Step 2: Run** `node --test ventaEnLinea/pagina/ciclo.test.js ventaEnLinea/rutasPagina.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement**. Pantalla: tabla por producto con "En la página / Foto / Prendido / Piezas / Por qué está apagado", la línea de CEDIS (`AL_DIA`/`CIERRE_VALIDO`/`VENCIDA`/`SIN_AVISO` en palabras) y la lista de avisos; sin botones de escritura en 2a. Sin desborde a 390 px.
- [ ] **Step 4: Run** pruebas + `npx eslint src backend` (0 errores) + `npx vite build`.
- [ ] **Step 5: Navegador**: backend local con `PRESTASHOP_URL`/`PRESTASHOP_LLAVE` apuntando al falso (script `node backend/ventaEnLinea/prestashop/falso.js --puerto 4500` que imprime url y llave), autorizar un grupo, esperar un ciclo, ver el producto "En la página: sí, Foto: no". Ancho de celular.
- [ ] **Step 6: Commit** `feat(venta-en-linea-e2): ciclo y pantalla de la parte 2a`

**Fin de la Parte 2a.** Revisión independiente, merge y producción los decide Victor. Antes de 2b: agente nuevo instalado en CEDIS con `aviso_de_vida: true` y llave de escritura en Render.

---

## Parte 2b — prender, existencia cada 5 minutos, precio y pausa

### Task 9: Piezas comprometidas en pedidos

**Files:**
- Create: `backend/ventaEnLinea/pagina/pedidos.js`
- Test: `backend/ventaEnLinea/pagina/pedidos.test.js`

**Interfaces:**
- Produces: `ESTADOS_QUE_LIBERAN_DEFAULT = [4, 5, 6, 7, 8, 18, 28, 29, 30]` (Enviado, Entregado, Cancelado, Reembolsado, Error en pago, Authorization voided, Transaction Canceled/Declined/Refunded); `piezasComprometidas(cliente, sqlite, cicloId) -> Promise<Map<clave, piezas>>`.

Reglas: un pedido compromete piezas si su `current_state` NO está en `estados_que_liberan` (lista blanca de lo que libera: un estado nuevo o desconocido compromete). Se leen `orders` con `current_state` y sus `order_details` (`product_reference`, `product_quantity`); la referencia se normaliza con `normalizarClave`. Un renglón cuya referencia no está mapeada ⇒ aviso `PEDIDO_SIN_CLAVE` (no compromete nada que se pueda restar, pero queda a la vista). Un pedido sin pagar con más de 7 días ⇒ aviso `PEDIDO_SIN_PAGAR_VIEJO` (sigue comprometiendo). Si la lectura de pedidos falla, la función lanza y el ciclo pone todo en 0 (Tarea 11).

- [ ] **Step 1: Write the failing tests**: pedido en 2 (Pago aceptado) con 2 piezas ⇒ 2; en 4 (Enviado) ⇒ 0; en 23 (existe en `order_states` y no libera) ⇒ compromete sin aviso; en 99 (no existe en `order_states`) ⇒ compromete y aviso `ESTADO_PEDIDO_DESCONOCIDO`; dos pedidos de la misma clave suman; referencia con espacios o minúsculas se normaliza; renglón sin referencia ⇒ aviso; error de red ⇒ rechaza la promesa.
- [ ] **Step 2: Run** `node --test ventaEnLinea/pagina/pedidos.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement**. Paginar `orders` con `limit=offset,100` y filtrar en el servidor por `filter[current_state]` no es posible para "no está en": leer los pedidos de los últimos 120 días por `filter[date_add]` y avisar `PEDIDO_ABIERTO_ANTIGUO` si hay uno abierto más viejo.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(venta-en-linea-e2): piezas comprometidas en pedidos de la pagina`

### Task 10: Decisión por producto (función pura)

**Files:**
- Create: `backend/ventaEnLinea/pagina/decision.js`
- Test: `backend/ventaEnLinea/pagina/decision.test.js`

**Interfaces:**
- Produces: `decidir({ producto, comprometidas, frescura, pausa, tieneFoto }) -> { activo: boolean, cantidad: number, precio_sin_iva: string|null, motivo: null|'PAUSA'|'CEDIS_SIN_AVISO'|'NO_AUTORIZADO'|'SIN_PRECIO'|'SIN_FOTO'|'SIN_DATO_CEDIS'|'DECIMALES'|'SIN_EXISTENCIA'|'SIN_PUBLICABLE' }` donde `producto` es una fila de `construirCatalogo`.

Orden de motivos (el primero que aplique): PAUSA, CEDIS_SIN_AVISO (frescura no fresca), NO_AUTORIZADO (`!autorizacion.efectiva`), SIN_PRECIO, SIN_FOTO, SIN_DATO_CEDIS (`!cedis.dato_presente` o `cedis.motivo` en `cedis_duplicado|cedis_negativa|fecha_lectura_invalida`), DECIMALES (`cantidad_con_decimales`), SIN_EXISTENCIA (saldo 0), SIN_PUBLICABLE (publicable ≤ 0). Con motivo ⇒ `activo: false, cantidad: 0`. Sin motivo ⇒ `activo: true, cantidad: saldo − comprometidas − (precio > 500000 ? 1 : 0)`.

- [ ] **Step 1: Write the failing tests** (tabla): 3 piezas, 1 comprometida, precio 400000 ⇒ activo, 2; 3 piezas, precio 500001 ⇒ 2; 1 pieza, precio 600000 ⇒ SIN_PUBLICABLE; precio exactamente 500000 ⇒ sin colchón; 2 comprometidas sobre 1 pieza ⇒ 0, nunca negativo; cada motivo en su orden; pausa gana sobre todo.
- [ ] **Step 2: Run** — Expected: FAIL. **Step 3: Implement.** **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(venta-en-linea-e2): decision de prendido y piezas por producto`

### Task 11: Aplicar a la página

**Files:**
- Create: `backend/ventaEnLinea/pagina/aplicar.js`
- Modify: `backend/ventaEnLinea/pagina/ciclo.js`
- Test: `backend/ventaEnLinea/pagina/aplicar.test.js`

**Interfaces:**
- Consumes: Tareas 6, 7, 9, 10, `frescuraCedis`.
- Produces: `aplicarPagina(cliente, sqlite, ahora, cicloId) -> Promise<resumen>`; `correrCiclo` llama a `aplicarPagina` solo si `ps_activo === true` en `venta_web_config` (interruptor que Victor prende después de ver 2a en producción).

Reglas por producto mapeado: leer producto (`display=full`) y su `stock_available`; si difieren de la decisión, escribir solo lo distinto. Para apagar: primero cantidad 0, luego `active = 0`. Para prender: primero precio y cantidad, luego `active = 1`. Precio distinto del esperado (tolerancia 0.000001) ⇒ PUT con el precio web y aviso `PRECIO_REGRESADO` con el precio encontrado. Producto activo en la página que la decisión manda apagar ⇒ se apaga y aviso `PRENDIDO_A_MANO` si el último estado guardado era apagado. Sección distinta de la que da SICAR ⇒ se corrige. Nunca se escriben `name`, `description`, imágenes. Productos activos en la página que no están en `venta_web_ps_productos` ⇒ cantidad 0, `active = 0` y aviso `PRODUCTO_AJENO_PRENDIDO`. Si falla la lectura de pedidos o de CEDIS ⇒ todos los productos mapeados a 0 y apagados. Si falla la escritura de uno ⇒ aviso y se reintenta el siguiente ciclo; nunca se deja prendido uno que no se pudo confirmar en 0 cuando debía apagarse. Cada escritura deja fila en `venta_web_ps_escrituras` con antes/después de los campos tocados (sin secretos). Para el PUT: GET del producto completo, quitar los campos de solo lectura (`manufacturer_name`, `quantity`, `position_in_category`, `associations.stock_availables` y los que el falso marque) y mandar el resto con los cambios; el nombre que viaja es el que se leyó, no el de SICAR.

- [ ] **Step 1: Write the failing tests** contra el falso: autorizado con foto y 3 piezas ⇒ prendido con 3; sin foto ⇒ apagado con 0; precio cambiado a 1.00 en el falso ⇒ regresa y aviso; nombre cambiado en el falso ⇒ se conserva después del PUT; producto ajeno activo ⇒ apagado; CEDIS vencida ⇒ todos en 0 y apagados; pedidos que fallan ⇒ todos en 0; `ps_activo` false ⇒ ninguna escritura de existencia ni prendido; segunda corrida sin cambios ⇒ 0 escrituras.
- [ ] **Step 2: Run** `node --test ventaEnLinea/pagina/aplicar.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(venta-en-linea-e2): aplicar precio, existencia y prendido en la pagina`

### Task 12: Pausa, candado del ciclo y pantalla de 2b

**Files:**
- Modify: `backend/permisosCatalogo.js` (agregar `{ clave: "pausar_venta_en_linea", etiqueta: "Pausar Venta en Línea", modulo: "venta_en_linea", implementado: true }`)
- Modify: `backend/ventaEnLinea/rutas.js`, `backend/ventaEnLinea/pagina/ciclo.js`
- Modify: `src/venta-en-linea/Pagina.jsx`, `src/venta-en-linea/api.js`
- Test: `backend/ventaEnLinea/rutasPausa.test.js`, `backend/ventaEnLinea/pagina/ciclo.test.js`

**Interfaces:**
- Produces: `POST /api/venta-en-linea/pagina/pausa` con `{ activa: boolean }` (`requiereLogin` + `ver_venta_en_linea` + `pausar_venta_en_linea`; actor de la cuenta viva; bitácora `PAUSA`/`REANUDA` en `venta_web_bitacora`); al pausar, dispara un ciclo inmediato. Candado: `venta_web_config.ciclo_candado = { ciclo_id, desde }`, vence a los 15 min; un ciclo que lo encuentra vigente no corre.

- [ ] **Step 1: Write the failing tests**: pausar con el permiso ⇒ 200, bitácora con login, y el siguiente ciclo apaga todo; sin `pausar_venta_en_linea` (rol con `ver_venta_en_linea` y `capturar_precio_web`) ⇒ 403; `{ activa: "true" }` (texto) ⇒ 400; dos `correrCiclo` simultáneos ⇒ solo uno escribe; candado de hace 20 min ⇒ se toma.
- [ ] **Step 2: Run** — Expected: FAIL. **Step 3: Implement** (botón "Pausar venta en línea" con confirmación en un modal del sistema, no `window.confirm`). **Step 4: Run** pruebas, eslint, build.
- [ ] **Step 5: Navegador** con el falso: autorizar, poner precio, poner foto en el falso, ver que se prende con las piezas de CEDIS; cambiar precio en el falso y ver que regresa; pausar y ver todo apagado; reanudar. Celular 390 px.
- [ ] **Step 6: Commit** `feat(venta-en-linea-e2): pausa y candado del ciclo`

---

## Cómo se abusa y qué lo cierra

| Quién | Qué aprieta | Cuánto | Qué queda registrado | Cómo se cierra |
|---|---|---|---|---|
| Alguien con acceso al panel de PrestaShop | Baja el precio de una guitarra de $12,000 a $1 y la compra | Hasta 5 min de ventana | Aviso `PRECIO_REGRESADO` con precio y hora; pedido en PrestaShop | Se regresa el precio en el siguiente ciclo; la ventana restante la cierra la administradora al no surtir |
| Alguien con acceso al panel | Prende un producto sin existencia o no autorizado | Lo que se venda en 5 min | Aviso `PRENDIDO_A_MANO` / `PRODUCTO_AJENO_PRENDIDO` | Se apaga en el siguiente ciclo |
| Administradora | Marca "Enviado" antes de dar la salida en SICAR | Ventana hasta que la salida aparezca en SICAR | Pedido y estado en PrestaShop | Regla de operación (abajo); la conciliación con SICAR es la Entrega 4 |
| Cualquier admin de CORPUNISOUND | Pausa la venta | Ventas perdidas mientras dure | Bitácora con nombre | Permiso propio; reanudar también queda registrado |
| Quien se lleve la llave | Escribe en la página | Lo que permita la llave | Logs de PrestaShop | Llave solo en Render; permisos mínimos sin DELETE; se revoca en el panel |
| La PC de CEDIS se apaga en horario | — | Ventas de piezas que ya no hay | Línea de CEDIS en la pantalla | 30 min ⇒ todo en 0 |

## Lista para Victor antes de producción

**Parte 2a:**
1. En el panel de PrestaShop: Parámetros avanzados › Webservice › Agregar llave "CORPUNISOUND escritura" con: `products` (GET, POST, PUT), `stock_availables` (GET, PUT), `categories` (GET, POST, PUT), `images` (GET), `orders` (GET), `order_details` (GET), `order_states` (GET), `languages` (GET), `tax_rule_groups` (GET). Ningún DELETE.
2. En Render: variables `PRESTASHOP_URL=https://unisoundimusa.com` y `PRESTASHOP_LLAVE=<la llave>`.
3. Confirmar en el panel que el grupo de impuestos 9 es "IVA 16%" (o decir cuál es) y que la tienda muestra precios con IVA.
4. Borrar los 33 productos, el producto de prueba activo y los 5 pedidos de prueba.
5. Instalar el agente nuevo en la PC de CEDIS y prender `aviso_de_vida` en su `config.json`.

**Parte 2b:** prender `ps_activo` cuando la 2a lleve unos días bien, y explicar a la administradora la regla: **primero la salida en SICAR, después "Enviado" en la página.**

## Bloqueos / preguntas para Victor

1. **Grupo de impuestos:** los productos de la página usan el grupo 9; con la llave de lectura no se puede ver si es IVA 16%. Lo confirma Victor o la administradora en el panel (punto 3 de la lista).
2. **Horario de CEDIS:** el plan usa lunes a sábado de 9:00 a 18:00. Si CEDIS trabaja otros días u horas, se cambia en la configuración, sin código.
3. **Estados que liberan piezas:** Enviado, Entregado, Cancelado, Reembolsado, Error en pago y los de transacción cancelada, rechazada o reembolsada. Cualquier otro (incluidos los 20 de módulos de pago) aparta la pieza. Si hay pedidos que se quedan "en espera de pago" para siempre, aparecerán como aviso para cancelarlos a mano.
4. **PUT completo:** PrestaShop 9 no garantiza PATCH en el webservice; el plan usa leer-modificar-escribir. Si la administradora edita el nombre en el mismo segundo que el ciclo escribe, su cambio puede perderse (ventana de 1 segundo, aceptada).

## Estimado

- Parte 2a (Tareas 1-8): 5 a 7 jornadas.
- Parte 2b (Tareas 9-12): 4 a 6 jornadas.
