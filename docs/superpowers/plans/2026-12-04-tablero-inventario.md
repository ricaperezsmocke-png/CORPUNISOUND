# Inventario a costo por tienda y actualización del agente SICAR

**Fecha:** 2026-12-04. **Estado:** plan de implementación; no implementado.

**Base comprobada:** worktree `tablero-inventario`, rama `feature/tablero-inventario`, HEAD `174dfda`, limpio antes de escribir este documento.

**Objetivo:** abrir el Tablero del Negocio con inventario de cada tienda física y CEDIS, preparar su historial y actualizar todos los agentes para enviar costos. Una tienda pendiente de actualización aparece con sus cantidades y un aviso, nunca con un valor inventado de $0.

**Fuera de alcance:** utilidad, ventas del tablero, gastos, reparto de gastos de CEDIS, captura de cuentas, reconstrucción histórica desde `inventariofecha`, dependencias nuevas y cambios a `render.yaml`.

## Lecturas y hallazgos que condicionan el diseño

Se revisaron `CLAUDE.md`, `AGENTS.md`, el spec `2026-12-01-tablero-negocio-design.md`, el plan ejecutado `2026-12-01-tablero-negocio-f1-cuentas.md`, los archivos y pruebas de `agente-sicar/`, el servidor y contrato SICAR, el spec `2026-10-23-sicar-existencias-cortes-design.md`, la consulta de factor CEDIS, permisos, respaldo SICAR y reconciliación de restauraciones.

1. El spec exige valor **con IVA**, promedio positivo y, en su defecto, última compra. No hay prueba suficiente en el repo de la base fiscal de `preCompraProm` o `precioCompra`, ni un nombre confirmado de columna que permita obtener el impuesto del artículo.
2. El archivo `docs/superpowers/specs/2026-11-05-consulta-factor-cedis.sql` presente en este HEAD consulta factores de compra; **no contiene** `precioCompra` ni `preCompraProm`. El spec del tablero sí los menciona; el documento de cinco caminos los deja por confirmar. No usar aquella consulta como evidencia de costo con IVA. Esta diferencia documental no impide planear recepción, pantalla e historial; bloquea la normalización fiscal hasta verificar SICAR real.
3. `sicarIngesta.js` rechaza propiedades desconocidas. Un agente nuevo que agregue costo directamente contra el servidor actual obtiene 400; `envio.js` lo detiene. Conservar `schema_version: 1` no basta para compatibilidad: hace falta negociación.
4. `listaDiaria` y `mandarExistencias` consideran atrasada la vuelta anterior a ayer. Los cursores diarios se reinician al terminar; no sirven como máximo permanente de artículos enviados.
5. La existencia actual tiene sello de recepción por artículo. Un contacto de ventas o una consulta de estado no confirma inventario. `sicarExistencias.js` usa 36 horas para existencias; conservar ese umbral como advertencia del tablero, sin modificar la pantalla operativa existente.
6. `sicarRespaldo.js` respalda generaciones con listas exactas y filas con columnas exactas. Añadir columnas a tablas viejas complica su restauración. Se usarán tablas hermanas y una nueva generación de respaldo.
7. Ya existen módulo `tablero_negocio` y permiso `ver_tablero_negocio`. La Fase 1 ya puso Cuentas Bancarias en ADMINISTRACIÓN. La pantalla inicial actual es el asistente; se agrega una entrada del menú según este despacho, sin reconstruir el antiguo dashboard de mosaicos.

## Decisiones de este plan (no están en el spec)

| Decisión | Motivo y consecuencia |
| --- | --- |
| Tablas hermanas SQLite, sin colección nueva en el JSON | El costo pertenece a `(sucursal_id, art_id)`; conserva intacto el formato de las tablas antiguas y participa del respaldo SICAR existente. |
| Conservar costo original y evidencia fiscal, separar costo utilizable con IVA | No transformar silenciosamente un dato de base desconocida. La pantalla puede funcionar mientras Claude confirma el impuesto. |
| Capacidad `inventario_costos_v1` en GET de estado | El contrato antiguo es estricto; solo se agregan campos cuando el servidor lo anuncia. |
| CEDIS como fila física incluida en total | Aquí se mide mercancía real. El reparto en partes iguales pertenece a gastos de otra fase. No repartir ni duplicar sus piezas o su costo. |
| MercadoLibre como fila informativa «Virtual; inventario en tiendas» | No tiene inventario físico independiente para sumar. Excluir de total, fotos físicas y curvas; no pedir agente para ML. Usar el identificador existente, no detectar por texto del nombre. |
| Foto diaria provisional, actualizada durante el día; días anteriores inmutables | Permite mostrar el último dato recibido sin depender de una corrida nocturna. Una clave única evita duplicados. |
| Captura al arrancar y cada 60 segundos, reloj local y exclusión durante restauración | El servidor sigue encendido cuando las tiendas apagan. El temporizador solo actualiza el día actual, sin inventar días perdidos. |
| Mostrar último inventario conocido aunque esté viejo, con aviso inseparable | No hacer desaparecer mercancía por desconexión. Un importe viejo nunca se presenta como valuación vigente; queda identificado como último conocido. |
| Total definitivo solo con cobertura completa, fiscalmente confirmada y fresca | En otro caso mostrar «Total pendiente» y, por separado, «Subtotal conocido» con tiendas/artículos excluidos. Una suma parcial no es el total del negocio. |
| Comparación contra cierre del mes calendario anterior | No contra una fecha arbitraria del mes. Sin cierre válido o con cobertura diferente: «Sin comparación disponible». |
| Una marca permanente para artículos nuevos y otra caché para costos | No reutilizar cursores diarios ni cambiar el mapa de cantidades que entiende la versión anterior. Facilita reintentos y reversión. |
| Versión de agente 1.1.0 | Cambia protocolo opcional y frecuencia de catálogo; se conservan dependencias y estado compatible. |

**Decisión de Victor (2026-12-04): todo costo cero se trata como costo faltante.** Se conserva el cero recibido como evidencia, pero el artículo cuenta en «N artículos sin costo» igual que un costo ausente: no suma $0 al inventario ni se considera mercancía gratuita. La pantalla y el CSV lo listan para que se corrija en SICAR.

## Preguntas abiertas para Victor

- ~~¿Costo cero legítimo o faltante?~~ **Resuelta 2026-12-04: faltante.** No sustituirlo por otro costo inventado (promedio 0 todavía toma última compra si es positiva; si ambos son 0, faltante).

