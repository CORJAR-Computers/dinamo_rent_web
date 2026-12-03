import { prisma } from './db.js';
import { hashFoto, urlFotoVehiculo, type FotoVehiculo } from './imageData.js';

/**
 * Las fotos de la flota ya no viven en `vehicles.image`: los bytes van a
 * `vehicle_photos` y la columna guarda la URL del endpoint que los sirve
 * (`/api/vehicles/[id]/imagen?v=<hash>`). Así la foto no viaja en el HTML de la
 * home, el CDN la puede cachear de forma inmutable y cambiarla no obliga a
 * recompilar la página.
 */

/**
 * Guarda (o reemplaza) la foto de un vehículo y devuelve la URL con la que debe
 * quedar `vehicle.image`. El hash es el de los bytes: cambia con cada foto y es
 * lo que invalida la caché inmutable del endpoint.
 */
export async function guardarFotoVehiculo(
	vehicleId: string,
	foto: FotoVehiculo
): Promise<string> {
	const hash = hashFoto(foto.bytes);

	await prisma.vehiclePhoto.upsert({
		where: { vehicleId },
		create: {
			vehicleId,
			data: foto.bytes,
			contentType: foto.contentType,
			hash
		},
		update: {
			data: foto.bytes,
			contentType: foto.contentType,
			hash
		}
	});

	return urlFotoVehiculo(vehicleId, hash);
}

/**
 * Borra la foto guardada de un vehículo. Se llama cuando el panel cambia la foto
 * por una URL externa o por una ruta del repositorio, para no dejar bytes que ya
 * nadie sirve ocupando espacio en la base.
 */
export async function borrarFotoVehiculo(vehicleId: string): Promise<void> {
	await prisma.vehiclePhoto.deleteMany({ where: { vehicleId } });
}
