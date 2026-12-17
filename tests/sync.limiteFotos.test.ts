import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_DATA_URL_CHARS } from '../src/lib/server/imageData.js';
import { crearPrismaFalso } from './helpers/fakePrisma.js';

/**
 * Límite de respuesta del feed con fotos del expediente.
 *
 * Vercel corta una respuesta de función en 4,5 MB. Una reserva con tres fotos
 * de 2 MB ya lo supera en `?code=`, y una página de `?pending=true` o
 * `/api/sync/events` con 50 reservas así lo supera muchas veces.
 *
 * Estos tests fijan la solución:
 *  - `?code=` conserva las fotos y, con el tope nuevo por foto
 *    (`MAX_DATA_URL_CHARS`), tres fotos caben bajo 4,5 MB.
 *  - `events` y `?pending=true` no entregan las fotos aunque la base las tenga,
 *    también si son heredadas del tope anterior.
 */

type Obj = Record<string, unknown>;
type Ctx = {
	url: URL;
	request: Request;
	cookies: { get: () => undefined };
};

vi.mock('#lib/server/adminAuth.js', () => ({
	verifySyncToken: () => true,
	isUserAdmin: () => true
}));

const { fake, crudo, limpiar } = crearPrismaFalso();

vi.mock('#lib/server/db.js', () => ({ db: fake, prisma: fake }));

const { GET: syncGet } = (await import('../src/routes/api/sync/+server.js')) as unknown as {
	GET: (ctx: Ctx) => Promise<Response>;
};
const { GET: eventsGet } = (await import('../src/routes/api/sync/events/+server.js')) as unknown as {
	GET: (ctx: Ctx) => Promise<Response>;
};

function ctx(ruta: string): Ctx {
	const url = new URL(`http://localhost${ruta}`);
	return {
		url,
		request: new Request(url, { headers: { 'x-sync-token': 'de-prueba' } }),
		cookies: { get: () => undefined }
	};
}

const CABECERA = 'data:image/webp;base64,';
const FOTO_AL_TOPE = CABECERA + 'A'.repeat(MAX_DATA_URL_CHARS - CABECERA.length);
/** Foto del tope anterior (2 millones de caracteres), compartida por referencia. */
const FOTO_HEREDADA = CABECERA + 'B'.repeat(2_000_000 - CABECERA.length);

const DATOS_BASE = {
	vehicleId: 'veh-1',
	status: 'PAGADA',
	synced: false,
	customerName: 'Ana',
	customerEmail: 'ana@example.com',
	customerPhone: '3001234567',
	customerIdNumber: '1020304050',
	pickupDate: new Date('2026-12-20T15:00:00Z'),
	returnDate: new Date('2026-12-23T15:00:00Z'),
	days: 3,
	baseAmount: 450000,
	totalAmount: 450000
};

async function crear(
	code: string,
	revision: number,
	fotos: { docPhotoUrl: string; licensePhotoUrl: string; signatureDataUrl: string }
): Promise<void> {
	// Escritura directa al almacén: estas pruebas miran la respuesta de las
	// rutas, no el cifrado (que tiene su propio test) y así no se cifran 50
	// reservas de 6 MB por prueba.
	await crudo.reservation.create({
		data: {
			...DATOS_BASE,
			code,
			syncRevision: revision,
			createdAt: new Date(Date.UTC(2026, 11, 1, 0, 0, revision)),
			...fotos
		}
	});
}

beforeEach(() => {
	limpiar();
});

describe('límite de 4,5 MB del feed con fotos del expediente', () => {
	it('`?code=` con tres fotos al tope cabe bajo 4,5 MB y las entrega intactas', async () => {
		await crear('DIN-2026-TOPE', 1, {
			docPhotoUrl: FOTO_AL_TOPE,
			licensePhotoUrl: FOTO_AL_TOPE,
			signatureDataUrl: FOTO_AL_TOPE
		});

		const res = await syncGet(ctx('/api/sync?code=DIN-2026-TOPE'));
		const texto = await res.text();
		const { reservation } = JSON.parse(texto) as { reservation: Obj };

		expect(res.status).toBe(200);
		expect(new TextEncoder().encode(texto).length).toBeLessThan(4_500_000);
		for (const campo of ['docPhotoUrl', 'licensePhotoUrl', 'signatureDataUrl']) {
			expect(reservation[campo], campo).toBe(FOTO_AL_TOPE);
		}
	});

	it('`?pending=true` con 50 reservas y fotos heredadas de 2 MB queda pequeño y sin fotos', async () => {
		const fotos = {
			docPhotoUrl: FOTO_HEREDADA,
			licensePhotoUrl: FOTO_HEREDADA,
			signatureDataUrl: FOTO_HEREDADA
		};
		for (let n = 1; n <= 50; n++) {
			await crear(`DIN-2026-P${String(n).padStart(2, '0')}`, n, fotos);
		}

		const res = await syncGet(ctx('/api/sync?pending=true&limit=50'));
		const texto = await res.text();
		const body = JSON.parse(texto) as { count: number; reservations: Obj[] };

		expect(res.status).toBe(200);
		expect(body.count).toBe(50);
		expect(texto.length).toBeLessThan(100_000);
		expect(texto).not.toContain('data:image');
		for (const fila of body.reservations) {
			for (const campo of ['docPhotoUrl', 'licensePhotoUrl', 'signatureDataUrl']) {
				expect(fila, campo).not.toHaveProperty(campo);
			}
		}
		// Sin fotos, la reserva sigue llegando completa para el ERP.
		expect(body.reservations[0].code).toBe('DIN-2026-P50');
	});

	it('`/api/sync/events` con 500 reservas y fotos heredadas de 2 MB queda pequeño y sin fotos', async () => {
		const fotos = {
			docPhotoUrl: FOTO_HEREDADA,
			licensePhotoUrl: FOTO_HEREDADA,
			signatureDataUrl: FOTO_HEREDADA
		};
		for (let n = 1; n <= 60; n++) {
			await crear(`DIN-2026-E${String(n).padStart(2, '0')}`, n, fotos);
		}

		const res = await eventsGet(ctx('/api/sync/events?since=0&limit=500'));
		const texto = await res.text();
		const body = JSON.parse(texto) as { count: number; reservations: Obj[] };

		expect(res.status).toBe(200);
		expect(body.count).toBe(60);
		expect(texto.length).toBeLessThan(100_000);
		expect(texto).not.toContain('data:image');
		for (const fila of body.reservations) {
			for (const campo of ['docPhotoUrl', 'licensePhotoUrl', 'signatureDataUrl']) {
				expect(fila, campo).not.toHaveProperty(campo);
			}
			expect(fila.payment ?? null).toBeDefined();
		}
	});
});
