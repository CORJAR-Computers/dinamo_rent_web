import { createHash } from 'node:crypto';

/**
 * imageData.ts — Imágenes de la web: data URL, rutas locales y foto de flota.
 *
 * La web comprime cédula, licencia y firma a WebP/JPEG en el navegador
 * (`utils/imageCompression.ts`) y el servidor guardaba la cadena tal cual: cabía
 * cualquier cosa, incluido contenido que no es una imagen o una imagen de
 * megabytes. Aquí se acota el tipo y el tamaño antes de escribir en la base.
 *
 * Para la foto de un vehículo se decodifica a bytes: los píxeles no viven en
 * `vehicles.image` (una columna de texto que la home repetía en el HTML), sino en
 * la tabla `vehicle_photos`; la columna queda con la URL del endpoint que los
 * sirve (`/api/vehicles/<id>/imagen?v=<hash>`).
 */

/** Tipos que produce el compresor del navegador, más PNG por compatibilidad. */
const MIME_PERMITIDOS = ['image/jpeg', 'image/png', 'image/webp'];

/**
 * Tope del data URL completo de una reserva (~1,5 MB de base64). El compresor
 * deja las fotos muy por debajo (1280 px, calidad 0,75), así que no rechaza nada
 * legítimo y evita que una petición infle la base.
 */
const MAX_DATA_URL_CHARS = 2_000_000;

/**
 * Tope de la foto de un vehículo ya decodificada. El compresor del panel la deja
 * en ~20 KB (800 px, calidad 0,6); 400 KB dan margen para fotos antiguas
 * cargadas a mano sin permitir que una petición llene la base.
 */
export const MAX_BYTES_FOTO_VEHICULO = 400 * 1024;

/**
 * Tope para una foto heredada, todavía como data URL en `vehicles.image`: se
 * guardó cuando no había límite propio, así que solo se acota a lo que ya
 * aceptaba la validación general.
 */
const MAX_BYTES_FOTO_HEREDADA = 2_000_000;

/** Foto ya decodificada, lista para guardarse en `vehicle_photos`. */
export interface FotoVehiculo {
	bytes: Uint8Array<ArrayBuffer>;
	contentType: string;
}

interface ImagenValidada {
	/** Data URL normalizado, o `null` si el campo venía vacío. */
	valor: string | null;
	/** Foto decodificada; solo cuando el valor era un data URL. */
	foto?: FotoVehiculo;
	/** Motivo del rechazo; solo cuando la imagen no es válida. */
	error?: string;
}

/** Ruta servida por la propia app (`/images/flota/onix.jpg`), como las del seed. */
const RUTA_LOCAL_IMAGEN = /^\/(?!\/)[\w./%+-]+\.(jpe?g|png|webp)$/i;

/**
 * URL del endpoint que sirve la foto guardada en la base. Se acepta como valor
 * de `vehicle.image` porque es la URL que el servidor guardó: el panel la
 * reenvía tal cual al editar un vehículo y no hay que volver a escribirla.
 */
const URL_FOTO_VEHICULO = /^\/api\/vehicles\/[A-Za-z0-9_-]+\/imagen(?:\?v=[a-f0-9]{1,16})?$/;

/** `true` si el valor ya es la URL del endpoint de fotos de un vehículo. */
export function esUrlFotoVehiculo(valor: string): boolean {
	return URL_FOTO_VEHICULO.test(valor);
}

/**
 * URL pública de la foto de un vehículo. El `v=<hash>` cambia cuando cambia la
 * imagen, así que la caché inmutable del CDN nunca sirve una foto vieja.
 */
export function urlFotoVehiculo(vehicleId: string, hash?: string): string {
	const base = `/api/vehicles/${vehicleId}/imagen`;
	return hash ? `${base}?v=${hash.slice(0, 16)}` : base;
}

/**
 * Tipo real por los primeros bytes del archivo. El MIME declarado en el data URL
 * lo escribe el navegador (o cualquiera que llame a la API), así que la única
 * fuente fiable es la firma del archivo.
 */