La autorización para instalar en las tiendas se pide sobre el paquete probado de la tarea 14. No hace falta otra decisión de negocio para construir la pantalla, las cantidades, el historial y la recepción de costos originales.

## Confirmaciones técnicas para Claude en SICAR real

Esto no es una pregunta de negocio para Victor ni permiso para adivinar columnas. Ejecutar en una tienda piloto, con acceso de lectura, y registrar versión de SICAR y resultado sin credenciales ni datos personales:

```sql
SHOW FULL COLUMNS FROM articulo;

SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, COLUMN_COMMENT
FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND (TABLE_NAME = 'articulo'
       OR LOWER(TABLE_NAME) LIKE '%impuest%'
       OR LOWER(TABLE_NAME) LIKE '%iva%'
       OR LOWER(COLUMN_NAME) LIKE '%impuest%'
       OR LOWER(COLUMN_NAME) LIKE '%iva%')
ORDER BY TABLE_NAME, ORDINAL_POSITION;

SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE
WHERE TABLE_SCHEMA = DATABASE()
  AND (TABLE_NAME = 'articulo' OR REFERENCED_TABLE_NAME = 'articulo')
ORDER BY TABLE_NAME, ORDINAL_POSITION;
```

Solo después de confirmar los dos nombres de costo:

```sql
SELECT art_id, precioCompra, preCompraProm
FROM articulo
WHERE art_id > ?
ORDER BY art_id
LIMIT 20;
```

_(Resuelto: ver «Evidencia de SICAR real — Innotec» abajo.)_ Una tasa visible no prueba si el costo ya incluye IVA: contrastar artículos conocidos y una compra real contra la pantalla de SICAR y sus importes antes/con impuesto; verificar también exentos y tasas distintas, si existen. No inferir 16% por ubicación ni aplicar IVA dos veces. Verificar precisión y escala de los costos. Las consultas de diagnóstico manual no requieren ampliar indiscriminadamente la guardia SQL del agente.

### Evidencia de SICAR real — Innotec, 2026-12-04 (solo lectura)

SICAR 4.0 «Yum Kaax», MySQL 5.6.47. Resultado: **el costo del artículo NO incluye IVA.**

- `articulo.precioCompra` (última compra) y `articulo.preCompraProm` (promedio): `DECIMAL(20,3)`, **sin IVA**.
- `articulo.imp_id` está en NULL; la asignación real es `articuloimpuesto(art_id, imp_id)` → `impuesto(imp_id, nombre, impuesto DECIMAL(20,6) = tasa en %, tras, aplicarIVA, tipoFactor, status)`. Un artículo puede tener varias filas.
- Catálogo en Innotec: 1 «I.V.A.» 16 activo; 3 «I.V.A.16» 16 activo; 6 «IVA 8» 8 activo; 2 «tasa 0» 0 borrado (status -1); 4/5 IEPS exento borrados. Ninguno retenido. No existe bandera de «costo con impuesto incluido» (`compraconf.modImpuestos=1`, `ventaconf.venderSinImpuestos=0` no cambian la base).
- Prueba: 10 artículos contra su última línea de compra (`detallec.precioSin/precioCon`): costo = `precioSin` exacto en los 10; = `precioCon`/1.16. Encabezados de compra cuadran subtotal × 1.16 = total. Global: 473 de 620 artículos con compra vigente coinciden con `precioSin/factor`, 2 con `precioCon`, 145 otra cosa (costo editado o cambiado por traspaso/ajuste), 312 sin compra (llegaron por traspaso).
- Existencia > 0: 933 artículos, **0 con costo cero**, todos con impuesto 1 (16%).

**Regla fiscal confirmada (versión de criterio `sicar4-sin-iva-v1`):** costo con IVA = costo SICAR × (1 + suma de tasas de `impuesto` con `tras=1`, `status=1` y `tipoFactor='Tasa'` asignadas en `articuloimpuesto`) / 100. Tasa 0 o exento → costo igual. Artículo sin ninguna fila de impuesto vigente → estado `iva_pendiente` (no inferir 16%). Calcular en centavos exactos, redondear al final por artículo a 2 decimales con medio hacia arriba. El agente envía, junto al costo original, la lista de tasas vigentes del artículo; el servidor aplica la regla. En cada tienda nueva el agente confirma que existen `articuloimpuesto` e `impuesto` con esas columnas (diagnóstico de la tarea 10); si faltan, `iva_pendiente` para esa tienda.

**Riesgo conocido, no resuelto por este plan:** cables y terminales con costo de rollo/bolsa pero vendidos por metro/pieza inflan el valor. Se reporta como observación; no se corrige en esta entrega.

**Bloqueo acotado:** la tarea 3 puede entregar el estado `iva_pendiente`; la parte de conversión fiscal y el adaptador de impuesto de la tarea 10 solo se habilitan con esta evidencia. Si falta una columna, el agente sigue enviando cantidades y reporta capacidad de costo incompleta. Una columna ausente no derriba ventas ni compras.

## Contrato y persistencia propuestos

### Protocolo opcional

GET `/api/integraciones/sicar/v1/estado` agrega `capacidades: ["inventario_costos_v1"]`. El agente consulta esta capacidad en cada corrida, respetando autenticación, mantenimiento y límite compartido de peticiones. Un servidor anterior sin la lista recibe exactamente el sobre anterior. No reutilizar indefinidamente una capacidad positiva guardada antes de una reversión del servidor.

Con capacidad anunciada, el sobre puede incluir `inventario_agente: { version: "1.1.0" }`, y cada existencia puede agregar:

```json
{
  "art_id": "123",
  "existencia": "2.0000",
  "costo": {
    "importe_original": "150.1234",
    "fuente": "preCompraProm",
    "estado": "disponible",
    "impuesto_original": null
  }
}
```

