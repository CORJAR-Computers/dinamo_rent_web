#!/usr/bin/env node
/**
 * Mueve a `vehicle_photos` las fotos de flota que quedaron como data URL en
 * `vehicles.image` y deja la columna con la URL del endpoint
 * (`/api/vehicles/<id>/imagen?v=<hash>`).
 *
 * Uso:
 *   node scripts/migrar-fotos-flota.mjs            # simulación: no escribe nada
 *   node scripts/migrar-fotos-flota.mjs --aplicar  # escribe en la base
 *
 * Es idempotente: las filas que ya tienen URL (o ruta del repo) se ignoran, así
 * que se puede repetir si el proceso se corta. Requiere la migración
 * `20261202120000_vehicle_photos` aplicada.
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '#generated/client.ts';
import {
	decodificarImagenDataUrl,
	hashFoto,
	urlFotoVehiculo
} from '../src/lib/server/imageData.ts';

/** Tope generoso: son fotos heredadas, ya validadas cuando se guardaron. */
const MAX_BYTES_HEREDADA = 2_000_000;

const aplicar = process.argv.includes('--aplicar');

if (!process.env.DATABASE_URL) {
	console.error('[fotos] Falta DATABASE_URL (defínela en .env o en el entorno).');
	process.exit(1);
}

const prisma = new PrismaClient({
	adapter: new PrismaPg({
		connectionString: process.env.DATABASE_URL,
		connectionTimeoutMillis: 10_000
	})
});

let migradas = 0;
let ignoradas = 0;
const errores = [];

try {
	const vehicles = await prisma.vehicle.findMany({
		select: { id: true, name: true, image: true },
		orderBy: { name: 'asc' }
	});

	for (const vehicle of vehicles) {
		if (!vehicle.image.startsWith('data:')) {
			ignoradas++;
			continue;
		}

		const { foto, error } = decodificarImagenDataUrl(
			vehicle.image,
			MAX_BYTES_HEREDADA,
			'image'
		);

		if (!foto) {
			errores.push(`${vehicle.id} (${vehicle.name}): ${error}`);
			continue;
		}

		const kb = Math.round(foto.bytes.length / 1024);

		if (!aplicar) {
			console.log(
				`[simulación] ${vehicle.name}: ${kb} KB → ${urlFotoVehiculo(vehicle.id, hashFoto(foto.bytes))}`
			);
			continue;
		}

		const hash = hashFoto(foto.bytes);

		await prisma.$transaction([
			prisma.vehiclePhoto.upsert({
				where: { vehicleId: vehicle.id },
				create: {
					vehicleId: vehicle.id,
					data: foto.bytes,
					contentType: foto.contentType,
					hash
				},
				update: {
					data: foto.bytes,
					contentType: foto.contentType,
					hash
				}
			}),
			prisma.vehicle.update({
				where: { id: vehicle.id },
				data: { image: urlFotoVehiculo(vehicle.id, hash) }
			})
		]);

		migradas++;
		console.log(`[ok] ${vehicle.name}: ${kb} KB movidos a vehicle_photos`);
	}

	console.log(
		`\n[fotos] modo ${aplicar ? 'APLICAR' : 'simulación'} · ${vehicles.length} vehículos revisados · ` +
			`${migradas} migrados · ${ignoradas} sin data URL · ${errores.length} con error`
	);

	if (errores.length) {
		for (const detalle of errores) console.error(`[fotos] ${detalle}`);
		process.exitCode = 1;
	}
} catch (err) {
	console.error('[fotos] Error ejecutando la migración:', err);
	process.exitCode = 1;
} finally {
	await prisma.$disconnect();
}
