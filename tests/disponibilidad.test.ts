import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Disponibilidad por ventana real de tiempo (fecha y hora).
 *
 * Antes solo se comparaban fechas: una devolución a las 10:00 y una entrega a
 * las 12:00 del mismo día se veían como choque. Ahora las dos rutas
 * (`POST /api/reservations` y `GET /api/reservations/check-availability`) usan
 * la misma ventana, y una reserva con devolución real registrada libera el
 * coche en ese instante si volvió antes de lo pactado.
 */

type Obj = Record<string, unknown>;

const { contarSolapes, ventanaDeReserva } = await import(
	'../src/lib/server/disponibilidad.js'
);

const dia = (ymd: string) => new Date(`${ymd}T00:00:00.000Z`);

function ventana(pickupDate: Date, pickupTime: string, returnDate: Date, returnTime: string) {
	return ventanaDeReserva({ pickupDate, pickupTime, returnDate, returnTime })!;
}

describe('disponibilidad — ventana real', () => {
	it('dos reservas del mismo día sin horas en común no se pisan', () => {
		const manana = ventana(dia('2026-12-01'), '08:00', dia('2026-12-01'), '10:00');
		const tarde = ventana(dia('2026-12-01'), '12:00', dia('2026-12-01'), '14:00');

		expect(contarSolapes([{ pickupDate: dia('2026-12-01'), returnDate: dia('2026-12-01'), pickupTime: '08:00', returnTime: '10:00' }], tarde)).toBe(0);
		expect(contarSolapes([{ pickupDate: dia('2026-12-01'), returnDate: dia('2026-12-01'), pickupTime: '08:00', returnTime: '10:00' }], manana)).toBe(1);
	});

	it('devolver a las 10:00 y entregar a las 10:00 no es solape', () => {
		const anterior = ventana(dia('2026-12-01'), '08:00', dia('2026-12-01'), '10:00');
		const siguiente = ventana(dia('2026-12-01'), '10:00', dia('2026-12-01'), '12:00');

		expect(contarSolapes([{ pickupDate: dia('2026-12-01'), returnDate: dia('2026-12-01'), pickupTime: '08:00', returnTime: '10:00' }], siguiente)).toBe(0);
		expect(contarSolapes([{ pickupDate: dia('2026-12-01'), returnDate: dia('2026-12-01'), pickupTime: '08:00', returnTime: '10:00' }], anterior)).toBe(1);
	});

	it('una entrega a las 09:00 cuando la anterior devuelve a las 10:00 sí choca', () => {
		const nueva = ventana(dia('2026-12-01'), '09:00', dia('2026-12-01'), '12:00');

		expect(contarSolapes([{ pickupDate: dia('2026-12-01'), returnDate: dia('2026-12-01'), pickupTime: '08:00', returnTime: '10:00' }], nueva)).toBe(1);
	});

	it('con devolución real registrada antes de lo pactado, el coche queda libre desde ese instante', () => {
		const ventanaLibre = ventana(dia('2026-12-01'), '12:00', dia('2026-12-02'), '10:00');
		const ocupante = {
			pickupDate: dia('2026-11-30'),
			returnDate: dia('2026-12-02'),
			pickupTime: '10:00',
			returnTime: '10:00',
			returnedAt: new Date('2026-12-01T09:00:00.000Z')
		};

		expect(contarSolapes([ocupante], ventanaLibre)).toBe(0);
	});

	it('sin devolución real, la ventana pactada sigue ocupando', () => {
		const ventanaLibre = ventana(dia('2026-12-01'), '12:00', dia('2026-12-02'), '10:00');
		const ocupante = {
			pickupDate: dia('2026-11-30'),
			returnDate: dia('2026-12-02'),
			pickupTime: '10:00',
			returnTime: '10:00'
		};

		expect(contarSolapes([ocupante], ventanaLibre)).toBe(1);
	});

	it('unas horas guardadas imposibles ocupan el día completo en lugar de ignorarse', () => {
		const nueva = ventana(dia('2026-12-01'), '12:00', dia('2026-12-01'), '14:00');
		const corrupta = {
			pickupDate: dia('2026-12-01'),
			returnDate: dia('2026-12-01'),
			pickupTime: '18:00',
			returnTime: '08:00'
		};

		expect(contarSolapes([corrupta], nueva)).toBe(1);
	});
});

