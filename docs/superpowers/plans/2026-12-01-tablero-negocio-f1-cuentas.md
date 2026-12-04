# Tablero del Negocio — Fase 1: Cuentas bancarias — Plan de implementación

> **Para agentes:** SUB-SKILL REQUERIDA: superpowers:subagent-driven-development o
> superpowers:executing-plans. Los pasos usan casillas (`- [ ]`).

**Meta:** que Victor y el contador sepan cuánto dinero debería haber en cada cuenta de banco y lo
comparen contra lo que dice el banco, con cada entrada y salida firmada, con comprobante y sin poder
borrarse.

**Arquitectura:** módulo nuevo `backend/cuentasBanco.js` con funciones planas que reciben `DB`
(patrón de `depositos.js` y `gastos.js`). Los datos viven **dentro de `DB.cuenta_comun`**, que ya
se persiste y se respalda, así que no hace falta tocar `respaldos.js`. El saldo calculado se obtiene
al vuelo y nunca se guarda. Las rutas van en `backend/server.js`. La pantalla nueva vive en
`src/cuentas-banco/`, y el formulario de depósito existente (`src/EstadoCuenta.jsx`) gana el campo
de cuenta.

**Stack:** Node + Express, `node --test`, React 18 + Vite + Tailwind. Sin dependencias nuevas.

**Spec:** `docs/superpowers/specs/2026-12-01-tablero-negocio-design.md` (§6.4, §6.6, §6.7 y
decisiones §5). Quien implemente lee el spec completo antes de empezar.

**Rama / worktree:** `feature/tablero-negocio`, `.claude/worktrees/tablero-negocio`, base `4b07dc1`.

## Restricciones globales

- Ninguna dependencia nueva. Pruebas con `node --test`.
- Ninguna línea de más de 200 caracteres en `.js`/`.jsx` de `src/` o `backend/`.
- Nunca `git add .`: staging por rutas explícitas. Commits sin acentos. Sin push, merge ni rebase.
- Comprobantes a Drive, nunca al disco de Render.
- Todo lo que mueve dinero se valida en el servidor. Las guardas fallan cerrando: se valida contra
  la lista de lo permitido (tipos, direcciones), nunca contra la de lo prohibido.
- Los ids que llegan del cuerpo HTTP pueden ser texto: `Number(...)` antes de comparar, cuidando
  que `Number(null) === 0`.
- Fechas solas con `fechaLocal()` (`backend/fechas.js`); marcas completas en ISO UTC.
- Folio reservado de forma síncrona, antes de cualquier `await` (ver `reservarSiguienteId` en
  `gastos.js`).
- Dinero: se guarda en pesos redondeado a 2 decimales (igual que `depositos.js`, porque el saldo
  suma depósitos que ya están en pesos) y **se suma en centavos enteros** (`Math.round(x * 100)`)
  para que no se acumulen errores de punto flotante. Montos validados con `exigirImporte`
  (`backend/importes.js`).
- Nada se borra: cuentas se desactivan; movimientos y saldos reales se cancelan con motivo.
- Modales con scroll y `type="submit"` explícito en los botones de formulario.
- Línea base: `cd backend && node --test` con 0 fallas, y `npx eslint src backend` con 0 errores.

## Decisiones de este plan (no están en el spec; Claude las tomó)

1. **Depósitos sin cuentas dadas de alta.** Si **no existe ninguna cuenta activa**, el depósito se
   registra "sin cuenta asignada", como hoy, y se le asigna después una sola vez. Si existe al menos
   una, `cuenta_id` es obligatorio. Motivo: Victor aún no da la lista de cuentas, y bloquear los
   depósitos el día del despliegue empujaría a las cajeras a no registrarlos.
2. **La cajera ve la lista de cuentas, pero nunca sus saldos.** `GET /api/cuentas-banco/opciones`
   devuelve solo `{id, nombre, banco, ultimos4}` de las activas, con permiso `registrar_depositos`
   o `administrar_cuentas`.
3. **Saldo inicial corregible con motivo.** Se puede volver a capturar; la bitácora guarda el
   valor anterior, el nuevo, quién y por qué.
