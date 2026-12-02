import { db, dbSinPii } from '#lib/server/db.js';

/**
 * Vigilancia de los índices ciegos: una fila con datos personales y su hash en
 * `NULL` no la encuentra ninguna ruta, así que la siguiente escritura crea un
 * duplicado. Pasa cuando un import por SQL deja filas fuera del backfill; la
 * reparación es volver a correrlo, y para eso hay que enterarse.
 *
 * Corre dentro del cron diario de salud del feed y no cambia su código de
 * estado: un padrón a medias no es una caída.
 */
export type EstadoPadron = {
	ok: boolean;
	clientesSinIndice: number | null;
	reservasSinCorreo: number | null;
	reservasSinDocumento: number | null;
};

/**
 * Cuenta los tres índices ciegos, avisa en `SyncLog` y no lanza —la comprobación
 * del feed no debe caerse porque la observabilidad no pueda escribir—. La tarea
 * corre una vez al día, así que una fila por ejecución ya es como mucho una al
 * día.
 *
 * Los tres filtros `not: ''` no sobran: el cliente de mostrador al que no se le
 * pidió cédula y la reserva sin correo no tienen hash y nunca lo tendrán, y sin
 * ellos los contadores no llegarían a 0. Va por `dbSinPii` porque `db` traduce
 * esos campos a sus índices dentro del `where`, y aquí se pregunta por las dos
 * columnas a la vez.
 */
export async function vigilarPadron(): Promise<EstadoPadron> {
	try {
		const [clientes, correos, documentos] = await Promise.all([
			dbSinPii.customer.count({
				// eslint-disable-next-line no-restricted-syntax -- `not: ''` pregunta si la columna está vacía, no busca a nadie por su documento
				where: { docNumber: { not: '' }, docNumberHash: null }
			}),
			dbSinPii.reservation.count({
				where: { customerEmail: { not: '' }, customerEmailHash: null }
			}),
			dbSinPii.reservation.count({
				where: { customerIdNumber: { not: '' }, customerIdNumberHash: null }
			})
		]);

		const pendientes = [
			clientes > 0 ? `${clientes} cliente(s) sin docNumberHash` : null,
			correos > 0 ? `${correos} reserva(s) sin customerEmailHash` : null,
			documentos > 0 ? `${documentos} reserva(s) sin customerIdNumberHash` : null
		].filter(Boolean);

		if (pendientes.length > 0) {
			await db.syncLog.create({
				data: {
					entity: 'SYSTEM',
					entityId: 'PADRON_CLIENTES',
					action: 'UPDATE',
					status: 'FAILED',
					message: `[PII] Sin índice ciego: ${pendientes.join('; ')}. Vuelve a correr el backfill.`
				}
			});
		}

		return {
			ok: true,
			clientesSinIndice: clientes,
			reservasSinCorreo: correos,
			reservasSinDocumento: documentos
		};
	} catch (e) {
		console.error('[PII] No se pudo comprobar el padrón de clientes:', e);
		return {
			ok: false,
			clientesSinIndice: null,
			reservasSinCorreo: null,
			reservasSinDocumento: null
		};
	}
}
