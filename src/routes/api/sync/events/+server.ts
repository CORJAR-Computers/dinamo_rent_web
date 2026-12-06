import type { RequestHandler } from './$types';
import { db } from '#lib/server/db.js';
import { verifySyncToken, isUserAdmin } from '#lib/server/adminAuth.js';
import { SYNC_EVENT_STATUSES } from '#lib/server/syncEvents.js';
import { registrarFalloFeed } from '#lib/server/feedHealth.js';
import { descifrarImagenesReserva } from '#lib/server/pii.js';

/**
 * GET /api/sync/events?since=<revisión>&limit=<n>
 *
 * Feed incremental para el ERP del mostrador (Fase A del plan Web ↔ ERP).
 * El mostrador está detrás de NAT, así que la web no puede empujarle nada: el
 * ERP guarda el cursor `nextSince` y pregunta "¿qué hay nuevo desde aquí?".
 *
 * Sustituye a `GET /api/sync?pending=true`, que se conserva para los ERP que
 * aún no conocen este feed: aquel entrega lo no sincronizado una vez y no
 * informa de cambios posteriores (token renovado, token muerto).
 *
 * La credencial es la misma del resto de `/api/sync` (`DESKTOP_SYNC_TOKEN`).
 * Cada reserva trae su `payment` completo, incluido el token de garantía, para
 * que el mostrador pueda cobrar sin volver a consultar la reserva.
 */
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

/** Cursor del cliente: ausente equivale a 0 (pasada completa de referencia). */
function parseCursor(raw: string | null): number | null {
	if (raw === null || raw.trim() === '') return 0;
	const value = Number(raw);
	if (!Number.isInteger(value) || value < 0) return null;
	return value;
}

export const GET: RequestHandler = async ({ url, request, cookies }) => {
	if (!verifySyncToken(request) && !isUserAdmin(cookies)) {
		return Response.json(
			{
				ok: false,
				error: 'No autorizado. Se requiere token de sincronización o sesión administrativa.',
			},
			{ status: 401 }
		);
	}

	const since = parseCursor(url.searchParams.get('since'));
	if (since === null) {
		return Response.json(
			{ ok: false, error: 'Cursor inválido: `since` debe ser un entero mayor o igual que 0.' },
			{ status: 400 }
		);
	}

	const limitRaw = url.searchParams.get('limit');
	const limit = limitRaw === null || limitRaw.trim() === '' ? DEFAULT_LIMIT : Number(limitRaw);
	if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
		return Response.json(
			{
				ok: false,
				error: `Límite inválido: \`limit\` debe ser un entero entre 1 y ${MAX_LIMIT}.`,
			},
			{ status: 400 }
		);
	}

	try {
		const rows = await db.reservation.findMany({
			where: {
				syncRevision: { gt: since },
				// Operativas y canceladas: la cancelación también es un evento, porque
				// el mostrador tiene la reserva local viva y hay que anularla allá.
				status: { in: [...SYNC_EVENT_STATUSES] },
			},
			select: {
				id: true,
				code: true,
				status: true,
				days: true,
				baseAmount: true,
				extrasAmount: true,
				insuranceAmount: true,
				blockingAmount: true,
				totalAmount: true,
				pickupDate: true,
				returnDate: true,
				pickupTime: true,
				returnTime: true,
				pickupLocation: true,
				returnLocation: true,
				insurancePlan: true,
				extras: true,
				signatureDataUrl: true,
				docPhotoUrl: true,
				licensePhotoUrl: true,
				notes: true,
				synced: true,
				syncedAt: true,
				desktopRef: true,
				syncRevision: true,
				createdAt: true,
				vehicle: {
					select: { id: true, name: true, plate: true, image: true },
				},
				customer: {
					select: {
						id: true,
						docType: true,
						docNumber: true,
						names: true,
						lastnames: true,
						fullName: true,
						email: true,
						phone: true,
						license: true,
						hotel: true,
						desktopId: true,
					},
				},
				payment: {
					select: {
						status: true,
						amount: true,
						installments: true,
						transactionId: true,
						cardBrand: true,
						cardLast4: true,
						token: true,
						tokenStatus: true,
						tokenValidUntil: true,
						tokenFranchise: true,
					},
				},
			},
			// La revisión es única: el orden ya es total.
			orderBy: { syncRevision: 'asc' },
			take: limit + 1,
		});

		// Una fila de más solo sirve para saber si quedan eventos: la página
		// devuelve como máximo `limit`.
		const hasMore = rows.length > limit;
		const reservations = hasMore ? rows.slice(0, limit) : rows;
		const nextSince =
			reservations.length > 0 ? reservations[reservations.length - 1].syncRevision : since;

		return Response.json({
			ok: true,
			since,
			nextSince,
			hasMore,
			count: reservations.length,
			// Las fotos se guardan cifradas; el ERP las necesita en claro y esta es
			// la ruta que las sirve. El resto de lecturas no las descifra.
			reservations: reservations.map(descifrarImagenesReserva),
		});
	} catch (e) {
		console.error('[sync/events error]:', e);
		// Deja rastro para poder detectar un feed roto durante días: como mucho
		// una fila por hora, y la comprobación diaria cierra el episodio.
		await registrarFalloFeed({ error: (e as Error)?.message ?? String(e), since, limit });
		return Response.json(
			{ ok: false, error: 'Error interno del servidor. Intenta de nuevo.' },
			{ status: 500 }
		);
	}
};
