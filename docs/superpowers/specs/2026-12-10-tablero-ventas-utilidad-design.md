# Tablero del Negocio — ventas, crecimiento y utilidad por tienda (diseño)

Fecha: 2026-12-10. Rama `feature/tablero-ventas`, base `5fd01ba` (master en producción).
Antecedentes: `2026-12-01-tablero-negocio-design.md` (§6.2 utilidad, §6.5 pantalla) y la Fase 2 de inventario
a costo (`docs/superpowers/plans/2026-12-04-tablero-inventario.md`), ya en producción.

## 1. Intención

Victor quiere ver **si cada tienda crece o decrece**, y si vender más significa **ganar más**. El Tablero hoy solo
dice cuánto vale el inventario. Esta entrega agrega, por tienda y por mes:

- las ventas reales, comparadas contra el mes anterior y contra el mismo mes del año pasado;
- la utilidad bruta y el margen, con el costo del día de la venta;
- cuánto dinero entró en efectivo y cuánto en tarjeta y otras formas de pago, según los cortes de SICAR.

Lo ven solo Victor y el contador (permiso `ver_tablero_negocio`, ya existente).

## 2. Metas, no-metas, anti-metas

**Metas**
- Ventas del mes por tienda y en total, con el cambio en pesos y en % contra el mes anterior y contra el mismo
  mes del año anterior.
- Utilidad bruta (ventas − costo de lo vendido) y margen % por tienda y mes, desde que la tienda manda costos.
- Reparto del dinero cobrado por forma de pago (efectivo, tarjeta, transferencia, crédito, vales, anticipo,
  SICAR Pagos) por tienda y mes.

**No-metas (para después)**
- Gastos y utilidad neta (spec 2026-12-01 §6.3): entrega siguiente.
- Margen y descuento **por forma de pago venta por venta** y lista de descuentos fuera de regla: requiere agente
  1.2 que mande `ventatipopago` y `descPorcentaje` (ver §8). Victor eligió dejarlo para después.
- Utilidad de meses anteriores a la instalación del agente 1.1.0: no hay costos de esas fechas en el servidor.
- Ventas de MercadoLibre y página web: no pasan por SICAR; fuera de esta entrega.

**Anti-metas (si pasa esto, fracasó aunque funcione)**
- Un **$0 o un % inventado**: un mes sin datos, sin historia o sin costo se muestra como "sin datos",
  "sin historia" o "incompleto", nunca como cero ni como crecimiento de 1000%.
- Que la utilidad de un mes **cambie después** porque cambió el costo de un artículo.
- Que el Tablero dé una cifra de ventas **distinta a la de Objetivos** para la misma tienda y mes.
- Que las ventas internas entre tiendas cuenten como venta.

## 3. Lo que ya existe (verificado en el código, 2026-12-10)

- **Ventas SICAR en el servidor:** `sicar_ventas` (a clientes; `total_centavos`, `estado` vigente/cancelada/
  excluida, `fecha_local`) con `sicar_detalles` (`art_id`, `cantidad`, `importe_centavos`, `descuento_centavos`),
  y `sicar_ventas_mostrador` con `sicar_detalles_mostrador` (mismas columnas útiles).
  `importe_centavos` es el `importeCon` de SICAR: **con IVA y ya con el descuento restado** (confirmado en SICAR
  de Palenque: `importeNorCon − descTotal = importeCon`).
- **Definición única de venta real:** `backend/sicarVentaReal.js` (`ventaSicarTienda`): ventas a cliente vigentes
  que no son internas (`sicar_internas`) + mostrador vigente. La usa Objetivos. **El Tablero usa esta misma
  definición.**
- **Costo actual por artículo:** `sicar_inventario_costos` (una fila por tienda y artículo, **se sobreescribe**
  en cada envío): `pre_compra_prom`, `precio_compra`, `impuestos`, `capturado_en`. El costo con IVA se calcula
  con `normalizarCostoConIva` / `valuarArticulo` de `backend/tableroInventario.js`, criterio
  `sicar4-sin-iva-v1` (promedio si es positivo, si no última compra; × (1 + tasas trasladadas vigentes)).