4. **Rutas de cuentas con alcance global** (`requiereAlcanceGlobal`), salvo `/opciones`, que debe
   servirle a la cajera de tienda.
5. **El asistente IA no ve las cuentas:** no se agregan a `TABLAS_PERMITIDAS` de
   `consultarModulo.js`.
6. **Fecha de los movimientos = fecha de captura** (spec §6.4). La fecha del saldo real y la del
   saldo inicial las elige quien captura y no pueden ser futuras.

## Enfoque de revisión

Estos son los casos que más probablemente le pegan a una persona real. Cada uno tiene su prueba en
la tarea indicada.

1. Un traspaso con origen = destino, o hacia una cuenta inactiva, no debe crear dinero ni moverlo
   a medias (Tarea 4).
2. Un `cuenta_id` mandado como texto (`"3"`), o de una cuenta inactiva, en un depósito: se normaliza
   o se rechaza; nunca queda un depósito apuntando a una cuenta que no existe (Tarea 3).
3. Una cuenta sin saldo inicial muestra "sin saldo inicial" (`null`), nunca $0 (Tarea 5).
4. Un movimiento, depósito o traspaso cancelado deja de contar en el saldo calculado, y la
   comparación contra el saldo real se recalcula (Tarea 5).
5. Que Drive falle al subir el comprobante de un movimiento: no queda ningún movimiento sin
   respaldo, el folio no se repite y su hueco queda explicado en la bitácora (Tarea 4).

## Modelo de datos (dentro de `DB.cuenta_comun`)

```
cuentas:            [{ id, nombre, banco, ultimos4, nota, activa, saldo_inicial, saldo_inicial_fecha,
                       drive_folder_id, creada_por, fecha_hora }]
movimientos_cuenta: [{ id, folio "MCB-0001", fecha, fecha_hora, tipo, direccion, cuenta_id,
                       cuenta_destino_id, monto, descripcion, referencia, nombre_archivo,
                       drive_file_id, drive_link, usuario_id, usuario_nombre, estatus,
                       motivo_cancelacion }]
saldos_banco:       [{ id, cuenta_id, fecha, saldo, nota, nombre_archivo, drive_file_id, drive_link,
                       usuario_id, usuario_nombre, fecha_hora, estatus, motivo_cancelacion }]
bitacora_cuentas:   [{ id, entidad: "cuenta"|"movimiento"|"saldo_banco", entidad_id, fecha, usuario,
                       tipo, descripcion }]
ultimo_id_cuenta, ultimo_id_movimiento_cuenta, ultimo_id_saldo_banco: 0
depositos[].cuenta_id  (nuevo, null en los viejos)
```

Tipos de movimiento (lista blanca, `TIPOS_MOVIMIENTO` exportado):

| tipo | direccion | etiqueta |
|---|---|---|
| `PAGO_PROVEEDOR` | `SALIDA` | Pago a proveedor |
| `COMISION_BANCARIA` | `SALIDA` | Comisión o cargo bancario |
| `RETIRO` | `SALIDA` | Retiro |
| `OTRA_SALIDA` | `SALIDA` | Otra salida |
| `TERMINAL_TARJETA` | `ENTRADA` | Abono de terminal de tarjeta |
| `MERCADOLIBRE_WEB` | `ENTRADA` | MercadoLibre / venta web |
| `TRANSFERENCIA_CLIENTE` | `ENTRADA` | Transferencia de cliente |
| `OTRA_ENTRADA` | `ENTRADA` | Otra entrada |
| `TRASPASO` | `TRASPASO` | Traspaso entre cuentas |

La `direccion` **la decide el servidor a partir del tipo**; nunca se lee del cuerpo.

---

### Tarea 1: Permisos, módulo y forma de los datos

**Archivos:**
- Modificar: `backend/permisosCatalogo.js` (bloque nuevo tras "Estado de Cuenta"; `MODULOS_SISTEMA`)
- Modificar: `backend/validarPermisos.js` (`MODULOS_QUE_REQUIEREN_PERMISOS`)
- Modificar: `backend/server.js:353-357` (forma inicial de `cuenta_comun`)
- Prueba: `backend/permisoCuentasBanco.test.js` (nuevo; patrón de `permisoEstadoCuenta.test.js`)

