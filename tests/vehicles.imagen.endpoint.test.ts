import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hashFoto } from '../src/lib/server/imageData.js';

/**
 * Regresión de `/api/vehicles/[id]/imagen`, el endpoint que sirve los bytes de
 * `vehicle_photos`.
 *
 * Los bytes salen con una caché inmutable de un año, así que el contrato no es
 * solo «devuelve la foto»: la respuesta tiene que traer `ETag` derivado de los
 * bytes y revalidarse con `If-None-Match` (304), o el CDN serviría una foto
 * vieja para siempre. Y cuando el vehículo tiene una foto estática o externa
 * tiene que ser 404, nunca un 302 con caché mutable.
 *
 * El mock de Prisma devuelve exactamente la forma del `select` del endpoint
 * (`image` y `photo`), que es lo único que decide qué se sirve.
 */

type Obj = Record<string, unknown>;

const state = vi.hoisted(() => ({
	fila: null as Obj | null,
	fallo: null as Error | null
}));

vi.mock('#lib/server/db.js', () => ({
	prisma: {
		vehicle: {
			findUnique: async () => {
				if (state.fallo) throw state.fallo;
				return state.fila;
			}
		}
	}
}));

const { GET } = (await import('../src/routes/api/vehicles/[id]/imagen/+server.js')) as unknown as {
	GET: (ctx: { params: { id: string }; request: Request }) => Promise<Response>;
};

/** WebP mínimo válido (cabecera RIFF…WEBP), del tipo que guarda el panel. */
const BYTES_WEBP = new Uint8Array(
	Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEAAUAmJQBOgCHwAP7+4AAAAA==', 'base64')
);

const pedir = (id = 'cm3vehiculo123', ifNoneMatch?: string) =>
	GET({
		params: { id },
		request: new Request(`https://dinamorentacar.co/api/vehicles/${id}/imagen`, {
			headers: ifNoneMatch ? { 'if-none-match': ifNoneMatch } : undefined
		})
	});

beforeEach(() => {
	state.fila = null;
	state.fallo = null;
});

describe('GET /api/vehicles/[id]/imagen — foto guardada', () => {
	it('responde 200 con los bytes y el tipo guardados', async () => {
		state.fila = {
			image: '/api/vehicles/cm3vehiculo123/imagen?v=a1b2c3d4e5f60718',
			photo: { data: BYTES_WEBP, contentType: 'image/webp' }
		};

		const res = await pedir();

		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toBe('image/webp');
		expect(res.headers.get('x-content-type-options')).toBe('nosniff');
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(BYTES_WEBP);
	});

	it('entrega el ETag de los bytes y la caché inmutable', async () => {
		state.fila = {
			image: '/api/vehicles/cm3vehiculo123/imagen?v=a1b2c3d4e5f60718',
			photo: { data: BYTES_WEBP, contentType: 'image/webp' }
		};

		const res = await pedir();
		const etag = res.headers.get('etag');
		const cacheControl = res.headers.get('cache-control') ?? '';

		// El ETag es el hash de los bytes: si se sirviera otro, la caché
		// inmutable no se invalidaría al cambiar la foto.
		expect(etag).toBe(`"${hashFoto(BYTES_WEBP)}"`);
		expect(cacheControl).toContain('max-age=31536000');
		expect(cacheControl).toContain('s-maxage=31536000');
		expect(cacheControl).toContain('immutable');
	});

	it('responde 304 sin cuerpo cuando If-None-Match coincide con el ETag', async () => {
		state.fila = {
			image: '/api/vehicles/cm3vehiculo123/imagen?v=a1b2c3d4e5f60718',
			photo: { data: BYTES_WEBP, contentType: 'image/webp' }
		};

		const primera = await pedir();
		const etag = primera.headers.get('etag') ?? '';

		const segunda = await pedir('cm3vehiculo123', etag);

		expect(segunda.status).toBe(304);
		expect(segunda.headers.get('etag')).toBe(etag);
		expect(segunda.headers.get('cache-control')).toContain('immutable');
		expect(await segunda.text()).toBe('');
	});

	it('no responde 304 con un If-None-Match de otra foto', async () => {
		state.fila = {
			image: '/api/vehicles/cm3vehiculo123/imagen?v=a1b2c3d4e5f60718',
			photo: { data: BYTES_WEBP, contentType: 'image/webp' }
		};

		const res = await pedir('cm3vehiculo123', '"0000000000000000"');

		expect(res.status).toBe(200);
	});
});

