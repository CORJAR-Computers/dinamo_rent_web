import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `POST /api/reservations` con disponibilidad por ventana real de tiempo.
 *
 * Antes el solapamiento se decidía solo por fechas: una reserva que devolvía a
 * las 10:00 bloqueaba la entrega de las 12:00 del mismo día. Estas pruebas fijan
 * que se miran las horas, que la comprobación va dentro de la transacción con
 * bloqueo por vehículo y que un cuerpo que no es JSON responde 400 y no 500.
 */

type Obj = Record<string, unknown>;

const estado = vi.hoisted(() => ({
	reservas: [] as Obj[],
	creadas: [] as Obj[],
	bloqueosDentro: 0,
	bloqueosFuera: 0,
	consultasDentro: 0,
	consultasFuera: 0,
	transacciones: 0,
	transaccionActiva: 0
}));

vi.mock('#lib/server/adminAuth.js', () => ({
	isUserAdmin: () => false,
	verifySyncToken: () => false
}));

vi.mock('#lib/server/rateLimit.js', () => ({
	checkRateLimit: async () => ({ allowed: true, remaining: 14, retryAfterSeconds: 0 }),
	resetRateLimit: async () => {}
}));

const vehiculo = {
	id: 'veh-1',
	name: 'Onix',
	plate: 'ABC123',
	image: '/onix.webp',
	available: true,
	units: 1,
	pricePerDay: 120_000,
	deposit: 1_000_000
};

const cliente = {
	id: 'cli_1',
	docType: 'CC',
	docNumber: '1020304050',
	names: 'Ana',
	lastnames: 'Pérez',
	fullName: 'Ana Pérez',
	email: 'ana@example.com',
	phone: '3001234567',
	license: null,
	licenseExp: null,
	desktopId: null
};

vi.mock('#lib/server/db.js', () => {
	const crearReserva = async (args: Obj) => {
		const data = args.data as Obj;
		estado.creadas.push(data);
		return {
			...data,
			id: 'res-1',
			status: 'PENDIENTE',
			synced: false,
			desktopRef: null,
			customer: cliente,
			vehicle: vehiculo
		};
	};

	// El cliente de transacción es otro objeto: si el alta usa `db` para el
	// bloqueo o la consulta de disponibilidad, la prueba lo detecta.
	const txn: Obj = {
		$executeRaw: async () => {
			if (estado.transaccionActiva <= 0) {
				throw new Error('El bloqueo por vehículo se tomó fuera de la transacción');
			}
			estado.bloqueosDentro += 1;
			return 0;
		},
		reservation: {
			findMany: async () => {
				if (estado.transaccionActiva <= 0) {
					throw new Error('La consulta de disponibilidad se hizo fuera de la transacción');
				}
				estado.consultasDentro += 1;
				return estado.reservas;
			},
			create: crearReserva
		},
		customer: { upsert: async () => cliente },
		insuranceBlock: { create: async () => ({}) },
		syncLog: { create: async () => ({}) }
	};

	const db: Obj = {
		vehicle: {
			findUnique: async () => vehiculo,
			findFirst: async () => null
		},
		reservation: {
			findMany: async () => {
				estado.consultasFuera += 1;
				return estado.reservas;
			},
			findUnique: async () => null,
			create: crearReserva
		},
		$executeRaw: async () => {
			estado.bloqueosFuera += 1;
			return 0;
		},
		$transaction: async (fn: (txn: Obj) => Promise<unknown>) => {
			estado.transacciones += 1;
			estado.transaccionActiva += 1;
			try {
				return await fn(txn);
			} finally {
				estado.transaccionActiva -= 1;
			}
		}
	};

	return { db, prisma: db };
});

const { POST } = (await import('../src/routes/api/reservations/+server.js')) as unknown as {
	POST: (ctx: Obj) => Promise<Response>;
};

const CUERPO = {
	vehicleId: 'veh-1',
	pickupDate: '2026-12-01',
	returnDate: '2026-12-01',
	customerName: 'Ana',
	customerLastname: 'Pérez',
	customerEmail: 'ana@example.com',
	customerPhone: '3001234567',
	customerIdNumber: '1020304050',
	termsAccepted: true
};

function reservar(extra: Obj = {}): Promise<Response> {
	return POST({
		request: new Request('http://localhost/api/reservations', {
			method: 'POST',
			body: JSON.stringify({ ...CUERPO, ...extra })
		}),
		getClientAddress: () => '10.0.0.1'
	});
}

beforeEach(() => {
	estado.creadas = [];
	estado.bloqueosDentro = 0;
	estado.bloqueosFuera = 0;
	estado.consultasDentro = 0;
	estado.consultasFuera = 0;
	estado.transacciones = 0;
	estado.transaccionActiva = 0;
	estado.reservas = [
		{
			pickupDate: new Date('2026-12-01T00:00:00.000Z'),
			returnDate: new Date('2026-12-01T00:00:00.000Z'),
			pickupTime: '08:00',
			returnTime: '10:00',
			returnedAt: null
		}
	];
});

describe('POST /api/reservations — disponibilidad por horas', () => {
	it('acepta entregar a las 12:00 el mismo día que otra reserva devuelve a las 10:00', async () => {
		const res = await reservar({ pickupTime: '12:00', returnTime: '14:00' });

		expect(res.status).toBe(200);
		expect(estado.creadas).toHaveLength(1);
		expect(estado.creadas[0]).toMatchObject({
			pickupTime: '12:00',
			returnTime: '14:00'
		});
	});

	it('bloquea con 409 si las horas se pisan', async () => {
		const res = await reservar({ pickupTime: '09:00', returnTime: '12:00' });
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(409);
		expect(String(body.error)).toContain('no está disponible');
		expect(estado.creadas).toHaveLength(0);
	});

	it('toma el bloqueo por vehículo dentro de la transacción antes de mirar la disponibilidad', async () => {
		await reservar({ pickupTime: '12:00', returnTime: '14:00' });

		expect(estado.transacciones).toBe(1);
		expect(estado.bloqueosDentro).toBe(1);
		expect(estado.bloqueosFuera).toBe(0);
		// La consulta de disponibilidad también va dentro de la misma transacción.
		expect(estado.consultasDentro).toBe(1);
		expect(estado.consultasFuera).toBe(0);
	});

	it('rechaza con 400 un cuerpo que no es JSON válido', async () => {
		const res = await POST({
			request: new Request('http://localhost/api/reservations', {
				method: 'POST',
				body: '{no es json'
			}),
			getClientAddress: () => '10.0.0.1'
		});

		expect(res.status).toBe(400);
		expect(estado.creadas).toHaveLength(0);
	});
});