- `fuente`: `preCompraProm`, `precioCompra` o `null` si no se pudo obtener costo.
- `estado`: `disponible`, `sin_columnas` o `invalido`. Para los dos últimos, importe y fuente pueden ser nulos; no conservar un costo anterior como vigente después de una invalidación explícita.
- `impuesto_original`: `null` mientras no haya mapeo confirmado; después, lista acotada de `{ tabla, columna, valor }` de campos fiscales verificados y permitidos por el adaptador. Son nombres transportados como evidencia, no SQL ejecutable ni tasas inferidas por el servidor. Máximo 8 elementos, nombres hasta 64 caracteres, valor escalar textual hasta 128; rechazar objetos anidados adicionales.
- `importe_original`: cadena decimal no negativa, sin exponente, separador de miles ni NaN; máximo 32 dígitos y 12 decimales como límite de transporte. Confirmar que incluye la precisión real; no redondear silenciosamente valores fuera de rango: estado inválido y aviso, manteniendo la existencia.
- La base con/sin IVA no la declara libremente el agente: la normalización usa un adaptador confirmado por evidencia y su versión. Hasta entonces devuelve pendiente. Preservar impuestos originales, incluso si todavía no permiten valorar.
- Ausencia de `costo` es agente/registro legado, no costo cero. La baja `existencia: null` elimina existencia, costo y confirmación correspondientes; no deja huérfanos.
- IDs se normalizan con las reglas existentes: artículo como cadena decimal canónica, sin conversión a `Number` que pierda precisión; tienda procede de la llave autenticada, nunca del cuerpo. No aceptar dos representaciones del mismo ID para generar filas distintas.
- La respuesta de ACK, secuencias, hashes, límites de 500 y atomicidad no cambian. El servidor valida todo antes de escribir.

### Tablas nuevas

Crear en el esquema SICAR, con migración repetible y sin alterar columnas de tablas anteriores:

| Tabla | Clave y contenido |
| --- | --- |
| `sicar_inventario_costos` | PK tienda/artículo; importe original TEXT, fuente, estado, impuesto JSON validado, costo con IVA en centavos TEXT nullable, versión del criterio fiscal, `capturado_en`, `recibido_en`. |
| `sicar_inventario_confirmaciones` | PK tienda/artículo; fecha de captura del sobre y recepción de la última cantidad. Se escribe también para agentes viejos. |
| `sicar_inventario_agentes` | PK tienda; última versión anunciada y fecha de recepción de capacidad de costos. No usarla como prueba de cobertura completa. |
| `sicar_inventario_fotos` | PK fecha local/tienda; piezas en diezmilésimas TEXT, artículos positivos, sin costo (incluye costo cero), IVA pendiente, negativos, subtotal en centavos TEXT, total nullable, estado/cobertura, capturado desde/hasta, recibido hasta, calculado en, versión del criterio y departamento JSON. |
| `sicar_inventario_cierres` | PK mes/tienda/artículo; cantidad, departamento/clave/descripción de ese momento, costo original, fuente, impuesto, costo utilizable nullable, valor en centavos, estado y fechas. Solo foto por artículo de cierre de mes. |

Las fotos de tiendas sin agente no deben exigir una fila en `sicar_tiendas`: usar el catálogo de sucursales del negocio para enumerar tiendas físicas. No crear agentes ficticios para satisfacer una FK. Las tablas por artículo sí pueden referir la tienda SICAR. Los JSON de departamento se validan y ordenan de forma determinista.

Reglas del agregado:

- Sumar cantidades positivas en diezmilésimas; contar artículos con cantidad positiva, no renglones de compra ni claves duplicadas. Cantidades negativas se cuentan aparte y no restan piezas ni dinero.
- Costo promedio > 0; de otro modo última compra. Cero se conserva y se distingue de nulo. Datos malformados no se convierten a cero.
- Cálculo decimal con enteros/BigInt: conservar precisión original, aplicar el criterio fiscal confirmado, multiplicar por cantidad y redondear el valor del artículo a centavos una sola vez, mitad hacia arriba; sumar esos centavos. No redondear primero cada unidad y luego multiplicar cantidades fraccionarias. El costo unitario en centavos es informativo, no la base de la multiplicación.
- Si cualquier artículo positivo carece de costo utilizable, el total definitivo es `null` y se muestra el subtotal conocido y los contadores. Un artículo sin catálogo sigue contado bajo «Sin departamento» y se señala el catálogo pendiente.
- Conjunto vacío sin confirmación de inventario no significa inventario cero. Mostrar «Sin datos de inventario». Una lista conocida de artículos todos en cero sí puede dar cero, con fecha y cobertura explícitas.
- La frescura utiliza la confirmación de cantidad por artículo y la de costo; el más antiguo de los datos necesarios limita la confianza. Para filas previas a esta migración solo se conoce recepción: mostrar «Recepción …; captura sin confirmar». No convertirlas en recientes al migrar.
- Un lote viejo sin costo puede actualizar cantidad, pero no refresca la fecha del costo. El costo anterior conserva su procedencia y antigüedad; la falta de nueva confirmación debe ser visible.
- 36 horas es el umbral existente para advertir falta de confirmación. Conservar también la fecha exacta aunque todavía no cruce ese umbral. Costo original recibido no equivale a costo con IVA confirmado.

## Secuencia, TDD y entregas

Son **14 tareas**. Servidor y pantalla: 1–8. Agente: 9–12, implementable en paralelo al servidor una vez fijado el contrato de la tarea 1. Revisión: 13. Instalación autorizada por Victor: 14.

Para cada tarea de código: escribir primero las pruebas indicadas, ejecutar el comando y comprobar fallo por la conducta faltante; implementar lo mínimo; repetir hasta verde. No cuenta un fallo por importación accidental, permisos o entorno. Sin dependencias nuevas ni líneas mayores de 200 caracteres en `.js/.jsx` de `src/` y `backend/`. No ejecutar la suite completa del repo desde el worktree. Los títulos de commit son entregables para Claude, sin acentos; **este despacho no autoriza a Codex a crear commits ni escribir en `.git`**. Staging futuro solo por rutas explícitas.

### Tarea 1 — Contrato opcional y negociación publicada por el servidor

**Archivos:** modificar `backend/sicarIngesta.js`, `backend/sicarRutas.js`, `backend/sicarContrato.test.js`; crear `backend/sicarInventarioContrato.test.js`.

**Firmas:** `validarCostoInventario(valor)`, `validarImpuestoOriginal(valor)` y extensión de `validarExistencia(valor)` y del validador de sobre existente. GET de estado anuncia capacidad únicamente cuando las tareas 1–5 estén integradas.

1. Rojo: mismo lote viejo sigue aceptado; nuevo preserva decimal y fuente; inválidos negativos, exponentes, NaN, propiedades extra, IDs no canónicos y duplicados; importe cero se conserva; `costo: null` no se confunde con campo omitido; estados inválidos coherentemente rechazados.
2. Rojo: origen de tienda siempre autenticado; baja con costo contradictorio rechazada; tamaño total, 500 filas, secuencia y reintento no cambian. GET estado preserva campos viejos y agrega capacidad.
3. Implementar validación sin coerciones monetarias; fijar `costo` ausente como legado y usar objeto explícito para costo inválido. No relajar el rechazo general de campos desconocidos.
4. Verde:

