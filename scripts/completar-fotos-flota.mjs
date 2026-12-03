#!/usr/bin/env node
/**
 * Completa la foto de los vehículos que la tienen vacía con la imagen de
 * referencia del catálogo (`src/lib/data/fleet.ts` → `/images/flota/<modelo>.jpg`).
 *
 * Solo escribe sobre filas con `image` vacío (la columna no admite nulos, así que
 * «sin foto» es exactamente la cadena vacía), y solo si la ruta del catálogo
 * existe en `static/`. Cualquier otro vehículo se queda como está.
 *
 * Uso:
 *   node scripts/completar-fotos-flota.mjs            # simulación
 *   node scripts/completar-fotos-flota.mjs --aplicar  # escribe en la base
 *
 * Idempotente: tras aplicarlo no queda ningún vehículo con la foto vacía.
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

if (!process.env.DATABASE_URL) {
	console.error('[fotos] Falta DATABASE_URL (defínela en .env o en el entorno).');
	process.exit(1);
}

const aplicar = process.argv.includes('--aplicar');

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

	// El catálogo es la fuente de las rutas; si un vehículo no está en él o el
	// archivo no existe, se avisa y se deja sin tocar.
	const plan = [];
	for (const { id, name } of sinFoto) {
		const imagen = FLEET_DATABASE.find((v) => v.id === id)?.image;

		if (imagen && existsSync(`static${imagen}`)) {
			plan.push({ id, name, imagen });
		} else {
			console.warn(`[fotos] ${name} (${id}): el catálogo no trae una imagen que exista`);
		}
	}

	console.log(`Vehículos con la foto vacía: ${sinFoto.length}`);
	for (const { id, name, imagen } of plan) console.log(`  - ${name} (${id}) → ${imagen}`);

	if (!plan.length) {
		console.log('\nNada que completar.');
	} else if (!aplicar) {
		console.log(`\nSimulación: ${plan.length} se completarían. Ejecuta con --aplicar para escribir.`);
	} else {
		// `image: ''` también en el where: si el panel guardó una foto entre la
		// simulación y esta ejecución, esa fila no se pisa.
		const cambios = await prisma.$transaction(
			plan.map(({ id, imagen }) =>
				prisma.vehicle.updateMany({ where: { id, image: '' }, data: { image: imagen } })
			)
		);

		const completados = cambios.reduce((total, cambio) => total + cambio.count, 0);
		console.log(`\nAplicado: ${completados} de ${plan.length} vehículos completados.`);
	}

	console.log(`Vehículos que siguen sin foto: ${await prisma.vehicle.count({ where: { image: '' } })}`);
} catch (err) {
	console.error('[fotos] Error completando las fotos de flota:', err);
	process.exitCode = 1;
} finally {
	await prisma.$disconnect();
}