**Produce:** módulo `tablero_negocio` (nombre "Tablero del Negocio y Cuentas") con permisos
`ver_tablero_negocio`, `registrar_movimientos_cuenta`, `cancelar_movimientos_cuenta`,
`capturar_saldo_banco` y `administrar_cuentas`, todos con `implementado: true`. Las colecciones
vacías del modelo de datos existen en `DB.cuenta_comun`.

- [ ] **Paso 1: prueba que falla.** `permisoCuentasBanco.test.js`: (a) el módulo `tablero_negocio`
  está en `listarModulosSistema()` y tiene exactamente esos 5 permisos; (b)
  `validarSistemaDePermisos()` no lanza; (c) `require("./server")` con `DB_PATH` temporal (patrón
  de `gastoCajaFuertePermiso.test.js`) arranca, y el rol Administrador reconciliado incluye los 5.
- [ ] **Paso 2:** `cd backend && node --test permisoCuentasBanco.test.js`. Debe salir FAIL.
- [ ] **Paso 3:** implementar. Revisar si `CONVENCION-PERMISOS.md` existe en el repo y seguirlo.
- [ ] **Paso 4:** la misma prueba debe salir PASS, y también `respaldos.test.js` y
  `permisoEstadoCuenta.test.js`.
- [ ] **Paso 5: commit.** `feat: permisos y forma de datos de cuentas bancarias`

### Tarea 2: Catálogo de cuentas y saldo inicial

**Archivos:**
- Crear: `backend/cuentasBanco.js`
- Prueba: `backend/cuentasBanco.test.js` (`prepararDB()` local, patrón de `cajas.test.js`)

**Produce (exportado):**
- `crearCuenta(DB, datos, usuario) -> cuenta`. Valida nombre no vacío y único sin importar
  mayúsculas ni espacios sobrantes (`trim` + `toLowerCase`), banco no vacío y `ultimos4`
  que cumpla `/^\d{4}$/`. Nace con `activa: true` y `saldo_inicial: null`.
- `editarCuenta(DB, id, cambios, usuario) -> cuenta`. Solo admite `nombre`, `banco`, `ultimos4`,
  `nota` y `activa` (booleano estricto). Ignora cualquier otra llave, en especial `saldo_inicial`.
  Bitácora con antes → después.
- `capturarSaldoInicial(DB, id, { saldo, fecha, motivo }, usuario) -> cuenta`. `saldo` es un
  importe válido y puede ser 0 o negativo (sobregiro). `fecha` cumple `YYYY-MM-DD` y no es posterior
  a `fechaLocal()`. Si ya había saldo inicial, `motivo` es obligatorio; la bitácora guarda el anterior
  y el nuevo.
- `buscarCuenta(DB, id) -> cuenta` (lanza "Cuenta no encontrada"; normaliza `Number(id)`).
- `opcionesDeCuenta(DB) -> [{ id, nombre, banco, ultimos4 }]`, solo de las activas.
- `TIPOS_MOVIMIENTO` (la tabla de arriba) y `bitacora(DB, entidad, entidad_id, tipo, descripcion, usuario)`.

- [ ] **Paso 1: pruebas que fallan.** `crearCuenta` rechaza `ultimos4` = `"12a4"`, `"12345"` y `""`,
  y rechaza un nombre repetido (`"BBVA Ocosingo"` contra `" bbva ocosingo "`). `editarCuenta` con
  `{ saldo_inicial: 999 }` no cambia el saldo. `editarCuenta` con `{ activa: false }` desactiva y la
  cuenta no sale en `opcionesDeCuenta`. `capturarSaldoInicial` rechaza una fecha de mañana; una
  segunda captura sin motivo lanza, y con motivo deja 2 renglones en la bitácora con los dos
  valores. `opcionesDeCuenta` no trae `saldo_inicial`.
- [ ] **Paso 2:** correr. Debe salir FAIL.
- [ ] **Paso 3:** implementar en `backend/cuentasBanco.js`.
- [ ] **Paso 4:** correr. Debe salir PASS.
- [ ] **Paso 5: commit.** `feat: catalogo de cuentas bancarias y saldo inicial`

