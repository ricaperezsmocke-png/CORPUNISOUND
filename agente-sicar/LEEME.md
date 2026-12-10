# Agente SICAR → CORPUNISOUND

Este programa corre en la PC de la tienda donde está el MySQL de SICAR. Lee los clientes con nombre y sus
ventas **sin escribir nada en SICAR**, y los manda al CRM de CORPUNISOUND. El público en general no entra al CRM: si se
prende `"mostrador"` (ver "Ventas de mostrador"), sus ventas se mandan aparte, sin ningún dato de persona.

Cada vez que corre hace una sola pasada y termina. El Programador de tareas de Windows lo arranca cada 5 minutos.

- **Carga inicial** (todos los clientes y todas las ventas): solo de **20:00 a 07:00**, para no alentar el cobro.
  Si la tienda cierra a las 18:00, la carga completa de Ocosingo tarda una o dos noches.
- **Después**: cada 5 minutos manda las ventas nuevas y vuelve a leer las últimas 48 horas por si hubo cancelaciones.

## 1. Lo que se necesita

- Windows con **Node.js 20 o más nuevo** (`node -v` en una ventana de comandos).
- La contraseña del usuario `consultas` de MySQL y el nombre de la base de datos de SICAR.
- La **llave de la tienda**: la genera un Administrador en CORPUNISOUND → CRM → SICAR. Se muestra **una sola
  vez**; cópiala en ese momento.

## 2. Instalar

1. Copia esta carpeta `agente-sicar` (con su `node_modules`) a `C:\UnisoundSICAR\agente-sicar`.
   Si no trae `node_modules`, abre una ventana de comandos en esa carpeta y corre `npm ci`.
2. Copia `config.ejemplo.json` a **`C:\UnisoundSICAR\config.json`** (afuera de la carpeta del agente) y llénalo:
   - `database`: nombre de la base de SICAR.
   - `password`: contraseña de `consultas`.
   - `user`: opcional dentro de `mysql`; por defecto `consultas`. Solo se pone si la tienda no tiene `consultas`
     (Palenque usa `admin`); nunca `root`.
   - `llave`: la llave de la tienda.
   - `estado`: déjalo como está. Ahí el agente apunta hasta dónde ya mandó.
   - `publicos`: **no viene en el ejemplo a propósito.** Son los números de cliente que representan público en general
     en **esa tienda** y cada tienda los mide en su propio SICAR (ver «Público en general por tienda»).
     **En Ocosingo no se pone:** sin esa clave usa su lista medida. Copiar `["1"]` en Ocosingo mandaría al CRM
     las ventas de público de los números 2, 3, 13, 21, 33, 4566, 4567 y 4572 como si fueran clientes.
   - `host` tiene que quedarse en `127.0.0.1`: el agente se niega a conectarse a otra máquina.
3. Protege el archivo: clic derecho en `config.json` → Propiedades → Seguridad. Que solo lo puedan leer el usuario
   que corre la tarea y los administradores. **Nunca** lo mandes por WhatsApp ni lo subas a ningún lado.

## 3. Verificar antes de mandar nada

En una ventana de comandos:

```
C:\UnisoundSICAR\agente-sicar\correr.cmd --verificar
```

Esto se conecta, revisa que existan todas las columnas que usa, y cuenta los clientes y las ventas con nombre.
**No manda nada.** Lee todas las ventas por páginas y tarda varios minutos: córrelo **después del cierre**, no en horario de cobro.

- Debe decir algo cercano a **5,097 clientes** y **10,918 ventas** en Ocosingo.
- `Ventas que se saltarían por datos raros`: cuántas ventas no van a llegar al CRM y las primeras 20 con su motivo.
  Si son muchas, avisa antes de la carga.
- `PRIVILEGIOS_AMPLIOS` es esperado mientras `consultas` tenga permiso FILE (ver sección 6).
- `Falta columna ...` o `FALLO ESQUEMA_INVALIDO columna=...`: avisa a quien mantiene CORPUNISOUND con ese texto.

### Configurar las cancelaciones antiguas (historial)

`--verificar` muestra en pantalla las columnas de la tabla `historial` y las 3 cancelaciones más recientes.
Busca cuál columna trae el número de la venta cancelada (compáralo contra un ticket que sepas que se canceló) y
ponlo en `config.json`:

```
"historial": { "columna_referencia": "NOMBRE_DE_ESA_COLUMNA" }
```

Mientras no esté puesto, todo funciona, pero cada corrida avisa
`cancelaciones antiguas sin vigilar: falta configurar historial`: si alguien cancela hoy un ticket de hace meses,
el CRM no se entera. No se pierde nada: cuando se configure, el agente revisa el historial desde el principio
(por partes, con pausas, a lo largo de varias corridas).

### Carga completa de día (solo si Victor lo autoriza)

Si la tienda está tranquila y Victor lo aprueba, la carga inicial se puede correr a mano a cualquier hora:

```
C:\UnisoundSICAR\agente-sicar\correr.cmd --historico-ahora
```

Solo vale para esa corrida; la tarea programada nunca la usa. Si la caja se alenta, ciérralo con Ctrl+C: retoma
donde se quedó sin duplicar. Repite el comando hasta que el registro deje de mostrar `LOTE_CONFIRMADO` nuevos.

### Público en general por tienda y recuperación de clientes

Cada tienda debe medir sus propios números de público en SICAR; **no copies los de otra sucursal**.
`publicos` acepta un arreglo no vacío de números enteros o textos de dígitos, sin repetidos
(por ejemplo `[1, "86"]`). Valores inválidos detienen con `CONFIGURACION_INVALIDA`.
El nombre que empieza con `PUBLICO EN GENERAL` o `PÚBLICO EN GENERAL` sigue contando como público,
igual que un cliente ausente o sin nombre, aunque su número no esté en la lista.

Si falta `publicos`, se mantiene exactamente la lista antigua de Ocosingo:
`1, 2, 3, 13, 21, 33, 4566, 4567, 4572`. Aparece `PUBLICOS_SIN_CONFIGURAR` una vez por corrida,
incluido `--verificar`; es un aviso y no detiene el trabajo. El ejemplo `["1"]` **no es una lista universal**.

Para recuperar los clientes de San Cristóbal que antes se confundían con público:

1. Actualiza los archivos del agente en la PC de San Cristóbal. Conserva su configuración, llave y `estado.json`.
2. En su `C:\UnisoundSICAR\config.json`, agrega `"publicos": ["1"]`, respetando las comas del JSON.
   Esa es la lista medida para San Cristóbal; no cambies con ella la configuración de Ocosingo.
