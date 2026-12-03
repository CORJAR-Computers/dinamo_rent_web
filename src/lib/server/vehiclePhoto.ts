import type { Prisma } from '#generated/client.js';
import { hashFoto, urlFotoVehiculo, type FotoVehiculo } from './imageData.ts';

/**
 * Las fotos de la flota ya no viven en `vehicles.image`: los bytes van a
 * `vehicle_photos` y la columna guarda la URL del endpoint que los sirve
 * (`/api/vehicles/[id]/imagen?v=<hash>`). Así la foto no viaja en el HTML de la
 * home, el CDN la puede cachear de forma inmutable y cambiarla no obliga a
 * recompilar la página.
 *
 * Las dos funciones reciben el cliente de la transacción en curso: la columna y
 * la foto guardada tienen que cambiar juntas, o ninguna de las dos.
 */

/** Cliente de Prisma dentro de `$transaction`. */
type ClienteDb = Prisma.TransactionClient;

/**
 * Guarda (o reemplaza) la foto de un vehículo y devuelve la URL con la que debe
 * quedar `vehicle.image`. El hash es el de los bytes: cambia con cada foto y es
 * lo que invalida la caché inmutable del endpoint.
 */
export async function guardarFotoVehiculo(
	db: ClienteDb,
	vehicleId: string,
	foto: FotoVehiculo
): Promise<string> {
	const hash = hashFoto(foto.bytes);
	const datos = { data: foto.bytes, contentType: foto.contentType, hash };

	await db.vehiclePhoto.upsert({
		where: { vehicleId },
		create: { vehicleId, ...datos },
		update: datos
	});

	return urlFotoVehiculo(vehicleId, hash);
}

/**
 * Borra la foto guardada de un vehículo. Se llama cuando el panel cambia la foto
 * por una URL externa o por una ruta del repositorio, para no dejar bytes que ya
 * nadie sirve ocupando espacio en la base.
 */
export async function borrarFotoVehiculo(db: ClienteDb, vehicleId: string): Promise<void> {
	await db.vehiclePhoto.deleteMany({ where: { vehicleId } });
}
