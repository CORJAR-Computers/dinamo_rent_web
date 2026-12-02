import { db, dbSinPii } from '#lib/server/db.js';

/**
 * Vigilancia del padrón de clientes.
 *
 * `docNumberHash` es la única clave que encuentra a un cliente: la migración
 * retiró el índice de `docNumber` y el backfill rellenó los índices ciegos. Si
 * una fila queda con el hash en `NULL` —un import del ERP por SQL, una carga a
 * mano en la consola de Neon, un script de mantenimiento—, la ruta no la ve por
 * hash y crea un duplicado: el padrón se parte en dos y nada falla. La
 * reparación es volver a correr el backfill, no readoptar el heredado en las
 * rutas, así que lo único que hace falta es enterarse a tiempo.
 *
 * La consulta va por `dbSinPii` a propósito. `db` traduce `docNumber` a
 * `docNumberHash` dentro del `where` (`whereConIndices`), y aquí se pregunta por
 * las dos columnas a la vez —texto sin cifrar no vacío y hash ausente—, que es
 * justo la combinación que la extensión reescribiría.
 */

const ENTITY = 'SYSTEM';
const ENTITY_ID = 'PADRON_CLIENTES';
const THROTTLE_MS = 24 * 60 * 60 * 1000;

/**
 * Clientes con documento pero sin índice ciego.
 *
 * El `docNumber <> ''` no es un adorno: el cliente de mostrador al que no se le
 * pidió cédula no tiene hash y nunca lo tendrá, porque `cifrarCampos` no
 * inventa un índice sobre una cadena vacía. Sin ese filtro el contador nunca
 * llegaría a 0 y el aviso sería permanente.
 */
export async function clientesSinIndice(): Promise<number> {
	return dbSinPii.customer.count({
		// eslint-disable-next-line no-restricted-syntax -- filtro de migración: `not: ''` pregunta si la columna está vacía, no busca a nadie por su documento
		where: { docNumber: { not: '' }, docNumberHash: null }
	});
}

/**
 * Deja constancia en `SyncLog` cuando aparece el problema: una fila cada 24 h
 * mientras dure, que es lo que ya cuenta y lista el panel de `/api/sync`. No
 * lanza nunca —la comprobación del feed no debe caerse porque la observabilidad
 * no pueda escribir— y devuelve si escribió o no.
 */
export async function registrarClientesSinIndice(total: number): Promise<boolean> {
	try {
		const reciente = await db.syncLog.findFirst({
			where: {
				entity: ENTITY,
				entityId: ENTITY_ID,
				status: 'FAILED',
				createdAt: { gte: new Date(Date.now() - THROTTLE_MS) }
			},
			select: { id: true }
		});
		if (reciente) return false;

		await db.syncLog.create({
			data: {
				entity: ENTITY,
				entityId: ENTITY_ID,
				action: 'UPDATE',
				status: 'FAILED',
				message: `[PII] ${total} cliente(s) con documento y sin docNumberHash: el padrón se puede partir en dos. Vuelve a correr el backfill.`,
				payload: { source: 'CRON', clientesSinIndice: total }
			}
		});
		return true;
	} catch (e) {
		console.error('[PII] No se pudo registrar el padrón incompleto:', e);
		return false;
	}
}