3. Ejecuta `C:\UnisoundSICAR\agente-sicar\correr.cmd --verificar` después del cierre y revisa los conteos.
4. Ejecuta manualmente, **de noche (entre 20:00 y 07:00)**. Si un reenvío se corta de día, su lote pendiente
   frena a la tarea programada (`FUERA_DE_HORARIO`) y no suben ventas, cortes ni existencias hasta las 20:00:
   en ese caso repite el mismo comando a mano hasta ver `REENVIO_CLIENTES_COMPLETO`.

   ```bat
   C:\UnisoundSICAR\agente-sicar\correr.cmd --reenviar-clientes=2,3,13,21,33
   ```

5. Revisa `agente-sicar.log`: `REENVIO_CLIENTES_COMPLETO` confirma que terminó la lectura y el envío de todos.
   Si hubo red caída, Ctrl+C o `TOPE_DE_CORRIDA`, repite **el mismo comando** hasta ver ese aviso.
   El progreso de reparación se guarda aparte; los reintentos conservan el lote pendiente y su secuencia.
6. Comprueba en el CRM de San Cristóbal las fichas y ventas de esos cinco clientes, incluidas las canceladas.
   La tarea programada sigue usando el comando normal, sin esta bandera.
7. Si el reenvío se detiene siempre en la misma venta por datos raros, no se salta sola: quita a ese cliente
   de la lista, termina con los demás y avisa a quien mantiene CORPUNISOUND con el número de venta.

La bandera acepta una lista de ids positivos separados por coma, sin espacios ni repetidos; se usa sola.
Reenvía también clientes sin compras y todas sus ventas, sin límite de fecha, con detalle y cancelaciones.
Usa la secuencia normal, sin retroceder ni reiniciar el estado, y no mueve los cursores de carga normal.
Conserva los límites y pausas habituales por lote y por corrida. Como `--historico-ahora`, su ejecución
manual autoriza trabajar de día en esa corrida; úsala de día solo con autorización de Victor y con la tienda tranquila.

- `REENVIO_CLIENTE_PUBLICO cli_id=...`: uno de los solicitados es público según la configuración o el nombre;
  no se envió ningún lote. Corrige la lista solicitada o verifica la medición de públicos.
- `REENVIO_CLIENTE_INEXISTENTE cli_id=...`: no existe uno de los clientes solicitados; no se envió ningún lote.
- `REENVIO_LOTE_PENDIENTE`: hay un lote anterior de otra corrida. Ejecuta primero el comando normal
  (histórico de noche, o `--historico-ahora` autorizado), luego repite la reparación. No borres el estado.
- Un error de datos de venta detiene la reparación: requiere corregir el dato en SICAR y repetir el comando.
  La reparación no sustituye una venta dañada por una exclusión ni por una cancelación sin detalle.

### Lista de artículos (departamento y categoría)

Ya terminada la carga inicial, el agente manda **una vez al día, en la primera corrida del día** (desde 1.1.0; antes
era de noche o si estaba atrasada desde antes de ayer), la lista completa de artículos de SICAR con su departamento y su
categoría; el CRM la usa para agrupar lo que compra cada cliente. Va en lotes aparte, después de las ventas, y si una
corrida no la acaba, la siguiente sigue donde se quedó. Si ya se completó hoy, no se repite automáticamente.

**Altas en cada corrida (1.1.0).** Además, en cada corrida (cada 5 minutos) manda los artículos dados de alta después de
la última vuelta: los de número mayor al último que el servidor confirmó (`articulos_ultimo_id` en `estado.json`). Salen
antes de existencias y compras, así una compra con artículos nuevos ya encuentra su clave y su descripción. Esto resuelve
el «catálogo atrasado un día». No activa ninguna carga histórica.

- **Viene apagada.** Se prende poniendo `"articulos": true` en `config.json`, y solo después de dos cosas: que el
  servidor de CORPUNISOUND ya tenga esta versión (uno viejo rechaza la lista y el agente se detendría, ventas
  incluidas) y que `--verificar` confirme las columnas.
- `--verificar` muestra qué columnas encontró en `articulo`, `categoria` y `departamento` y cuántos artículos hay.
  Si dice `Artículos APAGADOS, faltan columnas`, el agente sigue mandando clientes y ventas, pero no artículos:
  hay que ajustar `COLUMNAS_ARTICULOS` en `mapeo.js` con los nombres reales.
- La primera vez se puede mandar de día, a mano: `C:\UnisoundSICAR\agente-sicar\correr.cmd --articulos-ahora`.
- Un artículo con datos que el CRM no acepta (sin descripción, texto demasiado largo) se salta y queda
  `ARTICULO_OMITIDO art_id=...` en el registro. No detiene nada.

### Lista de proveedores (Radar de Demanda)

Igual que los artículos, el agente manda **una vez al día, de noche (20:00-07:00)**, la lista de proveedores de SICAR
(solo su número y su nombre). El Radar de Demanda la usa para que el vendedor diga con qué proveedor se consigue lo
que pidió el cliente, y Compras ve lo pendiente agrupado por proveedor. Va en lotes aparte, después de los artículos.
Desde 1.1.0 la vuelta se hace en la primera corrida de cada día (de día o de noche); una vuelta interrumpida sigue
desde donde quedó. Si ya se completó hoy, no se repite automáticamente.
Los proveedores borrados en SICAR (`status` -1) no se mandan. En SICAR la tabla es `proveedor` y su número `pro_id`.

- **Viene apagada.** Se prende poniendo `"proveedores": true` en `config.json`, y solo después de dos cosas: que el
  servidor de CORPUNISOUND ya tenga esta versión (uno viejo rechaza la lista y el agente se detendría, ventas
  incluidas) y que `--verificar` confirme las columnas. Es independiente de `"articulos"`.
- `--verificar` muestra qué columnas encontró en la tabla `proveedor` y cuántos proveedores hay. Si dice
  `Proveedores APAGADOS, faltan columnas`, el agente sigue mandando clientes, ventas y artículos, pero no
  proveedores: hay que ajustar `COLUMNAS_PROVEEDORES` en `mapeo.js` con el nombre real de la tabla, de su número
  y de su nombre.
- La primera vez se puede mandar de día, a mano: `C:\UnisoundSICAR\agente-sicar\correr.cmd --proveedores-ahora`.
- Un proveedor sin nombre o con un nombre de más de 250 letras se salta y queda `PROVEEDOR_OMITIDO prv_id=...` en
  el registro. No detiene nada.

### Existencias

El agente manda cuántas piezas hay de cada artículo **vigente** de SICAR (`articulo.status` = 1 y que no sea servicio,
`articulo.servicio` = 0), para verlas en CORPUNISOUND → Inventario → Existencias SICAR. Solo número de artículo y
existencia, con signo y 4 decimales tal cual las guarda SICAR (una negativa se manda negativa).

