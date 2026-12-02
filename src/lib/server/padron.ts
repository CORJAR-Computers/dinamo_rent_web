import { db, dbSinPii } from '#lib/server/db.js';

/**
 * Vigilancia del padrón: un cliente con documento y `docNumberHash` en `NULL` no
 * lo encuentra ninguna ruta, así que la siguiente reserva o sincronización crea
 * un duplicado. Pasa cuando un import por SQL deja filas fuera del backfill; la
 * reparación es volver a correrlo, y para eso hay que enterarse.
 *
 * Corre dentro del cron diario de salud del feed y no cambia su código de
 * estado: un padrón a medias no es una caída.
 */
export type EstadoPadron =
	| { ok: true; clientesSinIndice: number }
	| { ok: false; clientesSinIndice: null };

/**
 * Cuenta, avisa en `SyncLog` y no lanza —la comprobación del feed no debe caerse
 * porque la observabilidad no pueda escribir—. La tarea corre una vez al día,
 * así que una fila por ejecución ya es como mucho una fila al día.
 *
 * El `docNumber <> ''` no sobra: el cliente de mostrador al que no se le pidió
 * cédula no tiene hash y nunca lo tendrá, y sin ese filtro el contador nunca
 * llegaría a 0. La consulta va por `dbSinPii` porque `db` traduce `docNumber` a
 * `docNumberHash` en el `where`, y aquí se pregunta por las dos columnas.
 */
export async function vigilarPadron(): Promise<EstadoPadron> {
	try {
		const total = await dbSinPii.customer.count({
			// eslint-disable-next-line no-restricted-syntax -- `not: ''` pregunta si la columna está vacía, no busca a nadie por su documento
			where: { docNumber: { not: '' }, docNumberHash: null }
		});

		if (total > 0) {
			await db.syncLog.create({
				data: {
					entity: 'SYSTEM',
					entityId: 'PADRON_CLIENTES',
					action: 'UPDATE',
					status: 'FAILED',
					message: `[PII] ${total} cliente(s) con documento y sin docNumberHash: el padrón se puede partir en dos. Vuelve a correr el backfill.`
				}
			});
		}

		return { ok: true, clientesSinIndice: total };
	} catch (e) {
		console.error('[PII] No se pudo comprobar el padrón de clientes:', e);
		return { ok: false, clientesSinIndice: null };
	}
}
