# Tablero del Negocio — Dinero parado en inventario (diseño)

Fecha: 2026-12-15. Rama `feature/tablero-parado`, base `aa4d661` (master = producción).
Aprobado por Victor en conversación el 2026-12-15. Spec padre:
`docs/superpowers/specs/2026-12-01-tablero-negocio-design.md` (§6.1 inventario).

## 1. Intención

Victor quiere ver **cuánto dinero, a costo, tiene metido en mercancía que no se mueve**, por tienda
y en total, para decidir qué rematar, traspasar o dejar de comprar. Es la entrega que sigue a la
fase 4 (gastos) y la recomendaron los dos asesores financieros del 2026-12-10 (inventario sin
movimiento 90/180/365).

Fase 2 ya responde "¿cuánto dinero hay en mercancía en cada tienda?". Esta entrega responde
"**¿cuánto de ese dinero lleva 90, 180 o 365 días quieto?**", y qué artículos son.

## 2. Metas, no-metas, anti-metas

**Metas**
- Total a costo parado por tienda y global, en tres grupos que no se enciman: **90–179**,
  **180–364** y **365 o más** días; más el total ≥ 90.
- Número de artículos por grupo.
- Detalle por tienda: cada artículo parado con existencia, costo unitario, valor, días parado,
  fecha de última venta y cuál fue el último movimiento (venta / compra / traspaso de entrada).
  Ordenado por valor descendente. Descarga CSV.

**No-metas**
- No se guarda historia mensual del dinero parado (sería otra entrega si Victor la pide).
- No sugiere ni aprueba bajadas de precio o liquidaciones: eso es el proyecto "rotación por
  factura" (avisos 3/6 meses), aparte.
- No mide por lote/factura (FIFO); mide por artículo en cada tienda.
- Venta en línea nativa (ML/web de CORPUNISOUND) no entra: el inventario de fase 2 es el de SICAR.

**Anti-metas (sería un fracaso aunque "funcione")**
- Que mercancía recién llegada salga como "parada más de un año" y le infle la cifra a una tienda.
- Que un artículo sin costo se valúe en $0 en silencio, o que un total incompleto se vea como
  definitivo.
- Que diga "365 días" de algo cuando la tienda solo tiene cargados, por ejemplo, 8 meses de
  historia.
- Que toque precios, catálogo, existencias o altas. El módulo **solo lee**.

## 3. Restricciones

- Datos: solo lo que ya llega al servidor por el agente SICAR (no se toca el agente):
  `sicar_existencias` + costos de fase 2 (`sicar_inventario_costos`, con su normalización con IVA),
  ventas `sicar_ventas`/`sicar_detalles` y mostrador `sicar_ventas_mostrador`/
  `sicar_detalles_mostrador`, compras `sicar_compras`/`sicar_compras_detalle`, traspasos
  `sicar_traspasos`/`sicar_traspasos_detalle`, `sicar_internas` y el mapa de sucursales.
- Costo **con IVA**, el mismo criterio y la misma función de valuación que fase 2 (decisión de
  Victor congelada en el spec padre). Costo cero = faltante (regla de fase 2), no $0.
- Permiso `ver_tablero_negocio` + alcance global, igual que las otras secciones. Solo Victor y el
  contador.
- Sin dependencias nuevas. Sin tablas nuevas salvo que el constructor demuestre que hace falta
  (preferido: cálculo al consultar). Si se agrega tabla, entra al respaldo con su generación.
- Producción corre en Render gratis con SQLite: la consulta debe resolver con índices, sin cargar
  toda la historia de ventas en memoria (cientos de miles de renglones desde 2025).
- Zona horaria `America/Mexico_City` para "hoy" y las fechas.

## 4. Caminos considerados

- **A) Reloj desde la última venta.** Simple, pero marca como parada la mercancía recién
  llegada. Descartado por Victor.
- **B) Reloj desde el último movimiento de entrada o venta (elegido por Victor).** Lo más
  reciente entre última venta, última compra recibida y último traspaso que entró a esa tienda.
  Costo conocido: un artículo que nunca se vende pero que se reabastece seguido parece "fresco";
  por eso cada renglón muestra también su última venta.
