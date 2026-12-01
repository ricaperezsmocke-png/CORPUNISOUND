# Entrega 1 — Catálogo autorizado para venta en línea

Plan técnico TDD · 29 de noviembre de 2026 · **solo planificación, sin implementación**.

## Contrato y precedencia

Manda `docs/superpowers/plans/2026-11-29-venta-en-linea-negocio-v3.md`, incluida su sección 9, con las decisiones congeladas del encargo de Victor. Este plan no modifica esas decisiones. E1 prepara autorizaciones y precios, muestra el saldo SICAR de CEDIS (6) y guarda historial. No publica, no consulta fotos, no calcula stock ofrecible, no recibe pedidos y no mueve dinero ni inventario.

Worktree exclusivo: `C:\Users\Victor\Desktop\CORPUNISOUND\.claude\worktrees\venta-en-linea-e1`. Rama comprobada: `feature/venta-en-linea-e1`. Base comprobada: `417e46dea77d9c243821699e799fada2b55ea401`.

Preparación autorizada por el orquestador: plan de negocio v3 sin seguimiento; `node_modules`, `backend/node_modules`, `backend/.env` y `backend/datos.sqlite` ignorados. Conservarlos. En esta sesión solo se crea este documento, sin staging ni commits. Los commits descritos abajo corresponden a la implementación futura: uno por tarea, rutas explícitas, mensajes sin acentos, ejecutados por Claude conforme a las reglas del repositorio. Nunca push, merge, rebase ni ramas nuevas sin autorización de Victor.

Se aplica `planning-and-task-breakdown`; el contrato sustituye sus rutas predeterminadas y sugiere expresamente el orden migración → dominio → API → frontend. No crear `tasks/plan.md` ni `tasks/todo.md`.

## Línea base comprobada

**Línea base observada: 4,030 pruebas; 4,012 aprobadas, 10 fallidas, 6 canceladas, 0 omitidas y 2 TODO. Código de salida 1. No es una suite verde ni una corrida ordinaria completa sin restricciones.** No se implementó ni corrigió código para obtener este resultado.

Primero se ejecutó el comando ordinario de abajo. Tras varios minutos sin nuevos resultados se interrumpió; esa primera corrida no produjo resumen final y no se le atribuye un conteo. Para obtener un diagnóstico terminado se repitió la suite completa descubierta por Node con límite por prueba y salida forzada al concluir:

```powershell
node --preserve-symlinks --preserve-symlinks-main --test --test-timeout=120000 --test-force-exit
```

Los conteos anteriores pertenecen exclusivamente a esa segunda corrida. El límite introduce seis cancelaciones por archivo; no permite afirmar cuántas pruebas internas de esos archivos pasarían sin límite. La salida se capturó en memoria, sin crear archivos de log en el worktree.

| Resultado | Evidencia |
|---|---|
| 3 fallas EPERM | `backend/arranquePersistencia.test.js:177`, `:192`, `:204`; stat de C:\\Users\\Victor. |
| 1 falla EPERM | `backend/centroLeadsPersistencia.test.js:289`; proceso hijo con `spawnSync(process.execPath, ["-e", script])` en `:296`, sin las banderas de enlaces; lstat de C:\\Users\\Victor. |
| 4 fallas EPERM | `backend/instrumentHabilitacion.test.js:31`, `:37`, `:44`, `:50`; lstat de C:\\Users\\Victor. |
| 1 falla de rendimiento | `backend/resurtido/servicio.test.js:150`: límite 10 segundos, observados 11,443 ms. No se atribuye a E1 ni se diagnostica su causa sin aislamiento. |
| 1 falla del runner | `backend/sicarRutas.test.js`: uncaughtException, «Unable to deserialize cloned data due to invalid or unsupported version.» No equivale a un rechazo funcional de las rutas. |
| 6 cancelaciones por 120000 ms | `backend/depositoSinFichaPantalla.test.js`, `backend/garantiasFormulario.test.js`, `backend/gastoOrigenPantalla.test.js`, `backend/monederoPantalla.test.js`, `backend/objetivosPantallaAvance.test.js`, `backend/objetivosPantallaMarcas.test.js`. No se declaran aprobados ni se ocultan como omitidos. |
| 2 TODO preexistentes | `backend/radar/familias.test.js:40` y `:70`; no forman parte de las 10 fallas del resumen. |

El implementador debe distinguir estas incidencias de cualquier regresión nueva. Antes de declarar validación final completa, Claude deberá obtener una corrida sin cancelaciones en su entorno o reportar el bloqueo pendiente; este plan no autoriza reparar pruebas ajenas ni relajar umbrales.

Comando ordinario inicial, ejecutado desde `backend/` del worktree:

```powershell
node --preserve-symlinks --preserve-symlinks-main --test
```

La autorización expresa del encargo permite esta corrida completa en el worktree, aunque AGENTS.md normalmente la reserva a Claude. No se arrancó el servidor operativo, no se leyó `.env` ni se llamó deliberadamente a servicios externos. Las pruebas de restauración de la implementación deberán usar dobles locales de Drive, nunca credenciales reales.

## Evidencia del código base (líneas de 417e46d)