const estado = vi.hoisted(() => ({
	vehiculo: { id: 'veh-1', available: true, units: 1 } as Obj,
	reservas: [] as Obj[]
}));

vi.mock('#lib/server/db.js', () => ({
	db: {
		vehicle: {
			findUnique: async () => estado.vehiculo,
			findFirst: async () => null
		},
		reservation: {
			findMany: async () => estado.reservas
		}
	}
}));

const { GET } = (await import(
	'../src/routes/api/reservations/check-availability/+server.js'
)) as unknown as {
	GET: (ctx: { url: URL }) => Promise<Response>;
};

function consultar(params: Obj): Promise<Response> {
	const url = new URL('http://localhost/api/reservations/check-availability');
	url.searchParams.set('vehicleId', 'veh-1');
	for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
	return GET({ url });
}

describe('GET /api/reservations/check-availability — mismas horas que la reserva', () => {
	beforeEach(() => {
		estado.vehiculo = { id: 'veh-1', available: true, units: 1 };
		estado.reservas = [
			{
				pickupDate: dia('2026-12-01'),
				returnDate: dia('2026-12-01'),
				pickupTime: '08:00',
				returnTime: '10:00',
				returnedAt: null
			}
		];
	});

	it('permite entregar a las 12:00 el mismo día que otra devuelve a las 10:00', async () => {
		const res = await consultar({
			pickupDate: '2026-12-01',
			returnDate: '2026-12-01',
			pickupTime: '12:00',
			returnTime: '14:00'
		});
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(body.available).toBe(true);
		expect(body.activeReservationsCount).toBe(0);
	});

	it('bloquea si las horas se pisan', async () => {
		const res = await consultar({
			pickupDate: '2026-12-01',
			returnDate: '2026-12-01',
			pickupTime: '09:00',
			returnTime: '12:00'
		});
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(body.available).toBe(false);
		expect(body.activeReservationsCount).toBe(1);
	});

	it('una hora inválida usa el mismo 10:00 por defecto que la creación de la reserva', async () => {
		// pickupTime inválido -> 10:00; con devolución a las 14:00 no choca con 08:00-10:00.
		const pickupInvalido = await consultar({
			pickupDate: '2026-12-01',
			returnDate: '2026-12-01',
			pickupTime: 'no-es-hora',
			returnTime: '14:00'
		});
		const bodyPickup = (await pickupInvalido.json()) as Obj;

		expect(pickupInvalido.status).toBe(200);
		expect(bodyPickup.available).toBe(true);
		expect(bodyPickup.activeReservationsCount).toBe(0);

		// returnTime inválido -> 10:00; la ventana 08:00-10:00 sí choca con la existente.
		const returnInvalido = await consultar({
			pickupDate: '2026-12-01',
			returnDate: '2026-12-01',
			pickupTime: '08:00',
			returnTime: 'no-es-hora'
		});
		const bodyReturn = (await returnInvalido.json()) as Obj;

		expect(returnInvalido.status).toBe(200);
		expect(bodyReturn.available).toBe(false);
		expect(bodyReturn.activeReservationsCount).toBe(1);
	});

	it('rechaza una devolución que no es posterior a la entrega', async () => {
		const res = await consultar({
			pickupDate: '2026-12-01',
			returnDate: '2026-12-01',
			pickupTime: '10:00',
			returnTime: '10:00'
		});

		expect(res.status).toBe(400);
	});
});
