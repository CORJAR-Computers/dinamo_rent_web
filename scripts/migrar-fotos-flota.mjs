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
 *
 * La escritura va en una transacción por vehículo: la foto se guarda con el
 * mismo helper que usa la API y el `image` sólo se reemplaza si sigue siendo el
 * data URL que se leyó. Si el panel editó ese vehículo entretanto, el
 * `updateMany` no toca ninguna fila y la transacción se deshace, en vez de
 * pisar la foto nueva con la heredada.
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '#generated/client.ts';
import {
	decodificarImagenDataUrl,
	hashFoto,
	urlFotoVehiculo
} from '../src/lib/server/imageData.ts';
import { guardarFotoVehiculo } from '../src/lib/server/vehiclePhoto.ts';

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
let cambiadas = 0;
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

		try {
			await prisma.$transaction(async (tx) => {
				const image = await guardarFotoVehiculo(tx, vehicle.id, foto);

				// Condicionado al valor leído: si el panel guardó otra cosa entre la
				// lectura y esta escritura, `count` es 0 y no se pisa nada.
				const { count } = await tx.vehicle.updateMany({
					where: { id: vehicle.id, image: vehicle.image },
					data: { image }
				});

				if (count !== 1) throw new Error('CAMBIO_CONCURRENTE');
			});

			migradas++;
			console.log(`[ok] ${vehicle.name}: ${kb} KB movidos a vehicle_photos`);
		} catch (err) {
			// La transacción deshace también la foto: la fila se queda como estaba.
			if (err instanceof Error && err.message === 'CAMBIO_CONCURRENTE') {
				cambiadas++;
				console.warn(
					`[aviso] ${vehicle.name}: su image cambió durante la migración; se deja como está y se reintenta en la próxima ejecución`
				);
			} else {
				errores.push(`${vehicle.id} (${vehicle.name}): ${err instanceof Error ? err.message : err}`);
			}
		}
	}

	console.log(
		`\n[fotos] modo ${aplicar ? 'APLICAR' : 'simulación'} · ${vehicles.length} vehículos revisados · ` +
			`${migradas} migrados · ${ignoradas} sin data URL · ${cambiadas} cambiados entretanto · ` +
			`${errores.length} con error`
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
