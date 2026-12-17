import type { RequestHandler } from './$types';
import { db } from '#lib/server/db.js';
import { verifySyncToken, isUserAdmin } from '#lib/server/adminAuth.js';
import { OPERATIONAL_STATUSES } from '#lib/server/syncEvents.js';
import { SIN_FOTOS_EXPEDIENTE } from '#lib/server/pii.js';
import {
  CODIGOS_ERROR,
  ENTIDAD_CUSTOMER,
  ENTIDAD_RESERVATION,
  conflictoDeCliente,
  conflictoDeDevolucion,
  conflictoDeReserva,
} from '#lib/server/syncContract.js';

/**
 * Página del respaldo `?pending=true`.
 *
 * Antes se pedían siempre las 50 reservas más antiguas sin sincronizar. Si esas
 * 50 se quedaban atascadas (alguna que el ERP no consigue importar), las nuevas
 * no se entregaban nunca: el ERP recibía una y otra vez la misma página vieja.
 * Ahora se entregan las más recientes primero, de modo que cada consulta
 * incluye lo recién creado, y el tamaño de página se puede ajustar.
 */
const DEFAULT_PENDING_LIMIT = 50;
const MAX_PENDING_LIMIT = 200;

function parsePendingLimit(raw: string | null): number | null {
  if (raw === null || raw.trim() === '') return DEFAULT_PENDING_LIMIT;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > MAX_PENDING_LIMIT) return null;
  return value;
}

/**
 * Ventana de `recent` en el panel. Diez filas bastan para la vista, pero el
 * preflight de certificación necesita que esa ventana contenga notificaciones de
 * Evertec: con la actividad del panel, diez movimientos cualesquiera la dejan
 * fuera en minutos y la comprobación se convierte en una lotería.
 *
 * Por eso `solo=webhook` filtra en servidor y el límite se puede subir, aunque
 * acotado: la respuesta sigue siendo pequeña y predecible.
 */
const DEFAULT_RECENT_LIMIT = 10;
const MAX_RECENT_LIMIT = 100;

function parseRecentLimit(raw: string | null): number | null {
  if (raw === null || raw.trim() === '') return DEFAULT_RECENT_LIMIT;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > MAX_RECENT_LIMIT) return null;
  return value;
}

/** Prefijo con el que el webhook de PlacetoPay/Evertec deja su línea en `SyncLog`. */
const PREFIJO_WEBHOOK = '[Webhook Evertec]';

/**
 * `returnedAt` es un instante, no una fecha de calendario: se exige el offset
 * explícito. Sin él, `new Date('2026-12-06T14:30')` se interpreta en la zona del
 * servidor (UTC en Vercel) y la devolución se desplaza cinco horas en silencio.
 */