### Tarea 3: Depósitos con cuenta

**Archivos:**
- Modificar: `backend/depositos.js` (`crearDeposito`, `listarDepositos`; nueva `asignarCuentaDeposito`)
- Prueba: `backend/depositosCuenta.test.js`

**Consume:** `buscarCuenta` y `opcionesDeCuenta` de la Tarea 2.
**Produce:**
- `crearDeposito` lee `datos.cuenta_id`. Si existe al menos una cuenta activa, es obligatorio
  ("Elige la cuenta a la que entró el depósito"), se normaliza con `Number` y debe ser de una cuenta
  activa. Si no hay ninguna cuenta activa, el depósito queda con `cuenta_id: null`. La validación
  ocurre **antes** de reservar el folio. La bitácora de creación nombra la cuenta.
- `asignarCuentaDeposito(DB, id, cuentaId, usuario) -> deposito`. Solo si el depósito está activo y
  tiene `cuenta_id == null`, y la cuenta está activa. Escribe el renglón `tipo: "cuenta"` en
  `deposito_movimientos`. Una segunda asignación lanza "Ese depósito ya tiene cuenta — no se puede
  cambiar".
- `listarDepositos` agrega `cuenta_nombre` (`null` si no tiene cuenta).

- [ ] **Paso 1: pruebas que fallan.** Con una cuenta activa: un depósito sin `cuenta_id` se rechaza
  y no consume folio (el siguiente depósito válido sale `DEP-0001`). `cuenta_id: "1"` (texto) se
  guarda como `1`. Una cuenta inactiva se rechaza. Sin cuentas: el depósito entra con `cuenta_id`
  null. `asignarCuentaDeposito` funciona una vez y la segunda lanza; sobre un depósito cancelado,
  lanza. Las pruebas existentes de `depositos.test.js` y `estadoCuenta.test.js` siguen verdes sin
  modificarlas (no tienen cuentas, así que caen en la regla "sin cuentas").
- [ ] **Paso 2:** correr. Debe salir FAIL.
- [ ] **Paso 3:** implementar.
- [ ] **Paso 4:** correr el archivo nuevo, `depositos.test.js`, `depositosSinComprobante.test.js`
  y `estadoCuenta*.test.js`. Todo PASS.
- [ ] **Paso 5: commit.** `feat: deposito con cuenta bancaria y asignacion unica a depositos viejos`

### Tarea 4: Movimientos de cuenta (entradas, salidas y traspasos)

**Archivos:**
- Modificar: `backend/drive.js`: `asegurarCarpetaCuentaBanco(DB, cuenta)`, con raíz
  "Comprobantes de Cuentas Bancarias" en `DB.drive.carpeta_cuentas_banco_id` y una subcarpeta por
  cuenta (`cuenta.drive_folder_id`). Patrón de `asegurarCarpetaDepositosSucursal`. Se exporta.
- Modificar: `backend/cuentasBanco.js`
- Prueba: `backend/movimientosCuenta.test.js` (un `drive` falso local con `asegurarCarpetaCuentaBanco`
  y `subirArchivoADrive`, como hacen `gastos.test.js` / `depositos.test.js`; no inventar helpers)

**Produce:**
- `crearMovimientoCuenta(DB, datos, usuario, drive) -> movimiento` (async).
  Orden obligatorio, como en `crearGasto`: validar todo de forma síncrona (tipo en `TIPOS_MOVIMIENTO`,
  cuenta activa; en `TRASPASO`, `cuenta_destino_id` activa y distinta de la de origen tras `Number`;
  en los demás tipos `cuenta_destino_id` se ignora y queda null; monto > 0 con `exigirImporte`;
  `descripcion` no vacía; archivo obligatorio PDF/JPG/PNG de 10 MB máximo) → reservar folio
  `MCB-0001` → subir a Drive en la carpeta de la cuenta de origen → **revalidar después del await**
  que las cuentas sigan activas → `push` → bitácora. Si Drive falla o no confirma, lanza y no queda
  movimiento. El folio reservado **no se reutiliza** (igual que `gastos.js`): queda un renglón en
  `bitacora_cuentas` (`entidad: "movimiento"`, `entidad_id` = id reservado, `tipo: "folio_sin_usar"`)
  que diga qué folio se perdió, por qué (Drive o cuenta desactivada) y quién lo intentó, para que el
  hueco en la numeración tenga explicación.
