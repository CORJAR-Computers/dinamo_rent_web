import type { RequestHandler } from './$types';
import { isCronAuthorized } from '#lib/server/cronAuth.js';
import { estadoFeed, registrarSaludFeed } from '#lib/server/feedHealth.js';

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

		if (!estado.ok) {
			console.error('[Feed] La comprobación periódica no puede leer el feed:', estado.probeError);
			return Response.json(
				{ ok: false, error: 'El feed de eventos no responde.', feed: estado },
				{ status: 503 }
			);
		}

		return Response.json({ ok: true, feed: estado });
	} catch (e) {
		console.error('[Feed] Error en la comprobación periódica:', e);
		return Response.json(
			{ ok: false, error: 'Error interno del servidor. Intenta de nuevo.' },
			{ status: 500 }
		);
	}
};
