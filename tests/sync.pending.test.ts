import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Respaldo `GET /api/sync?pending=true` para ERPs que aún no conocen el feed
 * incremental.
 *
 * La consulta pedía las 50 reservas más antiguas sin sincronizar: si esas 50
 * se atascaban, las nuevas no se entregaban nunca. Estos tests fijan el orden
 * (más recientes primero), el tamaño de página y el aviso de respaldo restante.
 */

type Obj = Record<string, unknown>;

const envState = vi.hoisted(() => ({ syncToken: 'token-de-mostrador' }));

vi.mock('$app/env/private', () => ({
	get NODE_ENV() {
		return 'test';
	},
	get ADMIN_SECRET() {
		return '';
	},
	get ADMIN_PASSWORD() {
		return '';
	},
	get DESKTOP_SYNC_TOKEN() {
		return envState.syncToken;
	}
}));

const state = vi.hoisted(() => ({
	rows: [] as Obj[],
	findManyArgs: [] as Obj[]
}));

/** Imita a Prisma: ordena por la lista `orderBy` y aplica `take`. */
function ordenar(rows: Obj[], orderBy: unknown): Obj[] {
	const criterios = (Array.isArray(orderBy) ? orderBy : [orderBy]) as Array<
		Record<string, 'asc' | 'desc'>
	>;
	return [...rows].sort((a, b) => {
		for (const criterio of criterios) {
			const [campo, direccion] = Object.entries(criterio)[0];
			const izq = a[campo] as string | number;
			const der = b[campo] as string | number;
			const cmp = izq < der ? -1 : izq > der ? 1 : 0;
			if (cmp !== 0) return direccion === 'desc' ? -cmp : cmp;
		}
		return 0;
	});
}

vi.mock('#lib/server/db.js', () => ({
	db: {
		reservation: {
			findMany: async (args: Obj) => {
				state.findManyArgs.push(args);
				const ordenadas = ordenar(state.rows, args.orderBy);
				const recortadas =
					typeof args.take === 'number' ? ordenadas.slice(0, args.take) : ordenadas;
				// Aplica el `omit` de Prisma: quita las columnas marcadas con `true`.
				const omit = (args.omit ?? {}) as Record<string, boolean>;
				return recortadas.map((fila) => {
					const copia = { ...fila };
					for (const [campo, quitar] of Object.entries(omit)) {
						if (quitar) delete copia[campo];
					}
					return copia;
				});
			}
		}
	}
}));

const { GET } = (await import('../src/routes/api/sync/+server.js')) as unknown as {
	GET: (ctx: {
		url: URL;
		request: Request;
		cookies: { get: () => undefined };
	}) => Promise<Response>;
};

function run(
	query = '?pending=true',
	token: string | null = envState.syncToken
): Promise<Response> {
	const url = new URL(`http://localhost/api/sync${query}`);
	const headers = token ? { 'x-sync-token': token } : undefined;
	return GET({ url, request: new Request(url, { headers }), cookies: { get: () => undefined } });
}

function pendiente(n: number, createdAt: Date): Obj {
	return { id: `res_${String(n).padStart(3, '0')}`, code: `DIN-2026-${n}`, createdAt };
}

/** 50 reservas atascadas: las más antiguas sin sincronizar. */
function atascadas(): Obj[] {
	const base = Date.parse('2026-01-01T00:00:00.000Z');
	return Array.from({ length: 50 }, (_, i) => pendiente(i + 1, new Date(base + i * 86_400_000)));
}

beforeEach(() => {
	state.rows = [];
	state.findManyArgs = [];
});

describe('GET /api/sync?pending=true — credencial', () => {
	it('responde 401 sin token de sincronización', async () => {
		const res = await run('?pending=true', null);

		expect(res.status).toBe(401);
		expect(state.findManyArgs).toHaveLength(0);
	});
});

