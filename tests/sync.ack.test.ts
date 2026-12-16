import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Cookies } from '@sveltejs/kit';
import { CONTRATO_SYNC } from '../src/lib/server/syncContract.js';

/**
 * ACK del mostrador (`POST /api/sync`).
 *
 * Regresión: el ACK escribía `synced`, `syncedAt` y `desktopRef` sin mirar a qué
 * contrato estaba vinculada ya la reserva. Un ACK tardío (reintento, lote
 * viejo, dos mostradores) con otro `desktopRef` reasignaba la reserva web a un
 * contrato local ajeno en silencio. Ahora el ACK confirma el vínculo que ya
 * existe y, si no coincide, responde 409 sin tocar nada.
 */

type Obj = Record<string, unknown>;

const state = vi.hoisted(() => ({
	reserva: null as Obj | null,
	cliente: null as Obj | null,
	updates: [] as Obj[],
	customerUpdates: [] as Obj[],
	logs: [] as Obj[],
	consultas: [] as Obj[]
}));

vi.mock('#lib/server/adminAuth.js', () => ({
	verifySyncToken: () => true,
	isUserAdmin: () => false
}));

vi.mock('#lib/server/db.js', () => ({
	db: {
		reservation: {
			findUnique: async (args: Obj) => {
				state.consultas.push(args);
				const where = args.where as Obj;
				if (!state.reserva || state.reserva.id !== where.id) return null;
				return state.reserva;
			},
			update: async (args: Obj) => {
				state.updates.push(args);
				return { ...(state.reserva as Obj), ...(args.data as Obj) };
			}
		},
		customer: {
			findUnique: async (args: Obj) => {
				const where = args.where as Obj;
				if (!state.cliente || state.cliente.id !== where.id) return null;
				return state.cliente;
			},
			update: async (args: Obj) => {
				state.customerUpdates.push(args);
				return args.data;
			}
		},
		syncLog: {
			create: async (args: Obj) => {
				state.logs.push(args);
				return args;
			}
		}
	}
}));

const { POST } = (await import('../src/routes/api/sync/+server.js')) as unknown as {
	POST: Handler;
};

type Handler = (ctx: { request: Request; cookies: Cookies }) => Promise<Response>;

const cookies = { get: vi.fn(), set: vi.fn(), delete: vi.fn() } as unknown as Cookies;

function ack(body: Obj): Promise<Response> {
	return POST({
		request: new Request('http://localhost/api/sync', {
			method: 'POST',
			body: JSON.stringify(body)
		}),
		cookies
	});
}

const reserva = (extra: Obj = {}): Obj => ({
	id: 'res_1',
	code: 'DIN-2026-0042',
	customerId: 'cli_1',
	desktopRef: null,
	...extra
});

const cliente = (extra: Obj = {}): Obj => ({
	id: 'cli_1',
	docNumber: '1020304050',
	desktopId: null,
	...extra
});

beforeEach(() => {
	state.reserva = reserva();
	state.cliente = cliente();
	state.updates = [];
	state.customerUpdates = [];
	state.logs = [];
	state.consultas = [];
});