```powershell
node --preserve-symlinks --preserve-symlinks-main --test backend/sicarContrato.test.js backend/sicarInventarioContrato.test.js
```

**Commit futuro:** `feat: ampliar contrato opcional de inventario sicar`

### Tarea 2 — Persistencia atómica de costos y confirmaciones

**Archivos:** modificar `backend/sicarRepositorio.js`; crear `backend/sicarInventarioRepositorio.js`, `backend/sicarInventarioRepositorio.test.js`.

**Firmas:** `crearRepositorioInventario(sqlite)`, métodos `guardarCosto({ sucursalId, articulo, capturadoEn, recibidoEn })`, `confirmarExistencia(...)`, `leerBaseInventario(sucursalId)`. El repositorio auxiliar participa de la transacción de aplicación del lote, sin abrir otra transacción independiente.

1. Rojo: mismo `art_id` en dos tiendas tiene costos independientes; reiniciar SQLite conserva ambos; migrar dos veces es inocuo; lote inválido no deja mitad escrita.
2. Rojo: ACK duplicado no cambia fechas ni duplica filas; fallo antes del commit no avanza secuencia; baja limpia hermanas; viejo sin costo conserva costo anterior sin renovar su fecha; invalidez explícita retira la valuación anterior.
3. Crear las cinco tablas anteriores; confirmar cantidad desde `captured_at` validado, no desde contactos generales; leer filas de catálogo/existencia con JOIN por tienda y artículo, nunca por artículo global.
4. Verde:

```powershell
node --preserve-symlinks --preserve-symlinks-main --test backend/sicarInventarioRepositorio.test.js backend/sicarRepositorio.test.js
```

**Commit futuro:** `feat: persistir costo y confirmacion de inventario por tienda`

### Tarea 3 — Valuación exacta y estados de cobertura

**Archivos nuevos:** `backend/tableroInventario.js`, `backend/tableroInventario.test.js`.

**Firmas:** `normalizarCostoConIva(costo, criterioConfirmado)`, `valuarArticulo(fila, criterioConfirmado)`, `resumirInventario({ sucursales, filas, agentes, ahora, criterioConfirmado })`.

1. Rojo: 0.1 y cantidades fraccionarias; producto a medio centavo; importes grandes sin desbordamiento; promedio positivo versus cero/nulo y última compra; negativos excluidos; costo cero y costo ausente cuentan ambos como sin costo (decisión de Victor), conservando el importe original 0 como evidencia.
2. Rojo: mismo ID entre tiendas; artículo sin catálogo/departamento; CEDIS incluido una vez; ML excluido; tienda sin agente o sin filas da `null`, no 0; total incompleto conserva subtotal y contadores.
3. Rojo: precio original 100 de IVA desconocido nunca produce 116 ni 100 como valor con IVA. Caso confirmado ya con IVA no vuelve a gravarse; caso confirmado sin IVA aplica exclusivamente la tasa verificada. Hasta la evidencia técnica, probar la interfaz con criterios inyectados, dejando el adaptador productivo en pendiente.
4. Rojo: cantidad fresca/costo viejo, contacto reciente/existencia vieja, fecha de captura anterior a recepción; fecha de migración no rejuvenece nada. Usar `fechaLocal()` de `backend/fechas.js` para fechas de negocio.
5. Implementar funciones puras y sumas en centavos; no introducir una regla de IVA en la UI. Costo cero = sin costo: nunca suma al valor.

```powershell
node --preserve-symlinks --preserve-symlinks-main --test backend/tableroInventario.test.js
```

**Commit futuro:** `feat: calcular inventario con cobertura y dinero exacto`

### Tarea 4 — Fotos diarias y cierres mensuales independientes del agente

**Archivos nuevos:** `backend/tableroInventarioFotos.js`, `backend/tableroInventarioFotos.test.js`. Modificar `backend/server.js` y el repositorio auxiliar de la tarea 2.

**Firmas:** `capturarFotoInventario({ repo, sucursales, ahora, criterioConfirmado })`, `iniciarFotosInventario({ capturar, mantenimiento, reloj, programar })` devuelve función de parada. `leerHistorial({ desde, hasta, sucursalId })` y `leerCierre({ mes, sucursalId })` en repositorio.

1. Rojo: dos llamadas/múltiples reinicios el mismo día dejan una fila por tienda; otra recepción actualiza esa fila; la fecha cambia a medianoche de Chiapas y no a las 18:00 locales por UTC.
2. Rojo: captura sin agentes crea estado sin datos; último lote a las 17:30 sirve para foto posterior, con su fecha original; catálogo desconocido no impide capturar otras tiendas.
3. Rojo: último día del mes crea/reemplaza cierre por artículo y elimina artículos que desaparecieron de esa misma foto provisional; demás días no crean detalles. Enero/diciembre y febrero bisiesto; luego de medianoche no se reescribe el mes cerrado.
4. Rojo: servidor caído todo el cierre no reconstruye un cierre con cantidades del mes siguiente; huecos diarios permanecen huecos. Mes anterior ausente/incompleto/criterio fiscal diferente no genera porcentaje ficticio; base cero no divide entre cero.
5. Rojo: mantenimiento/restore suspende captura; errores no derriban servidor ni ACK; temporizador no se solapa, no se instala dos veces y se cancela al cerrar. Reiniciar usa la conexión vigente, no la anterior a restauración.
6. Implementar transacción única foto+desglose+cierre. Día actual es provisional; última foto guardada de un día anterior queda congelada. No generar fotos por artículo diarias ni prometer un cierre exacto si no hubo captura al final del día: exponer `calculado_en`.

```powershell
node --preserve-symlinks --preserve-symlinks-main --test backend/tableroInventarioFotos.test.js
```

**Commit futuro:** `feat: guardar fotos diarias y cierres de inventario`

### Tarea 5 — Respaldo y restauración retrocompatible

**Archivos:** modificar `backend/sicarRespaldo.js`, `backend/sicarRespaldo.test.js`, `backend/sicarRespaldoServidor.test.js`; ampliar `backend/reconciliarRestauracion.test.js` si hace falta al escenario integral. Consultar `backend/reconciliarRestauracion.js`; no agregar colecciones ficticias allí.