- **En cada corrida (cada 5 min), al final**, después de ventas y listas: lee todas las vigentes (~6,400 en Ocosingo,
  unos 10 ms) y las compara con lo último que el servidor **confirmó** (guardado en `estado.json`). Manda solo las que
  cambiaron y, como "sin existencia" (`null`), las que dejaron de ser vigentes (borradas o vueltas servicio): el
  servidor borra esa fila. Si no cambió nada, no manda nada. Si el envío falla, la copia local no cambia y la
  siguiente corrida reenvía lo mismo: no se pierde un cambio. Si ese reenvío también falla (servidor caído, sin
  internet), el paquete de existencias se descarta (`EXISTENCIAS_DESCARTADAS`) para no frenar las ventas, y las
  existencias se vuelven a comparar y mandar cuando el servidor responda. Los artículos de ese paquete se vuelven a
  mandar aunque en SICAR hayan regresado al valor de antes (por si el servidor sí alcanzó a recibirlo).
- **Una vez al día, en la primera corrida del día** (desde 1.1.0), manda todas aunque no hayan cambiado, para que el
  servidor sepa que siguen al día. La primera vez manda todas (~13 paquetes). Si se corta, la siguiente corrida la
  vuelve a hacer completa.
- **Viene apagada.** Se prende poniendo `"existencias": true` en `config.json`, solo después de que el servidor de
  CORPUNISOUND tenga esta versión (uno viejo rechaza la colección y el agente se detendría, ventas incluidas) y de
  que `--verificar` confirme las columnas. Es independiente de `"articulos"` y `"proveedores"`.
- `--verificar` dice `Existencias: N artículos vigentes, lectura en X ms`. Si dice `Existencias APAGADAS, faltan
  columnas`, el agente sigue con todo lo demás pero no manda existencias: hay que ajustar `COLUMNAS_EXISTENCIAS` en
  `mapeo.js`.
- A mano, de día: `C:\UnisoundSICAR\agente-sicar\correr.cmd --existencias-ahora` manda la vuelta completa en ese
  momento (sirve tras restaurar un respaldo en CORPUNISOUND —una vez quitado el alto de `SECUENCIA_RETROCEDIO`— o tras
  borrar `estado.json`).
- Una existencia que el agente no sabe leer (más de 4 decimales, vacía) se salta y queda
  `EXISTENCIA_OMITIDA art_id=...` en el registro. Ese artículo conserva en CORPUNISOUND lo último que se confirmó y, si
  no se vuelve a confirmar, la pantalla lo muestra en gris pasadas 36 horas. No detiene nada.

**Aviso de vida (solo CEDIS, venta en línea).** Con `"aviso_de_vida": true` en `config.json` (además de
`"existencias": true`), cada corrida que termina de leer **todas** las existencias le dice a CORPUNISOUND a qué hora
terminó, aunque no haya cambios. La página web usa esa hora: si CEDIS deja de avisar 30 minutos en horario de trabajo,
pone todo en cero. Prenderlo **solo en CEDIS** y **solo cuando el servidor ya lo acepte** (si no, el servidor rechaza el
lote con `PROPIEDAD_NO_DECLARADA` y el agente se detiene). Las otras tiendas no lo necesitan.

### Costos de inventario (1.1.0)

Para el Tablero del Negocio (inventario a costo por tienda), el agente 1.1.0 manda junto con cada existencia el **costo
de SICAR tal cual**: `articulo.preCompraProm` (costo promedio) y `articulo.precioCompra` (última compra), que en SICAR 4.0
vienen **sin IVA**, y los impuestos asignados al artículo (`articuloimpuesto` → `impuesto`: número, tasa, trasladado,
estado y tipo de factor). **El agente no calcula el IVA ni elige el costo**: eso lo hace CORPUNISOUND con una regla
única para todas las tiendas.

- **No hay interruptor nuevo.** Va con `"existencias": true`. En cada corrida el agente le pregunta al servidor si ya
  acepta costos (`GET .../v1/estado`, «capacidad» `inventario_costos_v1`). Si el servidor no lo anuncia (servidor
  anterior, en mantenimiento o sin internet), manda exactamente lo mismo que 1.0.0 y nada se detiene.
- **Primera vez:** manda el costo de todas las existencias. Después, en cada corrida, solo las que cambiaron de piezas
  **o de costo/impuesto**, y una vez al día todas.
- **Vuelta completa:** el último paquete de la vuelta diaria lleva la marca «mandé todas» (`recorrido_completo`) con
  la hora de inicio y cuántas mandó. Sin esa marca reciente (36 h) CORPUNISOUND nunca da por completo el inventario de
  la tienda. No se manda si la vuelta se cortó o si algún artículo se saltó por un dato raro (`VUELTA_SIN_MARCA`).
- **Columnas faltantes:** si a una tienda le falta una columna de costo, manda las piezas con costo «sin columnas»
  (`COSTOS_SIN_COLUMNAS`); si le faltan las de impuesto, esa tienda queda con «IVA por confirmar». Ventas, cortes,
  compras y existencias siguen igual.
- Un costo con formato raro (negativo, letras) se manda como «inválido» sin importe y queda `COSTO_INVALIDO art_id=…`
  en el registro; la existencia sí se manda. Unos impuestos raros quedan como «no legibles» (`IMPUESTOS_INVALIDOS`).
- **Servidor revertido:** si el servidor rechaza los costos (400 `PROPIEDAD_NO_DECLARADA`) y una nueva consulta confirma
  que ya no los anuncia, el agente reenvía ese mismo paquete sin costos (`COSTOS_DEGRADADOS`), sin perder piezas ni
  saltarse números. Si el servidor todavía los anuncia (por ejemplo, a mitad de una publicación), hace
  lo mismo y queda `COSTOS_RECHAZADOS`. En los dos casos el resto de esa corrida va sin costos (cortes, traspasos y
  compras salen normal) y la siguiente corrida vuelve a preguntar y reenvía los costos que no se confirmaron.
- El registro nunca trae importes, solo números de artículo y códigos.

### Cortes de caja

El agente manda cada corte de caja de SICAR para verlo en CORPUNISOUND con la etiqueta "Cifras según SICAR": caja,
fecha y hora, contado, calculado, diferencia (contado − calculado, tal cual la guardó SICAR: negativa es faltante) y
retiro; las formas de pago que tuvieron algún importe; quién lo **cerró** y, por cada usuario que dio de alta ventas en
ese turno, cuántas ventas y cuánto, y cuántas canceladas y cuánto. Solo números de usuario (`usu_id`): **el agente no
lee la tabla de usuarios ni manda nombres**. Los nombres se asignan en CORPUNISOUND.