function tipoImagenPorBytes(bytes: Uint8Array): string | null {
	if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
		return 'image/jpeg';
	}
	if (
		bytes.length >= 8 &&
		bytes[0] === 0x89 &&
		bytes[1] === 0x50 &&
		bytes[2] === 0x4e &&
		bytes[3] === 0x47 &&
		bytes[4] === 0x0d &&
		bytes[5] === 0x0a &&
		bytes[6] === 0x1a &&
		bytes[7] === 0x0a
	) {
		return 'image/png';
	}
	// Contenedor RIFF con la marca WEBP en los bytes 8-11.
	if (
		bytes.length >= 12 &&
		bytes[0] === 0x52 &&
		bytes[1] === 0x49 &&
		bytes[2] === 0x46 &&
		bytes[3] === 0x46 &&
		bytes[8] === 0x57 &&
		bytes[9] === 0x45 &&
		bytes[10] === 0x42 &&
		bytes[11] === 0x50
	) {
		return 'image/webp';
	}
	return null;
}

/**
 * Decodifica un data URL de imagen y comprueba el tipo real y el tamaño de los
 * bytes. Es la única validación que necesita una foto: la firma del archivo es
 * más estricta que la lista de MIME que declara el cliente.
 */
export function decodificarImagenDataUrl(
	valor: string,
	maxBytes: number,
	campo: string
): { foto: FotoVehiculo | null; error?: string } {
	const base64 = /^data:[a-z]+\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/]+={0,2})$/i.exec(valor)?.[1];
	if (!base64) {
		return { foto: null, error: `${campo} debe ser una imagen JPEG, PNG o WebP en base64.` };
	}

	const tamanoExcesivo = {
		foto: null,
		error: `${campo} supera el tamaño máximo permitido (${Math.round(maxBytes / 1024)} KB).`
	};

	// Base64 ocupa 4 caracteres por cada 3 bytes: se corta antes de decodificar
	// para no cargar en memoria un cuerpo enorme que igual se va a rechazar.
	if (base64.length > Math.ceil((maxBytes * 4) / 3) + 4) return tamanoExcesivo;

	const bytes = new Uint8Array(Buffer.from(base64, 'base64'));
	if (bytes.length > maxBytes) return tamanoExcesivo;

	const contentType = tipoImagenPorBytes(bytes);
	if (!contentType) {
		return { foto: null, error: `${campo} no contiene una imagen JPEG, PNG o WebP válida.` };
	}

	return { foto: { bytes, contentType } };
}

/** Huella corta y estable de la foto: identifica la versión en la URL y el ETag. */
export function hashFoto(bytes: Uint8Array): string {
	return createHash('sha256').update(bytes).digest('hex').slice(0, 16);
}

/**
 * Valida el data URL de un campo de imagen opcional.
 *
 * Acepta lo que produce el navegador (`data:image/(webp|jpeg|png);base64,…`) y
 * rechaza el resto: otro MIME, texto que no es base64 o un tamaño desmedido.
 * La usan las fotos de una reserva; la foto de flota pasa por
 * `decodificarImagenDataUrl` para quedarse con los bytes.
 */
export function validarImagenDataUrl(valor: unknown, campo: string): ImagenValidada {
	if (valor === undefined || valor === null) return { valor: null };
	if (typeof valor !== 'string') {
		return { valor: null, error: `${campo} debe ser una imagen en formato data URL.` };
	}

	const limpio = valor.trim();
	if (limpio === '') return { valor: null };

	const partes = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(limpio);
	if (!partes || !MIME_PERMITIDOS.includes(partes[1].toLowerCase())) {
		return { valor: null, error: `${campo} debe ser una imagen JPEG, PNG o WebP.` };
	}

	if (limpio.length > MAX_DATA_URL_CHARS) {
		return { valor: null, error: `${campo} supera el tamaño máximo permitido (1,5 MB).` };
	}

	return { valor: limpio };
}

