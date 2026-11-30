/**
 * syncContract.ts — Contrato de `POST /api/sync` (ACK del mostrador).
 *
 * **Fuente de verdad única** de lo que la web acepta y devuelve a un ACK del
 * ERP: entidades, campos de la petición, estados de reserva y los cuerpos de los
 * dos 409. El ERP no importa este módulo (vive en otro repositorio): mantiene
 * una copia en `contrato-sync.json`, y un test de cada lado avisa si se separan.
 *
 * Al cambiar algo aquí hay que:
 *   1. actualizar `docs/contrato-sync.json` (el test compara ambos),
 *   2. copiar ese JSON al ERP, donde `syncContract.test.ts` lo contrasta con este.
 *
 * Los estados no se declaran a mano en dos sitios: este contrato es la
 * especificación y `syncEvents.ts` la implementación; un test comprueba que
 * `OPERATIONAL_STATUSES` y `SYNC_EVENT_STATUSES` siguen coincidiendo.
 */

export const CONTRATO_SYNC = {
	version: 1,
	endpoint: 'POST /api/sync',
	entidades: ['RESERVATION', 'CUSTOMER'],
	peticion: {
		entity: 'RESERVATION | CUSTOMER',
		entityId: 'id de la fila en la web',
		desktopRef: 'opcional · RES-FB-<id> · solo RESERVATION',
		desktopCustomerId: 'opcional · entero positivo · id del cliente en Firebird'
	},
	estadosReserva: ['PENDIENTE', 'CONFIRMADA', 'PAGADA', 'EN_CURSO', 'FINALIZADA', 'CANCELADA'],
	estadosOperativos: ['CONFIRMADA', 'PAGADA', 'PENDIENTE'],
	estadosFeed: ['CONFIRMADA', 'PAGADA', 'PENDIENTE', 'CANCELADA'],
	respuestas: {
		'200': {
			RESERVATION: ['ok', 'message', 'desktopRef', 'desktopCustomerId'],
			CUSTOMER: ['ok', 'message', 'desktopCustomerId']
		},
		'400': ['ok', 'error'],
		'401': ['ok', 'error'],
		'404': ['ok', 'error'],
		'409': {
			RESERVATION: [
				'ok',
				'error',
				'desktopRef',
				'expectedDesktopRef',
				'receivedDesktopRef'
			],
			CUSTOMER: [
				'ok',
				'error',
				'desktopCustomerId',
				'expectedDesktopCustomerId',
				'receivedDesktopCustomerId'
			]
		}
	}
} as const;

export const ENTIDAD_RESERVATION = 'RESERVATION' as const;
export const ENTIDAD_CUSTOMER = 'CUSTOMER' as const;

/**
 * 409 de reserva: el ACK trae otro `desktopRef` que el vínculo ya guardado.
 *
 * Se construye aquí, no en la ruta, para que un cambio de claves obligue a tocar
 * el contrato (y con él el JSON que consume el ERP).
 */
export function conflictoDeReserva(
	error: string,
	refActual: string,
	refRecibida: string
): Record<string, unknown> {
	return {
		ok: false,
		error,
		desktopRef: refActual,
		expectedDesktopRef: refActual,
		receivedDesktopRef: refRecibida
	};
}

/** 409 de cliente: el ACK trae otro id de Firebird que el vínculo ya guardado. */
export function conflictoDeCliente(
	error: string,
	idActual: number,
	idRecibido: number
): Record<string, unknown> {
	return {
		ok: false,
		error,
		desktopCustomerId: idActual,
		expectedDesktopCustomerId: idActual,
		receivedDesktopCustomerId: idRecibido
	};
}