- **En cada corrida (cada 5 min), al final**, después de las existencias: lee los cortes nuevos (por número de corte)
  y los manda en paquetes de hasta 100. Lo que ya se mandó lo recuerda `estado.json` (`cortes_cursor`) y solo avanza
  cuando el servidor confirma: si el envío falla, la siguiente corrida reenvía los mismos cortes. Si ese reenvío
  también falla (servidor caído, sin internet), el paquete de cortes se descarta (`CORTES_DESCARTADOS`) **para no
  frenar las ventas**, igual que las existencias. No se pierde ningún corte: como el servidor no confirmó, el cursor
  no avanzó y esos cortes se vuelven a leer y mandar en las siguientes corridas. Un paquete que trae clientes, ventas,
  artículos o proveedores nunca se descarta.
- Cada corrida relee también los últimos 50 números de corte bajo el cursor: si otra caja guardó tarde un corte de
  número menor, sale en la siguiente corrida. Los ya mandados no se repiten (`estado.json` recuerda los 50 más altos,
  `cortes_enviados`, solo cuando el servidor confirma).
- SICAR guarda el corte en varios pasos: primero el corte, luego quién lo cerró (0-22 s) y enseguida el resumen del
  turno (1 s). Por eso **ningún corte se manda antes de 2 minutos** de cerrado (va en la siguiente corrida). Si a un
  corte de menos de 10 minutos todavía le falta quién lo cerró o el resumen, el agente lo espera (y con él los que
  vengan después). Pasados 10 minutos se manda como esté: sin quién lo cerró queda `CORTE_SIN_CAJERO cor_id=...`; sin
  resumen se manda sin ventas por usuario y queda `CORTE_SIN_RESUMEN cor_id=...`. Un número de usuario raro (por
  ejemplo 0) se manda como "sin persona", nunca se le carga a otra.
- Un corte que salió **sin quién lo cerró o sin resumen no queda como resuelto**: mientras siga entre los 50 bajo el
  cursor, cada corrida lo vuelve a leer y lo vuelve a mandar, y en cuanto SICAR ya tiene esos datos sale completo una
  última vez. El servidor lo reescribe por número de corte (no lo duplica) y el cursor no se mueve hacia atrás.
- Si la fecha del corte va más de 10 minutos adelantada respecto al reloj de esta PC (reloj de SICAR mal puesto), no
  se espera: se manda como esté y queda `CORTE_FECHA_FUTURA cor_id=...`, para que no congele los cortes siguientes.
- **Revisar que el reloj de las PCs de SICAR esté bien** (fecha, hora y zona horaria), el de esta PC incluido. Las
  esperas de 2 y 10 minutos se miden comparando la hora que SICAR guardó en el corte con la de esta PC: un reloj
  atrasado hace que un corte a medias (sin quién lo cerró o sin resumen) salga antes de tiempo, y uno adelantado
  hace que los cortes esperen de más.
- **Tras restaurar un respaldo del servidor de CORPUNISOUND**, el agente **primero va a estar detenido** por
  `SECUENCIA_RETROCEDIO` (el servidor perdió paquetes que ya había confirmado) y no manda nada, ventas incluidas, hasta
  que quien mantiene el sistema le quite el alto (campo `detenido` en `estado.json`, ver la sección de errores). Eso va
  antes que lo demás. Luego, para volver a mandar todos los cortes: con la tarea
  pausada, en `estado.json` poner `"cortes_cursor": "0"` y `"cortes_enviados": []`, y volver a prender la tarea. La
  siguiente corrida manda toda la historia de cortes otra vez (el servidor no los duplica). Para las existencias, lo
  equivalente es correr a mano `correr.cmd --existencias-ahora`.
- **Vienen apagados.** Se prenden poniendo `"cortes": true` en `config.json`, solo después de que el servidor de
  CORPUNISOUND tenga esta versión (uno viejo rechaza la colección y el agente se detendría, ventas incluidas) y de que
  `--verificar` confirme las columnas. Es independiente de las demás listas. La primera vez manda todos los cortes de
  la historia de SICAR, 100 por paquete y 6 segundos entre paquetes (Ocosingo va en el corte 8,006: unos 80 paquetes, **estimado**, no medido).
- `--verificar` dice `Cortes en SICAR: N, lectura de ventas de 100 cortes en X ms`. Si dice `Cortes APAGADOS, faltan columnas`, el agente sigue con todo lo
  demás pero no manda cortes: hay que ajustar `COLUMNAS_CORTES` en `mapeo.js`.
- Un corte con un dato que el agente no sabe leer (importe con 3 decimales, fecha imposible) se salta y queda
  `CORTE_OMITIDO cor_id=... codigo=...` en el registro. Ese corte **no se vuelve a intentar**: hay que avisar.
- **Avisos una vez al día**: `EXISTENCIA_OMITIDA`, `EXISTENCIAS_NO_DISPONIBLES`, `CORTE_OMITIDO`, `CORTE_SIN_CAJERO`,
  `CORTE_SIN_RESUMEN` y `CORTE_FECHA_FUTURA` quedan en el registro la primera vez de cada día por artículo o corte (o
  por evento), no en cada corrida. El recuerdo vive en `estado.json` (`avisos_dia`, `avisos`); si se borra o está raro,
  solo se vuelven a anotar los de hoy. Nada se calla: al día siguiente se vuelven a anotar.

### Ventas de mostrador (público en general)

Con `"mostrador": true` el agente manda también las ventas de **público en general**, aparte del CRM, para medir la
tienda completa (tablero Cinco Caminos). De cada venta solo va: número de venta, fecha y hora, vigente o cancelada,
total y, por renglón, número de artículo, cantidad, importe y descuento. **Nunca** cliente, nombre, teléfono,
descripción ni clave del artículo. No llegan al CRM ni a la lista de clientes.

- **Qué cuenta como público**: la venta sin cliente, o con cliente sin nombre, o con uno de los números de público
  (`1, 2, 3, 13, 21, 33, 4566, 4567, 4572`, lista `PUBLICOS` en `formato.js`), o con un nombre que empiece con
  "PÚBLICO EN GENERAL". **Antes de prenderlo en cada tienda, confirmar en su SICAR cuáles son sus números de
  público**: la lista se armó con Ocosingo. Un número de público que falte hace que esas ventas se cuenten como
  cliente en el CRM (como hoy) y no como mostrador; uno de más saca del CRM a un cliente real.
