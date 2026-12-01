/**
 * mantenimiento.js — El interruptor que congela el sistema mientras se restaura.
 *
 * Restaurar reemplaza TODOS los datos del negocio. Si una cajera está cobrando en
 * ese momento, su venta se escribe sobre datos que están a punto de desaparecer, o
 * peor: se pierde sin que nadie se entere. Victor pidió que el sistema se bloquee
 * solo (2026-08-12) en vez de confiar en el aviso de la pantalla.
 *
 * El estado vive en una variable de módulo, NO en el objeto DB, y eso es a
 * propósito: `persistencia.js` serializa el DB entero a SQLite, y un interruptor
 * de mantenimiento persistido podría quedarse trabado en "prendido" tras un
 * reinicio a media restauración — dejando la tienda cerrada sin forma de abrirla
 * desde la interfaz. En memoria, un reinicio siempre despierta con el sistema
 * abierto: si la restauración quedó a medias, se vuelve a intentar; una tienda
 * trabada sería peor.
 */

let activo = false;
let motivo = null;
let desde = null;

/** Prende el bloqueo. Llamar dos veces NO reinicia el reloj: si ya estaba
 *  bloqueado, lo que importa es desde cuándo lo está. */
function activar(razon) {
  motivo = razon || "Mantenimiento en curso";
  if (!activo) {
    activo = true;
    desde = new Date().toISOString();
  }
}

function desactivar() {
  activo = false;
  motivo = null;
  desde = null;
}

function estaActivo() {
  return activo;
}

function estado() {
  return { activo, motivo, desde };
}

/**
 * Escrituras EN CURSO. El bloqueo frena las peticiones nuevas, pero una que ya había entrado y estaba esperando
 * (a Drive, al cálculo de una contraseña) terminaba de escribir DESPUÉS de que la restauración reemplazaba la base:
 * un documento de Ana quedaba en el expediente de quien tuviera su número en la foto, un alta quedaba firmada por
 * otra persona. La restauración, ya con el bloqueo puesto, espera a que estas terminen antes de tocar nada.
 */
let escriturasEnCurso = 0;
let esperando = [];

function entraEscritura() {
  escriturasEnCurso += 1;
}

function saleEscritura() {
  escriturasEnCurso = Math.max(0, escriturasEnCurso - 1);
  if (escriturasEnCurso === 0) {
    const listos = esperando;
    esperando = [];
    for (const avisar of listos) avisar();
  }
}

/** Resuelve cuando no queda ninguna escritura en curso; falla si no terminan en `limiteMs`. */
function esperarSinEscrituras(limiteMs = 30000) {
  if (escriturasEnCurso === 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const avisar = () => { clearTimeout(reloj); resolve(); };
    const reloj = setTimeout(() => {
      esperando = esperando.filter((f) => f !== avisar);
      reject(new Error("Hay operaciones en curso que no terminaron. No se restauró nada; intenta de nuevo en un momento."));
    }, limiteMs);
    esperando.push(avisar);
  });
}

const METODOS_QUE_ESCRIBEN = new Set(["POST", "PUT", "PATCH", "DELETE"]);
// La restauración no se cuenta: se esperaría a sí misma. Sin distinguir mayúsculas, como el ruteo de Express.
const RUTA_RESTAURAR = /^\/api\/respaldos\/[^/]+\/restaurar\/?$/i;

/**
 * Middleware: cuenta la escritura hasta que el manejador RESPONDE (llama a `res.end`, que es lo último que hace
 * después de escribir en la base). No se usa el cierre de la conexión: si quien pidió se desconecta, el manejador
 * sigue corriendo y todavía puede escribir; soltarlo ahí dejaba pasar la restauración antes de tiempo.
 */
function contarEscritura(req, res, next) {
  if (!METODOS_QUE_ESCRIBEN.has(req.method) || RUTA_RESTAURAR.test(req.path)) return next();
  entraEscritura();
  const endOriginal = res.end;
  let salio = false;
  res.end = function (...args) {
    if (!salio) { salio = true; saleEscritura(); }
    return endOriginal.apply(this, args);
  };
  return next();
}

module.exports = {
  activar, desactivar, estaActivo, estado, entraEscritura, saleEscritura, esperarSinEscrituras, contarEscritura,
};
