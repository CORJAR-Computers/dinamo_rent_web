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
		desktopCustomerId: 'opcional · entero positivo · id del cliente en Firebird',
		returnedAt:
			'opcional · ISO-8601 con offset (`Z` o `±HH:MM`) · solo RESERVATION · instante de la devolución real'
	},
	estadosReserva: ['PENDIENTE', 'CONFIRMADA', 'PAGADA', 'EN_CURSO', 'FINALIZADA', 'CANCELADA'],
	estadosOperativos: ['CONFIRMADA', 'PAGADA', 'PENDIENTE'],
	estadosFeed: ['CONFIRMADA', 'PAGADA', 'PENDIENTE', 'CANCELADA'],
	respuestas: {
		'200': {
			RESERVATION: ['ok', 'message', 'desktopRef', 'desktopCustomerId', 'returnedAt'],
			CUSTOMER: ['ok', 'message', 'desktopCustomerId']
		},
		'400': ['ok', 'error'],
		// Los rechazos propios de la devolución añaden `codigo` para que el ERP
		// decida sin leer el texto.
		'400_DEVOLUCION': ['ok', 'error', 'codigo'],
		'401': ['ok', 'error'],
		'404': ['ok', 'error'],
		'409': {
			// Vínculo del contrato: un ACK con otro `desktopRef`.
			RESERVATION: ['ok', 'error', 'desktopRef', 'expectedDesktopRef', 'receivedDesktopRef'],
			// Devolución ya registrada: añade `codigo` y el instante guardado.
			RESERVATION_DEVOLUCION: [
				'ok',
				'error',
				'codigo',
				'desktopRef',
				'expectedDesktopRef',
				'receivedDesktopRef',
				'returnedAt',
				'expectedReturnedAt',
				'receivedReturnedAt'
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

/**
 * Códigos aditivos de error para que el ERP decida sin leer el texto: el 400 se
 * reintenta o se descarta según el caso, y una cola muda es peor que un aviso.
 */
export const CODIGOS_ERROR = {
	DEVOLUCION_INVALIDA: 'DEVOLUCION_INVALIDA',
	DEVOLUCION_EN_FUTURO: 'DEVOLUCION_EN_FUTURO',
	DEVOLUCION_INMUTABLE: 'DEVOLUCION_INMUTABLE'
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

/**
 * 409 de devolución: la web ya tiene otro `returnedAt` para esa reserva.
 *
 * Un dato que mueve una decisión automática (aquí, el reloj de la purga) no se
 * corrige por red: si el mostrador se equivocó, se arregla a mano en la web.
 */
export function conflictoDeDevolucion(
	error: string,
	refActual: string,
	returnedAtActual: string,
	returnedAtRecibido: string
): Record<string, unknown> {
	return {
		ok: false,
		error,
		codigo: CODIGOS_ERROR.DEVOLUCION_INMUTABLE,
		desktopRef: refActual,
		expectedDesktopRef: refActual,
		receivedDesktopRef: refActual,
		returnedAt: returnedAtActual,
		expectedReturnedAt: returnedAtActual,
		receivedReturnedAt: returnedAtRecibido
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
