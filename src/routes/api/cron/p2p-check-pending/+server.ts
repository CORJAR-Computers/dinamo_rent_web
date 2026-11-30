import type { RequestHandler } from './$types';
import { db } from '#lib/server/db.js';
import { isTokenExpired, queryPaymentSession } from '#lib/server/placetopay.js';
import { bumpSyncRevision } from '#lib/server/syncEvents.js';
import { isCronAuthorized } from '#lib/server/cronAuth.js';

/** Pagos PENDIENTE que se consultan contra la pasarela en cada corrida. */
const PENDING_BATCH_SIZE = 200;
/**
 * Tiempo maximo que una corrida dedica a las consultas de la pasarela. Cada
 * pago cuesta un `QuerySession` (HTTP) mas su transaccion; con el limite de
 * ejecucion de la funcion, un backlog grande no cabria. Se corta aqui y lo
 * que quede se retoma en el barrido siguiente, en vez de terminar en un 504
 * que no habria conciliado nada.
 */
const PENDING_TIME_BUDGET_MS = 45_000;

/**
 * Tarea Programada / Sonda de Contingencia (Cronjob)
 * Guía de Certificación Evertec WC (Sección 3.4):
 * "Se encarga de consumir el método QuerySession sobre las transacciones
 *  que quedaron en estado PENDIENTE en la base de datos."
 * Frecuencia: un unico barrido cada 24 h (`vercel.json` -> `0 8 * * *`, 03:00
 * Colombia). Segun la certificacion de Evertec, la URL de Notificacion es el
 * mecanismo principal de actualizacion de estados; esta sonda queda como
 * contingencia para lo que siga PENDIENTE, no como sondeo recurrente.
 */
