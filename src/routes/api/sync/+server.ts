import type { RequestHandler } from './$types';
import { db } from '#lib/server/db.js';
import { verifySyncToken, isUserAdmin } from '#lib/server/adminAuth.js';
import { OPERATIONAL_STATUSES } from '#lib/server/syncEvents.js';
import {
  ENTIDAD_CUSTOMER,
  ENTIDAD_RESERVATION,
  conflictoDeCliente,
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

    // Dashboard y contadores de sincronización
    const [pending, synced, failed] = await Promise.all([
      db.syncLog.count({ where: { status: 'PENDING' } }),
      db.syncLog.count({ where: { status: 'SYNCED' } }),
      db.syncLog.count({ where: { status: 'FAILED' } }),
    ]);

    const recent = await db.syncLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: 10,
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
          include: { customer: true },
        });

        if (!res) {
          return Response.json({ ok: false, error: 'Reserva no encontrada' }, { status: 404 });
        }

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

        await db.reservation.update({
          where: { id: entityId },
          data: {
            synced: true,
            syncedAt: new Date(),
            desktopRef,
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
          } else if (cliente) {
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
            message: `Reserva ${res.code} sincronizada con contrato Firebird ${desktopRef}${idClienteMostrador !== null ? ` (Cliente ID: ${idClienteMostrador})` : ''}`,
            syncedAt: new Date(),
          },
        });

        return Response.json({
          ok: true,
          message: 'Sincronizado con software de escritorio',
          desktopRef,
          desktopCustomerId: idClienteMostrador,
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