- `cancelarMovimientoCuenta(DB, id, motivo, usuario) -> movimiento`. Exige motivo; si ya estaba
  cancelado, lanza. No borra nada.
- `listarMovimientosCuenta(DB, { cuenta_id, fecha_inicio, fecha_fin, estatus })`. Un traspaso sale
  en el listado de **las dos** cuentas.

- [ ] **Paso 1: pruebas que fallan.** Un tipo `"SALIDA_LIBRE"` se rechaza. Si el cuerpo trae
  `direccion: "ENTRADA"` con tipo `RETIRO`, se guarda `SALIDA`. Un traspaso de la cuenta 1 a `"1"`
  se rechaza. Un traspaso hacia una cuenta inactiva se rechaza. Sin archivo, se rechaza. Si el
  `drive` falso lanza, no se crea el movimiento, la bitácora tiene el renglón `folio_sin_usar` de
  `MCB-0001`, y el siguiente movimiento válido sale `MCB-0002` (nunca repite folio). Un rechazo por
  validación síncrona (antes de reservar) sí deja el siguiente en `MCB-0001`.
  Si la cuenta se desactiva mientras Drive sube (el `drive` falso desactiva la cuenta antes de
  resolver), se rechaza. Dos `crearMovimientoCuenta` lanzados en paralelo sacan folios distintos.
  Una cancelación sin motivo lanza, y cancelar dos veces lanza.
- [ ] **Paso 2:** correr. Debe salir FAIL.
- [ ] **Paso 3:** implementar.
- [ ] **Paso 4:** correr. Debe salir PASS, y también `drive.test.js`.
- [ ] **Paso 5: commit.** `feat: movimientos de cuenta bancaria con comprobante obligatorio`

### Tarea 5: Saldo calculado, saldo real y comparación

**Archivos:**
- Modificar: `backend/cuentasBanco.js`
- Prueba: `backend/saldoCuenta.test.js`

**Produce:**
- `saldoCalculado(DB, cuentaId, hastaFecha) -> number | null`. Devuelve `null` si la cuenta no
  tiene saldo inicial. Si no, regresa saldo inicial + depósitos **activos** con esa cuenta + entradas
  activas − salidas activas − traspasos activos que salen + traspasos activos que entran. Solo cuenta
  lo que tenga `fecha > saldo_inicial_fecha` y `fecha <= hastaFecha`, y suma en centavos.
- `capturarSaldoBanco(DB, cuentaId, { saldo, fecha, nota, archivo }, usuario, drive) -> registro`
  (async). `fecha` no puede ser futura ni anterior a `saldo_inicial_fecha`, y exige que la cuenta
  tenga saldo inicial. El comprobante es **opcional**: si Drive falla, el saldo se registra igual
  (patrón de `crearDeposito`). Puede haber varias capturas por fecha; cuenta la más reciente activa.
- `cancelarSaldoBanco(DB, id, motivo, usuario)`.
- `resumenCuentas(DB, hoy = fechaLocal()) -> [{ ...cuenta, saldo_calculado, ultimo_saldo_real:
  { fecha, saldo, capturado_por } | null, calculado_a_esa_fecha, diferencia }]`, donde `diferencia`
  = real − calculado a la fecha del real. Es `null` si falta cualquiera de los dos. No trae ningún
  campo que nombre a un responsable de la diferencia (spec §2, anti-metas).
- `detalleCuenta(DB, cuentaId, { fecha_inicio, fecha_fin }) -> { cuenta, renglones }`. Une
  depósitos, movimientos y traspasos en orden por `fecha_hora`, cada renglón con su signo
  (+/−), folio, quién y estatus. Los cancelados se muestran, pero no suman.

