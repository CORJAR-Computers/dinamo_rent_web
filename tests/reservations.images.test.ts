import { describe, expect, it, vi } from 'vitest';
import { MAX_DATA_URL_CHARS } from '../src/lib/server/imageData.js';

/**
 * Regresión del endurecimiento de las imágenes de la reserva web.
 *
 * `POST /api/reservations` guardaba `docPhotoUrl`, `licensePhotoUrl` y
 * `signatureDataUrl` tal cual llegaban: cualquier cadena entraba en la base,
 * incluidas imágenes de megabytes o contenido que no es una imagen. Los tests
 * comprueban el 400 con el campo señalado y que una imagen legítima del
 * compresor del navegador sigue pasando la validación.
 */

vi.mock('#lib/server/adminAuth.js', () => ({
	isUserAdmin: () => false
}));

// El límite compartido tiene su propio test; aquí solo añadiría ruido.
vi.mock('#lib/server/rateLimit.js', () => ({
	checkRateLimit: async () => ({ allowed: true, remaining: 14, retryAfterSeconds: 0 }),
	resetRateLimit: async () => {}
}));

// Ninguna de estas peticiones debe llegar a la base: si la validación falla, se
// responde antes; si pasa, el vehículo se declara no disponible para cortar ahí.
vi.mock('#lib/server/db.js', () => ({
	db: {
		vehicle: {
			findUnique: async () => ({ id: 'veh-1', available: false }),
			findFirst: async () => null
		}
	}
}));

const { POST } = (await import('../src/routes/api/reservations/+server.js')) as unknown as {
	POST: Handler;
};

type Handler = (ctx: {
	request: Request;
	getClientAddress: () => string;
}) => Promise<Response>;

const BASE = {
	vehicleId: 'veh-1',
	pickupDate: '2026-12-01',
	returnDate: '2026-12-04',
	customerName: 'Ana',
	customerEmail: 'ana@example.com',
	customerPhone: '3001234567',
	customerIdNumber: '1020304050',
	termsAccepted: true
};

/** Data URL mínima y válida, del tipo que produce `imageCompression.ts`. */
const WEBP_VALIDA = 'data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEAAUAmJQBOgCHwAP7+4AAAAA==';
const PNG_VALIDO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
const CABECERA_PNG = 'data:image/png;base64,';

function reservar(extra: Record<string, unknown>): Promise<Response> {
	return POST({
		request: new Request('http://localhost/api/reservations', {
			method: 'POST',
			body: JSON.stringify({ ...BASE, ...extra })
		}),
		getClientAddress: () => '10.0.0.1'
	});
}

describe('POST /api/reservations — imágenes de la reserva', () => {
	it('rechaza un data URL que no es una imagen', async () => {
		const res = await reservar({ docPhotoUrl: 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==' });
		const body = (await res.json()) as Record<string, unknown>;

		expect(res.status).toBe(400);
		expect(body.field).toBe('docPhotoUrl');
		expect(String(body.error)).toContain('JPEG, PNG o WebP');
	});

	it('rechaza un valor que no es texto', async () => {
		const res = await reservar({ docPhotoUrl: 123 });
		const body = (await res.json()) as Record<string, unknown>;

		expect(res.status).toBe(400);
		expect(body.field).toBe('docPhotoUrl');
		expect(String(body.error)).toContain('data URL');
	});

	it('rechaza una imagen un carácter por encima del tope de tamaño', async () => {
		const justoEncima = `${CABECERA_PNG}${'A'.repeat(MAX_DATA_URL_CHARS - CABECERA_PNG.length + 1)}`;
		const res = await reservar({ licensePhotoUrl: justoEncima });
		const body = (await res.json()) as Record<string, unknown>;

		expect(res.status).toBe(400);
		expect(body.field).toBe('licensePhotoUrl');
		expect(String(body.error)).toContain('900 KB');
	});

	it('acepta una imagen en el tope y tres fotos al tope caben bajo el límite de 4,5 MB', async () => {
		const alTope = `${CABECERA_PNG}${'A'.repeat(MAX_DATA_URL_CHARS - CABECERA_PNG.length)}`;
		expect(alTope.length).toBe(MAX_DATA_URL_CHARS);

		const res = await reservar({
			docPhotoUrl: alTope,
			licensePhotoUrl: alTope,
			signatureDataUrl: alTope
		});
		const body = (await res.json()) as Record<string, unknown>;

		// Pasó la validación de imágenes: el 400 es el de disponibilidad.
		expect(body.field).toBeUndefined();
		expect(String(body.error)).toContain('no está disponible');
		// Tres fotos al tope más el sobre JSON deben caber bajo 4,5 MB.
		expect(alTope.length * 3).toBeLessThan(4_500_000);
	});

	it('rechaza texto que no es base64 aunque declare un MIME permitido', async () => {
		const res = await reservar({ signatureDataUrl: 'data:image/png;base64,<script>alert(1)</script>' });

		expect(res.status).toBe(400);
	});

	it('acepta las imágenes que produce el navegador y sigue con la reserva', async () => {
		const res = await reservar({
			docPhotoUrl: WEBP_VALIDA,
			licensePhotoUrl: PNG_VALIDO,
			signatureDataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQ=='
		});
		const body = (await res.json()) as Record<string, unknown>;

		// Pasó la validación de imágenes: el 400 que llega es el de disponibilidad,
		// no el de `field`, que solo se devuelve cuando una imagen es inválida.
		expect(res.status).toBe(400);
		expect(body.field).toBeUndefined();
		expect(String(body.error)).toContain('no está disponible');
	});

	it('no exige imágenes: sin data URL la reserva sigue su curso', async () => {
		const res = await reservar({ signatureDataUrl: '' });
		const body = (await res.json()) as Record<string, unknown>;

		expect(body.field).toBeUndefined();
		expect(String(body.error)).toContain('no está disponible');
	});
});
