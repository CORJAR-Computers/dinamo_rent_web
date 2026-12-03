#!/usr/bin/env node
/**
 * Completa la foto de los vehículos que la tienen vacía con la imagen de
 * referencia del catálogo (`src/lib/data/fleet.ts` → `/images/flota/<modelo>.jpg`).
 *
 * Solo toca filas con `image` vacío y solo escribe rutas locales que existan en
 * `static/`: una URL externa, una foto guardada en `vehicle_photos` o una ruta
 * con archivo ausente se dejan como están y se reportan.
 *
 * Uso:
 *   node scripts/completar-fotos-flota.mjs            # simulación
 *   node scripts/completar-fotos-flota.mjs --aplicar  # escribe en la base
 *
 * Idempotente: tras aplicarlo no queda ningún vehículo con la foto vacía, y
 * repetirlo no cambia nada.
 */
import { existsSync } from 'node:fs';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '#generated/client.ts';
import { FLEET_DATABASE } from '../src/lib/data/fleet.ts';

// Carga DATABASE_URL desde .env sin imprimir valores (Node >= 20.12).
try {
	process.loadEnvFile('.env');
} catch {
	// Sin .env: se usa la variable de entorno ya presente en la shell.
}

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

try {
	const sinFoto = await prisma.vehicle.findMany({
		where: { image: '' },
		select: { id: true, name: true },
		orderBy: { name: 'asc' }
	});

	const plan = [];
	const sinCatalogo = [];

	for (const vehicle of sinFoto) {
		const imagen = FLEET_DATABASE.find((v) => v.id === vehicle.id)?.image;

		if (!imagen || !imagen.startsWith('/images/') || !existsSync(`static${imagen}`)) {
			sinCatalogo.push({ ...vehicle, imagen: imagen ?? null });
			continue;
		}

		plan.push({ ...vehicle, imagen });
	}

	console.log(`Vehículos con la foto vacía: ${sinFoto.length}`);
	for (const { id, name, imagen } of plan) console.log(`  - ${name} (${id}) → ${imagen}`);
	for (const { id, name, imagen } of sinCatalogo) {
		console.log(
			`  ! ${name} (${id}): ${imagen ? `${imagen} no existe en static/` : 'el catálogo no tiene imagen'}`
		);
	}

	if (!plan.length) {
		console.log('\nNada que completar.');
	} else if (!aplicar) {
		console.log(`\nSimulación: ${plan.length} se completarían. Ejecuta con --aplicar para escribir.`);
	} else {
		// `image: ''` en el where: si el panel guardó una foto entre la simulación y
		// esta ejecución, esa fila no se pisa.
		const resultados = await prisma.$transaction(
			plan.map(({ id, imagen }) =>
				prisma.vehicle.updateMany({ where: { id, image: '' }, data: { image: imagen } })
			)
		);

		const cambiados = resultados.reduce((total, r) => total + r.count, 0);
		console.log(`\nAplicado: ${cambiados} de ${plan.length} vehículos completados.`);
	}

	if (sinCatalogo.length) process.exitCode = 1;

	const restantes = await prisma.vehicle.count({ where: { image: '' } });
	console.log(`Vehículos que siguen sin foto: ${restantes}`);
} catch (err) {
	console.error('[fotos] Error completando las fotos de flota:', err);
	process.exitCode = 1;
} finally {
	await prisma.$disconnect();
}