- [ ] **Paso 1: pruebas que fallan.** Una cuenta sin saldo inicial da `saldo_calculado: null`, no 0.
  Con saldo inicial 1000.00 al 2026-11-30: un depósito de 250.10 del 2026-12-01, una salida de 0.20
  y un traspaso de 100 a otra cuenta dan 1149.90 **exacto** (`assert.strictEqual`). Un movimiento
  fechado el mismo día del saldo inicial no cuenta. Al cancelar el depósito, el saldo baja a 899.80.
  La cuenta destino del traspaso sube 100. Un saldo real de 1150.00 al 2026-12-01 da `diferencia`
  0.10; al cancelar ese saldo real, `ultimo_saldo_real` vuelve al anterior o a null. Capturar un
  saldo real en una cuenta sin saldo inicial lanza. Si Drive falla en el saldo real, el saldo queda
  registrado sin enlace.
- [ ] **Paso 2:** correr. Debe salir FAIL.
- [ ] **Paso 3:** implementar.
- [ ] **Paso 4:** correr. Debe salir PASS.
- [ ] **Paso 5: commit.** `feat: saldo calculado y comparacion contra saldo real del banco`

### Tarea 6: Rutas

**Archivos:**
- Modificar: `backend/server.js`. Bloque nuevo después de las rutas de depósitos
  (`server.js:2531`); `POST /api/depositos` ya pasa `req.body` completo, sin cambios.
- Prueba: `backend/cuentasBancoRutas.test.js` (rutas reales, patrón de `gastoCajaFuertePermiso.test.js`)

| Método y ruta | Permiso | Global | Llama a |
|---|---|---|---|
| `GET /api/cuentas-banco` | `ver_tablero_negocio` | sí | `resumenCuentas` |
| `GET /api/cuentas-banco/opciones` | `registrar_depositos` **o** `administrar_cuentas` | no | `opcionesDeCuenta` |
| `GET /api/cuentas-banco/:id/detalle` | `ver_tablero_negocio` | sí | `detalleCuenta` |
| `POST /api/cuentas-banco` | `administrar_cuentas` | sí | `crearCuenta` |
| `PUT /api/cuentas-banco/:id` | `administrar_cuentas` | sí | `editarCuenta` |
| `PUT /api/cuentas-banco/:id/saldo-inicial` | `capturar_saldo_banco` | sí | `capturarSaldoInicial` |
| `POST /api/cuentas-banco/:id/saldos-banco` | `capturar_saldo_banco` | sí | `capturarSaldoBanco` |
| `PUT /api/cuentas-banco/saldos-banco/:id/cancelar` | `capturar_saldo_banco` | sí | `cancelarSaldoBanco` |
| `GET /api/cuentas-banco/movimientos` | `ver_tablero_negocio` | sí | `listarMovimientosCuenta` |
| `POST /api/cuentas-banco/movimientos` | `registrar_movimientos_cuenta` | sí | `crearMovimientoCuenta` |
| `PUT /api/cuentas-banco/movimientos/:id/cancelar` | `cancelar_movimientos_cuenta` | sí | `cancelarMovimientoCuenta` |
| `PUT /api/depositos/:id/cuenta` | `administrar_cuentas` | sí | `asignarCuentaDeposito` |

Las rutas fijas (`/opciones`, `/movimientos`, `/saldos-banco/...`) se declaran **antes** que
`/:id`. El "o" de `/opciones` se resuelve en la propia ruta con `resolverPermisosDeRol`. El usuario
siempre sale de `req.usuarioToken`.

- [ ] **Paso 1: pruebas que fallan.** Para cada ruta que escribe, un rol con los permisos vecinos
  del módulo **menos el suyo** recibe 403 (no un rol con `permisos: []`). Un rol con
  `registrar_depositos` y sin `ver_todas_las_sucursales` recibe 200 en `/opciones` y 403 en
  `GET /api/cuentas-banco`, y la respuesta de `/opciones` no trae `saldo_inicial` ni
  `saldo_calculado`. `GET /api/cuentas-banco/opciones` no cae en la ruta `/:id`. Un cuerpo con
  `usuario_nombre: "Otra persona"` en `POST /movimientos` se guarda con el nombre del token.
- [ ] **Paso 2:** correr. Debe salir FAIL.
- [ ] **Paso 3:** implementar.
- [ ] **Paso 4:** correr el archivo y después la suite completa (`cd backend && node --test`) con
  0 fallas.
- [ ] **Paso 5: commit.** `feat: rutas de cuentas bancarias`