- Cómo construirlo: única vía sensata = cálculo en el servidor con los datos existentes + sección
  nueva en la pantalla del Tablero. Tocar agentes no hace falta; foto mensual queda fuera.

## 5. Lo que decidió Victor

- Camino **B** (2026-12-15).
- Va dentro del módulo Tablero del Negocio, como sección nueva.
- Diseño corto aprobado (2026-12-15), incluidos los puntos marcados como llamadas de Claude.
- Tras la revisión de constructor (2026-12-15): ventas internas cuentan como movimiento (§6.1) y
  "provisional" solo por frescura o por artículos parados sin costo (§6.3, opción B).

## 6. Diseño

### 6.1 Reloj por artículo y tienda

Para cada `(tienda, art_id)` con existencia > 0:

`ultimo_movimiento = max(ultima_venta, ultima_salida_interna, ultima_compra, ultimo_traspaso_entrada)`

- **Última venta:** fecha de la venta más reciente vigente de ese artículo en esa tienda, de
  cliente **o** de mostrador. No cuentan: ventas canceladas ni excluidas (en SICAR se cancela la
  venta entera; no hay cancelación por renglón). **Ventas internas:** no
  son venta (no llenan "última venta"), pero **sí son movimiento**: su fecha entra al máximo del
  reloj, porque sacan mercancía física (decisión de Victor 2026-12-15; mismo criterio que
  `resurtido/movimientos.js`). En el detalle, el tipo de último movimiento es "salida interna".
  Reutilizar `NO_INTERNA` y los filtros existentes de fase 3, no reescribirlos.
- **Última compra:** fecha de compra vigente (no cancelada) con ese artículo en su detalle y
  cantidad > 0, en esa tienda.
- **Último traspaso de entrada:** traspaso con `estado='recibido'` (SICAR solo tiene
  `enviado`/`recibido`/`cancelado`; "aplicado" = recibido) cuyo destino, traducido con
  `sicar_sucursales_mapa`, es esa tienda, con ese artículo y cantidad > 0. Fecha =
  `fecha_aplicado` si existe; si no, `fecha` (mismo criterio que `resurtido/movimientos.js`).
  **Se usa la fila que mandó la propia tienda destino** (`sicar_traspasos.sucursal_id = destino`):
  el `art_id` del detalle es del catálogo de quien lo mandó y solo así cruza con sus existencias.
  Si solo existe la copia del origen, el traspaso **no cuenta** (prefiere marcar como parado a
  ocultar mercancía parada) y se suma al conteo de traspasos no ubicados de la tienda.
- `dias_parado = días calendario entre ultimo_movimiento (fecha local) y hoy (fecha local)`.

### 6.2 Historia insuficiente

Por tienda se conoce desde cuándo hay datos cargados. Cada fuente arranca distinto (verificado en
el agente): ventas de cliente y compras desde el primer registro de SICAR; traspasos desde el
primero; **mostrador solo desde 2025-01-01**. Las tres primeras no están recortadas: su primer
registro es el primer evento, no un límite de carga. Por eso `historia_desde` = el arranque **más
antiguo** de cliente/compras/traspasos, salvo que el mostrador (día 1 del mes de su primera venta,
como fase 3) arranque después: entonces manda el mostrador. *Corrección de Claude 2026-12-15 tras
la prueba en navegador: la regla anterior ("la más reciente de todas") dejaba que una compra
reciente recortara toda la historia y escondía el dinero parado.* Hoy eso da ~713 días: el grupo "365 o más" queda cubierto y el aviso
de historia corta solo sale en una tienda cuya carga de mostrador no ha terminado.

- Artículo con existencia y **sin ningún movimiento** en la historia: se considera parado desde
  `historia_desde` y se rotula **"al menos N días (desde que hay registro, dd/mm/aaaa)"**.
