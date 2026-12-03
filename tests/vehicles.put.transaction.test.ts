import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Cookies } from '@sveltejs/kit';
import type { PrismaClient } from '#generated/client.js';

/**
 * El PUT cambia `vehicles.image` y la foto de `vehicle_photos` en una sola
 * transacción. Si el update del vehículo falla (aquí, un `plate` que ya existe),
 * el borrado de la foto tiene que deshacerse con él: si no, `image` seguiría
 * apuntando a `/api/vehicles/<id>/imagen` y esa tarjeta daría 404.
 *
 * Corre contra un Postgres real porque el rollback es comportamiento del motor,
 * no del código: un mock no lo probaría. Solo se ejecuta cuando `DATABASE_URL`
 * apunta a localhost —el servicio del CI—, así que en local con Neon queda
 * saltada y no toca la base de producción.
 */

vi.mock('#lib/server/adminAuth.js', () => ({
	isUserAdmin: () => true
}));

const databaseUrl = process.env.DATABASE_URL ?? '';

function hostDe(url: string): string {
	try {
		return new URL(url).hostname;
	} catch {
		return '';
	}
}

const esPostgresLocal = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostDe(databaseUrl));

const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const idConFoto = `prueba-rollback-${run}`;
const idConflicto = `prueba-conflicto-${run}`;
const plateConflicto = `ZZ${run}`.toUpperCase().slice(0, 12);

/** WebP mínimo válido, igual que el que produce el compresor del panel. */
const BYTES_FOTO = new Uint8Array(
	Buffer.from(
		'UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEAAUAmJQBOgCHwAP7+4AAAAA==',
		'base64'
	)
);

type Handler = (ctx: {
	params: { id: string };
	request: Request;
	cookies: Cookies;
}) => Promise<Response>;

let prisma: PrismaClient;
let hashFoto: (bytes: Uint8Array) => string;
let PUT: Handler;

const imagenOriginal = () => `/api/vehicles/${idConFoto}/imagen?v=${hashOriginal}`;
let hashOriginal = '';

/** Llamada al handler del PUT con la sesión de admin ya resuelta por el mock. */
function put(id: string, body: unknown): Promise<Response> {
	return PUT({
		params: { id },
		request: new Request(`http://localhost/api/vehicles/${id}`, {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		}),
		cookies: { get: () => undefined } as unknown as Cookies
	});
}

describe.skipIf(!esPostgresLocal)('PUT /api/vehicles/[id] — transacción de la foto', () => {
	beforeAll(async () => {
		({ prisma } = await import('#lib/server/db.js'));
		({ hashFoto } = await import('#lib/server/imageData.js'));
		({ PUT } = (await import('../src/routes/api/vehicles/[id]/+server.js')) as unknown as {
			PUT: Handler;
		});

		hashOriginal = hashFoto(BYTES_FOTO);
	});

	beforeEach(async () => {
		await prisma.vehicle.deleteMany({ where: { id: { in: [idConFoto, idConflicto] } } });

		await prisma.vehicle.create({
			data: {
				id: idConflicto,
				name: 'Prueba conflicto',
				category: 'ECONOMICO',
				pricePerDay: 100_000,
				image: '/images/flota/rio.jpg',
				plate: plateConflicto
			}
		});

		await prisma.vehicle.create({
			data: {
				id: idConFoto,
				name: 'Prueba rollback',
				category: 'ECONOMICO',
				pricePerDay: 100_000,
				image: imagenOriginal(),
				plate: `${plateConflicto}B`
			}
		});

		await prisma.vehiclePhoto.create({
			data: {
				vehicleId: idConFoto,
				data: BYTES_FOTO,
				contentType: 'image/webp',
				hash: hashOriginal
			}
		});
	});

	afterAll(async () => {
		await prisma.vehicle.deleteMany({ where: { id: { in: [idConFoto, idConflicto] } } });
	});

	it('deja la foto y el image anterior intactos si el update del vehículo falla', async () => {
		const errores = vi.spyOn(console, 'error').mockImplementation(() => {});

		// Cambiar la foto por una ruta del repo borra los bytes; el `plate`
		// duplicado hace fallar el update del vehículo en la misma transacción.
		const respuesta = await put(idConFoto, {
			image: '/images/flota/onix.jpg',
			plate: plateConflicto
		});

		expect(respuesta.status).toBe(500);
		expect(errores).toHaveBeenCalled();

		const vehiculo = await prisma.vehicle.findUnique({ where: { id: idConFoto } });
		expect(vehiculo?.image, 'la columna quedó apuntando a otra imagen').toBe(imagenOriginal());

		const foto = await prisma.vehiclePhoto.findUnique({ where: { vehicleId: idConFoto } });
		expect(foto, 'el borrado de la foto no se deshizo con el update fallido').not.toBeNull();
		expect(foto?.hash).toBe(hashOriginal);
		expect(Buffer.from(foto?.data ?? []).equals(Buffer.from(BYTES_FOTO))).toBe(true);
	});

	it('sin conflicto sí aplica el cambio, guarda el resto de campos y borra la foto', async () => {
		const plateNuevo = `${plateConflicto}N`;
		const respuesta = await put(idConFoto, {
			image: '/images/flota/onix.jpg',
			plate: plateNuevo.toLowerCase(),
			units: 3,
			features: ['Aire Acondicionado', 'Bluetooth']
		});

		expect(respuesta.status).toBe(200);

		const vehiculo = await prisma.vehicle.findUnique({ where: { id: idConFoto } });
		expect(vehiculo?.image).toBe('/images/flota/onix.jpg');
		// El PUT actualiza el vehículo entero: si un campo deja de copiarse a
		// `updateData`, el panel guarda el resto y descarta ese en silencio.
		expect(vehiculo?.plate).toBe(plateNuevo);
		expect(vehiculo?.units).toBe(3);
		expect(vehiculo?.features).toEqual(['Aire Acondicionado', 'Bluetooth']);
		expect(await prisma.vehiclePhoto.count({ where: { vehicleId: idConFoto } })).toBe(0);
	});
});