### Tarea 7: Pantallas

**Archivos:**
- Crear: `src/cuentas-banco/CuentasBanco.jsx` (lista de cuentas: nombre, banco, ••1234, saldo
  calculado, último saldo real con fecha, diferencia; botón de detalle por cuenta)
- Crear: `src/cuentas-banco/DetalleCuenta.jsx` (renglones de `detalleCuenta` por mes, con los
  cancelados tachados; exportar CSV con `descargarCSV`, como `EstadoCuenta.jsx`)
- Crear: `src/cuentas-banco/ModalMovimientoCuenta.jsx`, `ModalSaldoBanco.jsx` (sirve para saldo
  real y saldo inicial), `ModalCuenta.jsx` (alta, edición y activar/desactivar)
- Crear: `src/cuentas-banco/DepositosSinCuenta.jsx` (depósitos activos con `cuenta_nombre` null y un
  selector de cuenta; confirma antes de asignar porque **no se puede deshacer**)
- Modificar: `src/App.jsx` (`MODULOS` + vista `cuentas_banco`), `src/menuCategorias.js`
  (ADMINISTRACIÓN: `{ id: "cuentas_banco", nombre: "Cuentas Bancarias", modulo: "tablero_negocio",
  permiso: "ver_tablero_negocio" }`), `src/menuCategorias.test.js`, `src/BarraLateral.jsx` (ícono
  `Wallet` de lucide-react, que ya se importa) y `src/EncabezadoModulo.jsx` si lista vistas.
- Modificar: `src/EstadoCuenta.jsx`. El formulario de depósito carga `/cuentas-banco/opciones`; si
  hay cuentas, muestra un `<select>` obligatorio "Cuenta a la que entró", y si no hay, no muestra el
  campo. La tabla de depósitos agrega la columna "Cuenta" ("Sin cuenta" en gris).

Textos fijos:
- Saldo sin inicial: **"Sin saldo inicial — captúralo para calcular"**.
- Diferencia: **"El banco dice $X más / menos que el sistema"**, sin nombrar personas. En cero:
  **"Cuadra"**.
- En el modal de movimiento, el selector de tipo agrupa en "Entradas", "Salidas" y "Traspaso"; el
  campo "Cuenta destino" solo aparece con Traspaso.
- Botones según permiso (`puede(clave)`, igual que `EstadoCuenta.jsx`). El servidor manda de todas
  formas.

- [ ] **Paso 1:** actualizar `menuCategorias.test.js` con la vista nueva. Debe salir FAIL.
- [ ] **Paso 2:** implementar las pantallas y el registro de la vista. `menuCategorias.test.js`
  debe salir PASS.
- [ ] **Paso 3:** `npx eslint src backend` con 0 errores; ninguna línea de más de 200 caracteres
  en los archivos tocados (`awk 'length > 200' <archivos>` sin salida).
- [ ] **Paso 4: commit.** `feat: pantalla de cuentas bancarias y cuenta en el deposito`

### Tarea 8: Prueba en navegador (la hace Claude, no quien implementa)

Levantar backend y frontend en el worktree (ver memoria "Worktree que no corre la suite" para los 4
archivos ignorados por git) y recorrer como lo harían el contador y una cajera:
1. Victor crea 2 cuentas y captura el saldo inicial de una.
2. Una cajera (rol de tienda con `registrar_depositos`) registra un depósito: ve el selector, no ve
   saldos ni el menú de Cuentas Bancarias.
3. El contador registra una salida con comprobante, un traspaso y un saldo real; revisa la
   diferencia y el detalle.
4. Cancelar el depósito: el saldo calculado baja y la diferencia cambia.
5. Asignar cuenta a un depósito viejo: funciona una vez; a la segunda, el botón ya no aparece y la
   API responde con error.
6. Revisar el celular (375 px) en la lista de cuentas y en el modal de movimiento.

---

## Fuera de esta fase

Datos SICAR con costo, fotos de inventario, utilidad, gastos por tienda con reparto del CEDIS y la
pantalla del Tablero del Negocio: Fases 2 a 4, con plan aparte. La actualización del agente es la
Fase 5, con autorización de Victor.