- **Cortes con formas de pago:** `sicar_cortes` (`fecha_local`) y `sicar_cortes_pagos` (`tpa_id`,
  `calculado_centavos`). Catálogo SICAR: 1 Efectivo, 2 Cheque, 3 Crédito, 4 Transferencia, 5 Vales, 6 Tarjeta,
  7 Anticipo, 8 SICAR Pagos (`src/sicar/cortesSicar.js`, confirmado en `tipopago` de Palenque).
- **Agente 1.1.0** (manda costos) en CEDIS, Innotec, Palenque y Yajalón desde el 2026-12-10. Ocosingo y
  San Cristóbal siguen en 1.0.0 (sin costos) hasta que se instale.

## 4. Caminos considerados para el costo de lo vendido

| | Camino | A favor | En contra |
|---|---|---|---|
| **A (elegido por Victor)** | El servidor **congela** el costo vigente de cada artículo cuando recibe el renglón de venta | No hay que ir a las tiendas; empieza ya en 4 tiendas | El costo es el último que mandó el agente, no el del instante exacto de la venta |
| B | El agente 1.2 manda el costo en cada renglón | Costo exacto del momento | Reinstalar en las 6 tiendas |
| C | Recalcular al abrir la pantalla con el costo de hoy | Daría utilidad de meses pasados | La utilidad de un mes cambiaría cada vez que cambia un costo: no confiable (anti-meta) |

## 5. Decisiones de Victor (2026-12-10)

1. Comparar contra el **mes anterior y contra el mismo mes del año pasado**, las dos.
2. Ventas **y** utilidad en esta entrega; costo por el **camino A**.
3. Agregar **efectivo contra tarjeta** por tienda y mes (nivel 1: desde los cortes, sin tocar el agente).
4. La regla de negocio del descuento por pago en efectivo es **4%** (Victor había dicho 6% por error;
   SICAR de Palenque confirma 4%). Tarjeta y crédito sin descuento. En esta entrega solo es información: no se
   valida nada contra ella (eso es el nivel 2, §8).
5. **Devoluciones: igual que Objetivos.** Ventas y utilidad **sin restar devoluciones** (notas de crédito de
   SICAR, que el agente no manda), con la nota "sin restar devoluciones" en pantalla. Restarlas va con el
   agente 1.2 (§8).
6. Victor aprobó las llamadas de Claude tras la revisión del constructor (llave por artículo y venta, reintento
   de filas sin costo, diciembre 2026 incompleto sin relleno).

## 6. Diseño

### 6.1 Costo congelado por renglón de venta

- Tabla nueva (nombre al constructor), una fila por **artículo vendido en una venta**:
  llave `(sucursal_id, ven_id, art_id)` → `costo_unitario_centavos` (con IVA), `fuente` (promedio / ultima),
  `criterio`, `costo_capturado_en`, `congelado_en`, o un `motivo` cuando no hay costo (`sin_costo_agente`,
  `articulo_sin_costo`, `iva_pendiente`, `costo_no_es_del_dia`).
  *Llamada de Claude (revisión del constructor):* la ingesta **borra y reinserta** los renglones en cada reenvío y
  `renglon` es solo la posición en el arreglo; una venta de mostrador puede volver como venta a cliente (cambia de
  tabla). Por eso la llave **no** usa `renglon` ni el origen: el mismo artículo en la misma venta tiene el mismo
  costo del día. El renglón que se mueve o se reacomoda conserva su costo.
- Un costo congelado **no se vuelve a tocar**: ni un reenvío, ni un reacomodo, ni que el renglón desaparezca y
  vuelva (venta excluida y luego restaurada). La fila se conserva aunque el renglón ya no exista; solo cuentan las
  filas cuyo artículo sigue en una venta vigente.
- Una fila **con motivo** (sin costo) **sí se reintenta**: cada vez que llega costo de ese artículo, o se recibe
  otra vez la venta, se vuelve a evaluar y, si ya hay costo dentro de la ventana, se congela. Dentro de un mismo
  lote del agente se aplican **primero las existencias con costo y después las ventas**, para que la venta use el
  costo que viene en su propio lote. *Llamada de Claude.*
