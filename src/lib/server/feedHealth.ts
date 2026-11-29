import type { Prisma } from '#generated/client.js';
import { db } from '#lib/server/db.js';

/**
 * Salud del feed `GET /api/sync/events`.
 *
 * Sin servicios externos: los fallos se guardan en `SyncLog` (tabla que ya usa
 * la sincronización con el mostrador y que el panel de `/api/sync` ya cuenta y
 * lista) y una tarea programada los revisa una vez al día.
 *
 * Dos reglas para que esto no se convierta en un diluvio de filas:
 *  - el endpoint escribe **como mucho una fila por hora** mientras esté roto;
 *  - la comprobación periódica escribe **una fila por transición** (abre el
 *    episodio o lo cierra), no una por ejecución.
 */
const ENTITY = 'SYSTEM';
const ENTITY_ID = 'SYNC_EVENTS';
const THROTTLE_MS = 60 * 60 * 1000;
const WINDOW_MS = 24 * 60 * 60 * 1000;

const WHERE_BASE = { entity: ENTITY, entityId: ENTITY_ID } as const;

async function crearLog(
	status: 'FAILED' | 'SYNCED',
	message: string,
	payload: Record<string, unknown>
): Promise<void> {
	await db.syncLog.create({
		data: {
			entity: ENTITY,
			entityId: ENTITY_ID,
			action: 'UPDATE',
			status,
			message,
			// Los payloads de este módulo son JSON plano por construcción.
			payload: payload as Prisma.InputJsonValue,
		},
	});
}

/**
 * Registra un 500 del feed. Se llama desde el `catch` del endpoint y **nunca
 * lanza**: si la base tampoco responde, el endpoint debe seguir devolviendo su
 * 500, no uno distinto por culpa de la observabilidad.
 */
export async function registrarFalloFeed(detalle: {
	error: string;
	since: number;
	limit: number;
}): Promise<void> {
	try {
		const reciente = await db.syncLog.findFirst({
			where: { ...WHERE_BASE, status: 'FAILED', createdAt: { gte: new Date(Date.now() - THROTTLE_MS) } },
			select: { id: true },
		});
		if (reciente) return;
		await crearLog('FAILED', `[Feed] /api/sync/events respondió 500: ${detalle.error}`, {
			path: '/api/sync/events',
			since: detalle.since,
			limit: detalle.limit,
			error: detalle.error,
		});
	} catch (e) {
		console.error('[Feed] No se pudo registrar el fallo del feed:', e);
	}
}

export interface EstadoFeed {
	/** La consulta del feed funciona ahora mismo. */
	ok: boolean;
	probeError: string | null;
	fallos24h: number;
	ultimo: { status: string; createdAt: Date; message: string | null } | null;
}

/**
 * Estado actual del feed: cuántos fallos hubo en 24 h y si la consulta que hace
 * el feed responde. La sonda es la consulta real (`where.syncRevision`), así que
 * falla exactamente cuando falla el endpoint —típicamente, migración sin aplicar.
 */
export async function estadoFeed(): Promise<EstadoFeed> {
	const [ultimo, fallos24h] = await Promise.all([
		db.syncLog.findFirst({
			where: WHERE_BASE,
			orderBy: { createdAt: 'desc' },
			select: { status: true, createdAt: true, message: true },
		}),
		db.syncLog.count({
			where: { ...WHERE_BASE, status: 'FAILED', createdAt: { gte: new Date(Date.now() - WINDOW_MS) } },
		}),
	]);

	let probeError: string | null = null;
	try {
		await db.reservation.findFirst({ where: { syncRevision: { gt: 0 } }, select: { id: true } });
	} catch (e) {
		probeError = (e as Error).message;
	}

	return { ok: probeError === null, probeError, fallos24h, ultimo };
}

/**
 * Deja el episodio abierto o cerrado en `SyncLog`: una fila al empezar a fallar
 * y otra al recuperarse. Es lo que permite responder «¿lleva días en 500?» sin
 * leer miles de filas: basta el último registro y su fecha.
 */
export async function registrarSaludFeed(estado: EstadoFeed): Promise<void> {
	try {
		const ultimoFallo = estado.ultimo?.status === 'FAILED';
		if (!estado.ok && !ultimoFallo) {
			await crearLog(
				'FAILED',
				`[Feed] La comprobación periódica no puede leer el feed: ${estado.probeError}`,
				{ source: 'CRON', probeError: estado.probeError, fallos24h: estado.fallos24h }
			);
		} else if (estado.ok && ultimoFallo) {
			await crearLog('SYNCED', '[Feed] El feed de eventos vuelve a responder.', {
				source: 'CRON',
				fallos24h: estado.fallos24h,
			});
		}
	} catch (e) {
		console.error('[Feed] No se pudo registrar el estado del feed:', e);
	}
}
