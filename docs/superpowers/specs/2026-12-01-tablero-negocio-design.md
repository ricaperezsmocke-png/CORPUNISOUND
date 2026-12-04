# Tablero del Negocio — diseño

Fecha: 2026-12-01 · Rama: `feature/tablero-negocio` (base `021081d`, master local) ·
Worktree: `.claude/worktrees/tablero-negocio`

## 1. Intención

Victor quiere ver, **tienda por tienda y mes por mes, si el negocio gana de verdad y dónde está
el dinero**: cuánta mercancía tiene cada tienda (y cómo cambia en el tiempo), cuánta utilidad
deja lo que vende, cuánto se gastó, y cuánto dinero hay en cada cuenta bancaria.

**Hecho del negocio que manda todo el diseño:** las tiendas **cobran en SICAR**, no en el punto de
venta de CORPUNISOUND. CORPUNISOUND **solo junta y muestra**. Inventario, ventas y costos salen
de SICAR vía el agente (`agente-sicar/`). Gastos y depósitos salen de los módulos que ya existen
en CORPUNISOUND (`backend/gastos.js`, `backend/depositos.js`).

## 2. Metas, no-metas, anti-metas

**Metas**
1. Historial de inventario por tienda: piezas y valor a costo, día por día.
2. Utilidad por tienda y mes con datos de SICAR: ventas, costo de lo vendido, utilidad bruta.
3. Ligar utilidad con el módulo de Gastos: utilidad neta = utilidad bruta − gastos.
4. Cuentas bancarias: catálogo de cuentas; cada depósito dice a qué cuenta entró; salidas de cada
   cuenta registradas; saldo real del banco capturado por el contador y comparado contra el
   saldo que calcula el sistema.
5. Una pantalla "Tablero del Negocio" que junte todo.

**No-metas (en esta entrega)**
- Actualizar el agente SICAR en las tiendas. **Decisión de Victor (2026-12-01): primero el
  proyecto, los agentes después.** El servidor debe quedar listo para recibir los datos nuevos y
  se prueba con datos de prueba; el cambio al agente puede escribirse y probarse en la rama, pero
  su instalación en tiendas es una fase aparte.
- Llenar el historial hacia atrás con la foto diaria de SICAR (`inventariofecha`, desde 2022).
  Queda como fase posterior, junto con la actualización del agente.
- El Tablero de Dinero de septiembre (cajón / caja fuerte / banco, `docs/superpowers/plans/
  2026-09-07-tablero-dinero.md`). Sigue sin código y **no se construye aquí**. Lo que se
  construya de cuentas no debe cerrarle la puerta (ver §6.4).
- Tocar el punto de venta de CORPUNISOUND, sus cortes o su reporte de utilidad actual.

**Anti-metas (si pasa esto, fracasó aunque "funcione")**
- Que la pantalla muestre un número inventado: utilidad calculada con costo cero, saldo que solo
  crece, o una tienda sin datos de SICAR presentada como "$0" en vez de "sin datos".
- Que mover dinero de una cuenta pueda hacerse sin nombre, sin comprobante o borrándolo.
- Que la diferencia entre saldo real y calculado se le atribuya a una persona. Se muestra la
  diferencia y el detalle; no se señala a nadie.
- Que el historial diario llene el disco de Render (ya pasó: apaga los respaldos).
- Que la utilidad la vea alguien sin el permiso nuevo.

## 3. Restricciones

- **Fuente de datos SICAR, ya verificada en el código:**
  - `sicar_existencias` guarda **solo la existencia actual, sin costo y sin historial**.
  - `sicar_detalles` guarda ventas renglón por renglón **sin costo**.
  - `sicar_articulos` **no tiene costo**.
  - En SICAR existiría `detallev.precioCompra` (costo al momento de vender). Aparece en la
    consulta de reconocimiento del plan del CRM (`docs/superpowers/plans/2026-10-13-crm-clientes-sicar.md`),
    pero **el agente hoy NO lo lee** (`agente-sicar/mapeo.js:7`). Su existencia en cada tienda y su
    significado (¿con o sin IVA?) se verifican en la fase del agente. Lo mismo vale para el costo
    del artículo (`articulo.precioCompra` o `preCompraProm`; ver
    `docs/superpowers/specs/2026-10-24-cinco-caminos-design.md` §8).
  - `agente-sicar/mapeo.js` define las columnas que se leen.
  - Las ventas a **público general** van por `sicar_detalles_mostrador` (`sicarRepositorio.js:156`),
    que no guarda `precio_sin` ni costo. Para que la utilidad cubra todas las ventas, el costo y el
    importe sin IVA se agregan a **las dos** tablas de detalle.
  - La ingesta admite existencias negativas (`sicarIngesta.js`).
