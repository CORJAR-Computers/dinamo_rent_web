import type { RequestHandler } from './$types';
import { isCronAuthorized } from '#lib/server/cronAuth.js';
import { estadoFeed, registrarSaludFeed } from '#lib/server/feedHealth.js';
import { vigilarPadron } from '#lib/server/padron.js';
import { db } from '#lib/server/db.js';
import { registrarEjecucion } from '#lib/server/cronEjecuciones.js';

/**
 * Comprobación periódica del feed `GET /api/sync/events` (una vez al día).
 *
 * Reproduce la consulta del feed y deja el resultado en `SyncLog`, para que
 * «lleva días en 500» se responda con una sola fila: la última de `SYSTEM /
 * SYNC_EVENTS` y su fecha. Si el feed no responde, la tarea contesta `503`: una
 * ejecución fallida se ve en el panel de Cron Jobs de Vercel sin añadir ningún
 * servicio de alertas.
 *
 * Además el contador `failed` que ya devuelve `GET /api/sync` (y que el panel
 * administrativo muestra) crece con estas filas, así que el aviso también es
 * visible dentro de la aplicación.
 *
 * Desde el corte de PII la misma tarea vigila los índices ciegos —documento,
 * correo y cédula con datos pero sin hash, que es lo que deja un import por
 * SQL—; no es un fallo del feed y por eso no cambia el código de estado.
 */
export const GET: RequestHandler = async ({ request, url }) => {
	if (!isCronAuthorized(request, url)) {
		return Response.json(
			{ ok: false, error: 'No autorizado para ejecutar la comprobación.' },
			{ status: 401 }
		);
	}

	try {
		const estado = await estadoFeed();
		await registrarSaludFeed(estado);
		// El padrón se mira también cuando el feed falla: son dos averías distintas.
		const padron = await vigilarPadron();

		if (!estado.ok) {
			console.error('[Feed] La comprobación periódica no puede leer el feed:', estado.probeError);
			await registrarEjecucion(db, 'sync-feed-health', {
				ok: false,
				error: estado.probeError ?? 'El feed de eventos no responde.'
			});
			return Response.json(
				{ ok: false, error: 'El feed de eventos no responde.', feed: estado, padron },
				{ status: 503 }
			);
		}

		await registrarEjecucion(db, 'sync-feed-health', { ok: true });
		return Response.json({ ok: true, feed: estado, padron });
	} catch (e) {
		console.error('[Feed] Error en la comprobación periódica:', e);
		await registrarEjecucion(db, 'sync-feed-health', {
			ok: false,
			error: (e as Error).message
		});
		return Response.json(
			{ ok: false, error: 'Error interno del servidor. Intenta de nuevo.' },
			{ status: 500 }
		);
	}
};