| Hecho | Referencia y consecuencia |
|---|---|
| Artículo identificado por sucursal y art_id; clave sin unicidad | `backend/sicarRepositorio.js:92`. No usar art_id solo, descripción ni el catálogo nativo como identidad web. |
| Existencia entera en diezmilésimas, fecha por fila | `backend/sicarRepositorio.js:103`; la ingesta borra la fila cuando recibe null en `backend/sicarRepositorio.js:703`. Una ausencia no es cero. |
| Upsert reemplaza clave y clasificación sin conservar sus valores anteriores | `backend/sicarRepositorio.js:430`, `backend/sicarRepositorio.js:693`. Observar dentro de la transacción de ingesta (`:637`) para detectar incluso A→B→A entre dos visitas a la pantalla. |
| Texto SICAR conserva mayúsculas y solo recorta extremos | `backend/sicarRepositorio.js:544`. No quitar ceros, guiones ni acentos a una clave. |
| Consulta existente agrupa claves y usa 36 horas | `backend/sicarExistencias.js:3`, `:24`, `:39`. No reutilizar su agrupación ni su vigencia para internet. |
| SQLite relacional comparte archivo con JSON estado | `backend/persistencia.js:43`, `:55`, `:81`; repositorio SICAR inicializa esquema en transacción en `backend/sicarRepositorio.js:553`. Reutilizar esa conexión. |
| Respaldo JSON y relacional tienen listas cerradas | `backend/respaldos.js:74`; `backend/sicarRespaldo.js:7`. Las tablas de E1 van en TABLAS, no como arreglos JSON ni en ambas listas. |
| El respaldo elige generaciones según contenido | `backend/sicarRespaldo.js:52`, `:81`, `:215`. Agregar nombres a TABLAS no basta: preservar generación anterior, selección y presencia de datos. |
| Restauración reescribe nombres de tablas con regex | `backend/sicarRespaldo.js:327`. Ampliar para prefijo venta_web; de otro modo puede intentar crear tablas reales en vez de preparación. |
| Restauración parcial conserva SICAR y cambia usuarios JSON | `backend/respaldos.js:727`, `:731`. La identidad autorizadora se resuelve contra usuarios vivos en cada petición. |
| Token lleva id y nombre, no login | `backend/auth.js:40`; cuenta activa y rol se revisan en `:94`; configuración en `backend/server.js:668`. Nunca autorizar por el nombre del JWT. |
| Login normalizado y no editable por actualizarUsuario | `backend/usuarios.js:20`, `:170`, `:188`, `:233`. Resolver la cuenta cuyo campo usuario normalizado sea victor y comparar su id con el autenticado. |
| Los ids de usuario se generan desde el máximo actual | `backend/usuarios.js:53`, `:149`; alta guarda creado_en en `:163`, eliminación en `:222`. Evitar que borrar y recrear la cuenta herede una vinculación privilegiada. |
| Administrador recibe todos los permisos nuevos | `backend/roles.js:127`. autorizar_venta_en_linea nunca sustituye la comprobación de identidad. |
| Hay dos registros de módulos | `backend/permisosCatalogo.js:198`, `backend/validarPermisos.js:25`. Registrar venta_en_linea en ambos. |
| apiFetch inyecta sucursal del encabezado | `src/api.js:47`. El módulo siempre lee CEDIS=6; ignorar esos filtros heredados, no cambiar apiFetch global. |
| Dashboard actual contiene solo asistente; menú vive aparte | `src/Dashboard.jsx:5`, `src/menuCategorias.js:89`, `src/BarraLateral.jsx:22`, `src/App.jsx:215`. Crear la tarjeta solicitada y registrar navegación e icono. |
| Pruebas de navegación detectan vistas e iconos faltantes | `src/pantallasRegistradas.test.js:1`. Conservar esa protección. |
| Patrón de prueba HTTP local y DB aislada | `backend/sicarRutas.test.js:1`. Usar node:test, fetch y puerto efímero; no agregar librerías. |
| Patrón de respaldo íntegro con Drive falso local | `backend/sicarRespaldoServidor.test.js:14`. Copiar el patrón, no inventar exportaciones de testHelpers. |

## Contratos técnicos a implementar

### Identidad, clasificación y cambios

- Llave lógica: `clave_normalizada = clave.normalize('NFC').trim()`, sensible a mayúsculas. No convertir a número, quitar signos, compactar espacios internos ni plegar acentos. La búsqueda sí puede ignorar acentos y mayúsculas; no es la identidad.
- Fuentes: todos los artículos SICAR, incluidos aquellos sin fila de existencias. Conservar siempre `(sucursal_id, art_id)` en el detalle. Una misma clave en sucursales diferentes es la correspondencia esperada. Dos art_id con la misma clave normalizada en **una misma sucursal** constituyen duplicado: bloquear esa clave completa, listar sus fuentes y no sumar ni escoger arbitrariamente.
- Clave vacía: fila diagnosticable por `(sucursal_id, art_id)`, nunca autorizable ni susceptible de precio web. No generar claves artificiales publicables.
- Clasificación: comparar el par `(departamento, categoria)` normalizado NFC y trim, conservando null como ausente. Una categoría se identifica dentro de su departamento: no juntar dos líneas homónimas de departamentos diferentes. Para autorizar grupos exigir clasificación no ambigua entre sus fuentes; si difiere, mostrar «Clasificación SICAR en conflicto» y bloquear la autorización por grupo hasta corregir SICAR. El detalle muestra cada fuente; no inventar una equivalencia de categorías.
- No exigir existencia en CEDIS para preparar autorización/precio: se pueden preparar productos antes de su traspaso. Si las fuentes concuerdan, su clasificación permite agruparlos; sin clasificación válida pueden aprobarse individualmente si la clave es válida.
- Cada clave tiene una revisión de aprobación y una generación de identidad. La primera cambia cuando cambia departamento/categoría o aparece una ambigüedad; la segunda cuando cambia la asociación de clave de una fuente existente. Una fuente nueva de otra tienda que coincide exactamente no invalida una aprobación existente; un art_id nuevo que duplica clave sí bloquea e invalida.
- Capturar antes/después de cada artículo en la transacción local de recepción. Cambio de categoría/departamento invalida todas las aprobaciones previas de esa clave, incluso individuales; queda «nuevo por aprobar». No reactivar al volver a la categoría anterior. Conservar el precio si la clave no cambió.
- Cambio de clave: invalidar las claves anterior y nueva afectadas, no transferir precio ni autorizaciones. Mantener los registros anteriores como historial/huérfanos visibles. Si la nueva clave ya existía, bloquear su uso hasta resolver el conflicto y recapturar su precio para la generación actual. Volver a una clave anterior no revive sus permisos ni precio. La exclusión individual persiste; quitarla exige acto explícito de Victor.
- Toda lectura y mutación verifica la revisión actual. La observación de ingesta es la protección primaria; una comparación defensiva con fuentes actuales detecta diferencias que no pasaron por ella y falla cerrando. GET no produce aprobaciones ni escribe bitácora.

### Autorizaciones por foto, exclusiones y nuevos

Un grupo es un selector guardado más una foto de sus miembros aprobados, **no una regla que conceda derechos en cada consulta**. Autorizar departamento o línea materializa filas de autorización para los miembros actuales válidos. Persistir actor, fecha, origen y revisión de cada miembro. No aprobar implícitamente productos que aparezcan después.

Antes de confirmar un grupo, la API devuelve una previsualización con miembros, bloqueados y un hash de esa lista y revisiones. El POST verifica el mismo conjunto dentro de una transacción inmediata; si cambió, 409 y nueva previsualización, sin aprobar el artículo recién llegado. Reautorizar un grupo activo no amplía su foto: los nuevos se aprueban expresamente en la bandeja individualmente o mediante ids seleccionados.

