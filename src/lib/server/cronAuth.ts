import crypto from 'node:crypto';
import { verifySyncToken } from '#lib/server/adminAuth.js';

/** Comparación en tiempo constante para el bearer de las tareas programadas. */
export function safeEqual(a: string, b: string): boolean {
	const aBuf = Buffer.from(a, 'utf-8');
	const bBuf = Buffer.from(b, 'utf-8');
	if (aBuf.length !== bBuf.length) {
		// Comparación dummy: no filtrar la longitud por diferencia de tiempos.
		crypto.timingSafeEqual(bBuf, bBuf);
		return false;
	}
	return crypto.timingSafeEqual(aBuf, bBuf);
}

/**
 * Autoriza una tarea programada (`/api/cron/*`).
 *
 * Vía principal: `Authorization: Bearer $CRON_SECRET`. Vercel Cron añade esa
 * cabecera por sí solo cuando `CRON_SECRET` existe en el proyecto, y es también
 * la forma de dispararla a mano. `DESKTOP_SYNC_TOKEN` sigue valiendo para el
 * mostrador.
 *
 * No se acepta el User-Agent `vercel-cron` (se puede falsificar), ni un token
 * por defecto cuando falta el secreto, ni `?token=` en la URL (acaba en logs).
 * Única excepción: `?test=true` fuera de producción, para probar en local sin
 * configurar el secreto.
 */
export function isCronAuthorized(request: Request, url: URL): boolean {
	const isProduction = process.env.NODE_ENV === 'production';
	const cronSecret = process.env.CRON_SECRET?.trim() || '';
	const providedBearer = (request.headers.get('authorization') || '')
		.replace(/^Bearer\s+/i, '')
		.trim();
	const isAuthorizedCron = Boolean(
		cronSecret && providedBearer && safeEqual(providedBearer, cronSecret)
	);
	const isSyncToken = verifySyncToken(request);
	const isLocalTestShortcut = !isProduction && url.searchParams.get('test') === 'true';

	if (!isAuthorizedCron && !isSyncToken && !isLocalTestShortcut) {
		if (isProduction && !cronSecret) {
			console.error('[Cron] CRON_SECRET no está configurada: ejecución rechazada (fail closed).');
		}
		return false;
	}
	return true;
}
