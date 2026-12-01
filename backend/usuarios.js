/**
 * usuarios.js — Personal del sistema. Cada usuario tiene un rol asignado
 * (de roles.js) que determina qué puede ver y hacer.
 */

const { hashearPassword, verificarPassword } = require("./auth");

/**
 * Normaliza el nombre de usuario para COMPARARLO: sin espacios sobrantes y sin
 * distinguir mayúsculas. El teclado del celular autocapitaliza la primera
 * letra, así que la cajera que teclea "Maria" tiene que entrar a la cuenta
 * "maria" en vez de sumar un fallo al freno de fuerza bruta.
 *
 * Es el MISMO criterio que usa normalizar() en intentosLogin.js (trim +
 * minúsculas): si los dos difirieran, el cerrojo contaría los fallos bajo una
 * clave distinta a la del usuario que realmente se buscó.
 *
 * La CONTRASEÑA no se normaliza nunca: esa sí distingue mayúsculas.
 */
function normalizarUsuario(usuario) {
  return typeof usuario === "string" ? usuario.trim().toLowerCase() : "";
}

/**
 * Cuentas YA guardadas que se pisan entre sí al normalizar (trim + minúsculas).
 *
 * crearUsuario impide crear nuevas y actualizarUsuario no deja renombrar, así
 * que esto no puede aparecer de aquí en adelante — pero una base vieja podría
 * tener "Maria" y "maria" desde antes. iniciarSesion se queda con la PRIMERA
 * del arreglo, así que la segunda no puede entrar nunca y solo ve el mensaje
 * genérico "Usuario o contraseña incorrectos": para el dueño se ve como "a
 * Fulana le dejó de funcionar la cuenta", sin ninguna pista de por qué.
 *
 * Por eso el arranque de server.js lo dice en voz alta (avisa, no bloquea).
 * Las cuentas con el nombre en blanco se ignoran: esas ya no pueden entrar por
 * la guarda de nombre vacío de iniciarSesion, choquen o no.
 *
 * @returns [{ clave, usuarios: ["Maria", "maria"] }] — vacío si no hay choques
 */
function usuariosQueChocanAlNormalizar(DB) {
  const porClave = new Map();
  for (const u of (DB && DB.admin && DB.admin.usuarios) || []) {
    const clave = normalizarUsuario(u.usuario);
    if (!clave) continue;
    if (!porClave.has(clave)) porClave.set(clave, []);
    porClave.get(clave).push(u.usuario);
  }
  return [...porClave.entries()]
    .filter(([, usuarios]) => usuarios.length > 1)
    .map(([clave, usuarios]) => ({ clave, usuarios }));
}

/**
 * Control de cuentas (`DB.admin.control_cuentas`), en un solo objeto que la restauración conserva VIVO:
 * - `ultimo_id`: el número más alto que se ha dado. Una cuenta nueva NUNCA reutiliza el de una borrada: antes era
 *   "el más alto + 1", y al borrar la más reciente la siguiente heredaba su número —y con él la sesión abierta de
 *   la borrada y su rastro en ventas y bitácoras—.
 * - `generacion_sesiones`: sube con cada restauración; una sesión de otra generación ya no vale.
 */
const idNumerico = (id) => (typeof id === "string" && /^[1-9]\d*$/.test(id) ? Number(id) : id);
const maximoId = (DB) => Math.max(0, ...DB.admin.usuarios.map((u) => (Number.isSafeInteger(u.id) ? u.id : 0)));

/** Lo corre el arranque y la restauración, antes de cualquier operación. Devuelve true si cambió algo (guardar). */
function prepararControlCuentas(DB) {
  const antes = JSON.stringify([DB.admin.control_cuentas, DB.admin.usuarios.map((u) => [u.id, u.sello])]);
  // Un número guardado como texto ("40") no coincide con ninguna sesión: se normaliza si no choca con otra cuenta.
  const numeros = new Set(DB.admin.usuarios.filter((u) => Number.isSafeInteger(u.id)).map((u) => u.id));
  for (const u of DB.admin.usuarios) {
    const n = idNumerico(u.id);
    if (n === u.id) continue;
    if (Number.isSafeInteger(n) && !numeros.has(n)) {
      u.id = n;
      numeros.add(n);
    } else {
      console.error(`[cuentas] La cuenta "${u.usuario}" tiene un número inválido o repetido (${u.id}); no podrá entrar.`);
    }
  }
  // Sello: identifica a la cuenta EXACTA. Las cuentas antiguas no tienen fecha de alta (null para todas), así que
  // la fecha no distinguía dos cuentas que compartieran número; el sello es aleatorio y no se repite.
  for (const u of DB.admin.usuarios) if (!selloValido(u.sello)) u.sello = nuevoSello();
  const c = DB.admin.control_cuentas && typeof DB.admin.control_cuentas === "object" ? DB.admin.control_cuentas : {};
  DB.admin.control_cuentas = combinarControles(c, { ultimo_id: Number(DB.admin.ultimo_usuario_id) }, { ultimo_id: maximoId(DB) });
  delete DB.admin.ultimo_usuario_id; // contador de una versión previa de este arreglo: ya quedó sumado arriba
  DB.admin.control_cuentas.generacion_sesiones = entero(c.generacion_sesiones) ?? 0;
  return antes !== JSON.stringify([DB.admin.control_cuentas, DB.admin.usuarios.map((u) => [u.id, u.sello])]);
}