La autorización efectiva exige una aprobación activa de revisión actual y ausencia de exclusión/revocación individual. Fuentes de aprobación pueden coexistir (departamento, categoría, individual). Revocar un grupo desactiva ese origen y sus miembros; la pantalla advierte si otro origen conserva autorización. «Revocar producto» bloquea el producto en todos los orígenes mediante una exclusión con motivo revocación; no basta borrar la aprobación individual. «Excluir producto» dentro de un grupo usa el mismo veto explícito con motivo exclusión. Autorizar grupos jamás borra vetos. Reautorizar individualmente requiere confirmar el levantamiento del veto y aprobar la revisión actual en la misma transacción, dejando ambos hechos en bitácora.

«Nuevos por aprobar» incluye: miembros actuales de grupos activos sin aprobación actual, y productos previamente aprobados cuya identidad/clasificación cambió. Un producto excluido no se aprueba desde una selección masiva por accidente: mostrar el veto y exigir el flujo explícito de levantamiento. Un lote es atómico; un miembro inválido, excluido o con revisión obsoleta rechaza todo con 409, sin éxito parcial silencioso.

### Existencia de CEDIS

**Corrección de la revisión de Claude (29-nov, comprobado en código): NO hay vigencia de 15 minutos por renglón en E1.** El agente solo manda las existencias que cambiaron (`agente-sicar/corrida.js:383-386`) y una vuelta completa al día; el servidor fija `actualizado_en` solo al recibir ese renglón (`backend/sicarRepositorio.js:693-706`) y no guarda registro de que una corrida comparó todo sin encontrar cambios (no existe `existencias_dia` ni equivalente en `backend/`). Con 15 min por renglón casi todo CEDIS saldría «Lectura vencida» aun estando correcto. Por eso en E1:

- Se muestran como datos separados: «Último cambio recibido» (`actualizado_en` del renglón) y «Último contacto de CEDIS» (contacto de la tienda que ya usa `backend/sicarExistencias.js`). Ninguno se presenta como garantía de frescura.
- No hay estado «vigente/vencida» por renglón en E1 ni constante de vigencia web. Se conservan «Sin dato CEDIS», «Cero recibido», decimal y negativa. Si CEDIS lleva más de 24 h sin contacto (misma constante existente, sin duplicarla), la pantalla muestra un aviso general «CEDIS sin contacto».
- **Bloqueo documentado para E2:** antes de publicar, el agente debe reportar la hora de cada corrida que comparó todas las existencias (cambio de protocolo del agente, fuera de E1); la vigencia para internet se calculará con esa señal, no con `actualizado_en`.

Los renglones de abajo que mencionan `vigente`, `vence_en`, «Lectura vencida» o el borde de 15 minutos quedan sustituidos por esta corrección: el DTO lleva `dato_presente, saldo_diezmilesimas, saldo_texto, ultimo_cambio_recibido_en, ultimo_contacto_cedis_en, cedis_sin_contacto, motivo`.

DTO separado: `cedis: { sucursal_id: 6, dato_presente, saldo_diezmilesimas, saldo_texto, leido_en, vigente, vence_en, motivo }`. El entero puede transportarse como texto decimal para evitar pérdida de precisión; no serializar BigInt. Reloj inyectable en dominio; fecha ISO UTC y formato local solo al mostrar.

La fecha disponible por renglón es `sicar_existencias.actualizado_en`: la ingesta la fija al recibir (`backend/sicarRepositorio.js:693`, `:706`), no es prueba del instante exacto en que el agente consultó SICAR. En la interfaz rotular «Lectura recibida» y documentar `leido_en` con esa semántica; vigencia mide edad del dato local recibido. No afirmar frescura del origen a partir de un contacto reciente. La frescura de captura extremo a extremo deberá validarse antes de publicar en E2; E1 no cambia el protocolo del agente ni publica con esta señal.

- Ausencia de fila: `dato_presente=false`, saldo/fecha/vence_en null, vigente false, «Sin dato CEDIS».
- Fila con 0: dato presente, saldo «0.0000» y fecha; «Cero confirmado» solo si está vigente.
- Fila vencida: conservar saldo observado y fecha; «Lectura vencida», nunca reemplazar el saldo mostrado por cero.
- Fecha inválida o futura: no vigente, motivo específico. Vigente hasta el límite inclusive; vencida al superar 15 minutos. No usar ultima_recepcion de tienda para refrescar una fila.
- Decimal: `BigInt(saldo_diezmilesimas) % 10000n !== 0n`; estado «Cantidad con decimales», no publicable. Negativa: mostrar saldo, bloquear, no convertirlo a piezas disponibles.
- Consultar por `(6, art_id)` obtenido de la clave única de CEDIS; no sumar otras tiendas. Si hay duplicado CEDIS no ofrecer un saldo único.
- Todos los productos muestran «Falta foto: se sabrá en la Entrega 2». `publicable=false` siempre en E1. No exponer `cantidad_publicable`. El colchón de 1 pieza para precio web >500000 centavos queda documentado para E2, sin restarlo al saldo.

### Cuenta autorizadora y permisos

Registrar módulo venta_en_linea y permisos `ver_venta_en_linea`, `capturar_precio_web`, `autorizar_venta_en_linea`. El tercero es necesario pero nunca suficiente. No registrar acciones futuras ni usar permisos de ML/SICAR.

Resolver `normalizarUsuario(u.usuario) === 'victor'` sobre `DB.admin.usuarios` vivo, exigir una sola coincidencia, cuenta activa, id entero seguro positivo y coincidencia con el id de `req.usuarioToken`. No usar `nombre`, rol Administrador, id enviado en body ni texto del JWT. Fijar una vinculación local con id, login y `creado_en ?? null` en `venta_web_config` durante la primera activación del módulo, después de cargar DB. La copia local se inspeccionó solo en lectura: existe exactamente una cuenta victor activa, id 1, sin creado_en. Para ella registrar explícitamente `cuenta_historica: true` y fecha original null; no inventar fecha ni usar hash de contraseña como identidad. Las altas actuales siempre escriben creado_en (`usuarios.js:163`): eliminar y recrear incluso con mismo id/login cambia esa huella y falla cerrando. En una cuenta no histórica exigir fecha válida. No revincular automáticamente ni ofrecer endpoint para que otro administrador lo haga. No fijar id=1 en código: resolverlo en la activación y persistirlo.