**Firmas existentes que se extienden:** `tieneDatosSicar(repo)`, `crearSnapshotSicar(...)`, `prepararRestauracionSicar(...)`, validación de manifiestos y listas `GENERACIONES`.

1. Rojo: respaldo/restauración conserva costos, datos fiscales, confirmaciones, fotos, departamentos, cierres y versiones; incluso cuando solo hay fotos de tiendas sin agente y ninguna venta SICAR.
2. Rojo: restaurar generación anterior de 67 tablas, con/sin bandeja de leads, y generaciones históricas ya admitidas deja tablas nuevas vacías; no deja costos/fotos del futuro en la base restaurada.
3. Congelar `TABLAS_67` como prefijo anterior; agregar las cinco nuevas al final de `TABLAS`, registrar combinaciones de generación con/sin leads. Con datos de inventario, elegir generación nueva; con venta web antigua sin inventario, mantener posibilidad de generación 67. Extender detección de datos, preparación, borrado inverso y aplicación.
4. Mantener compatibilidad de `version_esquema: 2` y conteos de `sicar_esquema`; no inventar un bump que invalide todos los manifiestos existentes. Son tablas aditivas idempotentes bajo el mecanismo actual.
5. Rojo: restaura un respaldo JSON anterior a Fase 1 y la reconciliación conserva sus garantías; restaura SICAR antiguo y luego ingesta/captura funciona. No hay colección JSON nueva, por eso no hay nombre nuevo que incorporar a `reconciliarRestauracion.js`. Si la implementación cambiara esa decisión, agregar la colección y prueba antes de continuar.
6. Respetar cifrado, trozos, presupuesto de tiempo/WAL y espacio del respaldo actual. Nada de copias manuales en el disco de Render. Toda entrega/archivo externo va a Drive.

```powershell
node --preserve-symlinks --preserve-symlinks-main --test backend/sicarRespaldo.test.js backend/sicarRespaldoServidor.test.js backend/reconciliarRestauracion.test.js
```

**Commit futuro:** `feat: respaldar inventario y restaurar generaciones anteriores`

### Tarea 6 — API global del Tablero del Negocio

**Archivos nuevos:** `backend/tableroInventarioRutas.js`, `backend/tableroInventarioRutas.test.js`. Modificar `backend/server.js`. Consultar `backend/permisosCatalogo.js` y `backend/auth.js`.

**Firma:** `registrarRutasTableroInventario(app, { repo, obtenerSucursales, requiereLogin, permiso, global, reloj })`.

- GET `/api/tablero-negocio/inventario`: resumen actual, fecha local del servidor, cobertura, desglose por departamento, estados y comparación con cierre anterior.
- GET `/api/tablero-negocio/inventario/historial?desde=YYYY-MM-DD&hasta=YYYY-MM-DD`: serie diaria con gaps y metadatos de cobertura. Rango máximo 366 días, orden estable, parámetros inválidos 400. Sin parámetro de tienda que altere autorización; devuelve conjunto global autorizado.

1. Rojo: 401 sin sesión; 403 sin `ver_tablero_negocio`; 403 con permiso pero sin alcance global. Intentar `sucursal_id` en query/cuerpo no abre acceso. Usuario autorizado ve todas las tiendas, incluida una sin agente.
2. Usar `requierePermiso("ver_tablero_negocio", resolverPermisosDeRol)` y `requiereAlcanceGlobal(resolverPermisosDeRol)`. No usar `alcanceSucursal` como sustituto, ni confiar en selector del navegador.
3. Rojo: respuesta conserva centavos y cantidades exactas como cadenas; `null` sigue nulo; consulta no crea ni reescribe historia. No exponer llaves del agente ni datos fiscales crudos innecesarios.
4. No conceder permisos masivos nuevos ni repetir migración de Fase 1. Verificar asignación real de Victor/contador antes de publicación; roles de cajeras/gerentes no deben recibir el permiso como parte de esta entrega.

```powershell
node --preserve-symlinks --preserve-symlinks-main --test backend/tableroInventarioRutas.test.js
```

**Commit futuro:** `feat: exponer inventario del tablero con alcance global`

### Tarea 7 — Modelo de pantalla, historial y CSV sin falsos ceros

**Archivos nuevos:** `src/tablero-negocio/utilInventario.js`, `src/tablero-negocio/utilInventario.test.js`. Reutilizar `src/reportes/exportarCSV.js` sin duplicar su escape.

**Firmas:** `presentarFilaInventario(fila)`, `prepararSerieInventario(fotos)`, `filasCSVInventario(resumen)`, `compararCierre(actual, cierre)` solo para presentación; el cálculo monetario viene del servidor.

1. Rojo: agente viejo → «Falta actualizar el agente»; actualizado sin costo → «N artículos sin costo»; costo recibido sin base fiscal → «IVA por confirmar»; costo cero entra en el mismo «N artículos sin costo»; no hay `Number(null)` ni `valor || 0`.
2. Rojo: datos viejos → «Sin confirmar desde …»; un contacto nuevo no cambia el texto; total pendiente y subtotal nunca se etiquetan igual. Priorizar estado de falta de inventario si tampoco existen cantidades.
3. Rojo: curvas con `null` no se conectan ni bajan a cero; diferencia solo con cierres comparables; valor anterior cero permite diferencia absoluta y porcentaje no disponible.
4. CSV incluye tienda, piezas, artículos positivos, valor definitivo, subtotal, sin costo (incluye cero), negativos, estado fiscal, captura/recepción y frescura. Nulos son celda vacía acompañada de estado, no `$0`; encabezado distingue IVA. Reutilizar `descargarCSV(nombre, encabezados, filas)` y su protección contra fórmulas/comillas, probar nombres con coma/acentos y prefijos peligrosos.

```powershell
node --preserve-symlinks --preserve-symlinks-main --test src/tablero-negocio/utilInventario.test.js
```

**Commit futuro:** `feat: preparar estados y exportacion del tablero de inventario`

### Tarea 8 — Pantalla y navegación a 375 px

**Archivos nuevos:** `src/tablero-negocio/TableroNegocio.jsx`, `src/tablero-negocio/InventarioTiendas.jsx`, `src/tablero-negocio/HistorialInventario.jsx`. Modificar `src/App.jsx`, `src/menuCategorias.js`, `src/menuCategorias.test.js`, `src/BarraLateral.jsx`, `src/EncabezadoModulo.jsx`.