describe('GET /api/sync?pending=true — hambre del respaldo', () => {
	it('entrega la reserva nueva aunque haya 50 antiguas sin sincronizar', async () => {
		const nueva = pendiente(999, new Date('2026-06-01T00:00:00.000Z'));
		state.rows = [...atascadas(), nueva];

		const res = await run();
		const body = (await res.json()) as Obj & { reservations: Obj[] };

		expect(res.status).toBe(200);
		expect(body.reservations.map((r) => r.id)).toContain('res_999');
		expect(body.reservations).toHaveLength(50);
		expect(body.hasMore).toBe(true);
		expect(body.count).toBe(50);
		// Las más antiguas quedan para las siguientes consultas, no al revés.
		expect(body.reservations.map((r) => r.id)).not.toContain('res_001');
	});

	it('consulta solo no sincronizadas y operativas, más recientes primero', async () => {
		state.rows = [pendiente(1, new Date('2026-01-01T00:00:00.000Z'))];

		await run();

		const args = state.findManyArgs[0];
		expect(args.where).toEqual({
			synced: false,
			status: { in: ['CONFIRMADA', 'PAGADA', 'PENDIENTE'] }
		});
		expect(args.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
		// Una fila de más solo sirve para saber si queda respaldo.
		expect(args.take).toBe(51);
	});

	it('entrega en orden descendente de creación', async () => {
		state.rows = [
			pendiente(1, new Date('2026-01-01T00:00:00.000Z')),
			pendiente(2, new Date('2026-02-01T00:00:00.000Z'))
		];

		const res = await run('?pending=true&limit=1');
		const body = (await res.json()) as Obj & { reservations: Obj[] };

		expect(body.reservations.map((r) => r.id)).toEqual(['res_002']);
		expect(body.hasMore).toBe(true);
		expect(state.findManyArgs[0].take).toBe(2);
	});

	it('responde hasMore=false cuando no queda respaldo', async () => {
		state.rows = [pendiente(1, new Date('2026-01-01T00:00:00.000Z'))];

		const res = await run('?pending=true&limit=10');
		const body = (await res.json()) as Obj;

		expect(body.count).toBe(1);
		expect(body.hasMore).toBe(false);
	});

	it('no entrega la columna interna avisoTopeEn al respaldo del ERP', async () => {
		state.rows = [
			{
				...pendiente(1, new Date('2026-01-01T00:00:00.000Z')),
				avisoTopeEn: new Date('2026-12-01T00:00:00.000Z')
			}
		];

		const res = await run();
		const body = (await res.json()) as Obj & { reservations: Obj[] };

		expect(state.findManyArgs[0].omit).toEqual({
			avisoTopeEn: true,
			docPhotoUrl: true,
			licensePhotoUrl: true,
			signatureDataUrl: true
		});
		expect(body.reservations[0]).not.toHaveProperty('avisoTopeEn');
		// El resto de la fila sigue llegando.
		expect(body.reservations[0].code).toBe('DIN-2026-1');
	});

	it('no entrega las fotos del expediente aunque la reserva las tenga', async () => {
		// Tres fotos del tamaño que admitía el tope anterior: la página no puede
		// arrastrarlas ni descifrarlas.
		const foto = `data:image/webp;base64,${'A'.repeat(2_000_000)}`;
		state.rows = [
			{
				...pendiente(1, new Date('2026-01-01T00:00:00.000Z')),
				docPhotoUrl: foto,
				licensePhotoUrl: foto,
				signatureDataUrl: foto
			}
		];

		const res = await run();
		const texto = await res.text();
		const body = JSON.parse(texto) as Obj & { reservations: Obj[] };

		expect(res.status).toBe(200);
		for (const campo of ['docPhotoUrl', 'licensePhotoUrl', 'signatureDataUrl']) {
			expect(body.reservations[0], campo).not.toHaveProperty(campo);
		}
		expect(texto).not.toContain('data:image');
		expect(texto.length).toBeLessThan(10_000);
		expect(body.reservations[0].code).toBe('DIN-2026-1');
	});

	it.each(['?pending=true&limit=0', '?pending=true&limit=201', '?pending=true&limit=abc'])(
		'rechaza el límite %s con 400',
		async (query) => {
			const res = await run(query);

			expect(res.status).toBe(400);
			expect(state.findManyArgs).toHaveLength(0);
		}
	);
});