Si no existe victor, está inactivo, hay duplicados o la vinculación no coincide: lecturas y captura de precios siguen disponibles según sus permisos; operaciones de autorización responden 503 `CUENTA_AUTORIZADORA_NO_DISPONIBLE`, sin cambios, con aviso visible. Si la cuenta sí está configurada pero llama otro usuario, responder 403. Tras restauración comparar vinculación con DB vivo; un respaldo viejo sin configuración exige nueva activación controlada, no vincular desde un GET o petición de otro usuario.

Para distinguir instalación inicial de una restauración antigua: la migración inserta el marcador `instalacion_inicial` únicamente cuando crea por primera vez la tabla config (comprobar su inexistencia antes del DDL). El arranque puede consumir ese marcador una sola vez para fijar la vinculación si existe la cuenta válida. Una tabla ya existente pero vacía nunca vuelve a recibirlo; config ausente después de restaurar mantiene la autorización cerrada incluso tras reiniciar. Probar expresamente ese reinicio. Si la primera activación no puede resolver la cuenta, conservar el diagnóstico y no ofrecer sustitución por otra cuenta.

Todos los endpoints requieren login y ver_venta_en_linea; precio añade capturar_precio_web; autorizaciones añaden autorizar_venta_en_linea y guard de Victor. Devolver capacidades desde servidor (`puede_capturar_precio`, `puede_autorizar`, causa de indisponibilidad), sin confiar en ellas para seguridad. Administradora recibe permisos mediante Roles y Personal; no concederlos a todas las cajeras ni cambiar semillas de roles para otros módulos.

### Precio y atomicidad

Precio final MXN con IVA incluido. Entrada JSON `precio_centavos`: tipo number, `Number.isSafeInteger`, entre 1 y `MAX_PRECIO_WEB_CENTAVOS = 100000000` ($1,000,000.00), límite técnico propuesto centralizado en constantes y CHECK SQL. No coerción de strings, redondeo, porcentaje ni lectura del precio SICAR. Valores 0, negativos, fraccionarios, null, boolean, texto y enormes: 400. Si aparece un producto real que requiere superar ese límite, detener esa captura y consultar a Victor antes de cambiarlo.

La UI convierte texto de pesos con hasta dos decimales mediante separación de parte entera/fraccionaria; no `parseFloat * 100`. No ofrece borrar precios en E1. Ausente es null, nunca 0. Precio se guarda con generación de identidad, versión, actor y fecha. Cambiar clasificación conserva precio; cambiar clave no lo transfiere. Cada cambio efectivo y su bitácora deben estar en una única `sqlite.transaction(...).immediate()`, sin await. Igual para autorizaciones y exclusiones. Si falla INSERT de bitácora, rollback de todo. Precio idéntico es no-op explícito. Usar versión esperada para evitar pisar cambios simultáneos (409).

## Esquema propuesto y respaldo

Nuevo módulo `backend/ventaEnLinea/`. Tablas físicas en la misma conexión SQLite de SICAR, prefijo venta_web. Migración idempotente, transaccional, invocada desde crearRepositorioSicar para que servidor y fixtures inicialicen idéntico esquema. No subir la versión del protocolo SICAR ni tocar su agente. No referencias FK hacia el JSON de usuarios ni cascadas desde artículos SICAR: el historial debe sobrevivir.

| Tabla | Campos y restricciones mínimos |
|---|---|
| venta_web_esquema | version PK, aplicada_en. Versión propia de E1. |
| venta_web_config | clave PK, valor_json; vinculación de Victor (id, creado_en, login), estado de activación. |
| venta_web_productos | clave PK no vacía, revision_aprobacion >=1, generacion_identidad >=1, pendiente_revision 0/1, motivo, actualizado_en. No borrar claves huérfanas. |
| venta_web_fuentes | PK(sucursal_id, art_id), clave nullable, departamento, categoria, fingerprint de identidad/clasificación, observada_en. Foto persistida para detectar cambios. |
| venta_web_grupos | id INTEGER PK, tipo CHECK departamento/categoria, departamento, categoria, selector_json TEXT NOT NULL UNIQUE (JSON canónico de tipo/departamento/categoria), activo 0/1, version, actor_id, actor_login, fecha. No depender de UNIQUE sobre columnas nullable. |
| venta_web_autorizaciones | id INTEGER PK, clave FK productos, origen_tipo CHECK individual/grupo, origen_id estable (0 individual, id grupo), revision_aprobada, activa 0/1, actor_id, actor_login, fecha; UNIQUE(clave,origen_tipo,origen_id). |
| venta_web_exclusiones | clave PK/FK productos, activa 0/1, motivo CHECK exclusion/revocacion, version, actor_id, actor_login, fecha. |
| venta_web_precios | clave PK/FK productos, precio_centavos CHECK typeof integer y rango, generacion_identidad, version >=1, actor_id, actor_login, fecha. |
| venta_web_bitacora | id INTEGER PK, operacion_id para agrupar lote, accion, clave nullable, grupo_id nullable, actor_id nullable, actor_login, actor_nombre, fecha ISO UTC, antes_json, despues_json, motivo. Append-only desde el módulo. Actor sistema solo para observación/migración/restauración. |

Indices: fuentes(clave,sucursal_id), autorizaciones(clave,activa), autorizaciones(origen_tipo,origen_id), bitacora(clave,id), bitacora(grupo_id,id). Constraints 0/1, enteros y enums también en SQL. Tablas con rowid: el lector de respaldo lo utiliza. El CHECK del precio se genera con la constante central, no con un segundo límite independiente.

Agregar las nueve tablas al final de `sicarRespaldo.TABLAS`, en orden de dependencias. Congelar la generación actual de 58 tablas con y sin leads antes de ampliarla. Acotar el detector de resurtido a sus 14 tablas (44..57); detectar E1 por sus tablas de negocio/configuración, sin contar la mera fila de versión. Seleccionar generación E1 cuando haya datos E1, aun sin resurtido ni existencias SICAR. Preservar generaciones históricas. Ampliar la regex de tablas de preparación al prefijo venta_web y probar nombres/FK.

Precisar el detector `hayDatosVentaWeb`: aprobaciones (incluso revocadas), grupos, exclusiones, precios, bitácora o vinculación efectiva de cuenta. La versión, el marcador de instalación y el índice de fuentes/productos sin ninguna decisión todavía no obligan a cambiar generación: son reconstruibles sin conceder autorización. Una vez que existe cualquier decisión o vinculación, las nueve tablas viajan juntas. Esto conserva el formato anterior en fixtures sin módulo activado y evita que el solo DDL cambie todos los respaldos. La observación inicial de fuentes sin decisiones no crea historial de aprobaciones ficticias.