const OFFSET_ISO = /(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Margen del reloj del mostrador: una devolución puede llegar unos minutos por
 * delante del reloj del servidor sin ser un error del dato. Más que eso es un
 * reloj adelantado y el ACK se puede reintentar.
 */
const MARGEN_RELOJ_DEVOLUCION_MS = 5 * 60 * 1000;

export const GET: RequestHandler = async ({ url, request, cookies }) => {
  // Verificación estricta de autorización para sincronización o panel administrativo
  if (!verifySyncToken(request) && !isUserAdmin(cookies)) {
    return Response.json(
      { ok: false, error: 'No autorizado. Se requiere token de sincronización o sesión administrativa.' },
      { status: 401 }
    );
  }

  try {
    const onlyPending = url.searchParams.get('pending') === 'true';
    const code = url.searchParams.get('code')?.trim();

    // Consulta específica de documentos/fotos de una reserva por código o ID
    if (code) {
      const reservation = await db.reservation.findFirst({
        where: {
          OR: [{ code }, { id: code }],
        },
        select: {
          id: true,
          code: true,
          status: true,
          docPhotoUrl: true,
          licensePhotoUrl: true,
          signatureDataUrl: true,
          createdAt: true,
          customer: {
            select: {
              fullName: true,
              docNumber: true,
              docType: true,
              license: true,
              phone: true,
              email: true,
            },
          },
        },
      });

      if (!reservation) {
        return Response.json({ ok: false, error: 'Reserva no encontrada.' }, { status: 404 });
      }

      return Response.json({
        ok: true,
        // Esta es la única ruta del feed que sirve las fotos del expediente.
        // Viajan cifradas en la base; el `select` las pide y la extensión de
        // Prisma las descifra antes de responder. Con fotos dentro del tope
        // (`MAX_DATA_URL_CHARS`) la respuesta cabe bajo el límite de 4,5 MB
        // de Vercel; una fila con fotos heredadas de 2 MB por foto puede
        // superarlo.
        reservation,
      });
    }

    // Si la aplicación de escritorio solicita las reservas pendientes
    if (onlyPending) {
      const limit = parsePendingLimit(url.searchParams.get('limit'));
      if (limit === null) {
        return Response.json(
          {
            ok: false,
            error: `Límite inválido: \`limit\` debe ser un entero entre 1 y ${MAX_PENDING_LIMIT}.`,
          },
          { status: 400 }
        );
      }

      const rows = await db.reservation.findMany({
        where: {
          synced: false,
          status: { in: [...OPERATIONAL_STATUSES] },
        },
        include: {
          vehicle: true,
          payment: true,
          customer: true,
        },
        // La marca del aviso de purga es interna de la web: el ERP no la usa y
        // el contrato del respaldo no cambia. Las fotos del expediente tampoco
        // viajan aquí: la página puede llegar a 50 reservas y el ERP las pide
        // por `?code=<código>`.
        omit: { avisoTopeEn: true, ...SIN_FOTOS_EXPEDIENTE },
        // Más recientes primero: una reserva atascada no puede tapar a las que
        // se crean después. `id` desempata para que la página sea estable.
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
      });

      // Una fila de más solo sirve para saber si queda respaldo pendiente.
      const hasMore = rows.length > limit;
      const pendingReservations = hasMore ? rows.slice(0, limit) : rows;

      return Response.json({
        ok: true,
        count: pendingReservations.length,
        hasMore,
        reservations: pendingReservations,
      });
    }

    // La ventana de `recent` se valida antes de contar: un parámetro inválido
    // debe responder 400 sin gastar las tres consultas de contadores.
    const recentLimit = parseRecentLimit(url.searchParams.get('recent'));
    if (recentLimit === null) {
      return Response.json(
        {
          ok: false,
          error: `Límite inválido: \`recent\` debe ser un entero entre 1 y ${MAX_RECENT_LIMIT}.`,
        },
        { status: 400 }
      );
    }

    // `solo=webhook` acota la ventana a las notificaciones de Evertec. Un valor
    // desconocido se rechaza en vez de ignorarse: si un cliente escribiera
    // `solo=webhooks`, ignorarlo devolvería la ventana sin filtrar y quien la
    // leyera creería que no hay notificación cuando puede haberla.
    const solo = url.searchParams.get('solo');
    if (solo !== null && solo !== 'webhook') {
      return Response.json(
        { ok: false, error: '`solo` solo admite el valor `webhook`.' },
        { status: 400 }
      );
    }
    const soloWebhook = solo === 'webhook';

    // Dashboard y contadores de sincronización
    const [pending, synced, failed] = await Promise.all([
      db.syncLog.count({ where: { status: 'PENDING' } }),
      db.syncLog.count({ where: { status: 'SYNCED' } }),
      db.syncLog.count({ where: { status: 'FAILED' } }),
    ]);

    const recent = await db.syncLog.findMany({
      // `startsWith` se traduce en `LIKE '[Webhook Evertec]%'`. El prefijo lo
      // escriben las dos ramas del webhook de `api/webhooks/placetopay`, así que
      // el filtro no depende del caso ni de acentos del resto del mensaje. No hay
      // índice sobre `message`, pero el `take` acota las filas y la tabla es
      // pequeña: si creciera, el índice a añadir sería sobre `createdAt`, que ya
      // usa este `orderBy`.
      ...(soloWebhook ? { where: { message: { startsWith: PREFIJO_WEBHOOK } } } : {}),
      orderBy: { createdAt: 'desc' },
      take: recentLimit,
    });

    const [reservationsSynced, reservationsTotal, customersCount] = await Promise.all([
      db.reservation.count({ where: { synced: true } }),
      db.reservation.count(),
      db.customer.count(),
    ]);

    return Response.json({
      ok: true,
      desktopApp: {
        name: 'Dinamo Rent ERP — Mostrador',
        version: '1.4.2',
        status: 'CONECTADO',
        lastHeartbeat: new Date().toISOString(),
        database: 'Firebird SQL Embedded (Mostrador Cartagena)',
      },
      counters: {
        total: pending + synced + failed,
        pending,
        synced,
        failed,
        reservationsSynced,
        reservationsTotal,
        customersCount,
      },
      recent,
    });
  } catch (e) {
    console.error('[sync error]:', e);
    return Response.json({ ok: false, error: "Error interno del servidor. Intenta de nuevo." }, { status: 500 });
  }
};

export const POST: RequestHandler = async ({ request, cookies }) => {
  // Verificación estricta de autorización para sincronización o panel administrativo
  if (!verifySyncToken(request) && !isUserAdmin(cookies)) {
    return Response.json(
      { ok: false, error: 'No autorizado. Se requiere token de sincronización o sesión administrativa.' },
      { status: 401 }
    );
  }

  try {
    const b = await request.json().catch(() => ({}));
    const {
      entityId,
      entity,
      desktopRef: providedRef,
      desktopCustomerId,
      returnedAt,
    } = b || {};

    if (entityId && entity) {
      const desktopRef = (providedRef || '').trim() || `DESK-${Math.floor(100000 + Math.random() * 900000)}`;

      // `Number('abc')` es NaN y Firebird no lo acepta: se valida antes de escribir.
      const idClienteMostrador =
        desktopCustomerId === undefined || desktopCustomerId === null || desktopCustomerId === ''
          ? null
          : Number(desktopCustomerId);
      if (
        idClienteMostrador !== null &&
        (!Number.isInteger(idClienteMostrador) || idClienteMostrador <= 0)
      ) {
        return Response.json(
          { ok: false, error: '`desktopCustomerId` debe ser un entero positivo.' },
          { status: 400 }
        );
      }

      if (entity === ENTIDAD_RESERVATION) {
        const res = await db.reservation.findUnique({
          where: { id: entityId },
          // El ACK solo lee `id`, `code`, `desktopRef` y `customerId`: sin el
          // `omit`, la extensión descifraba hasta 6 MB de fotos por reserva
          // aceptada (tres data URLs heredadas de 2 MB) para no usarlas.
          omit: SIN_FOTOS_EXPEDIENTE,
          include: { customer: true },
        });

        if (!res) {
          return Response.json({ ok: false, error: 'Reserva no encontrada' }, { status: 404 });
        }

        // En un reintento solo se repara un vínculo vacío: si el cliente ya tiene
        // un id (el mismo u otro), no se toca ni se deja una fila de bitácora.
        const repararVinculoCliente = async () => {
          if (idClienteMostrador === null || !res.customerId) return;
          const cliente = await db.customer.findUnique({
            where: { id: res.customerId },
            select: { id: true, desktopId: true },
          });
          if (cliente && cliente.desktopId === null) {
            await db.customer.update({
              where: { id: res.customerId },
              data: {
                desktopId: idClienteMostrador,
                syncedWithDesktop: true,
              },
            });
          }
        };

        // El ACK confirma un vínculo, no lo reasigna. Si la reserva ya está
        // ligada a un contrato del mostrador, un ACK tardío con otro
        // `desktopRef` la movería a un contrato ajeno sin que nadie lo note
        // (y el mostrador seguiría facturando contra el suyo). Se rechaza y
        // queda el rastro en `SyncLog` para poder revisarlo a mano.
        const refActual = (res.desktopRef ?? '').trim();
        if (refActual && refActual !== desktopRef) {
          await db.syncLog.create({
            data: {
              entity: 'RESERVATION',
              entityId,
              action: 'UPDATE',
              status: 'FAILED',
              message: `ACK rechazado para ${res.code}: ya estaba vinculada a ${refActual} y llegó ${desktopRef}`,
            },
          });
          return Response.json(
            conflictoDeReserva(
              `La reserva ${res.code} ya está vinculada a ${refActual}. El ACK con ${desktopRef} no se aplicó.`,
              refActual,
              desktopRef
            ),
            { status: 409 }
          );
        }

        // Devolución real reportada por el ERP. Se valida después del vínculo:
        // un 409 de `desktopRef` no debe dejar además una devolución a medias.
        let devueltoAt: Date | null = null;
        if (returnedAt !== undefined && returnedAt !== null) {
          const instante =
            typeof returnedAt === 'string' ? Date.parse(returnedAt) : Number.NaN;
          // Un solo rechazo para todo lo que no sea un instante con offset: el
          // ERP corrige el campo igual en los dos casos.
          if (
            typeof returnedAt !== 'string' ||
            !OFFSET_ISO.test(returnedAt) ||
            Number.isNaN(instante)
          ) {
            return Response.json(
              {
                ok: false,
                error:
                  '`returnedAt` debe ser una fecha ISO-8601 con offset (`Z` o `±HH:MM`).',
                codigo: CODIGOS_ERROR.DEVOLUCION_INVALIDA,
              },
              { status: 400 }
            );
          }

          // Una devolución anterior al inicio del alquiler es un dato imposible:
          // si se guardara, el reloj de la purga quedaría antes de la entrega.
          if (instante < res.pickupDate.getTime()) {
            return Response.json(
              {
                ok: false,
                error: '`returnedAt` es anterior a la fecha de entrega de la reserva.',
                codigo: CODIGOS_ERROR.DEVOLUCION_INVALIDA,
              },
              { status: 400 }
            );
          }

          // El reloj del mostrador puede ir unos minutos adelantado: se pide
          // reintento en vez de guardar una devolución futura.
          if (instante > Date.now() + MARGEN_RELOJ_DEVOLUCION_MS) {
            return Response.json(
              {
                ok: false,
                error: '`returnedAt` está en el futuro; revisa el reloj del mostrador.',
                codigo: CODIGOS_ERROR.DEVOLUCION_EN_FUTURO,
              },
              { status: 400 }
            );
          }

          const devolucionGuardada = res.returnedAt ? res.returnedAt.getTime() : null;
          if (devolucionGuardada !== null && devolucionGuardada !== instante) {
            const instanteGuardado = new Date(devolucionGuardada).toISOString();
            await db.syncLog.create({
              data: {
                entity: 'RESERVATION',
                entityId,
                action: 'UPDATE',
                status: 'FAILED',
                message: `ACK rechazado para ${res.code}: la devolución ya estaba registrada en ${instanteGuardado} y llegó ${new Date(instante).toISOString()}`,
              },
            });
            return Response.json(
              conflictoDeDevolucion(
                `La devolución de ${res.code} ya estaba registrada. Un ACK no la corrige.`,
                desktopRef,
                instanteGuardado,
                new Date(instante).toISOString()
              ),
              { status: 409 }
            );
          }

          devueltoAt = new Date(instante);
        }

        // Reintento del poller: la misma devolución ya está escrita en la reserva.
        // No se reescribe ni se deja una línea de bitácora cada 30 s; solo se
        // repara el vínculo vacío del cliente.
        if (
          res.synced &&
          res.returnedAt &&
          devueltoAt &&
          res.returnedAt.getTime() === devueltoAt.getTime()
        ) {
          await repararVinculoCliente();
          return Response.json({
            ok: true,
            message: 'Devolución ya aplicada',
            desktopRef,
            desktopCustomerId: idClienteMostrador,
            returnedAt: res.returnedAt.toISOString(),
          });
        }

        // Reintento de un ACK ya aplicado sin devolución nueva: no se reescribe la
        // reserva ni se duplica su línea de bitácora; solo se repara el vínculo
        // vacío del cliente. Si llega una devolución que aún no consta, sigue
        // adelante para guardarla y registrar la sincronización.
        const yaSincronizada =
          res.synced && refActual === desktopRef && !(devueltoAt && !res.returnedAt);

        if (yaSincronizada) {
          await repararVinculoCliente();
          return Response.json({
            ok: true,
            message: 'Reserva ya sincronizada',
            desktopRef,
            desktopCustomerId: idClienteMostrador,
            returnedAt: res.returnedAt?.toISOString() ?? null,
          });
        }

        await db.reservation.update({
          where: { id: entityId },
          data: {
            synced: true,
            syncedAt: new Date(),
            desktopRef,
            // La primera devolución gana; el 409 inmutable ya cubrió el resto.
            ...(devueltoAt && !res.returnedAt ? { returnedAt: devueltoAt } : {}),
          },
        });

        // Si el software de escritorio envió el id_cliente de Firebird, vincular al
        // cliente maestro. Mismo criterio que en el ACK de CUSTOMER: un cliente ya
        // ligado a otro id no se reasigna en silencio; la reserva sí se confirma
        // (su vínculo es el suyo) pero el choque queda como fila FAILED.
        if (idClienteMostrador !== null && res.customerId) {
          const cliente = await db.customer.findUnique({
            where: { id: res.customerId },
            select: { id: true, desktopId: true },
          });

          if (cliente && cliente.desktopId !== null && cliente.desktopId !== idClienteMostrador) {
            await db.syncLog.create({
              data: {
                entity: 'CUSTOMER',
                entityId: res.customerId,
                action: 'UPDATE',
                status: 'FAILED',
                // Los mensajes de `SyncLog` van en texto plano a la base: el
                // cliente se nombra por su id interno (y por el id de Firebird),
                // nunca por el documento, que anularía el cifrado de la fila.
                message: `ACK rechazado para el cliente web ${res.customerId}: ya estaba vinculado a ${cliente.desktopId} y llegó ${idClienteMostrador} (reserva ${res.code})`,
              },
            });
          } else if (cliente && cliente.desktopId === null) {
            await db.customer.update({
              where: { id: res.customerId },
              data: {
                desktopId: idClienteMostrador,
                syncedWithDesktop: true,
              },
            });
          }
        }

        await db.syncLog.create({
          data: {
            entity: 'RESERVATION',
            entityId,
            action: 'UPDATE',
            status: 'SYNCED',
            message: `Reserva ${res.code} sincronizada con contrato Firebird ${desktopRef}${idClienteMostrador !== null ? ` (Cliente ID: ${idClienteMostrador})` : ''}${devueltoAt ? ` (devolución ${devueltoAt.toISOString()})` : ''}`,
            syncedAt: new Date(),
          },
        });

        return Response.json({
          ok: true,
          message: 'Sincronizado con software de escritorio',
          desktopRef,
          desktopCustomerId: idClienteMostrador,
          // Eco del instante guardado: es la comprobación de que la web ya
          // entiende el campo. Un ERP nuevo contra esta respuesta borra su fila.
          returnedAt: (devueltoAt ?? res.returnedAt)?.toISOString() ?? null,
        });
      }

      if (entity === ENTIDAD_CUSTOMER) {
        if (idClienteMostrador !== null) {
          const cliente = await db.customer.findUnique({
            where: { id: entityId },
            select: { id: true, desktopId: true },
          });

          if (!cliente) {
            return Response.json({ ok: false, error: 'Cliente no encontrado' }, { status: 404 });
          }

          // Igual que en la reserva: el ACK confirma el vínculo del cliente
          // maestro, no lo reasigna. Un ACK tardío con otro id de Firebird
          // apuntaría todas sus reservas web a un cliente ajeno del mostrador.
          if (cliente.desktopId !== null && cliente.desktopId !== idClienteMostrador) {
            await db.syncLog.create({
              data: {
                entity: 'CUSTOMER',
                entityId,
                action: 'UPDATE',
                status: 'FAILED',
                message: `ACK rechazado para el cliente web ${entityId}: ya estaba vinculado a ${cliente.desktopId} y llegó ${idClienteMostrador}`,
              },
            });
            return Response.json(
              conflictoDeCliente(
                `El cliente web ${entityId} ya está vinculado a ${cliente.desktopId}. El ACK con ${idClienteMostrador} no se aplicó.`,
                cliente.desktopId,
                idClienteMostrador
              ),
              { status: 409 }
            );
          }

          await db.customer.update({
            where: { id: entityId },
            data: {
              desktopId: idClienteMostrador,
              syncedWithDesktop: true,
            },
          });

          await db.syncLog.create({
            data: {
              entity: 'CUSTOMER',
              entityId,
              action: 'UPDATE',
              status: 'SYNCED',
              message: `Cliente web ${entityId} vinculado al cliente Firebird ${idClienteMostrador}`,
              syncedAt: new Date(),
            },
          });

          return Response.json({
            ok: true,
            message: 'Cliente sincronizado con mostrador',
            desktopCustomerId: idClienteMostrador,
          });
        }
      }
    }

    return Response.json({ ok: false, error: 'Faltan parámetros entity o entityId' }, { status: 400 });
  } catch (e) {
    console.error('[sync error]:', e);
    return Response.json({ ok: false, error: "Error interno del servidor. Intenta de nuevo." }, { status: 500 });
  }
};