- **En cada corrida**, junto con las ventas: las de público salen en el mismo paquete que las de cliente. La relectura
  de 48 horas y el historial de cancelaciones también mandan su cancelación. Si una venta pasa de público a cliente,
  se manda como venta con cliente y el servidor la quita de mostrador; si pasa de cliente a público, se manda como
  "excluida" del CRM y como mostrador en el mismo paquete. Ninguna venta cuenta dos veces.
- **Carga desde el 1 de enero de 2025, una sola vez**: de noche (20:00-07:00), al final de cada corrida y después de
  todo lo demás, el agente lee las ventas desde la primera de 2025 hasta la última ya mandada y manda solo las de
  público, a lo más 10 páginas (unas 1,000 ventas revisadas) por corrida para no alentar la corrida siguiente. Avanza
  (`mostrador_cursor` en `estado.json`) solo cuando el servidor confirma; si el envío falla, la siguiente corrida
  reenvía lo mismo. Al alcanzar las ventas ya mandadas termina (`mostrador_terminado`) y no vuelve a correr.
  De día se puede adelantar a mano, un tramo por vez: `C:\UnisoundSICAR\agente-sicar\correr.cmd --mostrador-ahora`
  (queda `MOSTRADOR_AUTORIZADO_DE_DIA` en el registro).
- **Viene apagado.** Se prende poniendo `"mostrador": true` en `config.json`, solo después de que el servidor de
  CORPUNISOUND tenga esta versión (uno viejo rechaza el paquete con `HTTP_400` y **el agente se detendría, ventas
  incluidas**) y de revisar `--verificar`. Solo `true` lo prende.
- `--verificar` dice `Ventas de público en general desde 2025: N por número de cliente, desde la venta X` y, al final,
  cuántas son revisando también el nombre, con una línea que explica por qué pueden diferir: la primera solo mira los
  números de público y la fecha; la segunda (la regla del agente) también cuenta al cliente sin nombre y al llamado
  "PÚBLICO EN GENERAL", y va por número de venta (una venta con la fecha de SICAR mal puesta cae distinto). Si las dos
  cifras se alejan mucho, hay clientes llamados "PÚBLICO EN GENERAL" con otro número: avisar para agregarlo a la lista.
- **`estado.json` no crece para siempre**: recuerda qué ventas ya se mandaron (`enviadas`, `mostrador_enviadas`) y la
  fecha de cada venta leída (`ventana`). De los tres olvida, con la misma regla, solo las ventas que cumplen todo esto:
  fechadas hace más de 90 días (con fecha válida en `ventana`), con número igual o menor que el cursor de ventas menos
  200 (fuera de las que se releen bajo el cursor), con el agente ya en la fase incremental y sin la carga desde 2025
  prendida y sin terminar. Por eso nunca olvida una de la relectura de 48 horas, una de las 200 bajo el cursor ni una
  sin fecha válida. Una venta olvidada que se cancela después todavía sale cancelada, completa, si SICAR la tiene
  completa (y vuelve a quedar anotada); solo una cancelada con datos raros o una que pasó a público, de hace más de 90
  días, ya no saca su aviso corto.
- Si se apaga y se vuelve a prender, las ventas de público del tiempo apagado no se mandan solas: con la tarea
  pausada, en `estado.json` poner `"mostrador_terminado": false` y `"mostrador_cursor": "0"`, y volver a prender la
  tarea (la carga vuelve a pasar desde 2025; el servidor no las duplica).
- Una venta de público con un dato que el agente no sabe leer se salta y queda `VENTA_OMITIDA ven_id=... codigo=...`.

### Traspasos entre sucursales

Los estados **-4, -3 y -2** pertenecen al esquema anterior de SICAR: en Yajalón se midieron 524 traspasos de 2015 a
agosto de 2023 (428 con -4 y fecha de aplicación, 89 con -3 y fecha de cancelación, 7 con -2 sin esas fechas).
El agente no los convierte a recibido, cancelado ni enviado. Manda solo su número y `TRASPASO_ESQUEMA_ANTERIOR` en
`traspasos_omitidos` para borrar cualquier alerta anterior en el servidor, sin crear traspasos ni alertas nuevas.
Siguen intactos en SICAR y el cursor y las huellas avanzan al confirmar el lote. La bitácora resume estos casos en
`TRASPASOS_ESQUEMA_ANTERIOR`, como máximo una vez por corrida (el mecanismo de avisos lo limita además a una vez al día).
Para esta actualización se despliega **primero el servidor y después el agente**: uno viejo guardaría el código como `OTRO`.

Con `"traspasos": true` el agente manda los traspasos de SICAR de esta tienda (los que mandó y los que recibió) para
verlos en CORPUNISOUND con sus alertas: número de traspaso, folio, sucursal que envía y que recibe (**solo el número
de sucursal de SICAR**, nunca su nombre), fecha, estado (enviado sin recibir, recibido o cancelado), fecha en que se
recibió o se canceló, total y, por artículo, cantidad y precio sin y con impuestos.

- **La primera carga es de noche** (20:00-07:00): manda toda la historia (unos 2,500 traspasos en Ocosingo,
  **estimado**: unos 25 paquetes de 100). Mientras no termine, de día no se manda ningún traspaso. Se puede hacer de día,
  a mano: `C:\UnisoundSICAR\agente-sicar\correr.cmd --traspasos-ahora` (queda `TRASPASOS_AUTORIZADOS_DE_DIA`).
- **En cada corrida, al final de todo** (después de cortes y mostrador): manda los traspasos nuevos (`traspasos_cursor`
  en `estado.json`) y **relee** los que siguen enviados sin recibir y los que tienen fecha, recepción o cancelación en
  los últimos 30 días. Un traspaso cambia después de creado (enviado → recibido o cancelado) y SICAR no anota cuándo:
  por eso se relee. Solo se reenvían los que cambiaron desde lo último que el servidor confirmó (`traspasos_firmas`).
- **Una vez por semana, de noche**, se releen y mandan todos otra vez (`traspasos_semana`), para corregir cambios de
  traspasos viejos. Si esa vuelta se corta, la siguiente noche sigue donde iba (`traspasos_vuelta`).
  En tiendas que apagan la PC de noche, si la última vuelta completa tiene más de 8 días (o nunca se hizo), se hace de día
  en la primera corrida; de día también sigue una vuelta cortada si ya pasó ese plazo.
- Todo avanza solo cuando el servidor confirma. Si un paquete de solo traspasos no se puede mandar tras sus reintentos,
  se descarta (`TRASPASOS_DESCARTADOS`) **para no frenar las ventas** y se vuelve a leer y mandar después.
