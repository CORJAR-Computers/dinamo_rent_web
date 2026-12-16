import type { RequestHandler } from "./$types";
import { db } from "#lib/server/db.js";
import { isCronAuthorized } from "#lib/server/cronAuth.js";
import { enviarAvisoCron } from "#lib/server/avisosCron.js";
import { revisarTareas, UMBRAL_ALERTA_HORAS } from "#lib/server/cronEjecuciones.js";

/**
 * Límite de la invocación. El vigilante solo lee `cron_ejecuciones` y, como
 * mucho, hace un POST a Resend; 10 s sobran y evitan que una respuesta lenta
 * del proveedor retenga la función hasta el tope de la plataforma.
 */
export const config = { maxDuration: 10 };

/**
 * Vigilante de las tareas programadas (`vercel.json`, `0 9 * * *`).
 *
 * Corre una hora después de la última tarea del día (la sonda P2P, 08:00 UTC).
 * Lee la última ejecución de cada una en `cron_ejecuciones` y manda un correo si
 * alguna falló (última fila con `ok: false`), si lleva más de 26 horas sin correr
 * (la tarea no se disparó) o si no tiene ningún registro. Sin problemas no manda
 * nada: que no llegue correo es la señal de que todo corrió.
 *
 * Autorización: la misma de las otras tareas (`isCronAuthorized`: Bearer
 * `CRON_SECRET`). Devuelve 200 aunque haya alertas: el vigilante hizo su trabajo;
 * las alertas van en `alertas` y en el correo.
 */
export const GET: RequestHandler = async ({ request, url }) => {
  if (!isCronAuthorized(request, url)) {
    return Response.json(
      { ok: false, error: "No autorizado para ejecutar el vigilante." },
      { status: 401 },
    );
  }

  try {
    const ahora = new Date();
    const alertas = await revisarTareas(db, ahora);
    let avisoEnviado = false;

    if (alertas.length > 0) {
      console.error(
        `[Cron Vigilante] ${alertas.length} tarea(s) programada(s) con problemas: ${alertas
          .map((alerta) => `${alerta.tarea} (${alerta.motivo})`)
          .join(", ")}`,
      );
      avisoEnviado = await enviarAvisoCron(alertas);
    }

    return Response.json({
      ok: true,
      timestamp: ahora.toISOString(),
      umbralHoras: UMBRAL_ALERTA_HORAS,
      alertas,
      /** El proveedor aceptó el correo de aviso. */
      avisoEnviado,
    });
  } catch (err) {
    console.error("[Cron Vigilante Error]:", err);
    return Response.json(
      { ok: false, error: (err as Error).message },
      { status: 500 },
    );
  }
};
