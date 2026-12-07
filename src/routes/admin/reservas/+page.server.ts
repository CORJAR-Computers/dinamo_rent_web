import type { PageServerLoad } from './$types';
import { prisma } from '#lib/server/db.js';
import { SIN_FOTOS_EXPEDIENTE } from '#lib/server/pii.js';

export const load: PageServerLoad = async () => {
	try {
		const reservations = await prisma.reservation.findMany({
			orderBy: { createdAt: 'desc' },
			// La tabla del panel no muestra el expediente: sin esto habría que
			// descifrar hasta 6 MB por fila y mandarlos al navegador.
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
						p2pStatusMessage: true,
						createdAt: true,
						token: true,
						tokenStatus: true,
						tokenValidUntil: true,
						tokenFranchise: true,
					}
				},
				depositCharges: {
					select: {
						id: true,
						amount: true,
						concept: true,
						description: true,
						status: true,
						transactionId: true,
						p2pStatusMessage: true,
						executedBy: true,
						reference: true,
						p2pRequestId: true,
						consentVersion: true,
						consentHash: true,
						resolution: true,
						resolutionNote: true,
						resolvedAt: true,
						createdAt: true,
					},
					orderBy: { createdAt: 'desc' }
				}
			}
		});

		return {
			reservations
		};
	} catch (err) {
		console.error('Error cargando reservas en admin:', err);
		return { reservations: [] };
	}
};
