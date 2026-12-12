import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Cookies } from '@sveltejs/kit';
import { CONTRATO_SYNC } from '../src/lib/server/syncContract.js';

/**
 * Devolución real del ERP en `POST /api/sync` (`returnedAt`).
 *
 * La web guardaba `pickupDate`/`returnDate` a medianoche UTC, así que no tenía
 * ningún reloj fiable de fin de alquiler para purgar datos personales. El ERP
 * reporta el instante real de la devolución; aquí se fija el contrato del campo:
 * offset obligatorio, nada de fechas futuras ni anteriores a la entrega, y una
 * devolución ya registrada no se corrige por ACK (mueve la purga).
 */

type Obj = Record<string, unknown>;

const state = vi.hoisted(() => ({
	reserva: null as Obj | null,
	cliente: null as Obj | null,
	updates: [] as Obj[],
	clienteUpdates: [] as Obj[],
	logs: [] as Obj[],
}));

vi.mock('#lib/server/adminAuth.js', () => ({
	verifySyncToken: () => true,
	isUserAdmin: () => false,
}));

vi.mock('#lib/server/db.js', () => ({
	db: {
		reservation: {
			findUnique: async (args: Obj) => {
				const where = args.where as Obj;
				if (!state.reserva || state.reserva.id !== where.id) return null;
				return state.reserva;
			},
			update: async (args: Obj) => {
				state.updates.push(args);
				return { ...(state.reserva as Obj), ...(args.data as Obj) };
			},
		},
		customer: {
			findUnique: async (args: Obj) => {
				const where = args.where as Obj;
				if (!state.cliente || state.cliente.id !== where.id) return null;
				return state.cliente;
			},
			update: async (args: Obj) => {
				state.clienteUpdates.push(args);
				return args.data;
			},
		},
		syncLog: {
			create: async (args: Obj) => {
				state.logs.push(args);
				return args;
			},
		},
	},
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
			body: JSON.stringify(body),
		}),
		cookies,
	});
}

const ENTREGA = new Date('2026-01-10T00:00:00.000Z');
/** Instante válido: después de la entrega y en el pasado del reloj del test. */
const DEVOLUCION = '2026-01-15T14:30:00-05:00';

const reserva = (extra: Obj = {}): Obj => ({
	id: 'res_1',
	code: 'DIN-2026-0042',
	customerId: 'cli_1',
	desktopRef: null,
	synced: false,
	pickupDate: ENTREGA,
	returnedAt: null,
	...extra,
});

beforeEach(() => {
	state.reserva = reserva();
	state.cliente = null;
	state.updates = [];
	state.clienteUpdates = [];
	state.logs = [];
});