**Componentes:** `TableroNegocio()`, `InventarioTiendas({ resumen })`, `HistorialInventario({ fotos, tiendas })`.

1. Rojo en menú: entrada `tablero_negocio`, nombre «Tablero del Negocio», ADMINISTRACIÓN, módulo y permiso existentes; visible para cuenta autorizada y oculto a cajera. Mantener Cuentas Bancarias accesible.
2. Implementar carga, error con reintento, vacío, permiso denegado y datos. Cancelar/ignorar respuestas de consultas antiguas al cambiar rango; no dejar costos de sesión anterior tras salir o recibir 403.
3. Una fila por tienda física, CEDIS y total; ML informativa no sumable. Columnas piezas, artículos, inventario a costo con IVA/estado, cambio contra cierre anterior y frescura. Desglose desplegable por departamento; aviso de negativos y faltantes visible.
4. Recharts ya instalado: líneas por tienda, leyenda seleccionable, tooltip con fecha y cobertura; gaps sin conectar. No mezclar un subtotal incompleto con la serie del total definitivo. Selector de rango, descarga CSV y fecha de consulta.
5. A 375 px usar tarjetas o tabla con desplazamiento contenido, sin desplazamiento de toda la página; importes y estados legibles, botones táctiles, leyenda que envuelve. Reservar solo texto «Utilidad y gastos: siguiente fase» si mejora orientación; no poner tarjetas con $0.

```powershell
node --preserve-symlinks --preserve-symlinks-main --test src/menuCategorias.test.js src/tablero-negocio/utilInventario.test.js
npm run build
```

La verificación visual de desktop y móvil corresponde a la tarea 13; no instalar runner de navegador. El build se ejecuta una vez tras integrar esta pantalla, salvo cambios posteriores relevantes.

**Commit futuro:** `feat: mostrar tablero de inventario por tienda`

### Tarea 9 — Vuelta diaria hoy y artículos nuevos en cada corrida

**Archivos:** modificar `agente-sicar/corrida.js`, `agente-sicar/estado.js`, `agente-sicar/corrida.test.js`, `agente-sicar/estado.test.js`. Usar `fuente.articulos(cursor, limite)` existente en `mapeo.js`.

**Firmas:** extraer `vueltaPendienteHoy(ultimoDia, hoy)`; agregar `mandarArticulosNuevos()` dentro del contexto de `ejecutar(archivo, config, deps)`; `estado.articulos_ultimo_id` canónico y persistente.

1. Rojo con reloj simulado a 09:00: última vuelta ayer ejecuta catálogo, proveedores y existencia completa; última vuelta hoy no la repite; sin fecha ejecuta; interruptor manual sigue funcionando. Usar `fechaLocal()` existente del agente, no UTC ni zona del PC.
2. Rojo: después del barrido diario se crean artículos 101–110 y compra 1413; la siguiente corrida incremental manda esos artículos antes de procesar compras dependientes. Al terminar el catálogo diario, el máximo permanente no vuelve a cero.
3. Rojo: paginación >500, EOF, caída a mitad, ACK perdido y rechazo; máximo/cursor solo avanzan con ACK de la página. Estado viejo sin máximo inicia recorrido desde cero de forma recuperable. ID grande se compara sin pérdida numérica.
4. Mantener cursores diarios separados. Actualizar el máximo también al confirmar páginas del barrido diario. Los artículos omitidos por formato quedan registrados y vuelven a intentarse en el barrido completo; no atribuirles un envío exitoso. No alterar la pausa histórica que hoy evita mezclar todas las rutinas mientras se carga historia.
5. La nueva comprobación diaria sustituye la condición «antes de ayer» en ambas funciones; no eliminar ventanas/manuales existentes que permiten repetir explícitamente. Una corrida fallida no marca el día como completo.

```powershell
node --preserve-symlinks --preserve-symlinks-main --test agente-sicar/corrida.test.js agente-sicar/estado.test.js
```

**Commit futuro:** `fix: sincronizar catalogo diario hoy y altas en cada corrida`

### Tarea 10 — Lectura de costo original y diagnóstico acotado

**Archivos:** modificar `agente-sicar/mapeo.js`, `agente-sicar/formato.js`, `agente-sicar/index.js`, `agente-sicar/mapeo.test.js`, `agente-sicar/formato.test.js`, `agente-sicar/contrato.test.js`; ampliar `agente-sicar/configuracion.test.js` si el parser de modo lo requiere.

**Firmas:** `costoSeguro(fila)`, `seleccionarCosto(fila)`, `crearFuente(...).diagnosticoCostos(limite)`; ampliar `fuente.validar()` y `fuente.existencias(cursor, limite)` con disponibilidad opcional de costo. Nuevo modo CLI `--verificar-costos`, que no envía lotes ni modifica cursores.

1. Rojo: promedio positivo seleccionado incluso si última compra difiere; promedio cero/nulo usa última compra; cero original preservado; decimal malformado/negativo da costo inválido, pero conserva cantidad válida. No convertir cadenas monetarias a float.
2. Rojo: `INFORMATION_SCHEMA.COLUMNS` confirma nombres antes de preparar SELECT. Falta una o ambas columnas y la rutina de existencias/ventas sigue viva. Costo opcional no se agrega a la lista de columnas obligatorias que detiene toda la fuente.
3. Extender `LEER_EXISTENCIAS` mediante variantes SQL explícitas solo para columnas confirmadas, con mismo filtrado de activos/no servicios, cursor y límite. Guardar fuente elegida. El adaptador fiscal inicialmente emite `null`; incorporar únicamente campos de impuesto comprobados mediante las consultas de este plan. No ampliar `validarSQL` para permitir SQL arbitrario.
4. Rojo: diagnóstico lee metadatos y como máximo 20 artículos; no escanea historial, no imprime credenciales y no avanza estado. Separa «columnas disponibles» de «IVA confirmado»; sirve para verificar antes de 17:45 sin ejecutar la verificación completa de ventas.
5. Parte bloqueada: incorporar JOIN fiscal y base con/sin IVA solo tras evidencia real. Se puede entregar lectura original antes; no afirmar que la columna ya cumple el spec fiscal.

```powershell
node --preserve-symlinks --preserve-symlinks-main --test agente-sicar/mapeo.test.js agente-sicar/formato.test.js agente-sicar/contrato.test.js agente-sicar/configuracion.test.js
```

**Commit futuro:** `feat: leer costo original y diagnosticar columnas sicar`