Restauración completa nueva recupera productos, fuentes, grupos, aprobaciones, exclusiones, precios, vinculación e historial en la misma transacción que estado JSON. Copia anterior a E1 restaura E1 vacío y sin autorización efectiva; mostrar cobertura faltante, nunca aparentar que recuperó el catálogo web. Restauración parcial que conserva SICAR también conserva E1, pero informa expresamente que E1 no se restauró y revalida identidad con los usuarios restaurados. Fallo de guardado JSON o de inserción relacional revierte toda la operación. No producir archivos nuevos permanentes en Render: seguir el transporte cifrado a Drive existente, probado aquí con doble en memoria.

## API a entregar

Prefijo `/api/venta-en-linea`. JSON con códigos de error estables. Consultas sin caché. Campos sucursal_id/caja_id agregados por apiFetch no cambian alcance. El resto de los parámetros se valida con listas permitidas, límites de longitud y consultas parametrizadas.

| Método y ruta | Entrada / salida |
|---|---|
| GET /catalogo | q (máx. 120), departamento, categoria, estado, pagina entero >=1, tamano 1..100 (default 50). Filas, total, paginación, capacidades, vigencia_ms y hora_servidor. Orden estable clave y fuente; claves inválidas siguen visibles. |
| GET /grupos | Árbol departamento → categoría, conteos globales y grupos activos; no derivar conteos de una sola página. |
| GET /nuevos | Misma paginación; ids/claves, revisión, motivo y fuentes. |
| GET /historial | clave o grupo_id opcionales, cursor id, máximo 100; orden descendente. Nunca contraseñas ni tokens. |
| POST /grupos/previsualizar | selector; devuelve miembros actuales, inválidos/excluidos, conteos y hash. Requiere identidad de Victor aunque no escriba. |
| POST /grupos/autorizar | selector, hash y miembros previsualizados; crea foto atómica o 409. |
| POST /grupos/:id/revocar | version_esperada; desactiva origen y audita. |
| POST /productos/autorizar | clave, revision_esperada, levantar_exclusion explícito; aprobación individual. |
| POST /productos/revocar | clave, revision_esperada; veto global por producto, auditado. |
| POST /productos/excluir | clave, revision_esperada; exclusión individual auditada. |
| POST /nuevos/aprobar | lista explícita de {clave,revision_esperada}, 1..500 sin duplicados; todo o nada. No aprobar por filtro del navegador. |
| PUT /precio | clave, precio_centavos, version_esperada (0 si ausente); precio y bitácora. |

Se usa clave en JSON/query codificado, no en segmentos de path: puede contener slash o signos. 400 entrada inválida; 401 sin sesión; 403 sin permiso/otro usuario; 404 selector/clave inexistente; 409 revisión/conflicto de identidad/miembros cambiados; 503 sin persistencia, mantenimiento o cuenta autorizadora no disponible. La ruta de precios no depende de que Victor esté disponible. Aceptar actor solo desde la cuenta viva del servidor.

## Ejecución TDD por tareas

Regla de todas las tareas: escribir primero la prueba, correr el comando indicado, registrar un rojo por la conducta faltante (no dar por válido un fallo de infraestructura/importación), implementar lo mínimo, correr verde y revisar diff. No probar con datos operativos. Pruebas temporales/SQLite en memoria, salvo respaldo que necesita archivo temporal WAL. Sin dependencias. Ninguna línea nueva/modificada .js/.jsx de src o backend supera 200 caracteres. Una tarea no se cierra con pruebas omitidas ni con fallas nuevas.

### Tarea 1 — Migración relacional propia

**Depende:** ninguna. **Archivos:** crear `backend/ventaEnLinea/constantes.js`, `backend/ventaEnLinea/migracion.js`, `backend/ventaEnLineaMigracion.test.js`; modificar `backend/sicarRepositorio.js`.

1. ROJO: crear repositorio en SQLite nueva; comprobar nueve tablas, índices, constraints y fila de versión. Sembrar precio/historial, reinicializar dos veces y comprobar que sobreviven. Introducir fallo de DDL en fixture y comprobar rollback.
2. VERDE: crear esquema anterior e invocarlo dentro de la inicialización del repositorio. No enlazar aún cuenta Victor automáticamente. Preparar constantes de CEDIS, vigencia y precio.
3. Aceptación: misma conexión, cero cambios en estado JSON y esquema SICAR externo; precio decimal/cero rechazado por SQLite; FK activas; reinicio conserva datos.
4. Validar desde raíz: `node --preserve-symlinks --preserve-symlinks-main --test backend/ventaEnLineaMigracion.test.js backend/sicarMigracion.test.js`.

Commit futuro: `feat: agregar esquema de venta en linea`.

### Tarea 2 — Respaldo y restauración completos

**Depende:** 1. **Archivos:** modificar `backend/sicarRespaldo.js`, `backend/respaldos.js`; crear `backend/ventaEnLineaRespaldo.test.js`.

1. ROJO: usando el patrón de sicarRespaldoServidor, sembrar las nueve tablas, crearRespaldo con Drive falso, leer/verificar y restaurar en otra DB; comparar autorización, precio, exclusión e historial íntegro. Probar E1 con SICAR vacío, con/sin leads, generación anterior de 58 tablas y generación nueva.
2. ROJO adicional: faltan/corrompen trozos, falla guardarEstado, restauración parcial y copia pre-E1. Afirmar rollback, aviso de cobertura y ausencia de autorización recuperada falsamente. Probar que la preparación solo crea preparacion_venta_web_* y no modifica tablas vivas.
3. VERDE: listas/generaciones/detección/regex y avisos descritos. En restauración antigua las tablas nuevas quedan vacías; no romper expectativas de 58 tablas de las pruebas anteriores cuando no hay datos E1.
4. Aceptación: recuperación exacta y atómica; ninguna llamada al Drive real. Validar: `node --preserve-symlinks --preserve-symlinks-main --test backend/ventaEnLineaRespaldo.test.js backend/sicarRespaldo.test.js backend/sicarRespaldoServidor.test.js backend/respaldosVersionAnterior.test.js`.

Commit futuro: `feat: respaldar y restaurar catalogo web`.

**Punto de control 1:** migración y copia recuperable verdes antes de construir decisiones de negocio.

### Tarea 3 — Catálogo lógico y saldo CEDIS

