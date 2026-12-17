import { type RequestHandler } from '@sveltejs/kit';
import { prisma } from '#lib/server/db.js';
import { isUserAdmin } from '#lib/server/adminAuth.js';
import { SIN_FOTOS_EXPEDIENTE } from '#lib/server/pii.js';

export const GET: RequestHandler = async ({ cookies }) => {
	if (!isUserAdmin(cookies)) {
		return Response.json({ ok: false, message: 'No autorizado.' }, { status: 401 });
	}

	try {
		const reservations = await prisma.reservation.findMany({
			orderBy: { createdAt: 'desc' },
			// El panel lista reservas, no expedientes: las fotos son hasta 1,2
			// millones de caracteres cada una y no se muestran aquí. Al omitirlas la extensión no las descifra y
			// la respuesta no arrastra megabytes de ciphertext.
			omit: SIN_FOTOS_EXPEDIENTE,
			include: {
				vehicle: {
					select: {
						id: true,
						name: true,
						category: true,
						plate: true,
						image: true
					}
				},
				customer: {
					select: {
						id: true,
						docNumber: true,
						fullName: true,
						phone: true,
						email: true,
						desktopId: true
					}
				},
				payment: {
					select: {
						id: true,
						status: true,
						amount: true,
						transactionId: true,
						cardBrand: true,
						cardLast4: true,
						p2pRequestId: true,
						createdAt: true
					}
				}
			}
		});

		return Response.json({
			ok: true,
			count: reservations.length,
			reservations
		});
	} catch (err) {
		console.error('Error en GET /api/admin/reservations:', err);
		return Response.json({ ok: false, message: 'Error consultando reservas.' }, { status: 500 });
	}
};
