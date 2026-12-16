import type { RequestHandler } from "./$types";
import { db, dbSinPii } from "#lib/server/db.js";
import { isCronAuthorized } from "#lib/server/cronAuth.js";
import { correoConfigurado } from "#lib/server/correoResend.js";
import { enviarAvisoPurga } from "#lib/server/avisosPurga.js";
import { registrarEjecucion } from "#lib/server/cronEjecuciones.js";
import {
  type AvisoTope,
  avisarTope,
  corteDeRetencion,
  DIAS_AVISO_TOPE,
  DIAS_RETENCION_FOTOS,
  DIAS_RETENCION_MAXIMA,
  leerLotePurga,
  liberarAvisoTope,
  marcarAvisoTope,
  purgarFotosLote,
} from "#lib/server/purgaFotos.js";

/**
 * Tope de pasadas por corrida. Con el lote de defecto (100) son 10.000 filas
 * como máximo; el tope real es el presupuesto de tiempo. Lo que no quepa se
 * retoma en la corrida siguiente: la purga es idempotente, así que repetir no
 * cuesta más que volver a leer.
 */
const MAX_PASADAS = 100;
/**
 * Presupuesto de reloj. Una pasada son tres consultas (contar, leer, escribir);
 * con miles de filas conviene cortar antes del límite de la función y dejar el
 * resto al día siguiente, en lugar de terminar en un 504 sin respuesta.
 */
const PRESUPUESTO_MS = 25_000;
/**
 * Códigos de muestra en la respuesta. El código es la credencial pública del
 * comprobante: devolver la lista entera (hasta 10.000, uno por fila purgada) es
 * repartir llaves. Para diagnosticar bastan unos pocos junto a los contadores.
 */
const MAX_MUESTRA = 5;

/**
 * Límite de la invocación, por encima del presupuesto de reloj.
 *
 * El plan del proyecto en Vercel es Hobby, que admite hasta 300 s de duración
 * por función (y la usa por defecto con Fluid compute); se declaran 60 para que
 * una pasada que empiece al filo de los 25 s pueda terminar y devolver el JSON.
 * Sin declararlo, la función se corta con el límite por defecto y el cron muere
 * en 504 sin decir cuántas reservas quedaban, que es justo el dato que se mira
 * al día siguiente.
 */
export const config = { maxDuration: 60 };

/** Suelta las filas que reclama esta corrida, sin tocar una marca ajena. */
async function soltarReclamo(codigos: string[], reclamadoEn: Date): Promise<void> {
  try {
    await liberarAvisoTope(dbSinPii, codigos, reclamadoEn);
  } catch (err) {
    console.error(
      "[Cronjob Purga Fotos] No se pudo soltar el reclamo; se reintentará en la corrida siguiente:",
      err,
    );
  }
}

/**
 * Reclama todas las reservas del aviso con una escritura atómica y solo manda el
 * correo si las consiguió todas. Si otra corrida se solapó, no envía nada y
 * suelta lo poco que haya reclamado; si el envío falla, también suelta.
 */
async function reclamarYEnviarAviso(aviso: AvisoTope): Promise<boolean> {
  const reclamadoEn = new Date();
  let reclamadas: number;
  try {
    reclamadas = await marcarAvisoTope(dbSinPii, aviso.codigos, reclamadoEn);
  } catch (err) {
    console.error(
      "[Cronjob Purga Fotos] No se pudo reclamar el aviso; esta corrida no manda correo:",
      err,
    );
    return false;
  }
  if (reclamadas !== aviso.codigos.length) {
    console.warn(
      `[Cronjob Purga Fotos] Otra corrida está enviando el aviso (${reclamadas} de ${aviso.codigos.length} reserva(s) reclamadas); esta corrida no manda correo.`,
    );
    if (reclamadas > 0) await soltarReclamo(aviso.codigos, reclamadoEn);
    return false;
  }
  const enviado = await enviarAvisoPurga(aviso);
  if (!enviado) await soltarReclamo(aviso.codigos, reclamadoEn);
  return enviado;
}

/**
 * Purga diaria de las fotos del expediente (`vercel.json`).
 *
 * Cadencia: una sola corrida cada 24 h (06:00 UTC), la misma que Evertec exige
 * para la sonda P2P (un barrido al día). Con una pasada diaria la retención
 * efectiva de una reserva es de 90 a 91 días: se purga en la primera ejecución
 * posterior al corte, y lo que no cabe en esa ejecución se retoma a la siguiente.
 *
 * Autorización: `isCronAuthorized` (Bearer `$CRON_SECRET` y nada más; el token
 * del mostrador no dispara tareas programadas). No hay simulación por defecto:
 * un cron que solo contara no retendría nada. Para revisar el alcance sin
 * borrar, `?dryRun=true`.
 *
 * No toca el contrato del ERP: la purga escribe `NULL` en las mismas columnas
 * que el feed ya pide; el sync no cambia ni deja de servirlas.
 */
