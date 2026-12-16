import type { PrismaClient } from "#generated/client.js";

/**
 * Registro de la última ejecución de las tareas programadas (`/api/cron/*`) y
 * revisión que hace `GET /api/cron/vigilante` para avisar si alguna falla o
 * deja de correr.
 *
 * La tabla guarda una fila por tarea (`cron_ejecuciones`). La escribe la propia
 * tarea al terminar: `ok` y el error si lo hubo. Si la escritura falla, la tarea
 * sigue con su respuesta normal: el registro es observabilidad, no puede tumbar
 * la purga ni la sonda.
 */

/** Tareas que vigila `/api/cron/vigilante`. El nombre es el de la tabla y el de la ruta. */
export const TAREAS_CRON = ["purgar-fotos", "sync-feed-health", "p2p-check-pending"] as const;

export type TareaCron = (typeof TAREAS_CRON)[number];

/**
 * Horas sin ejecución a partir de las que se avisa. Las tres tareas corren una
 * vez al día: 26 h da dos horas de margen sobre las 24 h para no avisar por un
 * retraso normal de Vercel.
 */
export const UMBRAL_ALERTA_HORAS = 26;

const HORA_MS = 60 * 60 * 1000;
/** Recorte del mensaje de error guardado: basta para identificarlo. */
const MAX_ERROR = 500;

export type ClienteCron = Pick<PrismaClient, "cronEjecucion">;

/**
 * Guarda la última ejecución de una tarea. Si no se pudo escribir, deja el
 * error en el log, pero nunca lanza: la tarea sigue su curso.
 */
export async function registrarEjecucion(
  prisma: ClienteCron,
  tarea: TareaCron,
  resultado: { ok: boolean; error?: string | null },
  ahora: Date = new Date(),
): Promise<void> {
  try {
    const error = resultado.error ? resultado.error.slice(0, MAX_ERROR) : null;
    await prisma.cronEjecucion.upsert({
      where: { tarea },
      create: { tarea, ultimaEn: ahora, ok: resultado.ok, error },
      update: { ultimaEn: ahora, ok: resultado.ok, error },
    });
  } catch (err) {
    console.error("[Cron] No se pudo registrar la ejecución de la tarea:", tarea, err);
  }
}

export type MotivoAlerta = "sin_ejecucion" | "fallo" | "atrasada";

export type AlertaCron = {
  tarea: TareaCron;
  ruta: string;
  motivo: MotivoAlerta;
  /** ISO de la última ejecución registrada; `null` si no hay ninguna. */
  ultimaEn: string | null;
  error: string | null;
};

/**
 * Revisa las tres tareas contra su última ejecución y devuelve una alerta por
 * cada una que esté mal:
 *  - `sin_ejecucion`: no hay fila (nunca corrió, o la migración acaba de
 *    entrar);
 *  - `fallo`: la última ejecución terminó con error;
 *  - `atrasada`: la última correcta tiene más de `UMBRAL_ALERTA_HORAS`.
 * Si una tarea falló y además está atrasada, se informa el fallo: es la causa.
 */
export async function revisarTareas(
  prisma: ClienteCron,
  ahora: Date = new Date(),
): Promise<AlertaCron[]> {
  const filas = await prisma.cronEjecucion.findMany({
    where: { tarea: { in: [...TAREAS_CRON] } },
  });
  const porTarea = new Map(filas.map((fila) => [fila.tarea, fila]));
  const limite = ahora.getTime() - UMBRAL_ALERTA_HORAS * HORA_MS;
  const alertas: AlertaCron[] = [];

  for (const tarea of TAREAS_CRON) {
    const ruta = `/api/cron/${tarea}`;
    const fila = porTarea.get(tarea);
    if (!fila) {
      alertas.push({
        tarea,
        ruta,
        motivo: "sin_ejecucion",
        ultimaEn: null,
        error: null,
      });
      continue;
    }

    if (!fila.ok) {
      alertas.push({
        tarea,
        ruta,
        motivo: "fallo",
        ultimaEn: fila.ultimaEn.toISOString(),
        error: fila.error,
      });
    } else if (fila.ultimaEn.getTime() < limite) {
      alertas.push({
        tarea,
        ruta,
        motivo: "atrasada",
        ultimaEn: fila.ultimaEn.toISOString(),
        error: null,
      });
    }
  }

  return alertas;
}