- **Solo se congela si el costo es "del día" de la venta.** Nota: `capturado_en` de `sicar_inventario_costos` es
  la hora del último lote que **reportó** ese artículo (cambio de existencia o de costo, o la vuelta completa
  diaria), no la fecha en que SICAR fijó el costo. La regla queda: el último reporte del costo no puede ser más de
  **1 día posterior** a la `fecha_local` de la venta ni más de **36 horas anterior** a ella. Una venta vieja que el
  agente reenvía (vuelta semanal, recuperación) no recibe el costo de hoy: queda `costo_no_es_del_dia`.
  Un artículo dado de baja (existencia `null`) pierde su fila de costo: sus ventas posteriores quedan sin costo.
  *Llamada de Claude: ventanas a ajustar por el constructor si las pruebas muestran un caso real que no cabe.*
- **Ventas que ya están en el servidor al publicar:** sin relleno con costos inventados. Al arrancar se evalúan
  una vez con la misma regla de ventana: las del día de la instalación del agente 1.1.0 en adelante pueden
  congelarse; las anteriores quedan `costo_no_es_del_dia`. Consecuencia aceptada: **diciembre 2026 sale con
  utilidad incompleta** en todas las tiendas. *Llamada de Claude.*
- El costo usa exactamente la misma función que el inventario (`normalizarCostoConIva`); costo cero o IVA
  pendiente **no** se congelan como costo: quedan con su motivo (regla de F2: costo cero = faltante).
- Se congela en la **misma transacción** de la ingesta de ventas, para que un renglón nunca exista sin su fila
  de costo (con costo o con motivo).
- La tabla entra al respaldo (`sicarRespaldo.js`), con su generación nueva de tablas (patrón de F2).

### 6.2 Cálculos por tienda y mes (al vuelo, sin guardar totales)

- **Ventas** = `ventaSicarTienda` (cliente real + mostrador, vigentes) del mes. Es la cifra oficial; coincide con
  Objetivos.
- **Utilidad bruta** se calcula sobre los **renglones** de esas mismas ventas:
  `Σ importe_centavos − Σ (costo_unitario × cantidad)`, solo de renglones con costo congelado.
  **Margen** = utilidad / Σ importe de esos renglones.
- **Renglones sin costo:** se suman aparte ("$X vendido sin costo conocido", con su número de renglones). Si hay
  alguno, la utilidad del mes se marca **incompleta** y muestra la utilidad y el margen **de lo que sí tiene
  costo**, con la cobertura en % (vendido con costo / vendido total). Nunca se toma como costo cero.
- Si la suma de renglones difiere del total de ventas en más de $1.00 por redondeos de SICAR, se muestra la
  diferencia en el detalle. Para ventas a cliente ya existe la marca `sicar_ventas.cuadra`; el mostrador no la
  tiene y se compara al vuelo. *Llamada de Claude.*
- **Comparaciones:** cambio en $ y % contra (a) el mes anterior y (b) el mismo mes del año anterior.
  - **Mes en curso:** se compara contra **los mismos días** del mes de referencia (del 1 al día de hoy), y se
    marca "parcial". Comparar 10 días contra un mes completo inventaría una caída. *Llamada de Claude.*
  - **Sin historia:** si la tienda no tiene ventas cargadas desde antes del inicio del mes de referencia
    (primera `fecha_local` de la tienda en el servidor), la comparación dice "sin historia", no un %.
  - Referencia en $0 con historia completa: se muestra "antes $0" y el cambio en $, sin %.
- **Formas de pago (nivel 1):** `Σ calculado_centavos` de `sicar_cortes_pagos` por `tpa_id`, de los cortes cuya
  `fecha_local` cae en el mes. Se muestra como **"Dinero que entró por forma de pago (cortes SICAR)"** y el %
  de cada una sobre el total. No cuadra al centavo con ventas porque los cortes también incluyen abonos y
  anticipos; la pantalla lo dice en una nota.
- **Tiendas:** todas las que tienen agente SICAR (`sicar_tiendas`): Ocosingo, Yajalón, San Cristóbal, Palenque,
  CEDIS, Innotec. MercadoLibre no aparece (no es SICAR). Total del negocio = suma de tiendas; si alguna tienda
  tiene utilidad incompleta, el total de utilidad también.

### 6.3 Ruta