describe('GET /api/vehicles/[id]/imagen — foto heredada en la columna', () => {
	it('sirve como 200 el data URL de `vehicles.image`, con su tipo real y su ETag', async () => {
		// Vehículo anterior a la migración: los píxeles siguen en la columna y no
		// hay fila en `vehicle_photos`.
		state.fila = {
			image: 'data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEAAUAmJQBOgCHwAP7+4AAAAA==',
			photo: null
		};

		const res = await pedir('cm3heredado01');

		expect(res.status).toBe(200);
		// El tipo sale de la firma del archivo, no del MIME que declara la cadena.
		expect(res.headers.get('content-type')).toBe('image/webp');
		expect(res.headers.get('etag')).toBe(`"${hashFoto(BYTES_WEBP)}"`);
		expect(res.headers.get('cache-control')).toContain('immutable');
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(BYTES_WEBP);
	});

	it('prefiere la fila de `vehicle_photos` si además existe', async () => {
		const otrosBytes = new Uint8Array([
			0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01
		]);

		state.fila = {
			image: 'data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEAAUAmJQBOgCHwAP7+4AAAAA==',
			photo: { data: otrosBytes, contentType: 'image/jpeg' }
		};

		const res = await pedir('cm3heredado02');

		expect(res.headers.get('content-type')).toBe('image/jpeg');
		expect(res.headers.get('etag')).toBe(`"${hashFoto(otrosBytes)}"`);
	});
});

describe('GET /api/vehicles/[id]/imagen — fallo de la base', () => {
	it('responde 503 con un mensaje genérico, sin filtrar el error de Prisma', async () => {
		// El error real lleva la cadena de conexión: nada de eso puede salir al cliente.
		state.fallo = new Error(
			'Connection failed: postgresql://app:secreto@db.interno:5432/neondb no responde'
		);
		const logServidor = vi.spyOn(console, 'error').mockImplementation(() => {});

		const res = await pedir('cm3vehiculo123');
		const cuerpo = await res.text();

		expect(res.status).toBe(503);
		expect(cuerpo).toBe('Foto no disponible');
		expect(cuerpo).not.toContain('secreto');
		expect(cuerpo).not.toContain('postgresql://');
		expect(cuerpo).not.toContain('db.interno');
		expect(cuerpo).not.toContain('Connection failed');
		// El detalle sí queda en el log del servidor, donde no lo ve el cliente.
		expect(logServidor).toHaveBeenCalled();
	});
});

describe('GET /api/vehicles/[id]/imagen — sin foto guardada', () => {
	it('responde 404 para una foto estática del repositorio', async () => {
		state.fila = { image: '/images/flota/rio.jpg', photo: null };

		const res = await pedir('rio');

		expect(res.status).toBe(404);
		expect(await res.text()).toBe('Foto no encontrada');
		// Sin redirección y sin caché inmutable: el 404 no se queda pegado en el CDN.
		expect(res.headers.get('location')).toBeNull();
		expect(res.headers.get('etag')).toBeNull();
		expect(res.headers.get('cache-control') ?? '').not.toContain('immutable');
	});

	it('responde 404 para una URL externa', async () => {
		state.fila = {
			image: 'https://images.unsplash.com/photo-1549399542-7e3f8b79c341',
			photo: null
		};

		expect((await pedir('onix-turbo')).status).toBe(404);
	});

	it('responde 404 cuando el vehículo no existe', async () => {
		state.fila = null;

		expect((await pedir('no-existe')).status).toBe(404);
	});
});
