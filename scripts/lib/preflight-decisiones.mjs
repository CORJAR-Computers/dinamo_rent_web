/**
 * Decisiones del preflight de certificación, separadas del script para poder probarlas.
 *
 * `scripts/preflight-certificacion.mjs` se encarga del transporte (fetch, login, reservas)
 * y de pintar el informe; aquí solo se decide el estado de cada comprobación a partir de
 * lo que ya se ha observado, sin red ni relojes propios. Cada función devuelve
 * `{ estado, detalle }`, con `estado` en `VERDE`, `ROJO` u `OMITIDO`.
 *
 * Las cubre `tests/preflight.decisiones.test.ts`.
 */

/**
 * @typedef {'VERDE' | 'ROJO' | 'OMITIDO'} Estado
 * @typedef {{ estado: Estado, detalle: string }} Decision
 */

/**
 * Antigüedad máxima, en horas, de una línea `[Webhook Evertec]` para darla por buena. Se
 * mide sobre la hora en que llegó la notificación, no sobre la fecha de la reserva: una
 * multa puede notificarse más de 15 días después de su sesión, y esa línea, recién
 * escrita, sí es evidencia de que Evertec llama hoy.
 */
export const MAX_EDAD_NOTIFICACION_H = 24;
export const MAX_EDAD_NOTIFICACION_MS = MAX_EDAD_NOTIFICACION_H * 60 * 60 * 1000;

/**
 * Cómo se describe la ventana mirada cuando no aparece ninguna notificación.
 * El preflight la sobrescribe con la que pide de verdad (`solo=webhook`), para
 * que el OMITIDO diga qué se miró y no qué se solía mirar.
 */
export const VENTANA_POR_DEFECTO = 'las últimas 10 líneas de SyncLog';

/** Qué hacer cuando no hay evidencia fresca; es lo mismo en las dos ramas que lo dicen. */
export const SIN_EVIDENCIA_WEBHOOK =
  'paga una sesión nueva o pide reenvío (runbook §4, «Notificación entrante real»)';

/** El aviso que pinta el checkout de PlacetoPay cuando la sesión es de pruebas. */
const AVISO_DE_PRUEBAS = /afectaci[oó]n monetaria|modo de pruebas/i;

/** @param {string} modo */
export function hostEsperado(modo) {
  return modo === 'prod' ? 'checkout.placetopay.com' : 'checkout-test.placetopay.com';
}

/** @param {string} modo */
function hostProhibido(modo) {
  return modo === 'prod' ? 'checkout-test.placetopay.com' : 'checkout.placetopay.com';
}

/**
 * El checkout tiene que abrir en el host del entorno que se está probando: en `test` el de
 * sandbox, en `prod` el de producción. Cualquier otro host también es un ROJO.
 *
 * @param {{ host: string, modo: string, url?: string }} datos
 * @returns {Decision}
 */
export function decidirHost({ host, modo, url = '' }) {
  if (host === hostEsperado(modo)) {
    return { estado: 'VERDE', detalle: `processUrl en ${host}` };
  }

  if (host === hostProhibido(modo)) {
    return {
      estado: 'ROJO',
      detalle:
        modo === 'prod'
          ? `processUrl en ${host} — P2P_ENV sigue en test: NO es una sesión de producción`
          : `processUrl en ${host} — P2P_ENV=prod: NO es una sesión de pruebas`,
    };
  }

  return { estado: 'ROJO', detalle: `host inesperado: ${host || url}` };
}

/**
 * El aviso «Modo de pruebas / No habrá afectación monetaria» lo pinta el checkout de
 * PlacetoPay, así que el sentido depende del modo: en sandbox debe estar, y en producción
 * su presencia es un ROJO (esa cuenta o ese host no son de producción).
 *
 * Si es una SPA, el HTML servido no lo trae y su ausencia no prueba nada: en `test` es
 * OMITIDO, y en producción también cuando el host ya delató que es sandbox, para no dar un
 * VERDE de tranquilidad sobre una sesión que no es la del corte.
 *
 * @param {{ status: number, html: string, modo: string, host: string, hostEnProduccion: boolean }} datos
 * @returns {Decision}
 */