const entero = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);
const nuevoSello = () => require("crypto").randomUUID();
const selloValido = (s) => typeof s === "string" && s.length >= 16;

/**
 * Une varios controles tomando SIEMPRE el máximo: el contador de números y la generación de sesiones nunca
 * retroceden. La restauración lo usa con el control vivo y el de la foto (una foto vieja trae un contador menor;
 * una base recién levantada trae uno menor que el de la foto).
 */
function combinarControles(...controles) {
  const max = (campo) => Math.max(0, ...controles.map((c) => entero(c?.[campo]) ?? 0));
  return { ultimo_id: max("ultimo_id"), generacion_sesiones: max("generacion_sesiones") };
}

/**
 * La cuenta viva que respalda una sesión, o null. La usa la revisión de cada petición (server.js). Si dos cuentas
 * comparten número (una guardada como texto), ninguna vale: no se sabe a cuál pertenece la sesión.
 */
function cuentaParaSesion(DB, usuarioId) {
  const mismas = (DB.admin.usuarios || []).filter((u) => Number(u.id) === Number(usuarioId));
  const cuenta = mismas.length === 1 && mismas[0].id === Number(usuarioId) ? mismas[0] : null;
  if (!cuenta || cuenta.activo === false) return null;
  return { rol_id: cuenta.rol_id, sello: cuenta.sello ?? null };
}

/**
 * Una operación que esperó (el cálculo de la contraseña tarda a propósito) no debe escribir sobre una base que
 * cambió en medio: si se restauró un respaldo, la generación subió, o la cuenta de quien la pidió ya no es la misma.
 * Se rechaza y se pide repetir; sin esto, el alta quedaba firmada por una persona que en la base nueva es otra.
 */
function exigirMismaBase(DB, autor) {
  if (!autor || !Object.hasOwn(autor, "gen")) return;
  const vigente = DB.admin.control_cuentas?.generacion_sesiones ?? 0;
  if (autor.gen !== vigente || cuentaParaSesion(DB, autor.id)?.sello !== (autor.sello ?? null)) {
    throw new Error("El sistema se restauró mientras se guardaba. Vuelve a iniciar sesión e intenta de nuevo.");
  }
}

function anotarMaximo(DB) {
  if (!DB.admin.control_cuentas) prepararControlCuentas(DB);
  const c = DB.admin.control_cuentas;
  c.ultimo_id = Math.max(Number.isSafeInteger(c.ultimo_id) ? c.ultimo_id : 0, maximoId(DB));
  return c;
}

function siguienteIdUsuario(DB) {
  const c = anotarMaximo(DB);
  c.ultimo_id += 1;
  return c.ultimo_id;
}

function listarUsuarios(DB) {
  return DB.admin.usuarios.map(({ password_hash, sello, ...resto }) => resto);
}

/**
 * Valida la liga con el catálogo de vendedores (Gerencia de Ventas).
 *
 * Sin esto se aceptaba cualquier número: un `vendedor_id` inexistente dejaba a
 * la persona con la pantalla EN BLANCO —sin aviso, sin error, un div vacío—
 * porque el componente cree que sí está ligada y el tablero nunca carga. Y un
 * `vendedor_id` de otra sucursal dejaba a una cuenta de Palenque viendo el
 * tablero de una vendedora de Ocosingo, que es justo lo que el módulo entero
 * existe para impedir.
 *
 * @returns el id ya normalizado, o null si la cuenta no participa
 */