describe('POST /api/sync — el ACK confirma el vínculo, no lo reasigna', () => {
	it('rechaza con 409 un ACK con otro desktopRef y deja rastro', async () => {
		state.reserva = reserva({ desktopRef: 'RES-FB-42' });

		const res = await ack({
			entity: 'RESERVATION',
			entityId: 'res_1',
			desktopRef: 'RES-FB-99'
		});
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(409);
		expect(body.ok).toBe(false);
		expect(body.expectedDesktopRef).toBe('RES-FB-42');
		expect(body.receivedDesktopRef).toBe('RES-FB-99');
		// Ni la reserva ni el cliente se tocan: el vínculo sigue siendo el bueno.
		expect(state.updates).toHaveLength(0);
		expect(state.customerUpdates).toHaveLength(0);
		expect(state.logs).toHaveLength(1);
		const log = state.logs[0].data as Obj;
		expect(log.status).toBe('FAILED');
		expect(String(log.message)).toContain('RES-FB-42');
		expect(String(log.message)).toContain('RES-FB-99');
	});

	it('un reintento de un ACK ya sincronizado repara el vínculo vacío del cliente sin reescribir la reserva ni duplicar la bitácora', async () => {
		state.reserva = reserva({ desktopRef: 'RES-FB-42', synced: true, returnedAt: null });

		const res = await ack({
			entity: 'RESERVATION',
			entityId: 'res_1',
			desktopRef: 'RES-FB-42',
			desktopCustomerId: '7'
		});
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(body.ok).toBe(true);
		expect(body.message).toBe('Reserva ya sincronizada');
		expect(body.desktopRef).toBe('RES-FB-42');
		expect(body.desktopCustomerId).toBe(7);
		expect(body.returnedAt).toBeNull();
		expect(state.updates).toHaveLength(0);
		// El cliente no tenía vínculo: se repara sin duplicar la bitácora de la reserva.
		expect(state.customerUpdates).toHaveLength(1);
		expect(state.customerUpdates[0].data).toMatchObject({
			desktopId: 7,
			syncedWithDesktop: true
		});
		expect(state.logs).toHaveLength(0);
	});

	it('un reintento no reescribe el cliente si ya está vinculado al mismo id', async () => {
		state.reserva = reserva({ desktopRef: 'RES-FB-42', synced: true, returnedAt: null });
		state.cliente = cliente({ desktopId: 7 });

		const res = await ack({
			entity: 'RESERVATION',
			entityId: 'res_1',
			desktopRef: 'RES-FB-42',
			desktopCustomerId: '7'
		});

		expect(res.status).toBe(200);
		expect(state.updates).toHaveLength(0);
		expect(state.customerUpdates).toHaveLength(0);
		expect(state.logs).toHaveLength(0);
	});

	it('un reintento no toca al cliente ni duplica bitácora si ya está vinculado a otro id', async () => {
		state.reserva = reserva({ desktopRef: 'RES-FB-42', synced: true, returnedAt: null });
		state.cliente = cliente({ desktopId: 9 });

		const res = await ack({
			entity: 'RESERVATION',
			entityId: 'res_1',
			desktopRef: 'RES-FB-42',
			desktopCustomerId: '7'
		});

		expect(res.status).toBe(200);
		expect(state.updates).toHaveLength(0);
		expect(state.customerUpdates).toHaveLength(0);
		expect(state.logs).toHaveLength(0);
	});

	it('un reintento con la devolución ya aplicada repara el vínculo vacío sin duplicar bitácora', async () => {
		state.reserva = reserva({
			desktopRef: 'RES-FB-42',
			synced: true,
			pickupDate: new Date('2026-01-10T00:00:00.000Z'),
			returnedAt: new Date('2026-01-15T19:30:00.000Z')
		});

		const res = await ack({
			entity: 'RESERVATION',
			entityId: 'res_1',
			desktopRef: 'RES-FB-42',
			desktopCustomerId: '7',
			returnedAt: '2026-01-15T14:30:00-05:00'
		});
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(body.message).toBe('Devolución ya aplicada');
		expect(state.updates).toHaveLength(0);
		expect(state.customerUpdates).toHaveLength(1);
		expect(state.customerUpdates[0].data).toMatchObject({
			desktopId: 7,
			syncedWithDesktop: true
		});
		expect(state.logs).toHaveLength(0);
	});

	it('es idempotente: el mismo ref se vuelve a confirmar sin conflicto', async () => {
		state.reserva = reserva({ desktopRef: 'RES-FB-42' });

		const res = await ack({
			entity: 'RESERVATION',
			entityId: 'res_1',
			desktopRef: 'RES-FB-42',
			desktopCustomerId: '7'
		});

		expect(res.status).toBe(200);
		expect(state.updates).toHaveLength(1);
		expect(state.updates[0].data).toMatchObject({ synced: true, desktopRef: 'RES-FB-42' });
		// El id del mostrador se guarda como número, no como texto.
		expect(state.customerUpdates[0].data).toMatchObject({ desktopId: 7 });
	});

	it('asigna el vínculo cuando la reserva todavía no tenía ninguno', async () => {
		const res = await ack({
			entity: 'RESERVATION',
			entityId: 'res_1',
			desktopRef: 'RES-FB-42'
		});

		expect(res.status).toBe(200);
		expect(state.updates).toHaveLength(1);
		expect(state.updates[0].data).toMatchObject({ synced: true, desktopRef: 'RES-FB-42' });
		expect(state.logs[0].data).toMatchObject({ status: 'SYNCED' });
	});

	it('no descifra el expediente: el ACK omite las tres fotos', async () => {
		// El ACK solo usa `id`, `code`, `desktopRef` y `customerId`, pero la
		// consulta traía la fila entera y la extensión descifraba hasta 6 MB de
		// fotos por reserva aceptada. Prisma no admite `omit` junto a `select`,
		// así que la comprobación es sobre el `omit` y sobre que no haya `select`.
		const res = await ack({
			entity: 'RESERVATION',
			entityId: 'res_1',
			desktopRef: 'RES-FB-42'
		});

		expect(res.status).toBe(200);
		expect(state.consultas).toHaveLength(1);
		expect(state.consultas[0]).not.toHaveProperty('select');
		expect(state.consultas[0].omit).toEqual({
			docPhotoUrl: true,
			licensePhotoUrl: true,
			signatureDataUrl: true
		});
	});

	it('rechaza con 400 un desktopCustomerId que no es entero positivo', async () => {
		const res = await ack({
			entity: 'RESERVATION',
			entityId: 'res_1',
			desktopRef: 'RES-FB-42',
			desktopCustomerId: 'abc'
		});

		expect(res.status).toBe(400);
		expect(state.updates).toHaveLength(0);
		expect(state.customerUpdates).toHaveLength(0);
		expect(state.logs).toHaveLength(0);
	});

	it('responde 404 si la reserva no existe, sin escribir nada', async () => {
		state.reserva = null;

		const res = await ack({ entity: 'RESERVATION', entityId: 'res_x', desktopRef: 'RES-FB-42' });

		expect(res.status).toBe(404);
		expect(state.updates).toHaveLength(0);
	});

	it('no reasigna el cliente maestro si ya está vinculado a otro id', async () => {
		state.cliente = cliente({ desktopId: 7 });

		const res = await ack({
			entity: 'RESERVATION',
			entityId: 'res_1',
			desktopRef: 'RES-FB-42',
			desktopCustomerId: '9'
		});

		// La reserva sí se confirma (su vínculo es el suyo); el cliente no se toca.
		expect(res.status).toBe(200);
		expect(state.updates).toHaveLength(1);
		expect(state.customerUpdates).toHaveLength(0);
		const fallo = state.logs.map((l) => l.data as Obj).find((l) => l.status === 'FAILED');
		expect(fallo).toMatchObject({ entity: 'CUSTOMER' });
		expect(String(fallo?.message)).toContain('7');
		expect(String(fallo?.message)).toContain('9');
	});
});