/**
 * Valida la foto de un vehículo de la flota (`vehicle.image`).
 *
 * A diferencia de las fotos de una reserva, esta se muestra en la web pública y
 * admite una URL externa, así que se aceptan cuatro formas:
 *  - `https://…` (Unsplash y similares),
 *  - una imagen en data URL JPEG/PNG/WebP con el tope de la flota, que el
 *    llamador guarda en `vehicle_photos` (se devuelve en `foto`),
 *  - una ruta local de imagen (`/images/flota/onix.jpg`), que es lo que usan
 *    los vehículos del seed; sin esto, editar cualquiera de ellos daría 400,
 *  - la URL del endpoint de fotos de la propia app, que el panel reenvía al
 *    guardar un vehículo sin tocar la foto.
 */
export function validarImagenVehiculo(valor: unknown, campo = 'image'): ImagenValidada {
	if (valor === undefined || valor === null) return { valor: null };
	if (typeof valor !== 'string') {
		return {
			valor: null,
			error: `${campo} debe ser una URL https o una imagen JPEG, PNG o WebP.`
		};
	}

	const limpio = valor.trim();
	if (limpio === '') return { valor: null };

	if (limpio.startsWith('data:')) {
		const decodificada = decodificarImagenDataUrl(limpio, MAX_BYTES_FOTO_VEHICULO, campo);
		if (!decodificada.foto) return { valor: null, error: decodificada.error };

		return { valor: limpio, foto: decodificada.foto };
	}

	// Foto ya guardada por la propia app: se deja como está.
	if (esUrlFotoVehiculo(limpio)) return { valor: limpio };

	// Ruta local de la app: solo el nombre del archivo, sin `//` ni segmentos `..`.
	if (RUTA_LOCAL_IMAGEN.test(limpio) && !limpio.includes('..')) {
		return { valor: limpio };
	}

	let url: URL;
	try {
		url = new URL(limpio);
	} catch {
		return {
			valor: null,
			error: `${campo} debe ser una URL https válida o una imagen JPEG, PNG o WebP.`
		};
	}

	if (url.protocol !== 'https:') {
		return { valor: null, error: `${campo} debe usar https; no se admiten URLs http.` };
	}

	return { valor: limpio };
}

/** Lo que la base tiene de la foto de un vehículo. */
export interface DatosFotoVehiculo {
	image: string;
	photo: { data: Uint8Array; contentType: string } | null;
}

/**
 * Foto que debe responder `/api/vehicles/[id]/imagen`: la guardada en
 * `vehicle_photos` o, en vehículos anteriores a la migración, la que aún vive
 * como data URL en la columna. `null` cuando no hay nada que servir.
 */
export function resolverFotoVehiculo(datos: DatosFotoVehiculo): FotoVehiculo | null {
	if (datos.photo) {
		return {
			bytes: new Uint8Array(datos.photo.data),
			contentType: datos.photo.contentType
		};
	}

	if (!datos.image.startsWith('data:')) return null;

	return decodificarImagenDataUrl(datos.image, MAX_BYTES_FOTO_HEREDADA, 'image').foto;
}

/** Qué hacer con `vehicles.image` cuando el panel manda una foto. */
export type AccionFoto =
	/** Foto nueva del disco: guardar los bytes y apuntar `image` al endpoint. */
	| { tipo: 'guardar'; foto: FotoVehiculo }
	/** El panel reenvía nuestra propia URL: la columna se queda como está. */
	| { tipo: 'mantener' }
	/** URL externa, ruta del repo o campo vacío: escribirla y borrar los bytes. */
	| { tipo: 'reemplazar'; image: string };

/**
 * Decide qué hacer con la foto de un vehículo a partir de la imagen validada.
 *
 * `mantener` es el caso de editar sin cambiar la foto: si se reescribiera la
 * columna con nuestra URL, un vehículo que aún guarda su foto como data URL
 * perdería la imagen, porque nadie habría copiado esos bytes a `vehicle_photos`.
 */
export function decidirAccionFoto(
	imagen: { valor: string | null; foto?: FotoVehiculo },
	porDefecto: string
): AccionFoto {
	if (imagen.foto) return { tipo: 'guardar', foto: imagen.foto };
	if (imagen.valor && esUrlFotoVehiculo(imagen.valor)) return { tipo: 'mantener' };
	return { tipo: 'reemplazar', image: imagen.valor ?? porDefecto };
}