function validarVendedorId(DB, valor, sucursalDeLaCuenta, idCuentaQueSeEdita = null) {
  if (valor === undefined || valor === null || valor === "") return null;
  const id = Number(valor);
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error("El vendedor seleccionado no es válido");
  }
  const vendedor = (DB.pos?.vendedores || []).find((v) => v.id === id);
  if (!vendedor) {
    throw new Error("Ese vendedor no existe en el catálogo");
  }
  if (typeof valor === "boolean") throw new Error("El vendedor seleccionado no es válido");
  // Ligar a alguien desactivado deja un estado del que no se sale por el camino
  // previsto: el vendedor queda `activo: false` con una cuenta viva y un tablero
  // funcional, y `desactivarVendedor` ya no lo puede tocar porque rechaza
  // mientras haya cuenta ligada.
  if (vendedor.activo === false) {
    throw new Error(`${vendedor.nombre} está desactivado; reactívalo primero en Roles y Personal → Vendedores`);
  }
  if (Number(vendedor.sucursal_id) !== Number(sucursalDeLaCuenta)) {
    throw new Error(
      `${vendedor.nombre} es vendedor de otra sucursal; elige uno de la misma sucursal que la cuenta`
    );
  }
  // UNA cuenta por vendedor. Sin esto, dos cuentas ligadas al mismo vendedor
  // comparten tablero: la segunda persona ve la meta, el avance y los clientes
  // de la primera, y puede cerrar sus tareas -- el aislamiento que este modulo
  // existe para proteger, roto por un error de captura y sin ningun aviso.
  const yaLigada = DB.admin.usuarios.find(
    (u) => u.vendedor_id === id && u.id !== Number(idCuentaQueSeEdita)
  );
  if (yaLigada) {
    throw new Error(
      `La cuenta "${yaLigada.usuario}" ya está ligada a ${vendedor.nombre}; cada vendedor puede tener una sola cuenta`
    );
  }
  return id;
}

// `autor` ({ id, nombre }) es quien da de alta, del token de la ruta. Es
// opcional para no romper las llamadas internas: sin él, queda en null.
async function crearUsuario(DB, datos, autor = null) {
  if (!datos.nombre || !datos.nombre.trim()) throw new Error("El nombre es obligatorio");
  if (!datos.usuario || !datos.usuario.trim()) throw new Error("El usuario (para iniciar sesión) es obligatorio");
  if (!datos.password || datos.password.length < 6) throw new Error("La contraseña debe tener al menos 6 caracteres");
  if (!datos.rol_id) throw new Error("Debes asignar un rol");

  /**
   * El hash se calcula ANTES de mirar el DB, y no en medio del registro.
   *
   * bcrypt tarda ~100 ms A PROPÓSITO, y ese `await` cedía el hilo justo entre
   * la comprobación de "ese usuario ya existe" y el `push`. Dos altas
   * simultáneas —un doble clic en "Guardar" basta— pasaban las DOS el chequeo,
   * calculaban el MISMO `siguienteId`, y quedaban dos cuentas con el mismo id y
   * el mismo nombre de usuario.
   *
   * Y la segunda era un fantasma: el login se queda siempre con la primera, así
   * que nunca podía entrar; y como el token lleva el `id`, todo lo que resuelve
   * por id —editar, desactivar, eliminar— tocaba solo la primera. Indesactivable
   * e inborrable desde la interfaz.
   *
   * De aquí al `push` NO PUEDE HABER NINGÚN `await`. Es la misma lección que
   * dejó `reservarSiguienteId` en gerenteVentas.js, por el bug de folios
   * duplicados de Gastos.
   */
  const hash = await hashearPassword(datos.password);
  exigirMismaBase(DB, autor);

  if (!(DB.pos?.sucursales || []).some((s) => Number(s.id) === (Number(datos.sucursal_id) || 1))) {
    throw new Error("La sucursal asignada no existe");
  }

  // ---- Sección crítica: síncrona de aquí hasta el push ----
  // Se compara normalizado: dos cuentas que solo difieren en mayúsculas o
  // espacios serían indistinguibles al entrar.
  if (DB.admin.usuarios.some((u) => normalizarUsuario(u.usuario) === normalizarUsuario(datos.usuario))) throw new Error("Ese nombre de usuario ya existe");

  const nuevo = {
    id: siguienteIdUsuario(DB),
    nombre: datos.nombre.trim(),
    usuario: datos.usuario.trim(),
    password_hash: hash,
    rol_id: Number(datos.rol_id),
    sucursal_id: Number(datos.sucursal_id) || 1,
    // Liga con el catálogo DB.pos.vendedores (Gerencia de Ventas). null = esta
    // cuenta no participa del programa de objetivos, que es el comportamiento
    // de siempre. Es un dato administrativo: lo pone quien da de alta al
    // personal, nunca la propia persona.
    vendedor_id: validarVendedorId(DB, datos.vendedor_id, Number(datos.sucursal_id) || 1),
    activo: true,
    creado_por_id: autor?.id ?? null,
    creado_por_nombre: autor?.nombre ?? null,
    creado_en: new Date().toISOString(),
    sello: nuevoSello(),
  };
  DB.admin.usuarios.push(nuevo);
  const { password_hash, sello, ...sinPassword } = nuevo;
  return sinPassword;
}