**Depende:** 1. **Archivos:** crear `backend/ventaEnLinea/catalogo.js`, `backend/ventaEnLineaCatalogo.test.js`; usar constantes de tarea 1.

1. ROJO: misma clave en varias tiendas produce un producto; duplicado dentro de una tienda bloquea, vacía se lista, NFC equivalente colisiona, 001 no equivale a 1, mayúsculas no se fusionan. Probar conflicto de clasificación y categorías homónimas bajo departamentos distintos.
2. ROJO: sin fila, cero recibido, positiva, negativa, 1.5000, fecha inválida/futura; CEDIS con contacto de hace 25 h muestra aviso general; renglón sin cambios de hace 20 h NO se marca vencido. Otra sucursal con 100 piezas no altera saldo CEDIS. Un contacto reciente no modifica `ultimo_cambio_recibido_en`.
3. VERDE: consultas parametrizadas y agrupación propia; DTO anterior, estados como lista acumulable (autorizado y sin precio pueden coexistir), búsqueda, árbol y paginación estable. Reloj inyectable.
4. Aceptación: foto pendiente y publicable=false siempre; sin dato no es cero, sin sumas entre tiendas. Validar: `node --preserve-symlinks --preserve-symlinks-main --test backend/ventaEnLineaCatalogo.test.js backend/sicarExistencias.test.js`.

Commit futuro: `feat: consultar catalogo web y saldo CEDIS`.

### Tarea 4 — Observación de cambios SICAR sin autorización automática

**Depende:** 1, 3. **Archivos:** crear `backend/ventaEnLinea/observacion.js`, `backend/ventaEnLineaObservacion.test.js`; modificar `backend/sicarRepositorio.js` y `backend/ventaEnLinea/catalogo.js`.

1. ROJO: inicialización desde catálogo existente no autoriza; ingesta de artículo nuevo no autoriza. Cambio departamento/categoría invalida revisión; A→B→A entre dos consultas sigue pendiente; cambiar clave no transfiere precio ni permiso. Repetir batch no duplica historial.
2. ROJO: clave reutilizada, aparición/resolución de duplicados, fuente nueva coherente de otra tienda y rollback de ingesta si falla observación. Comprobar que saldo/descripcion actualizados sin cambio de identidad no invalidan permiso.
3. VERDE: capturar fuentes anteriores antes del upsert y actualizar observaciones/revisiones después del conjunto de artículos, dentro de la misma transacción. Sembrado idempotente del catálogo previo al habilitar E1. Bitácora de invalidación con actor sistema y antes/después; no alterar SQL de existencias ni escrituras remotas.
4. Aceptación: no existe ventana después de COMMIT con permiso viejo efectivo; no reactivación por retorno a valores anteriores. Validar: `node --preserve-symlinks --preserve-symlinks-main --test backend/ventaEnLineaObservacion.test.js backend/sicarRepositorio.test.js backend/sicarIngesta.test.js`.

Commit futuro: `feat: invalidar aprobaciones ante cambios SICAR`.

### Tarea 5 — Fotos de autorización y vetos individuales

**Depende:** 3, 4. **Archivos:** crear `backend/ventaEnLinea/autorizaciones.js`, `backend/ventaEnLineaAutorizaciones.test.js`; modificar `backend/ventaEnLinea/catalogo.js`.

1. ROJO: autorizar departamento/categoría/individual; añadir producto después, permanece nuevo; **producto de un grupo autorizado cambia categoría: nuevo por aprobar y no autorizado**. Revocar grupo mantiene solo otro origen vigente; revocar/excluir producto vence a todos los orígenes.
2. ROJO: previsualización desactualizada devuelve conflicto sin altas; reautorizar grupo no absorbe nuevos; exclusión sobrevive nuevas aprobaciones de grupo; aprobar lote con un conflicto revierte todo; levantar exclusión explícitamente deja dos eventos. Fallo de bitácora revierte decisión.
3. VERDE: comandos síncronos con transacción inmediata, revisiones, foto de miembros y hash estable; actor obligatorio recibido del guard, nunca del body. Nuevo/precio/stock son estados separados.
4. Aceptación: cada cambio efectivo tiene antes/después y un operacion_id; ninguna consulta otorga permisos. Validar: `node --preserve-symlinks --preserve-symlinks-main --test backend/ventaEnLineaAutorizaciones.test.js backend/ventaEnLineaObservacion.test.js`.

Commit futuro: `feat: autorizar fotos de grupos y excluir productos`.

### Tarea 6 — Precio web auditable

**Depende:** 1, 3, 4. **Archivos:** crear `backend/ventaEnLinea/precios.js`, `backend/ventaEnLineaPrecios.test.js`.

1. ROJO: 1 centavo, límite exacto, precio ausente y cambios sucesivos; 0, -1, 1.5, "100", "abc", null, boolean y límite+1 rechazados. Generación de identidad distinta no reutiliza precio viejo.
2. ROJO: error de bitácora revierte precio; dos ediciones con misma versión dejan solo la primera; historial exacto quién/cuándo/antes/después; mismo valor no genera cambio ficticio.
3. VERDE: validación estricta y transacción inmediata, conservar precio final con IVA sin aplicar IVA otra vez. No leer precios SICAR ni ML.
4. Aceptación: dinero entero en servidor y SQLite, historia y dato inseparables. Validar: `node --preserve-symlinks --preserve-symlinks-main --test backend/ventaEnLineaPrecios.test.js`.

Commit futuro: `feat: guardar precio web con bitacora atomica`.

**Punto de control 2:** ejecutar pruebas de tareas 3–6 juntas; comprobar fotos, invalidación persistente, precios y saldos independientes.

### Tarea 7 — Cuenta Victor y permisos propios

**Depende:** 1. **Archivos:** crear `backend/ventaEnLinea/seguridad.js`, `backend/ventaEnLineaSeguridad.test.js`; modificar `backend/permisosCatalogo.js`, `backend/validarPermisos.js`.

1. ROJO: un Administrador con TODOS los permisos nuevos y nombre mostrado Victor, pero login distinto, no autoriza. Victor válido sí; id en texto se normaliza estrictamente; token sin id válido, cuenta eliminada/inactiva y login duplicado fallan cerrando.
2. ROJO: falta victor, cuenta histórica sin creado_en (se vincula con marcador histórico y null), vínculo distinto y recreación con mismo id/login y fecha nueva (se rechaza); nunca vincular automáticamente como efecto de una petición. Precio con su permiso permanece disponible aunque falte Victor. Restaurar usuarios incompatibles invalida capacidades.
3. VERDE: vinculación id+login+creado_en y resolver usuario vivo, catálogo de tres permisos y módulo en ambos registros. Guard separado del permiso de rol. No modificar roles.js: probar reconciliación real y restricción posterior de cuenta.
4. Aceptación: mensajes 403/503 distinguen falta de permiso de falta de configuración; sin secretos en respuestas. Validar: `node --preserve-symlinks --preserve-symlinks-main --test backend/ventaEnLineaSeguridad.test.js backend/rolesReconciliacion.test.js`.