describe('POST /api/sync — ACK de CUSTOMER confirma el vínculo, no lo reasigna', () => {
	it('rechaza con 409 un ACK con otro id de Firebird y deja rastro', async () => {
		state.cliente = cliente({ desktopId: 7 });

		const res = await ack({
			entity: 'CUSTOMER',
			entityId: 'cli_1',
			desktopCustomerId: '9'
		});
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(409);
		expect(body.ok).toBe(false);
		expect(body.expectedDesktopCustomerId).toBe(7);
		expect(body.receivedDesktopCustomerId).toBe(9);
		// El vínculo bueno no se toca.
		expect(state.customerUpdates).toHaveLength(0);
		expect(state.logs).toHaveLength(1);
		const log = state.logs[0].data as Obj;
		expect(log).toMatchObject({ entity: 'CUSTOMER', entityId: 'cli_1', status: 'FAILED' });
		// El mensaje identifica al cliente por su id interno, nunca por el documento:
		// `SyncLog` es texto plano en la base y anularía el cifrado de `docNumber`.
		expect(String(log.message)).toContain('cli_1');
		expect(String(log.message)).not.toContain('1020304050');
		// El mensaje nombra el id vigente y el que llegó: reconstruible sin la BD.
		expect(String(log.message)).toContain('7');
		expect(String(log.message)).toContain('9');
	});

	it('es idempotente: el mismo id se vuelve a confirmar sin conflicto', async () => {
		state.cliente = cliente({ desktopId: 7 });

		const res = await ack({
			entity: 'CUSTOMER',
			entityId: 'cli_1',
			desktopCustomerId: '7'
		});

		expect(res.status).toBe(200);
		expect(state.customerUpdates).toHaveLength(1);
		expect(state.customerUpdates[0].data).toMatchObject({ desktopId: 7, syncedWithDesktop: true });
		expect(state.logs[0].data).toMatchObject({ entity: 'CUSTOMER', status: 'SYNCED' });
	});

	it('asigna el vínculo cuando el cliente todavía no tenía ninguno', async () => {
		const res = await ack({
			entity: 'CUSTOMER',
			entityId: 'cli_1',
			desktopCustomerId: '7'
		});

		expect(res.status).toBe(200);
		expect(state.customerUpdates[0].data).toMatchObject({ desktopId: 7 });
		expect(state.logs[0].data).toMatchObject({ status: 'SYNCED' });
	});

	it('responde 404 si el cliente no existe, sin escribir nada', async () => {
		state.cliente = null;

		const res = await ack({
			entity: 'CUSTOMER',
			entityId: 'cli_x',
			desktopCustomerId: '7'
		});

		expect(res.status).toBe(404);
		expect(state.customerUpdates).toHaveLength(0);
		expect(state.logs).toHaveLength(0);
	});
});