async function actualizarUsuario(DB, id, datos, autor = null) {
  if (datos.password && datos.password.length < 6) throw new Error("La contraseña debe tener al menos 6 caracteres");
  // La contraseña se calcula ANTES de ubicar la cuenta: antes se ubicaba, se esperaba el cálculo y se escribía en el
  // registro ubicado; si en medio se restauraba un respaldo, el cambio caía en el registro viejo y se perdía sin
  // avisar. De aquí al final no hay ningún `await`.
  const hashNuevo = datos.password ? await hashearPassword(datos.password) : null;
  exigirMismaBase(DB, autor);
  const idx = DB.admin.usuarios.findIndex((u) => u.id === Number(id));
  if (idx === -1) throw new Error("Usuario no encontrado");

  // El vendedor se valida contra la sucursal QUE VA A QUEDAR, no la anterior:
  // si se mueve la cuenta de tienda y de vendedor en la misma edición, lo que
  // debe cuadrar es el resultado final.
  const sucursalFinal = datos.sucursal_id !== undefined
    ? Number(datos.sucursal_id)
    : DB.admin.usuarios[idx].sucursal_id;

  // Solo se valida la tienda que se esta CAMBIANDO: una cuenta vieja con tienda
  // invalida debe poder desactivarse o cambiar contraseña sin tocarla.
  if (datos.sucursal_id !== undefined && !(DB.pos?.sucursales || []).some((s) => Number(s.id) === Number(sucursalFinal))) {
    throw new Error("La sucursal asignada no existe");
  }

  DB.admin.usuarios[idx] = {
    ...DB.admin.usuarios[idx],
    nombre: datos.nombre ?? DB.admin.usuarios[idx].nombre,
    rol_id: datos.rol_id !== undefined ? Number(datos.rol_id) : DB.admin.usuarios[idx].rol_id,
    sucursal_id: datos.sucursal_id !== undefined ? Number(datos.sucursal_id) : DB.admin.usuarios[idx].sucursal_id,
    // Se acepta null explícito para DESLIGAR una cuenta de su vendedor (por eso
    // se distingue `undefined` de `null` en vez de usar `||`).
    // Se revalida también cuando SOLO cambia la sucursal, aunque el cuerpo no
    // traiga `vendedor_id`: el modal de Personal manda la sucursal sin la liga,
    // así que mover a alguien de tienda conservaba en silencio un vendedor de
    // la tienda vieja. Su tablero seguía contando las ventas de allá, lo que
    // vendiera aquí no le contaba a nadie, y de rebote el vendedor quedaba
    // imposible de editar desde el catálogo — cualquier PUT chocaba contra el
    // guard de "la cuenta pertenece a otra sucursal", sin nada que dijera que
    // la salida es desligar la cuenta en Personal.
    vendedor_id:
      datos.vendedor_id !== undefined
        ? validarVendedorId(DB, datos.vendedor_id, sucursalFinal, Number(id))
        : (DB.admin.usuarios[idx].vendedor_id != null && datos.sucursal_id !== undefined
            ? validarVendedorId(DB, DB.admin.usuarios[idx].vendedor_id, sucursalFinal, Number(id))
            : (DB.admin.usuarios[idx].vendedor_id ?? null)),
    activo: datos.activo !== undefined ? !!datos.activo : DB.admin.usuarios[idx].activo,
  };
  if (hashNuevo) DB.admin.usuarios[idx].password_hash = hashNuevo;
  const { password_hash, sello, ...sinPassword } = DB.admin.usuarios[idx];
  return sinPassword;
}

function esAccionSobreSiMismo(idObjetivo, idSolicitante) {
  return Number(idObjetivo) === Number(idSolicitante);
}

function eliminarUsuario(DB, id) {
  const idx = DB.admin.usuarios.findIndex((u) => u.id === Number(id));
  if (idx === -1) throw new Error("Usuario no encontrado");
  anotarMaximo(DB); // el número de la cuenta borrada queda apartado para siempre
  DB.admin.usuarios.splice(idx, 1);
  return { ok: true };
}

async function iniciarSesion(DB, usuario, password) {
  // Se normalizan los DOS lados: los usuarios ya guardados conservan las
  // mayúsculas con que se capturaron, así que "Maria" en la base debe
  // encontrarse escribiendo "maria", "MARIA" o " Maria ". Sin migrar nada.
  const clave = normalizarUsuario(usuario);
  const encontrado = clave ? DB.admin.usuarios.find((u) => normalizarUsuario(u.usuario) === clave && u.activo) : null;
  if (!encontrado) throw new Error("Usuario o contraseña incorrectos");
  const ok = await verificarPassword(password, encontrado.password_hash);
  if (!ok) throw new Error("Usuario o contraseña incorrectos");
  return encontrado;
}

module.exports = {
  validarVendedorId,
  listarUsuarios, crearUsuario, actualizarUsuario, eliminarUsuario, prepararControlCuentas, combinarControles,
  cuentaParaSesion,
  esAccionSobreSiMismo, iniciarSesion, normalizarUsuario, usuariosQueChocanAlNormalizar,
};