describe('POST /api/sync — returnedAt', () => {
	it('acepta una devolución con offset y la escribe como instante', async () => {
		const res = await ack({
			entity: 'RESERVATION',
			entityId: 'res_1',
			desktopRef: 'RES-FB-42',
			returnedAt: DEVOLUCION,
		});
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(body.returnedAt).toBe(new Date(DEVOLUCION).toISOString());
		const escrito = state.updates[0].data as Obj;
		expect((escrito.returnedAt as Date).toISOString()).toBe(new Date(DEVOLUCION).toISOString());
		// El vínculo se escribe igual: la devolución puede llegar antes que el ACK.
		expect(escrito).toMatchObject({ synced: true, desktopRef: 'RES-FB-42' });
		expect(String((state.logs[0].data as Obj).message)).toContain('devolución');
	});

	it('sin el campo se comporta como el ACK de siempre y no inventa la devolución', async () => {
		const res = await ack({ entity: 'RESERVATION', entityId: 'res_1', desktopRef: 'RES-FB-42' });
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(body.returnedAt).toBeNull();
		expect(state.updates[0].data).not.toHaveProperty('returnedAt');
	});

	it('rechaza una fecha sin offset: se interpretaría en la zona del servidor', async () => {
		const res = await ack({
			entity: 'RESERVATION',
			entityId: 'res_1',
			desktopRef: 'RES-FB-42',
			returnedAt: '2026-01-15T14:30:00',
		});
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(400);
		expect(body.codigo).toBe('DEVOLUCION_INVALIDA');
		expect(state.updates).toHaveLength(0);
		expect(state.logs).toHaveLength(0);
	});

	it('rechaza un texto que no es una fecha legible', async () => {
		const res = await ack({
			entity: 'RESERVATION',
			entityId: 'res_1',
			desktopRef: 'RES-FB-42',
			returnedAt: 'no-es-una-fecha-05:00',
		});

		expect(res.status).toBe(400);
		expect(((await res.json()) as Obj).codigo).toBe('DEVOLUCION_INVALIDA');
		expect(state.updates).toHaveLength(0);
	});

	it('los 400 de la devolución son los únicos que llevan `codigo`', async () => {
		const casos: Array<[string, string]> = [
			['sin offset', '2026-01-15T14:30:00'],
			['ilegible', 'no-es-una-fecha-05:00'],
			['anterior a la entrega', '2026-01-09T18:00:00-05:00'],
			['en el futuro', new Date(Date.now() + 10 * 60 * 1000).toISOString()]
		];

		for (const [nombre, returnedAt] of casos) {
			const res = await ack({ entity: 'RESERVATION', entityId: 'res_1', returnedAt });
			const body = (await res.json()) as Obj;

			expect(res.status, nombre).toBe(400);
			expect(Object.keys(body).sort(), nombre).toEqual(
				[...CONTRATO_SYNC.respuestas['400_DEVOLUCION']].sort()
			);
		}
	});

	it('rechaza una devolución anterior a la entrega', async () => {
		const res = await ack({
			entity: 'RESERVATION',
			entityId: 'res_1',
			desktopRef: 'RES-FB-42',
			returnedAt: '2026-01-09T18:00:00-05:00',
		});

		expect(res.status).toBe(400);
		expect(((await res.json()) as Obj).codigo).toBe('DEVOLUCION_INVALIDA');
		expect(state.updates).toHaveLength(0);
	});

	it('rechaza una devolución en el futuro y pide reintento', async () => {
		const futuro = new Date(Date.now() + 10 * 60 * 1000).toISOString();
		const res = await ack({
			entity: 'RESERVATION',
			entityId: 'res_1',
			desktopRef: 'RES-FB-42',
			returnedAt: futuro,
		});

		expect(res.status).toBe(400);
		expect(((await res.json()) as Obj).codigo).toBe('DEVOLUCION_EN_FUTURO');
		expect(state.updates).toHaveLength(0);
	});

	it('acepta hasta cinco minutos de adelanto del reloj del mostrador', async () => {
		const casiAhora = new Date(Date.now() + 2 * 60 * 1000).toISOString();
		state.reserva = reserva({ pickupDate: new Date('2026-01-01T00:00:00.000Z') });

		const res = await ack({
			entity: 'RESERVATION',
			entityId: 'res_1',
			desktopRef: 'RES-FB-42',
			returnedAt: casiAhora,
		});

		expect(res.status).toBe(200);
		expect(state.updates).toHaveLength(1);
	});

	it('no corrige una devolución ya registrada (409 inmutable) y deja rastro', async () => {
		state.reserva = reserva({
			returnedAt: new Date(DEVOLUCION),
			synced: true,
			desktopRef: 'RES-FB-42',
		});

		const res = await ack({
			entity: 'RESERVATION',
			entityId: 'res_1',
			desktopRef: 'RES-FB-42',
			returnedAt: '2026-01-16T10:00:00-05:00',
		});
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(409);
		// Forma exacta declarada para este 409 (con `codigo` y el instante guardado).
		expect(Object.keys(body).sort()).toEqual(
			[...CONTRATO_SYNC.respuestas['409'].RESERVATION_DEVOLUCION].sort()
		);
		expect(body.codigo).toBe('DEVOLUCION_INMUTABLE');
		expect(body.expectedReturnedAt).toBe(new Date(DEVOLUCION).toISOString());
		expect(body.receivedReturnedAt).toBe(new Date('2026-01-16T10:00:00-05:00').toISOString());
		expect(state.updates).toHaveLength(0);
		const fallo = state.logs.map((l) => l.data as Obj).find((l) => l.status === 'FAILED');
		expect(fallo).toBeDefined();
		expect(String(fallo?.message)).toContain('DIN-2026-0042');
	});

	it('es idempotente: el mismo instante no reescribe ni deja bitácora', async () => {
		state.reserva = reserva({
			returnedAt: new Date(DEVOLUCION),
			synced: true,
			desktopRef: 'RES-FB-42',
		});

		const res = await ack({
			entity: 'RESERVATION',
			entityId: 'res_1',
			desktopRef: 'RES-FB-42',
			returnedAt: DEVOLUCION,
		});
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(body.returnedAt).toBe(new Date(DEVOLUCION).toISOString());
		expect(state.updates).toHaveLength(0);
		expect(state.logs).toHaveLength(0);
	});

	it('ignora returnedAt para CUSTOMER y no lo escribe en el cliente', async () => {
		state.reserva = null;
		state.cliente = { id: 'cli_1', desktopId: null };

		const res = await ack({
			entity: 'CUSTOMER',
			entityId: 'cli_1',
			desktopCustomerId: '7',
			returnedAt: DEVOLUCION,
		});
		const body = (await res.json()) as Obj;

		// La rama CUSTOMER sigue funcionando: vincula y responde lo suyo.
		expect(res.status).toBe(200);
		expect(body).toMatchObject({
			ok: true,
			message: 'Cliente sincronizado con mostrador',
			desktopCustomerId: 7,
		});
		// El campo es de la reserva: ni viaja en la respuesta ni toca al cliente.
		expect(body).not.toHaveProperty('returnedAt');
		expect(state.clienteUpdates).toHaveLength(1);
		expect(state.clienteUpdates[0].data).toEqual({
			desktopId: 7,
			syncedWithDesktop: true,
		});
		expect(state.updates).toHaveLength(0);
		expect((state.logs[0].data as Obj).entity).toBe('CUSTOMER');
	});
});
