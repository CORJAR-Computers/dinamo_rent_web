import type { RequestHandler } from './$types';
import { prisma } from '#lib/server/db.js';
import {
	hashFoto,
	resolverFotoVehiculo,
	type DatosFotoVehiculo
} from '#lib/server/imageData.js';

/**
 * GET /api/vehicles/[id]/imagen — sirve la foto del vehículo guardada en la base.
 *
 * Antes la foto vivía como data URL en `vehicles.image`, así que la home repetía
 * la imagen completa en el HTML (SSR e hidratación) y ni el navegador ni el CDN
 * podían cachearla aparte. Aquí los bytes salen como respuesta propia, con ETag y
 * `Cache-Control` inmutable: la URL lleva el hash de la foto (`?v=`), de modo que
 * cambiarla produce otra URL y ningún caché intermedio sirve la anterior.
 *
 * Un vehículo con URL externa o ruta del repo no apunta a este endpoint; su
 * `image` se sirve directo desde la fuente, como antes.
 */

// `s-maxage` es lo que mete la respuesta de la Function en la caché del CDN de
// Vercel (`max-age` solo no basta); `stale-while-revalidate` le deja servir la
// foto vieja mientras revalida. Vercel consume esas dos directivas y las quita
// antes de entregar la respuesta, así que en producción el cliente ve
// `public, max-age=31536000, immutable`: es lo esperado, no un fallo. No
// «arreglar» la constante quitándolas, que dejaría el endpoint sin caché de CDN.
const CACHE_INMUTABLE =
	'public, max-age=31536000, s-maxage=31536000, stale-while-revalidate=86400, immutable';

// 404 y no 302: este endpoint sólo sirve bytes de `vehicle_photos`, y si el
// vehículo tiene una foto estática o externa su `image` ya apunta a la fuente
// directa, así que nadie debería pedirla aquí. Un redirect obligaría a cachear
// en dos saltos y con `Cache-Control` mutable (el 302 se cachea por defecto);
// no restaurar el 302: el 404 es el contrato.
const sinFoto = () => new Response('Foto no encontrada', { status: 404 });

export const GET: RequestHandler = async ({ params, request }) => {
	const id = params.id;
	if (!id) return sinFoto();

	let datos: DatosFotoVehiculo | null;

	try {
		datos = await prisma.vehicle.findUnique({
			where: { id },
			select: {
				image: true,
				photo: { select: { data: true, contentType: true } }
			}
		});
	} catch (err) {
		console.error(`Error leyendo la foto del vehículo ${id}:`, err);
		return new Response('Foto no disponible', { status: 503 });
	}

	const foto = datos ? resolverFotoVehiculo(datos) : null;
	if (!foto) return sinFoto();

	const etag = `"${hashFoto(foto.bytes)}"`;
	const headers = { 'cache-control': CACHE_INMUTABLE, etag };

	if (request.headers.get('if-none-match') === etag) {
		return new Response(null, { status: 304, headers });
	}

	return new Response(foto.bytes, {
		status: 200,
		headers: {
			...headers,
			'content-type': foto.contentType,
			'x-content-type-options': 'nosniff'
		}
	});
};
