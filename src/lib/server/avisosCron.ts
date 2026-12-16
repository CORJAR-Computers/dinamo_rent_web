import type { AlertaCron } from "./cronEjecuciones.js";
import { UMBRAL_ALERTA_HORAS } from "./cronEjecuciones.js";
import { enviarCorreoResend } from "./correoResend.js";

/**
 * Aviso por correo del vigilante de tareas programadas.
 *
 * Usa la misma configuración de Resend que el aviso de la purga
 * (`RESEND_API_KEY`, `AVISO_PURGA_FROM`, `AVISO_PURGA_EMAIL`): no añade
 * variables nuevas y llega a los mismos destinatarios que ya miran el correo
 * del mostrador. Si falta configuración o el envío falla, se registra y se
 * devuelve `false`: el vigilante no depende del correo.
 */

function textoMotivo(motivo: AlertaCron["motivo"]): string {
  if (motivo === "sin_ejecucion") return "no se ha ejecutado nunca o no hay registro de ella";
  if (motivo === "fallo") return "la última ejecución falló";
  return `no corre desde hace más de ${UMBRAL_ALERTA_HORAS} horas`;
}

/** Texto del correo. Se separa para poder probarlo sin tocar la red. */
export function textoAvisoCron(alertas: AlertaCron[]): { subject: string; text: string } {
  const lineas = alertas.map((alerta) => {
    const cuando = alerta.ultimaEn ?? "sin registro";
    const error = alerta.error ? ` — ${alerta.error}` : "";
    return `- ${alerta.tarea} (${alerta.ruta}): ${textoMotivo(alerta.motivo)}. Última ejecución: ${cuando}${error}`;
  });
  return {
    subject: `Tareas programadas con problemas: ${alertas.length}`,
    text: [
      "El vigilante de tareas programadas encontró estos problemas:",
      "",
      ...lineas,
      "",
      "Revisa en Vercel los logs de la tarea o del cron (filtra por `[Cronjob`, `[Feed]`",
      "o `[Purga Fotos]`) y la última fila de `cron_ejecuciones` de esa tarea.",
    ].join("\n"),
  };
}

/**
 * Envía el aviso. Devuelve `true` solo si el proveedor aceptó el correo.
 * Sin alertas o sin configuración no manda nada.
 */
export async function enviarAvisoCron(
  alertas: AlertaCron[],
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  if (alertas.length === 0) return false;
  return enviarCorreoResend(textoAvisoCron(alertas), "Cron Vigilante", fetchImpl);
}