export const GET: RequestHandler = async ({ request, url }) => {
  if (!isCronAuthorized(request, url)) {
    return Response.json(
      { ok: false, error: "No autorizado para ejecutar la purga de fotos." },
      { status: 401 },
    );
  }

  try {
    const dryRunParam = url.searchParams.get("dryRun");
    const dryRun = dryRunParam === "true" || dryRunParam === "1";
    const lote = leerLotePurga(url.searchParams.get("lote"));
    const corte = corteDeRetencion();
    const limite = Date.now() + PRESUPUESTO_MS;
    // Aviso previo al tope: no borra nada, solo dice qué fotos se pierden pronto.
    const aviso = await avisarTope(dbSinPii, corte);
    // El correo (`enviarAvisoPurga`) lleva todas las reservas del aviso; el log y
    // la respuesta JSON, solo una muestra: el código es la credencial pública del
    // comprobante y la lista entera repartiría llaves en un JSON que se pega en
    // cualquier sitio.
    const muestraAviso = aviso.codigos.slice(0, MAX_MUESTRA);
    let avisoEnviado = false;
    if (aviso.total > 0) {
      console.warn(
        `[Cronjob Purga Fotos] ${aviso.total} reserva(s) entran en el tope de ${DIAS_RETENCION_MAXIMA} días en menos de ${DIAS_AVISO_TOPE} días y perderán las fotos (EN_CURSO sin devolución, o devolución posterior al corte de ${DIAS_RETENCION_FOTOS} días, incluida una fecha futura): ${muestraAviso.join(", ")}`,
      );
      // La simulación no manda correo: el mostrador recibiría un aviso de algo
      // que no va a pasar en esa corrida.
      if (!dryRun) {
        // Sin configuración no se reclama nada: el envío deja el aviso en el log
        // y la corrida siguiente lo reintenta igual.
        avisoEnviado = correoConfigurado()
          ? await reclamarYEnviarAviso(aviso)
          : await enviarAvisoPurga(aviso);
      }
    }

    let pasadas = 0;
    let pendientesIniciales = 0;
    let procesadas = 0;
    let purgadas = 0;
    let purgadasPorTope = 0;
    let restantes = 0;
    const muestra: string[] = [];

    while (pasadas < MAX_PASADAS) {
      // El reloj se mira también antes de empezar la pasada, no solo al
      // terminarla: si la anterior ya agotó el presupuesto (un lote grande y
      // lento, una base con carga), lanzar otra solo alarga la corrida hacia el
      // 504 y deja el JSON sin devolver. La primera pasada siempre entra, porque
      // el límite se acaba de calcular.
      if (pasadas > 0 && Date.now() > limite) break;

      const paso = await purgarFotosLote(dbSinPii, {
        corte,
        lote,
        aplicar: !dryRun,
      });

      if (pasadas === 0) pendientesIniciales = paso.pendientesAntes;
      pasadas += 1;
      procesadas += paso.procesadas;
      purgadas += paso.purgadas;
      purgadasPorTope += paso.purgadasPorTope;
      if (muestra.length < MAX_MUESTRA) {
        muestra.push(...paso.codigos.slice(0, MAX_MUESTRA - muestra.length));
      }
      restantes = paso.restantes;

      // En simulación basta una pasada: no se escribe nada y `restantes` ya
      // refleja la cola completa. En real se sigue hasta vaciar o agotar.
      if (dryRun || restantes === 0 || paso.purgadas === 0) break;
      if (Date.now() > limite) break;
    }

    if (purgadasPorTope > 0) {
      console.warn(
        `[Cronjob Purga Fotos] ${purgadasPorTope} reserva(s) cayeron solo por el tope de ${DIAS_RETENCION_MAXIMA} días (no por la retención de ${DIAS_RETENCION_FOTOS}): la foto puede ser la única forma de saber quién tiene el coche.`,
      );
    }

    if (!dryRun && restantes > 0) {
      console.warn(
        `[Cronjob Purga Fotos] Quedan ${restantes} reservas pendientes tras ${pasadas} pasada(s); se retoman en la corrida siguiente.`,
      );
    }

    await registrarEjecucion(db, "purgar-fotos", { ok: true });

    return Response.json({
      ok: true,
      timestamp: new Date().toISOString(),
      dias: DIAS_RETENCION_FOTOS,
      corte: corte.toISOString(),
      lote,
      dryRun,
      pasadas,
      pendientesIniciales,
      procesadas,
      purgadas,
      /** De las purgadas, las que solo cayeron por el tope de 365 días. */
      purgadasPorTope,
      restantes,
      completada: restantes === 0,
      /** Muestra, no listado: ver `MAX_MUESTRA`. */
      muestra,
      /** Reservas que solo caen por el tope y se purgarán en los próximos días. */
      avisoTope: aviso.total,
      muestraAviso,
      /** El proveedor aceptó el correo de aviso (siempre `false` en simulación). */
      avisoEnviado,
    });
  } catch (err) {
    console.error("[Cronjob Purga Fotos Error]:", err);
    await registrarEjecucion(db, "purgar-fotos", {
      ok: false,
      error: (err as Error).message,
    });
    return Response.json(
      { ok: false, error: (err as Error).message },
      { status: 500 },
    );
  }
};
