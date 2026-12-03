import type { RequestHandler } from './$types';
import { prisma } from '#lib/server/db.js';
import { decodificarImagenDataUrl, hashFoto } from '#lib/server/imageData.js';

/**
 * GET /api/vehicles/[id]/imagen — sirve la foto del vehículo guardada en la base.
 *
 * Antes la foto vivía como data URL en `vehicles.image`, así que la home repetía
 * la imagen completa en el HTML (SSR e hidratación) y ni el navegador ni el CDN
 * podían cachearla aparte. Aquí los bytes salen como respuesta propia, con ETag y
 * `Cache-Control` inmutable: la URL lleva el hash de la foto (`?v=`), de modo que
 * cambiarla produce otra URL y ningún caché intermedio sirve la anterior.
 *
 * El vehículo puede seguir apuntando a una URL externa o a una ruta del repo; en
 * ese caso se redirige a la fuente para no romper el panel mientras se migra.
 */

const CACHE_INMUTABLE =
	'public, max-age=31536000, s-maxage=31536000, stale-while-revalidate=86400, immutable';

/** Tope para fotos heredadas: las que aún están como data URL en la columna. */
const MAX_BYTES_HEREDADA = 2_000_000;

interface DatosFoto {
	image: string;
	photo: { data: Uint8Array; contentType: string } | null;
}

function respuestaFoto(
	foto: { bytes: Uint8Array; contentType: string },
	request: Request
): Response {
	const etag = `"${hashFoto(foto.bytes)}"`;
	const headers = { 'cache-control': CACHE_INMUTABLE, etag };

	if (request.headers.get('if-none-match') === etag) {
		return new Response(null, { status: 304, headers });
	}

	// Copia explícita: el cuerpo de `Response` no admite vistas sobre memoria
	// compartida, y `Bytes` de Prisma llega como `Uint8Array<ArrayBufferLike>`.
	return new Response(new Uint8Array(foto.bytes), {
		status: 200,
		headers: {
			...headers,
			'content-type': foto.contentType,
			'content-length': String(foto.bytes.length),
			'x-content-type-options': 'nosniff'
		}
	});
}

export const GET: RequestHandler = async ({ params, request }) => {
	const id = params.id;
	if (!id) return new Response('Foto no encontrada', { status: 404 });

	let datos: DatosFoto | null;

	try {
		datos = await prisma.vehicle.findUnique({
			where: { id },
			select: {
				image: true,
				photo: { select: { data: true, contentType: true } }
			}
		});
	} catch (err) {
		// Sin la tabla `vehicle_photos` (migración aún no aplicada) todavía se puede
		// servir la foto heredada de la columna; solo falla si tampoco hay vehículo.
		try {
			const heredado = await prisma.vehicle.findUnique({
				where: { id },
				select: { image: true }
			});
			datos = heredado ? { ...heredado, photo: null } : null;
		} catch (errHeredado) {
			console.error(`Error leyendo la foto del vehículo ${id}:`, err, errHeredado);
			return new Response('Foto no disponible', { status: 503 });
		}
	}

	if (!datos) return new Response('Foto no encontrada', { status: 404 });

	if (datos.photo) {
		return respuestaFoto(
			{ bytes: datos.photo.data, contentType: datos.photo.contentType },
			request
		);
	}

	// Vehículo anterior a la migración: la foto sigue como data URL en la columna.
	if (datos.image.startsWith('data:')) {
		const heredada = decodificarImagenDataUrl(datos.image, MAX_BYTES_HEREDADA, 'image');
		if (!heredada.foto) return new Response('Foto no encontrada', { status: 404 });
		return respuestaFoto(heredada.foto, request);
	}

	// URL externa o ruta estática de la app: el navegador va directo a la fuente.
	if (datos.image.startsWith('https://') || /^\/images\/[\w./%+-]+$/.test(datos.image)) {
		return new Response(null, {
			status: 302,
			headers: { location: datos.image, 'cache-control': 'public, max-age=3600' }
		});
	}

	return new Response('Foto no encontrada', { status: 404 });
};
