const { CEDIS } = require('./constantes');
const { leerAvisoVida } = require('../sicarRepositorio');
const { ZONA_TIENDA } = require('../fechas');

// Frescura de CEDIS para internet (Entrega 2, decisión 1 de Victor, 1-dic).
// En horario laboral la lectura vale `umbral_min` minutos. Fuera de horario vale la «lectura de cierre»: la que llegó a lo
// más `umbral_min` antes del último cierre laboral (de noche nadie mueve CEDIS en SICAR; las ventas web se restan aparte).
// Los primeros `umbral_min` minutos del día laboral también vale el cierre, mientras la computadora de CEDIS arranca.
// Sin aviso o con horario ilegible: no fresca (falla cerrando).
const HORARIO_DEFAULT = Object.freeze({ dias: Object.freeze([1, 2, 3, 4, 5, 6]), inicio: '09:00', fin: '18:00', umbral_min: 30 });
const MINUTO = 60000;
const DIA = 24 * 60 * MINUTO;
const HORA_HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

const partes = new Intl.DateTimeFormat('en-US', { timeZone: ZONA_TIENDA, hourCycle: 'h23', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' });
const DIAS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

// Día local, minuto del día y desfase (instante local leído como UTC menos el instante real) de un instante.
function enTienda(instante) {
  const p = Object.fromEntries(partes.formatToParts(instante).map(x => [x.type, x.value]));
  const comoUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return { dia: DIAS[p.weekday], minuto: +p.hour * 60 + +p.minute, medianoche: comoUtc - (+p.hour * 60 + +p.minute) * MINUTO
    - +p.second * 1000, desfase: comoUtc - (instante.getTime() - instante.getMilliseconds()) };
}
const aMinutos = hhmm => { const [, h, m] = HORA_HHMM.exec(hhmm); return +h * 60 + +m; };

function leerHorario(sqlite) {
  const fila = sqlite.prepare("SELECT valor_json FROM venta_web_config WHERE clave = 'horario_cedis'").get();
  if (!fila) return HORARIO_DEFAULT;
  let h;
  try { h = JSON.parse(fila.valor_json); } catch { return null; }
  if (!h || typeof h !== 'object' || !Array.isArray(h.dias) || !h.dias.length) return null;
  if (!h.dias.every(d => Number.isInteger(d) && d >= 0 && d <= 6) || new Set(h.dias).size !== h.dias.length) return null;
  if (typeof h.inicio !== 'string' || typeof h.fin !== 'string' || !HORA_HHMM.test(h.inicio) || !HORA_HHMM.test(h.fin)) return null;
  if (aMinutos(h.inicio) >= aMinutos(h.fin)) return null;
  if (!Number.isInteger(h.umbral_min) || h.umbral_min < 1 || h.umbral_min > 240) return null;
  return h;
}

// Instante (ms UTC) del último cierre laboral ya pasado, buscando hasta 7 días atrás; null si no hay día laboral.
function ultimoCierre(h, ahora, aqui) {
  const fin = aMinutos(h.fin);
  for (let atras = 0; atras <= 7; atras++) {
    const dia = (aqui.dia - atras + 7) % 7;
    if (!h.dias.includes(dia) || (atras === 0 && aqui.minuto < fin)) continue;
    return aqui.medianoche - atras * DIA + fin * MINUTO - aqui.desfase;
  }
  return null;
}

/** ¿La existencia de CEDIS sirve para publicar ahora? → { fresca, motivo, comparadas_en }. */
function frescuraCedis(sqlite, ahora = new Date()) {
  const aviso = leerAvisoVida(sqlite, CEDIS);
  const comparadas_en = aviso?.comparadas_en ?? null;
  const resultado = (fresca, motivo) => ({ fresca, motivo, comparadas_en });
  if (!aviso) return resultado(false, 'SIN_AVISO');
  const h = leerHorario(sqlite);
  if (!h) return resultado(false, 'CONFIG_INVALIDA');
  const t = Date.parse(comparadas_en);
  if (!Number.isFinite(t)) return resultado(false, 'SIN_AVISO');
  const umbral = h.umbral_min * MINUTO;
  const edad = ahora.getTime() - t;
  // Una hora futura no prueba nada (reloj o dato raro): falla cerrando.
  if (edad < 0) return resultado(false, 'VENCIDA');
  if (edad <= umbral) return resultado(true, 'AL_DIA');
  const aqui = enTienda(ahora);
  const cierre = ultimoCierre(h, ahora, aqui);
  const cierreValido = cierre !== null && t >= cierre - umbral;
  const laboral = h.dias.includes(aqui.dia);
  const enHorario = laboral && aqui.minuto >= aMinutos(h.inicio) && aqui.minuto < aMinutos(h.fin);
  if (!enHorario) return resultado(cierreValido, cierreValido ? 'CIERRE_VALIDO' : 'VENCIDA');
  const enGracia = aqui.minuto - aMinutos(h.inicio) <= h.umbral_min;
  return enGracia && cierreValido ? resultado(true, 'CIERRE_VALIDO') : resultado(false, 'VENCIDA');
}

module.exports = { frescuraCedis, HORARIO_DEFAULT, leerHorario };