Commit futuro: `feat: restringir autorizaciones web a cuenta Victor`.

### Tarea 8 — API de consulta integrada

**Depende:** 2–7. **Archivos:** crear `backend/ventaEnLinea/rutas.js`, `backend/ventaEnLineaRutas.test.js`; modificar `backend/server.js`.

1. ROJO: HTTP real local para catálogo/árbol/nuevos/historial: 401 sin sesión, 403 con permiso vecino sin ver_venta_en_linea; rol lector correcto 200. Probar paginación, query mal formado, CEDIS fijo aunque query diga sucursal 1/5/todas y error de DB sin respuesta de lista vacía.
2. VERDE: registrar rutas después de resolverPermisosDeRol y revisión de cuentas, con conexión compartida y resolver DB vivo. Activación controlada de identidad al iniciar módulo; ausencia de requisitos deja aviso/guard cerrado, no tumba POS. Guards de login preceden disponibilidad. Respetar mantenimiento de restauración y no almacenar una referencia obsoleta a DB.admin.
3. Aceptación: DTO y códigos del contrato; capacidades calculadas en servidor; GET no muta. Validar: `node --preserve-symlinks --preserve-symlinks-main --test backend/ventaEnLineaRutas.test.js backend/sicarRutas.test.js`.

Commit futuro: `feat: exponer consultas de venta en linea`.

### Tarea 9 — API de cambios y pruebas de abuso

**Depende:** 8. **Archivos:** modificar `backend/ventaEnLinea/rutas.js`, `backend/ventaEnLineaRutas.test.js`; crear `backend/ventaEnLineaAbuso.test.js`.

1. ROJO HTTP: admin no victor con todos los permisos intenta **cada** operación de autorizar/revocar/excluir/aprobar/previsualizar →403; cajera con ver_venta_en_linea y permisos vecinos sin capturar_precio_web intenta precio →403; cada precio inválido del contrato →400 sin cambios ni bitácora de éxito.
2. ROJO: actor falsificado en body no cambia autor registrado; permisos retirados con token abierto se respetan; sin sesión →401; cuenta desactivada →401; revisión obsoleta/duplicado/lote mixto →409 atómico. Validar ataque directo aunque UI oculte botón.
3. VERDE: conectar todos los POST/PUT con guards, validadores y comandos anteriores; limitar lote 500 y eliminar duplicados mediante rechazo, no silenciosamente. Respuestas incluyen nueva versión y se obtienen después de COMMIT.
4. Aceptación: ningún bypass por rol, nombre, sucursal o petición directa. Validar: `node --preserve-symlinks --preserve-symlinks-main --test backend/ventaEnLineaAbuso.test.js backend/ventaEnLineaRutas.test.js`.

Commit futuro: `feat: proteger cambios del catalogo web`.

**Punto de control 3:** pruebas HTTP, dominio y respaldo verdes; demostrar restauración de decisiones producidas por comandos reales (no solo INSERT de fixture).

### Tarea 10 — Pantalla de catálogo y estados

**Depende:** 8, 9. **Archivos:** crear `src/venta-en-linea/VentaEnLinea.jsx`, `src/venta-en-linea/modelo.js`, `src/venta-en-linea/modelo.test.js`, `src/venta-en-linea/api.js`.

1. ROJO con node:test sobre modelo puro: múltiples estados, sin dato/cero/vencido, decimal, formato de fecha, paginación/búsqueda, respuesta vieja que no debe pisar la búsqueda nueva y error distinto de lista vacía. No agregar runner JSX.
2. VERDE: React con árbol/lista por departamento/línea, buscador, filtros, tabla responsive con clave, descripción, fuentes conflictivas, estado de autorización, precio final y saldo/fecha/vigencia CEDIS separados. Pestañas catálogo, nuevos e historial. Carga/error/reintento/vacío explícitos. Cancelar o ignorar respuestas anteriores.
3. Aceptación: lectura accesible por teclado, etiquetas y estados textuales; «Falta foto: se sabrá en la Entrega 2» visible; sin botón de publicar. Verificación en navegador con fixtures locales como rojo/verde visual del JSX, además de modelo.
4. Validar: `node --preserve-symlinks --preserve-symlinks-main --test src/venta-en-linea/modelo.test.js`; `npm run build` desde raíz.

Commit futuro: `feat: mostrar catalogo autorizado y lectura CEDIS`.

### Tarea 11 — Formularios, aprobación e historial

**Depende:** 10. **Archivos:** crear `src/venta-en-linea/AccionesCatalogo.jsx`, `src/venta-en-linea/Historial.jsx`; modificar `src/venta-en-linea/VentaEnLinea.jsx`, `src/venta-en-linea/modelo.js`, `src/venta-en-linea/modelo.test.js`.

1. ROJO: conversión exacta pesos→centavos, rechazo de tercer decimal/texto, selección explícita de nuevos, capacidad de lectura sin edición, permisos insuficientes, rechazo 409 sin perder contexto. Formularios no confunden Enter con revocación.
2. VERDE: captura precio con IVA incluido y confirmación de nuevo valor; previsualización de grupo, total y bloqueados; exclusión/revocación y levantamiento explícito; selección individual/lote de nuevos y consulta de historial por producto/grupo. Deshabilitar reenvío mientras está pendiente, mostrar error, refrescar tras éxito confirmado; no dar por aprobado de forma optimista.
3. Aceptación: modales con altura máxima según viewport y overflow-y-auto, foco inicial/retorno y cierre por teclado; todos los botones de formulario tienen type="submit" o type="button" explícito. Precio editable solo por capacidad correspondiente; autorización solo por capacidad del servidor.
4. Validar comando de modelo de tarea 10 y build; prueba manual con lector, administradora y Victor, historial largo y móvil, caso de respuesta 403 y 409. Inspeccionar acentos UTF-8 en pantalla, no solo en archivo.

Commit futuro: `feat: capturar precios y aprobar catalogo desde pantalla`.

### Tarea 12 — Accesos y cierre de integración