- Un traspaso con un dato que el agente no sabe leer (estado ajeno al actual y al esquema anterior; fecha imposible; importe con más
  decimales; folio vacío; sin artículos, con más de 500 o con un artículo repetido) se salta y queda
  `TRASPASO_OMITIDO tra_id=... codigo=...` una vez al día en el registro de esta PC. **Además se avisa al servidor**:
  en el mismo paquete de traspasos va `traspasos_omitidos` con su número y el código del motivo (nada más), y en
  CORPUNISOUND (Traspasos SICAR) sale arriba, en rojo: "Traspaso SICAR #N de <tienda> no llegó al sistema: <motivo>.
  Revísalo en SICAR." La alerta se ve siempre, sin importar las fechas del filtro, hasta que el traspaso llega bien.
  Si está entre los que se releen, llega bien en cuanto SICAR lo tenga corregido (y la alerta se borra sola); si no,
  en la vuelta semanal. Un omitido que no cambió no se reenvía en cada corrida (tiene su huella, como los demás),
  pero la vuelta semanal sí los vuelve a mandar todos.
- **Respaldos y omitidos.** La lista de omitidos del servidor no va en el respaldo SICAR. Tras restaurar un respaldo
  queda la lista como estaba antes de restaurar; la siguiente vuelta semanal (o `--traspasos-ahora`) vuelve a mandar
  **todos** los omitidos, porque recorre toda la historia desde el traspaso 1 sin importar estado ni fecha.
- De día, con `"traspasos": true` y sin la primera carga hecha, queda `TRASPASOS_ESPERANDO_NOCHE` una vez al día.
- **Orden de despliegue: primero el servidor, después el agente. Un agente nuevo contra un servidor viejo detiene TODO
  el envío, ventas incluidas.**
- **Viene apagado.** Se prende poniendo `"traspasos": true` en `config.json`, **solo después** de que el servidor de
  CORPUNISOUND tenga esta versión (uno viejo rechaza el paquete con `HTTP_400` y **el agente se detendría, ventas
  incluidas**) y de que `--verificar` diga `Traspasos en SICAR: N, M enviados sin recibir`. Si además dice
  `K de ellos se omitirían por fecha inválida`, esos K enviados tienen una fecha que el agente no sabe leer (por
  ejemplo una fecha cero distinta de `0000-00-00 00:00:00`): solo llegarían como alerta; avisar antes de prender. Si dice `Traspasos APAGADOS,
  faltan columnas`, el agente sigue con todo lo demás pero no manda traspasos: hay que ajustar `COLUMNAS_TRASPASOS` en
  `mapeo.js`.
- Tras restaurar un respaldo del servidor (y quitar el alto de `SECUENCIA_RETROCEDIO`), `--traspasos-ahora` vuelve a
  mandar todos los traspasos (el servidor no los duplica).

## 4. Programar la tarea

En una ventana de comandos **como administrador** (cambia `USUARIO` por el usuario de Windows de esa PC):

```
schtasks /Create /TN "Unisound SICAR" /SC MINUTE /MO 5 /RU USUARIO /RP * ^
  /TR "C:\UnisoundSICAR\agente-sicar\correr.cmd"
```

Para correrla a mano: `schtasks /Run /TN "Unisound SICAR"`. Para pararla: `schtasks /Change /TN "Unisound SICAR" /DISABLE`.

## 5. Revisar cómo va

Todo queda en **`C:\UnisoundSICAR\agente-sicar.log`**, con fecha y hora (UTC). Lo normal es ver `LOTE_CONFIRMADO`.
En CORPUNISOUND → CRM → SICAR se ven los envíos recibidos.