- Si `historia_desde` es más reciente que hace 365 días, ese artículo **no** cae en "365 o más":
  cae en el grupo que alcance su "al menos N días" y la tienda muestra el aviso
  "historia cargada desde dd/mm/aaaa: los grupos largos pueden quedarse cortos".
- Artículos con movimiento en menos de 90 días no aparecen (no están parados).

### 6.3 Valor y costo

- `valor = existencia × costo unitario con IVA`, con la misma función/redondeo de fase 2
  (centavos enteros, BigInt donde fase 2 lo use). Solo existencia > 0; negativos fuera, igual que
  fase 2.
- Artículo parado **sin costo o con costo cero**: aparece en el detalle como "sin costo", cuenta
  en "artículos" pero no suma pesos; el grupo y la tienda muestran "N artículos parados sin costo"
  y su total se marca incompleto.
- **Estado de la tienda (decisión de Victor 2026-12-15, opción B):** NO se hereda el "valuado"
  completo de fase 2 (que se cae con un solo artículo sin costo en todo el inventario,
  `tableroInventario.js:197`). La cifra de parado es **provisional** solo si: la tienda tiene datos
  viejos o recorrido incompleto (los mismos criterios de frescura de fase 2), o **algún artículo
  parado** no tiene costo / tiene IVA pendiente — y se dice cuántos. El total global es provisional
  si alguna tienda lo es. Nunca un total definitivo sobre datos incompletos.

### 6.4 Lo que devuelve el servidor

Ruta nueva de solo lectura (nombre lo elige el constructor, junto a las de inventario), con
`ver_tablero_negocio` + alcance global:

- **Resumen:** por tienda con agente (incluye CEDIS e Innotec) y total: para cada grupo
  `{ articulos, valor_centavos, articulos_sin_costo }`, total ≥ 90, estado (definitivo /
  provisional + motivo), `historia_desde`, aviso de historia corta, traspasos no ubicados,
  fecha/hora de cálculo.
- **Detalle por tienda:** lista de artículos parados `{ art_id, clave, descripción, existencia,
  costo_unitario_centavos | null, valor_centavos | null, dias_parado, al_menos (bool),
  ultima_venta | null, ultimo_movimiento: { tipo, fecha } }`, ordenado por valor desc (sin costo al
  final), paginado o con tope razonable; el CSV trae todo.

### 6.5 Pantalla

Sección nueva **"Dinero parado en inventario"** en la pantalla del Tablero del Negocio, debajo de
las existentes:

```
Dinero parado en inventario                         calculado hoy 10:42
                 90–179 días     180–364 días     365+ días      Total ≥90
Ocosingo         $48,200 (31)    $22,900 (14)     $61,300 (40)   $132,400
Yajalón          ...
CEDIS            ...  ⚠ provisional: recorrido incompleto
Total            ...
⚠ San Cristóbal: historia cargada desde 03/02/2026 — los grupos largos pueden quedarse cortos
```

Al abrir una tienda: tabla del detalle (6.4) con filtro por grupo y botón "Descargar CSV".
Celular 375 px sin desbordes (igual que las otras secciones).

### 6.6 Qué queda registrado (lente de pérdidas)

Es una vista de solo lectura: no mueve dinero ni inventario. Riesgos que cubre el diseño: cifra
inflada por mercancía nueva (6.1), cifra ocultada por falta de costo o datos (6.3), "365 días"
inventado por historia corta (6.2). Ninguno le cae a una cajera: no atribuye culpas por persona.

## 7. Lo que se deja al constructor

- Nombre de la ruta y del archivo (`tableroParado.js` sugerido, siguiendo `tableroInventario.js`).
- Forma exacta de la consulta. Ya existen índices `(sucursal_id, art_id)` en las cuatro tablas de
  detalle (ventas, mostrador, compras, traspasos; `sicarRepositorio.js`): no se espera tabla ni
  índice nuevo. Verificar el plan de consulta con volumen real.
- Tope de renglones en pantalla y paginación.
- Cómo leer `historia_desde` reutilizando lo que fase 3 ya calcula.