export function decidirAviso({ status, html, modo, host, hostEnProduccion }) {
  if (status !== 200) {
    return { estado: 'OMITIDO', detalle: `el checkout respondió ${status}; ábrelo a mano` };
  }

  const aviso = AVISO_DE_PRUEBAS.test(html || '');

  if (modo === 'prod' && aviso) {
    return { estado: 'ROJO', detalle: 'el checkout muestra el aviso de pruebas: esa sesión no es de producción' };
  }

  if (modo === 'prod' && !hostEnProduccion) {
    return {
      estado: 'OMITIDO',
      detalle: `el host del processUrl (${host || 'desconocido'}) no es ${hostEsperado(modo)}: su ausencia no prueba nada`,
    };
  }

  if (modo === 'prod') {
    return { estado: 'VERDE', detalle: 'el HTML no trae el aviso de pruebas' };
  }

  if (aviso) {
    return { estado: 'VERDE', detalle: 'texto de sandbox presente en el HTML' };
  }

  return { estado: 'OMITIDO', detalle: 'no aparece en el HTML: lo renderiza el checkout SPA, ábrelo a mano' };
}

/**
 * Evidencia de que Evertec llamó a nuestro webhook: la línea `[Webhook Evertec]` más
 * reciente de `SyncLog`, que `/api/sync` devuelve de la más nueva a la más vieja.
 *
 * El preflight pide esa ventana ya filtrada por el servidor (`?recent=10&solo=webhook`):
 * con la actividad del panel, diez filas cualesquiera no contenían notificaciones y la
 * comprobación salía OMITIDO por falta de muestras, no de evidencia. Aun así, estar en
 * la ventana no basta: tiene que haber llegado dentro del límite de antigüedad.
 *
 * @param {{ recientes: Array<Record<string, any>>, ahora?: number, ventana?: string }} datos
 * @returns {Decision}
 */
export function decidirNotificacion({ recientes, ahora = Date.now(), ventana = VENTANA_POR_DEFECTO }) {
  const webhooks = (recientes || []).filter((fila) =>
    String(fila?.message || '').startsWith('[Webhook Evertec]')
  );

  if (!webhooks.length) {
    return { estado: 'OMITIDO', detalle: `ninguna entre ${ventana}: ${SIN_EVIDENCIA_WEBHOOK}` };
  }

  const ultima = webhooks[0];
  const createdAt = Date.parse(ultima.createdAt);
  const requestId = ultima.payload?.requestId || 'sin requestId';

  // Sin esto, una fecha ilegible se colaría como «VERDE… hace NaN días».
  if (!Number.isFinite(createdAt)) {
    return { estado: 'OMITIDO', detalle: `«${ultima.message}» · ${requestId} sin fecha legible: mírala a mano en SyncLog` };
  }

  // Nunca negativa: un reloj adelantado no convierte la notificación en futura.
  const edadMs = Math.max(0, ahora - createdAt);

  if (edadMs > MAX_EDAD_NOTIFICACION_MS) {
    return {
      estado: 'OMITIDO',
      detalle:
        // El veredicto va delante: la edad truncada puede leer «24 h» justo por encima del límite.
        `la más reciente supera el límite de ${MAX_EDAD_NOTIFICACION_H} h: llegó ${hace(edadMs)} ` +
        `(«${ultima.message}», ${requestId}). ${SIN_EVIDENCIA_WEBHOOK}`,
    };
  }

  return { estado: 'VERDE', detalle: `«${ultima.message}» · ${requestId} · llegó ${hace(edadMs)}` };
}

/**
 * Edad legible sin redondeos que confundan: «hace 8 min», «hace 3 h 12 min», «hace 2 días».
 * Trunca, así que nunca dice «hace 24 h» de algo que tiene 23 h 40 min.
 *
 * @param {number} ms
 */
export function hace(ms) {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'hace menos de 1 min';
  if (min < 60) return `hace ${min} min`;
  const horas = Math.floor(min / 60);
  const resto = min % 60;
  if (horas < 48) return `hace ${horas} h${resto ? ` ${resto} min` : ''}`;
  return `hace ${Math.floor(horas / 24)} días`;
}