| Si dice | Qué pasa | Qué hacer |
|---|---|---|
| `LOTE_CONFIRMADO` | Se mandó y se recibió. | Nada. |
| `FUERA_DE_HORARIO` | La carga inicial espera a las 20:00. | Nada. |
| `TOPE_DE_CORRIDA` | Ya mandó 300 paquetes en esta corrida. | Nada: la siguiente sigue donde se quedó. |
| `OTRA_CORRIDA_ACTIVA` | La anterior no ha terminado. | Nada. Si dura más de 6 horas, el agente la da por muerta solo. |
| `RED_NO_DISPONIBLE`, `HTTP_429`, `HTTP_503`, `HTTP_5XX` | Internet o el servidor (por ejemplo, Render reiniciando). | Nada: reenvía lo mismo sin duplicar. Si dura más de un día, avisar. Si `HTTP_503` se repite por más de una hora, apagar `existencias` en `config.json` (`"existencias": false`) para que las ventas salgan sin estorbo, y avisar. |
| `CAMPO_OMITIDO cli_id=… campo=…` | Un teléfono, correo o RFC mal capturado en SICAR. Se mandó el cliente sin ese dato. | Corregirlo en SICAR si importa. |
| `HISTORIAL_SIN_CONFIGURAR` / `cancelaciones antiguas sin vigilar` | Falta la sección 3. | Configurar `historial`. |
| `HTTP_401` | Llave incorrecta o revocada. **El agente se detiene.** | Pedir llave nueva y avisar a quien mantiene el sistema. |
| `HTTP_400`, `HTTP_409`, `HTTP_413`, `HTTP_422` | El servidor rechazó un paquete. **El agente se detiene.** | Avisar con la línea del registro. |
| `SECUENCIA_RETROCEDIO` | El servidor perdió paquetes que ya había confirmado (por ejemplo, se restauró un respaldo). **El agente se detiene** para no dejar huecos. | Avisar: hay que decidir si se reenvía todo. |
| `VENTA_OMITIDA ven_id=… codigo=…` | Una venta de SICAR trae un dato que el agente no sabe leer (importe con 3 decimales, negativo, sin artículos…). **Se salta**, la carga sigue y esa venta no aparece en el CRM (si ya estaba, se quita). | Revisar esa venta en SICAR. `--verificar` dice cuántas hay antes de la carga. |
| `ARTICULO_OMITIDO art_id=… codigo=…` | Un artículo de SICAR sin descripción o con texto muy largo. **Se salta**; sus ventas salen como "Sin departamento". | Revisar ese artículo en SICAR. |
| `ARTICULOS_NO_DISPONIBLES` | No encontró las columnas de artículo, categoría o departamento. Clientes y ventas siguen normales. | Correr `--verificar` y ajustar `COLUMNAS_ARTICULOS`. |
| `PROVEEDOR_OMITIDO prv_id=… codigo=…` | Un proveedor de SICAR sin nombre o con nombre muy largo. **Se salta**; no aparece en la lista del Radar. | Revisar ese proveedor en SICAR. |
| `PROVEEDORES_NO_DISPONIBLES` | No encontró las columnas de la tabla de proveedores. Clientes, ventas y artículos siguen normales. | Correr `--verificar` y ajustar `COLUMNAS_PROVEEDORES`. |
| `EXISTENCIA_OMITIDA art_id=… codigo=…` | Un artículo con una existencia que el agente no sabe leer (por ejemplo, más de 4 decimales). **Se salta**; en CORPUNISOUND queda lo último confirmado. | Revisar ese artículo en SICAR. |
| `EXISTENCIAS_NO_DISPONIBLES` | `"existencias": true` pero no encontró las columnas de existencia. Sale una vez al día. Todo lo demás sigue normal. | Correr `--verificar` y ajustar `COLUMNAS_EXISTENCIAS`, o apagar `"existencias"`. |
| `EXISTENCIAS_DESCARTADAS` | Un paquete de solo existencias (o de existencias y cortes) no se pudo mandar tras sus reintentos (servidor caído o sin internet). Se tiró **para que las ventas sigan saliendo**; no se pierde nada: la siguiente corrida vuelve a comparar y manda lo que falte. | Nada. Si sale en muchas corridas seguidas, ver `HTTP_503`. |
| `CORTES_DESCARTADOS` | Un paquete de solo cortes (o de cortes y existencias) no se pudo mandar tras sus reintentos. Se tiró **para que las ventas sigan saliendo**; no se pierde ningún corte: el cursor no avanzó y se vuelven a mandar en las siguientes corridas. | Nada. Si sale en muchas corridas seguidas, ver `HTTP_503`. |
| `TRASPASO_OMITIDO tra_id=… codigo=…` | Un traspaso con un dato que el agente no sabe leer. **Se saltó**; los demás siguen. Sale una vez al día. También aparece como alerta roja en CORPUNISOUND. | Revisar ese traspaso en SICAR; si no se corrige, avisar. |
| `TRASPASOS_NO_DISPONIBLES` | `"traspasos": true` pero no encontró las columnas de traspasos. Sale una vez al día. Todo lo demás sigue normal. | Correr `--verificar` y ajustar `COLUMNAS_TRASPASOS`, o apagar `"traspasos"`. |
| `TRASPASOS_DESCARTADOS` | Un paquete de solo traspasos (o con existencias o cortes) no se pudo mandar tras sus reintentos. Se tiró **para que las ventas sigan saliendo**; no se pierde nada: se vuelve a leer y mandar. | Nada. Si sale en muchas corridas seguidas, ver `HTTP_503`. |
| `TRASPASOS_AUTORIZADOS_DE_DIA` | Alguien corrió `--traspasos-ahora` con `"traspasos": true`: se mandó de día la vuelta completa de traspasos. | Nada. |
| `TRASPASOS_ESPERANDO_NOCHE` | `"traspasos": true` pero la primera carga de traspasos todavía no se hace: de día no se manda ninguno. Sale una vez al día. | Nada: se hace sola de noche. Para hacerla ya, `--traspasos-ahora`. |
| `MOSTRADOR_AUTORIZADO_DE_DIA` | Alguien corrió `--mostrador-ahora`: se adelantó de día un tramo de la carga de mostrador desde 2025. | Nada. |
| `EXISTENCIAS_AUTORIZADAS_DE_DIA` | Alguien corrió `--existencias-ahora`: se mandó la vuelta completa de día. | Nada. |
| `CORTE_SIN_CAJERO cor_id=…` | SICAR no anotó quién cerró ese corte (o anotó a dos). Se mandó igual, sin quién lo cerró. | Nada si es raro. Si sale en todos los cortes, avisar. |
| `CORTE_SIN_RESUMEN cor_id=…` | Pasados 10 minutos, SICAR no tenía el resumen de ese corte. Se mandó sin las ventas por usuario. | Revisar ese corte en SICAR; si sale seguido, avisar. |
| `CORTE_FECHA_FUTURA cor_id=…` | La fecha del corte va más de 10 minutos adelantada respecto a esta PC. Se mandó sin esperar. | Revisar la hora de la PC de SICAR y la de esta PC. |
| `CORTE_OMITIDO cor_id=… codigo=…` | Un corte con un dato que el agente no sabe leer. **Se saltó** y no aparece en CORPUNISOUND. | Avisar con la línea del registro. |
| `CORTES_NO_DISPONIBLES` | `"cortes": true` pero no encontró las columnas de cortes. Sale en cada corrida. Todo lo demás sigue normal. | Correr `--verificar` y ajustar `COLUMNAS_CORTES`, o apagar `"cortes"`. |
| `COSTOS_ACTIVOS` | (1.1.0) El servidor acepta costos: se mandan con las existencias. Sale una vez al día. | Nada. |
| `COSTOS_NO_ANUNCIADOS` | (1.1.0) El servidor no anuncia costos (es anterior, o no se le pudo preguntar): se manda como 1.0.0. Sale una vez al día. | Nada si el servidor nuevo aún no se publica. Si ya se publicó y sigue saliendo varios días, avisar. |
| `CAPACIDADES_NO_DISPONIBLES` | (1.1.0) No se pudo preguntar al servidor si acepta costos (internet). Esta corrida va sin costos. | Nada. |
| `COSTOS_SIN_COLUMNAS` | (1.1.0) A este SICAR le falta una columna de costo. Las piezas se mandan; el costo, no. | Correr `--verificar-costos` y avisar. |
| `COSTO_INVALIDO art_id=…` / `IMPUESTOS_INVALIDOS art_id=…` | (1.1.0) Un costo o un impuesto raro en ese artículo. La existencia sí se mandó. | Revisar el costo de ese artículo en SICAR. |
| `VUELTA_COMPLETA_MANDADA` | (1.1.0) Se mandó la vuelta diaria completa con su marca. | Nada. |
| `VUELTA_SIN_MARCA` | (1.1.0) La vuelta diaria se mandó, pero algún artículo se saltó por un dato raro o se reactivó a media lectura: hoy la tienda no tendrá total definitivo. | Revisar los `EXISTENCIA_OMITIDA` del registro en SICAR. Si solo hubo `BAJA_REACTIVADA`, nada: mañana se corrige sola. |
| `BAJA_REACTIVADA art_id=…` | Un artículo parecía dado de baja, pero al volver a preguntarle a SICAR estaba vigente (se reactivó mientras el agente leía). No se mandó la baja; se manda su existencia en la siguiente corrida. | Nada. |
| `RELOJ_TIENDA_ADELANTADO` | (1.1.0, viene del servidor) El paquete entró, pero la marca de vuelta completa no se registró porque **la hora de esta PC va adelantada** más de 10 minutos. | Corregir la fecha y hora de Windows de esta PC. |
| `VUELTA_ANTERIOR_IGNORADA` | (1.1.0, viene del servidor) Llegó tarde la marca de una vuelta más vieja que la ya registrada. | Nada si es raro; si sale todos los días, revisar la hora de la PC. |
| `AVISO_VIDA_RELOJ_ADELANTADO` | (CEDIS, viene del servidor) El aviso de vida no se registró por la hora adelantada de la PC. | Corregir la hora de Windows. |
| `AVISO_INVENTARIO_DESCONOCIDO` / `AVISO_VIDA_DESCONOCIDO` | El servidor mandó un aviso que esta versión no conoce. | Avisar con la línea. |
| `COSTOS_DEGRADADOS` | (1.1.0) El servidor rechazó los costos y ya no los anuncia (se regresó a una versión anterior): se reenvió el paquete sin costos. | Nada; avisar si sale seguido. |
| `COSTOS_RECHAZADOS` | (1.1.0) El servidor rechazó los costos pero todavía los anuncia (por ejemplo, a mitad de una publicación). Se reenvió el paquete sin costos y la corrida siguió sin costos: ventas, cortes, traspasos y compras salen normal. La siguiente corrida vuelve a intentar con costos. | Si sale más de una hora seguida, avisar con la línea: los costos de esa tienda no están llegando. |
| `CLIENTE_OMITIDO cli_id=… codigo=…` | Igual, con un cliente (por ejemplo, un nombre de más de 250 letras). | Revisar ese cliente en SICAR. |
| `FALLO ...` | Algo que no es un dato raro (configuración, MySQL, servidor). La corrida termina sin avanzar. | Avisar con la línea completa. |
| `FALLO MYSQL_ACCESO_DENEGADO` / `MYSQL_NO_DISPONIBLE` | Contraseña de MySQL o MySQL apagado. | Revisar `config.json` y que SICAR esté abierto. |

