import type { RequestHandler } from './$types';
import { isCronAuthorized } from '#lib/server/cronAuth.js';
import { estadoFeed, registrarSaludFeed } from '#lib/server/feedHealth.js';
import { clientesSinIndice, registrarClientesSinIndice } from '#lib/server/padron.js';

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
 * Desde el corte de PII la misma tarea vigila el padrón de clientes: cuenta los
 * que tienen documento y el índice ciego en `NULL` —un import por SQL que dejó
 * filas fuera del backfill— y lo deja en `SyncLog` y en la respuesta. Se
 * aprovecha este cron porque ya corre a diario y ya tiene el mecanismo de aviso;
 * no es un fallo del feed y por eso no cambia el código de estado.
 */

/**
 * Comprueba el padrón sin tumbar la tarea: si la consulta falla, se devuelve el
 * error en la respuesta y el estado del feed sigue siendo el que manda en el
 * código HTTP.
 */
async function comprobarPadron() {
	try {
		const total = await clientesSinIndice();
		if (total > 0) await registrarClientesSinIndice(total);
		return { ok: true, clientesSinIndice: total };
	} catch (e) {
		console.error('[PII] No se pudo comprobar el padrón de clientes:', e);
		return {
			ok: false,
			clientesSinIndice: null,
			error: 'No se pudo comprobar el padrón de clientes.'
		};
	}
}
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
		// El padrón se mira siempre, también cuando el feed falla: son dos averías
		// distintas y esta es la única tarea que corre a diario.
		const padron = await comprobarPadron();

		if (!estado.ok) {
			console.error('[Feed] La comprobación periódica no puede leer el feed:', estado.probeError);
			return Response.json(
				{ ok: false, error: 'El feed de eventos no responde.', feed: estado, padron },
				{ status: 503 }
			);
		}

		return Response.json({ ok: true, feed: estado, padron });
	} catch (e) {
		console.error('[Feed] Error en la comprobación periódica:', e);
		return Response.json(
			{ ok: false, error: 'Error interno del servidor. Intenta de nuevo.' },
			{ status: 500 }
		);
	}
};