/**
 * El contrato (`src/lib/server/syncContract.ts`) declara las claves exactas de
 * cada respuesta. Aquí se comparan con lo que la ruta devuelve de verdad: si
 * alguien renombra un campo del 409, el ERP deja de poder leerlo y este test
 * falla antes de que llegue a producción.
 */
describe('contrato — claves exactas de las respuestas de /api/sync', () => {
	it('409 de RESERVATION (vínculo)', async () => {
		state.reserva = reserva({ desktopRef: 'RES-FB-42' });

		const res = await ack({ entity: 'RESERVATION', entityId: 'res_1', desktopRef: 'RES-FB-99' });
		const body = (await res.json()) as Obj;

		// El 409 de vínculo no lleva `codigo` ni los tres campos de la devolución:
		// esos solo viajan en el 409 de devolución ya registrada, que cubre
		// `sync.returnedAt.test.ts`.
		expect(Object.keys(body).sort()).toEqual([...CONTRATO_SYNC.respuestas['409'].RESERVATION].sort());
	});

	it('409 de CUSTOMER', async () => {
		state.cliente = cliente({ desktopId: 7 });

		const res = await ack({ entity: 'CUSTOMER', entityId: 'cli_1', desktopCustomerId: '9' });
		const body = (await res.json()) as Obj;

		expect(Object.keys(body).sort()).toEqual([...CONTRATO_SYNC.respuestas['409'].CUSTOMER].sort());
	});

	it('200 de RESERVATION y de CUSTOMER', async () => {
		const reservaOk = await ack({
			entity: 'RESERVATION',
			entityId: 'res_1',
			desktopRef: 'RES-FB-42',
			desktopCustomerId: '7'
		});
		expect(Object.keys((await reservaOk.json()) as Obj).sort()).toEqual(
			[...CONTRATO_SYNC.respuestas['200'].RESERVATION].sort()
		);

		const clienteOk = await ack({ entity: 'CUSTOMER', entityId: 'cli_1', desktopCustomerId: '7' });
		expect(Object.keys((await clienteOk.json()) as Obj).sort()).toEqual(
			[...CONTRATO_SYNC.respuestas['200'].CUSTOMER].sort()
		);
	});

	it('400 y 404', async () => {
		const badRequest = await ack({
			entity: 'RESERVATION',
			entityId: 'res_1',
			desktopCustomerId: 'abc'
		});
		// Este 400 (parámetro inválido) va sin `codigo`; solo lo llevan los rechazos
		// de la devolución, declarados aparte en `400_DEVOLUCION`.
		expect(Object.keys((await badRequest.json()) as Obj).sort()).toEqual(
			[...CONTRATO_SYNC.respuestas['400']].sort()
		);

		state.reserva = null;
		const notFound = await ack({ entity: 'RESERVATION', entityId: 'res_x' });
		expect(Object.keys((await notFound.json()) as Obj).sort()).toEqual(
			[...CONTRATO_SYNC.respuestas['404']].sort()
		);
	});
});
