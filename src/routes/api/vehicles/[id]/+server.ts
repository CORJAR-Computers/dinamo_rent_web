import { type RequestHandler } from '@sveltejs/kit';
import { prisma } from '#lib/server/db.js';
import { isUserAdmin } from '#lib/server/adminAuth.js';
import { decidirAccionFoto, validarImagenVehiculo } from '#lib/server/imageData.js';
import { borrarFotoVehiculo, guardarFotoVehiculo } from '#lib/server/vehiclePhoto.js';
import type { VehicleCategory, Transmission, FuelType } from '#generated/client.js';

const IMAGEN_POR_DEFECTO =
	'https://images.unsplash.com/photo-1549399542-7e3f8b79c341?auto=format&fit=crop&w=800&q=85';

function normalizeCategory(cat: string): VehicleCategory {
	const c = (cat || '').toUpperCase().trim();
	if (c === 'ECONOMICO' || c === 'ECONOMICOS') return 'ECONOMICO';
	if (c === 'SEDAN' || c === 'SEDANES') return 'SEDAN';
	if (c === 'SUV' || c === 'SUVS') return 'SUV';
	if (c === 'CAMIONETA' || c === 'CAMIONETAS') return 'CAMIONETA';
	if (c === 'VAN' || c === 'VANS') return 'VAN';
	if (c === 'LUJO') return 'LUJO';
	if (c === 'PREMIUM' || c === 'GAMA ALTA') return 'PREMIUM';
	return 'ECONOMICO';
}

function normalizeTransmission(t: string): Transmission {
	const tr = (t || '').toUpperCase().trim();
	if (tr.includes('4X4')) return 'AUTOMATICA_4X4';
	if (tr.includes('AUTO')) return 'AUTOMATICA';
	return 'MECANICA';
}

function normalizeFuel(f: string): FuelType {
	const fu = (f || '').toUpperCase().trim();
	if (fu.includes('DIESEL') || fu.includes('DIÉSEL')) return 'DIESEL';
	if (fu.includes('HIB') || fu.includes('HÍB')) return 'HIBRIDO';
	if (fu.includes('ELEC')) return 'ELECTRICO';
	return 'GASOLINA';
}

/**
 * PUT /api/vehicles/[id]
 * Modifica un vehículo o cambia su estado de disponibilidad (inhabilitar/habilitar).
 */
export const PUT: RequestHandler = async ({ params, request, cookies }) => {
	if (!isUserAdmin(cookies)) {
		return Response.json({ ok: false, message: 'No autorizado.' }, { status: 401 });
	}

	const { id } = params;
	if (!id) {
		return Response.json({ ok: false, message: 'ID de vehículo requerido.' }, { status: 400 });
	}

	try {
		const existing = await prisma.vehicle.findUnique({ where: { id } });
		if (!existing) {
			return Response.json({ ok: false, message: 'Vehículo no encontrado.' }, { status: 404 });
		}

		const data = await request.json();

		const imagen = validarImagenVehiculo(data.image);
		if (imagen.error) {
			return Response.json({ ok: false, message: imagen.error, field: 'image' }, { status: 400 });
		}

		// Construir objeto de actualización selectiva
		const updateData: Record<string, unknown> = {};

		if (data.name !== undefined) updateData.name = data.name.trim();
		if (data.brand !== undefined) updateData.brand = data.brand.trim();
		if (data.category !== undefined) updateData.category = normalizeCategory(data.category);
		if (data.categoryLabel !== undefined) updateData.categoryLabel = data.categoryLabel;
		if (data.badge !== undefined) updateData.badge = data.badge;
		if (data.transmission !== undefined) updateData.transmission = normalizeTransmission(data.transmission);
		if (data.fuelType !== undefined) updateData.fuelType = normalizeFuel(data.fuelType);
		if (data.seats !== undefined) updateData.seats = Number(data.seats);
		if (data.doors !== undefined) updateData.doors = Number(data.doors);
		if (data.ac !== undefined) updateData.ac = Boolean(data.ac);
		if (data.luggage !== undefined) updateData.luggage = data.luggage;
		if (data.pricePerDay !== undefined) updateData.pricePerDay = Math.round(Number(data.pricePerDay));
		if (data.deposit !== undefined) updateData.deposit = Math.round(Number(data.deposit));
		if (data.features !== undefined && Array.isArray(data.features)) updateData.features = data.features;
		if (data.plate !== undefined) updateData.plate = data.plate ? data.plate.toUpperCase().trim() : null;
		if (data.units !== undefined) updateData.units = Math.max(1, Math.round(Number(data.units)));
		if (data.available !== undefined) updateData.available = Boolean(data.available);

		const accion = data.image !== undefined ? decidirAccionFoto(imagen, IMAGEN_POR_DEFECTO) : null;

		// `image` y la foto guardada cambian en la misma transacción: si el update
		// del vehículo falla, el borrado de los bytes se deshace con él y la tarjeta
		// nunca queda apuntando a una foto que ya no existe.
		const updated = await prisma.$transaction(async (tx) => {
			if (accion?.tipo === 'guardar') {
				// Los bytes van a `vehicle_photos`; `image`, a la URL con su hash.
				updateData.image = await guardarFotoVehiculo(tx, id, accion.foto);
			} else if (accion?.tipo === 'reemplazar') {
				// URL externa, ruta del repo o campo vacío: la foto guardada ya no se usa.
				updateData.image = accion.image;
				await borrarFotoVehiculo(tx, id);
			}

			return tx.vehicle.update({ where: { id }, data: updateData });
		});

		return Response.json({
			ok: true,
			message: 'Vehículo actualizado correctamente.',
			vehicle: updated
		});
	} catch (err) {
		console.error(`Error en PUT /api/vehicles/${id}:`, err);
		return Response.json({ ok: false, message: 'Error actualizando vehículo.' }, { status: 500 });
	}
};

/**
 * DELETE /api/vehicles/[id]
 * Inhabilita el vehículo (disponible = false) de forma segura.
 */
export const DELETE: RequestHandler = async ({ params, cookies }) => {
	if (!isUserAdmin(cookies)) {
		return Response.json({ ok: false, message: 'No autorizado.' }, { status: 401 });
	}

	const { id } = params;
	if (!id) {
		return Response.json({ ok: false, message: 'ID de vehículo requerido.' }, { status: 400 });
	}

	try {
		// Inhabilitar en vez de destruir para proteger el histórico
		const updated = await prisma.vehicle.update({
			where: { id },
			data: { available: false }
		});

		return Response.json({
			ok: true,
			message: 'Vehículo inhabilitado correctamente. Ya no se mostrará a los clientes.',
			vehicle: updated
		});
	} catch (err) {
		console.error(`Error en DELETE /api/vehicles/${id}:`, err);
		return Response.json({ ok: false, message: 'Error al inhabilitar vehículo.' }, { status: 500 });
	}
};