- Los datos SICAR viven en tablas SQLite `sicar_*`, nunca en el JSON de estado ni en cortes, caja
  o utilidad de CORPUNISOUND (regla existente).
- **Disco de Render limitado.** Nada de archivos en disco: los comprobantes van a Drive. El
  historial diario tiene que ser compacto (ver §6.1).
- Todo lo que mueve dinero se valida en el servidor. Guardas de alcance de sucursal DENTRO del
  módulo (patrón de `gastos.js` y `depositos.js`).
- El alcance de lectura sale del token y no del selector del encabezado (trampa que ya mordió
  tres veces).
- Sin dependencias nuevas.
- Las PCs de las tiendas apagan a las 18:00.
- Acentos sí en código e interfaz; commits sin acentos.

## 4. Caminos considerados

| Camino | Qué es | Costo / riesgo |
|---|---|---|
| **A. Tablero del Negocio propio** (elegido) | Una pantalla por tienda y mes con inventario, ventas, utilidad, gastos, utilidad neta y cuentas; se construye en partes | El más grande, pero es lo que Victor pidió: todo ligado |
| B. Dentro del Tablero de Dinero de septiembre | Un solo lugar para todo el dinero | Ese plan sigue sin código; lo arrastra todo y tarda mucho más |
| C. Reportes sueltos en Reportes | Uno por tema | Barato, pero no queda ligado |

**Victor eligió A (2026-12-01).** Para cuentas eligió **opción 2 + 3**:
- Opción 2: el contador captura el saldo real del banco periódicamente y el sistema lo compara.
- Opción 3: se registran también las salidas de cada cuenta, para tener un saldo calculado real.
- Se descartó la opción 1 (mostrar solo lo depositado en el mes).

## 5. Lo que decidió Victor (congelado)

1. Inventario y utilidad salen de SICAR. El punto de venta de CORPUNISOUND no se usa en tiendas.
2. Camino A.
3. Cuentas: catálogo + depósito con cuenta + salidas registradas + saldo real capturado y
   comparado.
4. Primero el proyecto; los agentes se actualizan después.
5. (2026-12-01, respuestas a §9) Otras entradas al banco que se registran: **terminal de tarjeta,
   MercadoLibre / venta web y transferencias de clientes**. Préstamos y aportaciones no.
6. (2026-12-01) Ventas **y** costo de lo vendido se muestran **con IVA**, los dos en la misma base.
7. (2026-12-01) Los gastos del CEDIS/corporativo **se reparten entre las tiendas en partes iguales**.
8. (2026-12-01) La utilidad, el inventario valuado y las cuentas los ven **solo Victor y el contador**.

## 6. Diseño

### 6.1 Historial de inventario

- **Fuente:** el agente manda, además de la existencia, el **costo unitario** de cada artículo.
  El servidor guarda el costo en `sicar_articulos` o en una tabla hermana.
- **Foto diaria por tienda:** una vez al día por tienda se guarda un renglón resumen con fecha,
  tienda, piezas totales, valor a costo y artículos con existencia > 0, más un desglose por
  departamento.
- **Foto por artículo solo al cierre de mes** (tienda × artículo: existencia y costo). Sirve para
  ver qué cambió de un mes a otro sin guardar millones de renglones diarios.
  - *Llamada de Claude, por disco:* foto diaria por artículo serían ~30 mil renglones al día
    entre 5 tiendas, más de 10 millones al año.
- **Cuándo se toma la foto:** la toma el servidor a partir de la última existencia recibida, no
  el agente. Cada foto guarda la frescura de los datos: si la tienda lleva días sin reportar, la
  foto lo dice y la pantalla muestra "sin confirmar desde …".
- **Artículos sin costo:** se cuentan aparte ("N artículos con existencia y sin costo") y nunca
  se valúan a $0 en silencio.