### Tarea 11 — Negociación, reintentos y cambios de costo sin cambio de piezas

**Archivos:** modificar `agente-sicar/envio.js`, `agente-sicar/corrida.js`, `agente-sicar/estado.js`, `agente-sicar/contrato.test.js`, `agente-sicar/corrida.test.js`, `agente-sicar/estado.test.js`, `agente-sicar/robustez.test.js`.

**Firmas:** `consultarCapacidades(config, deps)`, `huellaCosto(costo)`, extensión de `mandarExistencias()` y cambios pendientes confirmados por `enviarPendiente(...)`.

1. Rojo matriz: viejo/nuevo servidor por viejo/nuevo agente. Servidor sin lista, 404/405 de estado o fallo temporal de consulta → sobre legado, sin detener la sincronización por esa extensión. 401/mantenimiento conservan su manejo existente; no ocultar una llave inválida.
2. GET usa el mismo presupuesto persistido de 12 peticiones/minuto y pausas que POST. Negociar antes de construir un lote nuevo. No modificar bytes/hash de un pendiente que podría haber sido aceptado; reenviarlo idéntico para resolver ACK primero.
3. Rojo: misma existencia y costo cambiado envía; mismo costo/cantidad no repite; primera actualización envía costo de todas las filas conocidas; cambio de impuesto/fuente/estado también envía. Diario completo vuelve a confirmar costo aunque no cambie. Añadir `existencias_costos` sin alterar el mapa viejo de cantidades.
4. Rojo: caché de costo y máximo de artículos avanzan solo con ACK; fallos no ocultan una actualización pendiente. Reset/descartar pendientes limpia las cachés nuevas necesarias para reenviar, igual que cantidades; no reinicia secuencia arbitrariamente.
5. Reversión de servidor con pendiente enriquecido: si hay rechazo explícito 400 `PROPIEDAD_NO_DECLARADA` y una nueva consulta confirma ausencia de capacidad, reconstruir exclusivamente ese lote de existencias en formato legado, con **nuevo batch_id y misma secuencia no aceptada**, preservando cantidades; no marcar huellas de costo como enviadas. No aplicar este fallback a 422, autenticación, contenido mixto ni respuestas ambiguas. Un pendiente ambiguo conserva los bytes y el tratamiento normal de secuencias.
6. Probar reversión con ACK perdido, 409 por secuencia ya aceptada y 400 verdadero; evitar bucles de downgrade. Al volver el servidor nuevo se reenvían costos porque quedaron sin confirmar. Avisos y logs sin importes ni secretos.

```powershell
node --preserve-symlinks --preserve-symlinks-main --test agente-sicar/contrato.test.js agente-sicar/corrida.test.js agente-sicar/estado.test.js agente-sicar/robustez.test.js
```

**Commit futuro:** `feat: negociar costos y conservar reintentos compatibles`

**Nota de la revisión independiente (2026-12-09) para las tareas 9-11 — contrato que ya acepta el servidor:**

- Costo por existencia, tal cual quedó implementado (no el borrador de «Protocolo opcional»): `costo: { estado, pre_compra_prom, precio_compra, impuestos }`, con `pre_compra_prom` y `precio_compra` como texto decimal SIN IVA o `null`, e `impuestos[]` = filas `{ imp_id, tasa, tras, status, tipo_factor }` de `articuloimpuesto` → `impuesto` (máximo 8), o `null`.
- **El agente 1.1.0 debe mandar `inventario_agente.recorrido_completo` en el ÚLTIMO lote de la vuelta diaria completa de existencias:** `{ "iniciado_en": "<ISO con zona, cuando empezó la vuelta>", "articulos": <número de existencias NO nulas mandadas en la vuelta, incluidas ceros y negativas> }`. `iniciado_en` no puede ser posterior al `captured_at` de ese lote ni anterior por más de 24 h; propiedades extra → 400 `PROPIEDAD_NO_DECLARADA`; inválido → 422 y el lote entero no se aplica. Ese lote debe traer la llave `existencias` (puede ser `[]` si la vuelta terminó justo en una página llena). Si la vuelta se cortó, hubo artículos omitidos por formato o no terminó, NO se manda el marcador. Sin marcador reciente (36 h) la tienda nunca tiene total definitivo (motivo `recorrido_incompleto`).
- `articulos` cuenta también las existencias no nulas que el agente mande por lote incremental mientras dura la vuelta (así una baja ajena no tapa una página perdida). Un `iniciado_en` más de 10 min por delante de la hora del servidor no se registra (aviso `RELOJ_TIENDA_ADELANTADO` en el recibo).

### Tarea 12 — Versión, paquete y manual de actualización

**Archivos:** modificar `agente-sicar/package.json`, `agente-sicar/package-lock.json`, `agente-sicar/LEEME.md`. No cambiar dependencias ni lock de la aplicación principal.

1. Subir 1.0.0 → 1.1.0 en manifiesto y las dos ubicaciones de versión raíz del lock; no regenerar resoluciones por actualizar paquetes ajenos.
2. Documentar negociación, costo original/IVA pendiente, avisos, comportamiento diario, altas incrementales y `--verificar-costos`. Mantener los modos actuales y aclarar que no se activa historia de nuevo.
3. TDD de comportamiento ya cubierto en 9–11; no crear una prueba que solo repita el número de versión. Ejecutar el runner propio del agente desde su carpeta:

```powershell
Push-Location agente-sicar
npm test
Pop-Location
```

`npm test` ya usa `node --preserve-symlinks --preserve-symlinks-main --test .`. Esto es la suite acotada del agente, no la suite completa del worktree.

4. Preparar paquete con carpeta del agente y sus dependencias existentes, como indica LEEME. Excluir `config.json`, estado, logs, llaves y datos de cualquier tienda. Calcular hash y lista de archivos para cotejar instalación. El implementador entrega paquete revisable; no lo instala ni publica por su cuenta.

**Commit futuro:** `docs: preparar agente 1.1.0 y procedimiento de actualizacion`

### Tarea 13 — Revisión independiente y aceptación antes de publicar

**Responsables:** Claude revisa la implementación de Codex; Victor valida presentación y respuesta de negocio pendiente. No sustituir revisión independiente por una autoaprobación del implementador.

**Archivos de pruebas:** los de tareas anteriores; añadir casos faltantes allí, con rojo antes de corregir. No crear una suite paralela que solo copie la implementación.

Cinco casos prioritarios por su efecto en una persona real:

1. **Costo cero o ausente:** Victor ve inventario con piezas pero sin costo, no una falsa empresa sin mercancía. Promedio 0 toma última compra; ambos 0 cuentan como sin costo (decisión de Victor 2026-12-04). Subtotales y CSV no esconden faltantes.
2. **IVA aplicado mal:** contador contrasta artículo ya gravado, sin gravar y desconocido. Nunca doble IVA ni 16% inferido. Desconocido deja valor definitivo vacío. La versión fiscal del cierre impide comparaciones incompatibles.
3. **Tienda sin reportar:** cajera apagó PC a las 18:00; ventas recientes o tarea del servidor no rejuvenecen el inventario. Tienda sin agente aparece; fecha vieja visible y total pendiente. Revisión a 375 px verifica que el aviso no quede oculto.
4. **Foto duplicada o cierre alterado:** doble temporizador/reinicio/reintento no duplica el total. Cierre previo permanece estable y respaldo viejo no deja fotos futuras; caída durante cierre no fabrica historia.
5. **Agente viejo o servidor revertido:** recepción de cantidades continúa; pantalla explica actualización pendiente; nuevo agente contra contrato viejo no entra en detención por propiedades extra. ACK perdido no duplica ni salta datos.

Además: permisos por llamada HTTP real con cuenta de cajera y alcance local; comprobar rol efectivo de Victor/contador, no solo menú. Abrir desktop y viewport de 375 px, descargar CSV y revisar estados y centavos. Probar gráfico con tienda completa, incompleta y sin datos.

Repetir únicamente pruebas afectadas si hay correcciones. Claude ejecuta la suite completa fuera del worktree según las reglas del repo y gestiona commits. Comprobar líneas <=200 en archivos JS/JSX modificados y UTF-8 sin mojibake. No push, merge ni despliegue sin autorización existente de Victor para esa acción.

**Commit futuro, solo si hubo ajustes:** `fix: cerrar hallazgos de revision del tablero`

### Tarea 14 — Instalación en todas las tiendas (Claude y Victor)

**No la ejecuta el implementador.** Requiere paquete probado, servidor compatible publicado con autorización y aprobación de Victor para intervenir las PCs. No hay commit automático ni modificación del código en esta tarea.

1. Orden recomendado: **CEDIS** primero para comprobar el caso de altas tardías de la compra 1413; después una tienda de venta al público disponible para contraste fiscal y operativo; luego las demás tiendas físicas, una por una, según horario y acceso que coordinen Claude y Victor. Cotejar lista del catálogo contra agentes registrados para no olvidar una tienda. MercadoLibre virtual no requiere instalación.
2. Antes de tocar la PC: servidor anuncia capacidad, respaldo verificado, paquete/hash correctos, versión anterior disponible para reversión y diagnóstico de costo ejecutado. Reservar margen: iniciar piloto con tiempo y **terminar comprobaciones antes de las 17:45**. Si ya no alcanza, continuar el siguiente día; no depender de computadoras encendidas después de las 18:00.
3. Seguir LEEME: instalación en `C:\UnisoundSICAR\agente-sicar`, configuración externa `C:\UnisoundSICAR\config.json` y ruta de estado propia de esa tienda. Preservar `publicos`, usuario MySQL, llave, secuencia, pendientes e historial. Nunca copiar estado/configuración de una tienda a otra ni usar root para facilitar la actualización.
4. Deshabilitar temporalmente la tarea programada «Unisound SICAR», esperar la corrida en curso y el candado; no matar un proceso a mitad del guardado. Respaldar fuera de la carpeta reemplazada el estado/configuración locales con acceso restringido. Reemplazar solo archivos del paquete. No subir secretos al paquete ni al reporte.
5. Ejecutar `--verificar-costos` con la invocación/configuración que usa `correr.cmd`. La verificación completa `--verificar` puede tardar: hacerla en una ventana diurna suficiente si corresponde, nunca moverla a después de apagar la PC como requisito imposible. Ejecutar una corrida normal; usar `--articulos-ahora`, `--proveedores-ahora` y `--existencias-ahora` por separado si se necesita completar un barrido; no combinarlos en una invocación que el parser no admite.
6. Rehabilitar tarea cada cinco minutos y verificar al menos dos corridas. Comprobar ventas/compras, catálogo nuevo y secuencia además de costos. No activar carga histórica ni borrar estado para «forzar» sincronización.
7. Desde el servidor, con acceso autorizado de lectura, cotejar **por tienda**: versión 1.1.0 en `sicar_inventario_agentes`, recepción reciente de `sicar_inventario_costos`, fuente y costo original de artículos de muestra, cantidad de artículos positivos sin costo, estado fiscal y fecha de confirmación. La ruta del tablero debe reflejar esa cobertura; el estado general del agente por sí solo no demuestra que llegaron costos. No publicar costos completos en logs de diagnóstico.
8. Contrastar muestras contra SICAR real y verificar la compra 1413: catálogo/clave recuperada tras el barrido y altas posteriores disponibles en siguiente corrida. La tarea diaria de mañana debe ejecutarse en primera corrida del día sin esperar a la noche.
9. Si falla, dejar evidencia precisa y volver al paquete anterior conservando configuración y estado compatible; no reiniciar secuencias ni eliminar pendientes. Verificar que versión anterior pueda leer el estado ampliado y que servidor nuevo acepte su formato. La pantalla vuelve a avisar falta de confirmación, no muestra ceros.
10. Entregar matriz tienda/versión/última existencia/último costo/cobertura/IVA confirmado/próxima revisión. Una tienda con paquete nuevo e IVA desconocido está **actualizada, con valuación pendiente**; no marcarla como valuada. Cerrar instalación solo cuando todas las físicas estén comprobadas o se reporte explícitamente cuál quedó pendiente y por qué.

## Criterio de entrega

La pantalla y el servidor pueden entregarse con agentes viejos: deben mostrar inventario conocido, tiendas sin datos y actualización pendiente. El agente puede entregar costo original antes de resolver el impuesto. El valor definitivo «a costo con IVA» se habilita solamente con evidencia fiscal, cobertura completa; los artículos sin costo (incluido el costo cero) no suman y se muestran siempre aparte con su cuenta. El historial comienza en la fecha real de captura; no se promete historia anterior a esta entrega.

Este documento no autoriza implementación, publicación ni instalación: es el plan solicitado. No se modificó código ni se ejecutaron pruebas de implementación al redactarlo.