Cuando el agente se detiene por un error, **no vuelve a intentar solo**: así no manda datos malos. Quien mantiene el
sistema revisa, corrige y le quita el alto (campo `detenido` en `estado.json`).

## 6. Seguridad

- El usuario `consultas` **sí puede escribir archivos** en esta PC y MySQL acepta conexiones desde afuera. Así
  estaba antes del agente. Victor decidió usarlo porque SICAR no entrega la contraseña root.
- El agente solo hace consultas de lectura: rechaza cualquier instrucción que escriba, saque archivos o bloquee
  tablas, y abre cada lectura en modo "solo lectura".
- Nunca lee las huellas, muestras ni fotos de los clientes.
- La contraseña y la llave nunca aparecen en el registro.
- Pendiente cuando haya root: crear un usuario de solo lectura y cerrar MySQL a esta misma PC.

## 7. Actualizar a 1.1.0 (manual para la tienda)

La versión 1.1.0 manda costos para el Tablero del Negocio, hace la vuelta diaria en la primera corrida del día y manda
los artículos nuevos en cada corrida. **No cambia `config.json` ni hay que borrar `estado.json`**: los dos se quedan
como están. Hacerlo de día, con tiempo para terminar las revisiones **antes de las 17:45** (la PC se apaga a las 18:00).
Si no alcanza, se deja para el día siguiente.

Antes de empezar: que quien mantiene CORPUNISOUND confirme que el servidor ya está publicado con costos, y tener a la
mano la carpeta del paquete 1.1.0 y una copia de la carpeta 1.0.0 actual (para regresar).

1. **Pausar la tarea:** `schtasks /Change /TN "Unisound SICAR" /DISABLE`. Esperar a que termine la corrida en curso:
   que no exista el archivo `C:\UnisoundSICAR\estado.json.lock` (si existe, esperar unos minutos; **no** borrarlo ni
   cerrar el proceso a la mitad).
2. **Respaldar** `C:\UnisoundSICAR\config.json` y `C:\UnisoundSICAR\estado.json` en una carpeta aparte de esa misma
   PC (por ejemplo `C:\UnisoundSICAR\respaldo-1.0.0\`), con el mismo acceso restringido. Nunca por WhatsApp ni a la
   nube, y nunca copiarlos a otra tienda.
3. **Renombrar** la carpeta actual `C:\UnisoundSICAR\agente-sicar` a `C:\UnisoundSICAR\agente-sicar-1.0.0` y copiar
   la carpeta del paquete 1.1.0 (con su `node_modules`) como `C:\UnisoundSICAR\agente-sicar`. `config.json` y
   `estado.json` están **afuera** de esa carpeta: no se tocan.
4. **Revisar costos** (rápido, unos segundos, no manda nada ni mueve el estado):
   ```
   C:\UnisoundSICAR\agente-sicar\correr.cmd --verificar-costos
   ```
   - `Columnas de costo: disponibles` y `Columnas de impuesto: disponibles`: bien.
   - `FALTAN [...]`: el agente funciona igual, pero esa tienda quedará sin costo o con «IVA por confirmar». Avisar con
     el texto.
   - `Muestra`: cuántos de 20 artículos con existencia tienen costo promedio, solo última compra, sin costo, y cuántos
     tienen impuesto vigente. **No muestra importes.**
   - `IVA confirmado`: esta revisión **no** prueba que el costo venga sin IVA; eso se comprobó en Innotec. En una tienda
     nueva, comparar 2 o 3 artículos contra su última compra en SICAR (precio sin impuesto).
5. **Una corrida a mano:** `C:\UnisoundSICAR\agente-sicar\correr.cmd` y revisar el final de
   `C:\UnisoundSICAR\agente-sicar.log`: debe haber `LOTE_CONFIRMADO`, `COSTOS_ACTIVOS` y, en la primera corrida del
   día, `VUELTA_COMPLETA_MANDADA`. Si dice `RELOJ_TIENDA_ADELANTADO`, corregir la hora de Windows.
6. **Reanudar la tarea:** `schtasks /Change /TN "Unisound SICAR" /ENABLE` y revisar el registro tras dos corridas.
   No usar `--historico-ahora` ni borrar `estado.json` para «forzar» nada.

**Regresar a 1.0.0** (si algo sale mal): pausar la tarea como en el paso 1, renombrar `agente-sicar` a
`agente-sicar-1.1.0` y `agente-sicar-1.0.0` de vuelta a `agente-sicar`, y reanudar. **No hace falta restaurar
`estado.json`**: 1.0.0 lo lee tal cual (ignora lo que agregó 1.1.0) y no se pierde ninguna venta. Solo si el
**servidor** también se regresó a su versión anterior, correr antes una vez 1.1.0 a mano (paso 5): si tenía un paquete
con costos pendiente, 1.1.0 lo reenvía sin costos; 1.0.0 no sabe hacerlo y se detendría con `HTTP_400`. Restaurar el
`estado.json` respaldado solo si quien mantiene el sistema lo pide: regresar el estado reenvía paquetes ya aceptados.