- `GET /api/tablero-negocio/ventas?mes=AAAA-MM` (mes en curso por defecto), `requiereLogin` +
  `ver_tablero_negocio` + alcance global (igual que `/api/tablero-negocio/inventario`). Valida `mes` contra un
  formato estricto (falla cerrando: mes inválido → 400).
- Opcional para la gráfica: `GET /api/tablero-negocio/ventas/serie?desde=AAAA-MM&hasta=AAAA-MM` (máximo 24
  meses), solo ventas por tienda y mes.

### 6.4 Pantalla

Dentro de **Tablero del Negocio**, una sección nueva **"Ventas y utilidad"** arriba del inventario, con selector
de mes (cifras del boceto inventadas, solo para mostrar la forma):

```
Ventas y utilidad — Diciembre 2026 (parcial, al día 10)          [◀ Nov]  [Dic 2026 ▾]

Tienda         Ventas        vs mes ant.      vs dic 2025      Utilidad    Margen   Efectivo / Tarjeta
Palenque       $400,710      ▲ 8.2%           ▼ 3.1%           $96,170*    24.0%*   82% / 15%
Yajalón        $...          ▲ ...            sin historia     incompleta  ...      ...
Ocosingo       $...          ▼ ...            ▲ ...            sin costos  —        ...
...
Total          $...          ▲ ...            ...              incompleta  ...
* incompleta: $12,300 vendido sin costo (97% con costo)
```

- Flecha verde ▲ si crece, roja ▼ si baja.
- Al tocar una tienda: detalle con ventas a cliente y mostrador, utilidad, renglones sin costo por motivo, y el
  desglose completo por forma de pago.
- Gráfica de ventas por mes de los últimos 12 meses por tienda (Recharts, ya en el proyecto); un mes sin datos
  es un hueco, no un cero.
- Exportar CSV de la tabla. Celular de 375 px sin desbordes.

## 7. Lente de pérdidas

- **¿Se puede inflar la utilidad?** Solo si el costo en SICAR está mal capturado (costo bajo). El Tablero no lo
  puede detectar; sí muestra qué parte de la venta no tiene costo. El costo congelado no se puede editar desde
  ninguna pantalla ni ruta.
- **¿Le inventa algo a alguien?** No se atribuye nada a cajeras ni vendedores: son cifras por tienda y mes.
- **Fecha y reloj:** el congelado usa la fecha de captura del costo que manda el agente; la regla de "costo del
  día" evita pegar costos de hoy a ventas viejas. Un reloj de tienda adelantado ya se rechaza en F2
  (`RELOJ_TIENDA_ADELANTADO`).

## 8. Lo que sigue (no en esta entrega)

- **Nivel 2, agente 1.2:** mandar por venta `ventatipopago (ven_id, tpa_id, total)` y por renglón
  `descPorcentaje`. Con eso: margen por forma de pago, descuento promedio en efectivo contra la regla del 4%, y
  lista de ventas con descuento fuera de regla (más de 4% en efectivo, cualquier descuento con tarjeta).
  Dato de arranque (SICAR Palenque, 30 días a 2026-12-10, solo lectura): 311 ventas; en efectivo ~140 sin
  descuento, 102 con 4%, 17 con 5%, ~20 entre 8.8% y 33%; tarjeta 20 sin descuento y 2 con descuento.
- Gastos y utilidad neta (spec 2026-12-01 §6.3).
- Devoluciones: que el agente 1.2 mande las notas de crédito de SICAR y se resten de ventas y utilidad.

## 9. Lo que se deja al constructor

- Nombre y forma exacta de la tabla de costo congelado, índices, y cómo engancharse a la ingesta de
  `sicar_detalles` y `sicar_detalles_mostrador` sin cambiar el contrato con el agente.
- Ajuste fino de las ventanas de "costo del día" con pruebas.
- Reparto de archivos (`tableroVentas.js` + rutas, siguiendo el patrón de `tableroInventario*.js`).
- Reglas del repo: líneas de máximo 200 caracteres, sin dependencias nuevas, permisos en `permisosCatalogo.js`
  (aquí no hay permiso nuevo), pruebas con `node --test` que se vean rojas antes de implementar.