- **Existencias negativas:** no restan valor ni piezas. Se cuentan aparte ("N artículos en
  negativo") y se muestran como aviso. *Llamada de Claude:* una existencia negativa es un error de
  captura en la tienda, no mercancía que se deba.
- **Costo para valuar el inventario:** el costo promedio de SICAR si existe; si no, el último costo
  de compra. Queda anotado en cada foto cuál se usó. *Llamada de Claude.*

### 6.2 Utilidad (SICAR)

- El agente manda `precioCompra` por renglón de venta. El servidor lo guarda en `sicar_detalles`
  como columna nueva y nulable: las ventas viejas no lo traen.
- **Ventas del mes por tienda:** se cuentan solo las ventas `vigente`, de ambas tablas de detalle
  (clientes y mostrador). Se usa el importe **con IVA**, neto de descuento. El costo también va
  **con IVA**. Si en la fase del agente resulta que `precioCompra` viene sin IVA, se le suma con la
  tasa del artículo. **Decisión de Victor (§5-6):** ventas y costo en la misma base, con IVA.
  - Consecuencia aceptada: la utilidad en pesos incluye el IVA de la ganancia, que es de Hacienda.
    El margen % no cambia.
- **Costo de lo vendido:** suma de `precioCompra × cantidad` de esos renglones.
- **Utilidad bruta** = ventas − costo. **Margen** = utilidad bruta / ventas.
- **Renglones sin costo:** se cuentan y se muestran ("$X de ventas sin costo conocido"). Nunca se
  toman como costo cero. La utilidad de ese mes se marca como incompleta.
- **Devoluciones y cancelaciones:** el constructor confirma cómo las representa hoy la ingesta
  (`estado`) y las excluye igual que el resto del sistema.

### 6.3 Gastos

- Se suman los gastos **activos** del módulo existente por `sucursal_id` y mes (`fecha`).
- Desglose por grupo de categoría (`gastosCategorias.js`).
- Los gastos del CEDIS/corporativo **se reparten en partes iguales** entre las tiendas físicas
  activas en ese mes (no MercadoLibre ni CEDIS, que son virtuales). **Decisión de Victor (§5-7).**
  - El tablero muestra por tienda sus gastos propios y, aparte, la parte del CEDIS que se le cargó,
    para que se vea qué es suyo y qué es reparto. El total del negocio no cambia con el reparto.
  - Si el reparto deja centavos sueltos, se cargan a la primera tienda por id; la suma repartida es
    exacta al gasto del CEDIS.
- **Utilidad neta** = utilidad bruta − gastos propios − parte del CEDIS, por tienda y en total.

### 6.4 Cuentas bancarias (módulo nuevo)

**Catálogo de cuentas**
- Campos: nombre, banco, últimos 4 dígitos, nota y activa/inactiva.
- Se desactiva, nunca se borra.
- Lo administra quien tenga el permiso nuevo de administración.

**Depósitos**
- Campo `cuenta_id` en el depósito, **obligatorio para depósitos nuevos**.
- Los depósitos viejos quedan "sin cuenta asignada" y se pueden asignar **una sola vez**, con
  renglón en la bitácora del depósito.
- No se puede cambiar la cuenta de un depósito ya asignado. Si se equivocó, se cancela y se
  vuelve a registrar (patrón existente).
- El Estado de Cuenta actual (tienda vs CEDIS) no cambia.

**Movimientos de cuenta (salidas y otras entradas)**
- Cada movimiento lleva: folio síncrono, fecha, cuenta, tipo, monto, descripción, referencia,
  **comprobante OBLIGATORIO en Drive**, usuario, estatus y bitácora.
- Se cancela con motivo y **nunca se borra**.
- Tipos de salida: pago a proveedor, traspaso a otra cuenta, comisión o cargo bancario, retiro,
  otro.
- Un **traspaso entre cuentas** crea un solo registro con cuenta origen y cuenta destino. No
  pueden ser dos registros sueltos que se descuadren.
- **Otras entradas** (dinero que llega al banco sin ser depósito de tienda). Tipos decididos por
  Victor (§5-5): **abono de terminal de tarjeta, MercadoLibre / venta web, transferencia de
  cliente**, más "otro". Mismas reglas que las salidas: folio, comprobante obligatorio, nombre,
  cancelación sin borrado. Préstamos y aportaciones no se registran en esta entrega: si llegan, el
  saldo calculado quedará debajo del real y la diferencia lo mostrará.

**Saldo calculado de una cuenta**
- Saldo inicial capturado + depósitos activos con esa cuenta + otras entradas − salidas activas
  ± traspasos.
- **Saldo inicial:** lo captura el contador una vez por cuenta: es el saldo **al cierre** de una
  fecha. Solo cuentan los movimientos con fecha **posterior**.
- **Fecha que cuenta:** la `fecha` del depósito o del movimiento (la de captura, como hoy). Todo
  se calcula al vuelo, así que una cancelación o una asignación tardía de cuenta cambia el saldo
  calculado de ahí en adelante. Las capturas de saldo real guardan lo que se capturó, y la
  comparación se recalcula y queda a la vista. *Llamada de Claude.*
- **Asignar cuenta a depósitos viejos:** requiere `administrar_cuentas`. Se hace una vez, con
  bitácora.
- **Comprobante de depósitos:** se queda como hoy (opcional, y una falla de Drive no bloquea el
  registro). La regla de comprobante obligatorio aplica a los movimientos nuevos de cuenta.

**Saldo real capturado (opción 2)**
- El contador captura el saldo que dice el banco **al cierre** de una fecha, con comprobante
  opcional (estado de cuenta).
- La pantalla muestra real − calculado a esa fecha y el detalle de movimientos desde la última
  captura.
- La diferencia no se atribuye a nadie. Es una señal para revisar.

**Relación con el Tablero de Dinero**
- La "salida de tómbola" de septiembre es efectivo de la caja fuerte y no se construye aquí.
- Si un día existe, un depósito a banco será a la vez salida de tómbola y entrada a cuenta. Por
  eso la entrada a cuenta se modela sobre el depósito existente y no como copia.

### 6.5 Pantalla "Tablero del Negocio"

- Tile propio en el Dashboard.
- Filtro de mes (por defecto el mes en curso, marcado como "parcial").
- **Tabla por tienda**, un renglón por tienda y uno de total:

  | Tienda | Inventario a costo | Cambio vs mes anterior | Ventas | Costo vendido | Utilidad bruta | Margen | Gastos | Utilidad neta |
  |---|---|---|---|---|---|---|---|---|

  - Cada celda muestra "sin datos" o "incompleto" cuando corresponde. Nunca un $0 falso.
  - La frescura de SICAR por tienda se ve en el renglón.
- **Gráfica del historial de inventario** a costo por tienda (diaria; mensual si el rango es
  largo), con Recharts, que ya está en el proyecto.
- **Sección Cuentas:** por cuenta, saldo calculado, último saldo real capturado con su fecha y la
  diferencia, más el detalle de movimientos del mes.
- Captura de movimientos, saldo real y catálogo en pantallas o modales del módulo de cuentas, con
  scroll en modales y `type="submit"` explícito (reglas del repo).
- Exportar CSV de la tabla.

### 6.6 Permisos (nuevos, separados)

- `ver_tablero_negocio`: ver utilidad, inventario valuado y cuentas.
  - **Decisión de Victor (§5-8):** solo Victor y el contador. Cajeras y gerentes no.
- `registrar_movimientos_cuenta`: capturar salidas y entradas.
- `cancelar_movimientos_cuenta`: cancelar con motivo.
- `capturar_saldo_banco`: saldo real y saldo inicial.
- `administrar_cuentas`: catálogo de cuentas.
- Son permisos independientes. Quién recibe cada uno lo decide Victor en Roles. El sistema no
  amarra permisos a personas con nombre.
- Todas son de **alcance global**: las cuentas son de la empresa, no de una tienda. Los
  depósitos siguen con su permiso actual (`registrar_depositos`), ahora con cuenta.
- Seguir `CONVENCION-PERMISOS.md` y `reconciliarRoles`.

### 6.7 Qué queda registrado (lente de pérdidas)

- **Quién puede abusar:** quien tenga `registrar_movimientos_cuenta` podría registrar una salida
  falsa para tapar dinero que no está.
- **Qué lo frena:** comprobante obligatorio, folio, nombre, cancelación sin borrado y la
  comparación contra el saldo real del banco, que captura otra persona y otro permiso.
- **A quién le aparece el faltante si sale mal:** a ninguna cajera. Las cuentas son de la
  empresa, y las diferencias se muestran por cuenta, nunca por persona.

## 7. Fases sugeridas (el plan las detalla)

1. **Cuentas:** catálogo, `cuenta_id` en depósitos (pantalla de depósitos incluida),
   movimientos, saldo inicial y saldo real. No depende de SICAR, así que se puede usar ya.
2. **Datos SICAR en el servidor:** columnas o tablas de costo, aceptar los campos nuevos en la
   ingesta (opcionales, compatibles con agentes viejos), foto diaria y foto mensual.
3. **Cálculos:** inventario valuado, utilidad y gastos por tienda y mes (al vuelo, sin saldos
   guardados que se desincronicen, salvo las fotos).
4. **Pantalla** Tablero del Negocio.
5. **(Después, con autorización de Victor)** Agente: leer costos, probar en la rama e instalar
   tienda por tienda; luego llenar el historial hacia atrás con `inventariofecha`.

## 8. Lo que se deja al constructor

- Nombres exactos de tablas, columnas y rutas, siguiendo los patrones de `sicarRepositorio.js`,
  `depositos.js` y `gastos.js`.
- Mecanismo para disparar la foto diaria (al recibir la primera ingesta del día o un temporizador
  en el servidor), siempre que sea idempotente y no duplique fotos.
- Representación en centavos enteros para todo lo que sea dinero nuevo (como `sicar_*`).
- Diseño visual dentro del estilo existente.

## 9. Preguntas abiertas para Victor

1. ~~Otras entradas al banco~~ — respondida (§5-5).
2. **Lista de cuentas:** bancos y nombres para darlas de alta. No bloquea el plan: el catálogo se
   llena desde la pantalla.
3. ~~IVA, reparto del CEDIS, permisos~~ — respondidas (§5-6, 5-7, 5-8). Fotos por artículo solo
   mensuales: se queda la llamada de Claude salvo que Victor diga otra cosa.