export const GET: RequestHandler = async ({ request, url }) => {
  try {
    // Control de seguridad de la sonda: **siempre** hay que autorizar.
    // Vía principal: `Authorization: Bearer $CRON_SECRET` (Vercel Cron la añade
    // sola cuando existe en el proyecto); `DESKTOP_SYNC_TOKEN` sigue valiendo
    // para el mostrador. El detalle está en `isCronAuthorized`.
    if (!isCronAuthorized(request, url)) {
      return Response.json(
        { ok: false, error: 'No autorizado para ejecutar la sonda.' },
        { status: 401 }
      );
    }
    // 1.b Vigencia de los tokens de garantía.
    //
    // Antes, un token con `tokenValidUntil` vencido solo se marcaba EXPIRADO
    // cuando alguien intentaba cobrar (ver /api/payments/collect). Si la
    // reserva se cerraba sin cargos, el panel seguía mostrando la tarjeta como
    // activa indefinidamente. La sonda diaria cierra esa brecha: la vigencia es
    // un dato de la pasarela, no un veredicto del emisor, así que aquí no se
    // llama a la pasarela ni se invalida nada; solo se actualiza el estado y se
    // deja el rastro en SyncLog para que el ERP lo replique.
    const tokenCandidates = await db.payment.findMany({
      where: {
        token: { not: null },
        tokenValidUntil: { not: null },
        NOT: { tokenStatus: { in: ['EXPIRADO', 'CANCELADO'] } },
      },
      include: { reservation: true },
      orderBy: { tokenValidUntil: 'asc' },
      // Los ya marcados quedan fuera de la consulta, así que una corrida
      // siguiente retoma los que excedan este lote.
      take: 200,
    });

    const expiredTokens: Array<{ code: string; tokenValidUntil: string }> = [];
    const expirationErrors: Array<{ code: string; error: string }> = [];

    for (const payment of tokenCandidates) {
      if (!isTokenExpired(payment.tokenValidUntil)) continue;

      try {
        await db.$transaction(async (txn) => {
          await txn.payment.update({
            where: { id: payment.id },
            data: {
              tokenStatus: 'EXPIRADO',
              p2pStatusMessage: `Token vencido el ${payment.tokenValidUntil}: requiere re-tokenización`,
            },
          });

          await txn.syncLog.create({
            data: {
              entity: 'PAYMENT',
              entityId: payment.id,
              action: 'UPDATE',
              status: 'PENDING',
              message: `[Token] Token de garantía marcado EXPIRADO para reserva ${payment.reservation.code}: venció el ${payment.tokenValidUntil}`,
              payload: {
                reservationCode: payment.reservation.code,
                tokenValidUntil: payment.tokenValidUntil,
                tokenStatus: 'EXPIRADO',
                gatewayCalled: false,
                purpose: 'EXPIRACION',
                source: 'CRON',
              },
            },
          });

          // Fase A: un token muerto también es un evento del feed. Sin esto el
          // ERP seguiría con el token anterior (ACTIVO) hasta intentar cobrar.
          // La revisión se toma en la MISMA transacción que el cambio de estado.
          await bumpSyncRevision(txn, payment.reservationId);
        });

        expiredTokens.push({
          code: payment.reservation.code,
          tokenValidUntil: String(payment.tokenValidUntil),
        });
      } catch (e) {
        expirationErrors.push({
          code: payment.reservation.code,
          error: (e as Error).message,
        });
      }
    }

    // Buscar pagos con estado PENDIENTE que tengan un p2pRequestId registrado.
    // El barrido es diario: el lote es amplio para poder drenar un backlog
    // real en una sola corrida.
    //
    // Orden determinista, más viejo primero y `id` como desempate. Sin
    // `orderBy` el motor devuelve las filas en el orden que le convenga, así
    // que al cortar por presupuesto el diferido cambiaría de una corrida a
    // otra y podría dejar fuera a los mismos pagos de forma arbitraria.
    const pendingPayments = await db.payment.findMany({
      where: {
        status: 'PENDIENTE',
        p2pRequestId: { not: null },
      },
      include: { reservation: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: PENDING_BATCH_SIZE,
    });

    const results = [];
    // Se corta aqui si la pasarela responde lento y lo que falte se retoma en
    // el barrido siguiente.
    const limiteBarrido = Date.now() + PENDING_TIME_BUDGET_MS;

    for (const payment of pendingPayments) {
      if (!payment.p2pRequestId) continue;
      if (Date.now() > limiteBarrido) break;

      try {
        const query = await queryPaymentSession(payment.p2pRequestId);

        if (query.status !== 'PENDING') {
          const newStatus = query.status === 'APPROVED' ? 'APROBADO' : 'RECHAZADO';

          await db.$transaction(async (txn) => {
            await txn.payment.update({
              where: { id: payment.id },
              data: {
                status: newStatus,
                p2pSessionStatus: query.status,
                p2pStatusMessage: query.message,
                cardBrand: query.cardBrand || payment.cardBrand,
                cardLast4: query.cardLast4 || payment.cardLast4,
                transactionId: query.authorization || payment.transactionId,
                token: query.token || payment.token,
                tokenStatus: query.tokenStatus || (query.token ? 'ACTIVO' : payment.tokenStatus),
                tokenValidUntil: query.tokenValidUntil || payment.tokenValidUntil,
                tokenFranchise: query.tokenFranchise || query.cardBrand || payment.tokenFranchise,
              },
            });

            // Fase A: si la sonda trajo un token o aprobó el pago, la reserva entra
            // al feed con revisión nueva, tomada en la misma transacción.
            if (newStatus === 'APROBADO' || query.token || payment.token) {
              await bumpSyncRevision(txn, payment.reservationId);
            }

            if (newStatus === 'APROBADO') {
              await txn.reservation.update({
                where: { id: payment.reservationId },
                data: { status: 'PAGADA' },
              });

              await txn.syncLog.create({
                data: {
                  entity: 'PAYMENT',
                  entityId: payment.id,
                  action: 'UPDATE',
                  status: 'PENDING',
                  message: `[Sonda/Cronjob Evertec] Pago resuelto como ${newStatus} para ${payment.reservation.code}`,
                },
              });
            }
          });

          results.push({
            code: payment.reservation.code,
            requestId: payment.p2pRequestId,
            previousStatus: 'PENDIENTE',
            newStatus,
          });
        } else {
          results.push({
            code: payment.reservation.code,
            requestId: payment.p2pRequestId,
            status: 'Aún en PENDIENTE en pasarela',
          });
        }
      } catch (e) {
        results.push({
          code: payment.reservation.code,
          requestId: payment.p2pRequestId,
          error: (e as Error).message,
        });
      }
    }

    return Response.json({
      ok: true,
      timestamp: new Date().toISOString(),
      // Una entrada por pago consultado, asi que es tambien el procesado.
      processedCount: results.length,
      // Lo que no cupo en el presupuesto de esta corrida (normalmente 0).
      deferredCount: pendingPayments.length - results.length,
      expiredTokenCount: expiredTokens.length,
      expiredTokens,
      ...(expirationErrors.length > 0 ? { expirationErrors } : {}),
      results,
    });
  } catch (err) {
    console.error('[Cronjob P2P Error]:', err);
    return Response.json({ ok: false, error: (err as Error).message }, { status: 500 });
  }
};
