import type { Prisma } from '#generated/client.js';

/**
 * Dominio del feed de sincronización Web → ERP (Fase A del plan Web ↔ ERP).
 *
 * `Reservation.syncRevision` no es un contador por fila: si lo fuera, dos
 * reservas podrían compartir número y el cursor `?since=N` del mostrador
 * perdería una de ellas. El número sale de la secuencia
 * `reservation_sync_revision_seq`, así que es global y estrictamente creciente,
 * que es lo que el ERP necesita para seguir el feed sin huecos ni duplicados.
 *
 * La secuencia la crea la migración `20261128120000_sync_revision_cursor`.
 */
export type SyncRevisionClient = Pick<Prisma.TransactionClient, '$queryRaw'>;

/** Transacción capaz de mover la revisión de una reserva. */
export type SyncTransaction = Pick<Prisma.TransactionClient, '$queryRaw' | 'reservation'>;

/**
 * Estados que el mostrador opera. Solo estas reservas son eventos del feed (y
 * las únicas que devuelve `GET /api/sync?pending=true`): una reserva cerrada o
 * cancelada no se importa ni se actualiza en el ERP.
 */
export const OPERATIONAL_STATUSES = ['CONFIRMADA', 'PAGADA', 'PENDIENTE'] as const;

/**
 * Estados que viajan en el feed incremental.
 *
 * Son los operativos más `CANCELADA`: una cancelación también es un cambio que
 * el mostrador necesita ver, porque tiene la reserva local viva. Sin ella en el
 * feed, el ERP se queda con una reserva que la web ya anuló y el operador cobra
 * o entrega un vehículo por algo cancelado.
 *
 * `GET /api/sync?pending=true` sigue usando `OPERATIONAL_STATUSES`: el respaldo
 * solo entrega lo que falta importar, y una cancelación no se importa.
 */
export const SYNC_EVENT_STATUSES = [...OPERATIONAL_STATUSES, 'CANCELADA'] as const;

/**
 * Reserva el siguiente número de revisión global.
 *
 * Se llama siempre dentro de la transacción que escribe el cambio, para que
 * token y evento existan juntos o no exista ninguno de los dos.
 *
 * Si la secuencia no devuelve número se lanza: escribir una revisión 0 la
 * dejaría por detrás de cualquier cursor ya guardado, así que el evento sería
 * invisible para el mostrador para siempre. Mejor abortar la transacción y que
 * el reintento lo repita.
 */
export async function nextSyncRevision(txn: SyncRevisionClient): Promise<number> {
	const rows = await txn.$queryRaw<Array<{ revision: number }>>`
		SELECT nextval('reservation_sync_revision_seq')::int AS revision
	`;
	const revision = rows[0]?.revision;
	if (typeof revision !== 'number') {
		throw new Error('No se pudo obtener la siguiente revisión de sincronización');
	}
	return revision;
}

/**
 * Marca una reserva como cambiada para el feed, dentro de la transacción que ya
 * está escribiendo el cambio (token, estado del pago, expiración…). Si la
 * transacción se revierte, la revisión no avanza y el ERP no ve un evento de un
 * cambio que no ocurrió.
 */
export async function bumpSyncRevision(
	txn: SyncTransaction,
	reservationId: string
): Promise<void> {
	const syncRevision = await nextSyncRevision(txn);
	await txn.reservation.update({ where: { id: reservationId }, data: { syncRevision } });
}