**Depende:** 11. **Archivos:** modificar `src/App.jsx`, `src/Dashboard.jsx`, `src/menuCategorias.js`, `src/BarraLateral.jsx`, `src/menuCategorias.test.js`.

1. ROJO: entrada venta_en_linea ausente; pruebas de menú para permiso exacto, permiso vecino y permisos ausentes (fallar cerrado para este módulo); prueba de pantallas detecta icono/vista; escenario manual demuestra que falta tarjeta en Dashboard.
2. VERDE: registrar vista en MODULOS, componente con gating explícito, menú e icono existente; tarjeta «Venta en línea» en Dashboard con callback de App. Mostrar tarjeta aunque falte usar_asistente_ia si sí tiene ver_venta_en_linea. No cambiar visibilidad histórica de otros módulos. Módulo habilitado y permiso son requisitos de navegación; servidor conserva su control propio.
3. Aceptación: tarjeta y menú llevan a misma pantalla, acceso directo no elude gating, encabezado de sucursal no altera CEDIS. Ejecutar validación final de abajo, registrar resultados y revisión independiente por alguien distinto del implementador; si implementó Codex, revisión fuera de Codex. No desplegar.
4. Validar: `node --preserve-symlinks --preserve-symlinks-main --test src/menuCategorias.test.js src/pantallasRegistradas.test.js src/venta-en-linea/modelo.test.js`; `npm run build`; `git diff --check`.

Commit futuro: `feat: integrar acceso a venta en linea`.

## Inventario explícito de archivos futuros

Crear:

- `backend/ventaEnLinea/constantes.js`
- `backend/ventaEnLinea/migracion.js`
- `backend/ventaEnLinea/catalogo.js`
- `backend/ventaEnLinea/observacion.js`
- `backend/ventaEnLinea/autorizaciones.js`
- `backend/ventaEnLinea/precios.js`
- `backend/ventaEnLinea/seguridad.js`
- `backend/ventaEnLinea/rutas.js`
- `backend/ventaEnLineaMigracion.test.js`
- `backend/ventaEnLineaRespaldo.test.js`
- `backend/ventaEnLineaCatalogo.test.js`
- `backend/ventaEnLineaObservacion.test.js`
- `backend/ventaEnLineaAutorizaciones.test.js`
- `backend/ventaEnLineaPrecios.test.js`
- `backend/ventaEnLineaSeguridad.test.js`
- `backend/ventaEnLineaRutas.test.js`
- `backend/ventaEnLineaAbuso.test.js`
- `src/venta-en-linea/VentaEnLinea.jsx`
- `src/venta-en-linea/AccionesCatalogo.jsx`
- `src/venta-en-linea/Historial.jsx`
- `src/venta-en-linea/modelo.js`
- `src/venta-en-linea/modelo.test.js`
- `src/venta-en-linea/api.js`

Modificar exclusivamente:

- `backend/sicarRepositorio.js` (migración local y observación de recepción, no protocolo).
- `backend/sicarRespaldo.js` y `backend/respaldos.js` (cobertura, generaciones y restauración).
- `backend/permisosCatalogo.js`, `backend/validarPermisos.js`, `backend/server.js`.
- `src/App.jsx`, `src/Dashboard.jsx`, `src/menuCategorias.js`, `src/menuCategorias.test.js`, `src/BarraLateral.jsx`.

Prohibidos: `backend/mercadolibre.js`, `agente-sicar/*`, `render.yaml` y cualquier configuración de Render; archivos de dependencias/lock; plan aprobado de negocio; `.env` y datos operativos. Tampoco modificar auth.js, usuarios.js, roles.js, api.js ni pruebas ajenas para acomodar E1: usar sus interfaces existentes. Si se demuestra necesario ampliar el inventario, detener y explicar antes de editar.

## Validación final del implementador

Desde backend, suite completa (Claude; las dos banderas son obligatorias):

```powershell
node --preserve-symlinks --preserve-symlinks-main --test
```

Desde raíz:

```powershell
node --preserve-symlinks --preserve-symlinks-main --test src/menuCategorias.test.js src/pantallasRegistradas.test.js src/venta-en-linea/modelo.test.js
npm run build
git diff --check
git status --short
```

Comparar fallas con la línea base; nunca declarar suite verde cuando no lo sea. No arreglar fallas ajenas sin otro contrato. Revisar líneas de los JS/JSX modificados y que ninguna supere 200 caracteres. Buscar y corregir mojibake nuevo (`Ã`, `Â`, carácter de reemplazo) verificando contexto, y comprobar UTF-8 en navegador. No hacer staging global.

Recorrido final local: autorizar grupo de dos productos → excluir uno → cambiar categoría del otro por fixture de ingesta → ambos no autorizados → aprobar explícitamente revisión nueva → capturar precio de administradora → comprobar historial → exportar/restaurar con Drive falso → misma autorización, precio e historial. Repetir pruebas de abuso con admin no Victor y cajera. Probar lectura ausente, cero, vencida y decimal. Verificar que nunca hay llamadas a PrestaShop/ML/SICAR/Drive reales ni cambios de caja.

## Condiciones de detención y asuntos abiertos

Detener la tarea afectada y reportar evidencia si: aparece cambio ajeno (salvo preparación autorizada y trabajo propio conocido); rama/base no coincide; se requiere dependencia nueva; alguna decisión congelada resulta imposible; falta regla de negocio necesaria; no se puede demostrar rollback o restauración; cambia protocolo/agente/ML/Render; las pruebas requieren credenciales/servicios reales; la migración amenaza datos existentes; o hace falta tocar un archivo fuera del inventario.

No hay decisiones congeladas reabiertas. La vigencia de 15 minutos y el tope técnico de $1,000,000.00 son propuestas explícitas solicitadas por el contrato. Si los datos reales revelan una necesidad distinta, consultar a Victor; no cambiar sus valores por conveniencia de una prueba.

Verificación operativa al activar: resolver la cuenta única victor y guardar su vinculación como se especificó; la copia local confirma el caso histórico sin creado_en. Una ausencia, duplicidad o sustitución posterior cierra autorizaciones y requiere resolver la identidad, sin otorgar derechos a otro Administrador. No queda una duda de negocio abierta por este caso.

Los conflictos de claves o clasificación se listan y bloquean sin resolver equivalencias por cuenta del implementador. Cualquier equivalencia comercial entre claves distintas o categorías contradictorias queda fuera de E1 y requiere definición de Victor si se pretende automatizarla.
