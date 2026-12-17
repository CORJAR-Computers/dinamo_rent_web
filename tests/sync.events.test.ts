import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextSyncRevision } from '../src/lib/server/syncEvents.js';

/**
 * Feed de eventos para el mostrador (Fase A del plan Web ↔ ERP).
 *
 * Se sustituyen la base de datos y `$app/env/private`; la lógica de la
 * credencial (`verifySyncToken`) es la real.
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
	findManyArgs: [] as Obj[],
	logs: [] as Obj[],
	explota: false,
	falloReciente: false,
	logFalla: false
}));

vi.mock('#lib/server/db.js', () => ({
	db: {
		reservation: {
			findMany: async (args: Obj) => {
				state.findManyArgs.push(args);
				if (state.explota) throw new Error('column "syncRevision" does not exist');
				const select = args.select as Obj | undefined;
				// Aplica el `select` de Prisma: sin esto, las fotos guardadas
				// seguirían saliendo aunque la consulta no las pida.
				return state.rows.slice(0, args.take as number).map((fila) => {
					if (!select) return fila;
					const salida: Obj = {};
					for (const [clave, incluido] of Object.entries(select)) {
						if ((incluido === true || (incluido && typeof incluido === 'object')) && clave in fila) {
							salida[clave] = fila[clave];
						}
					}
					return salida;
				});
			}
		},
		// Salud del feed: el endpoint deja como mucho una fila por hora.
		syncLog: {
			findFirst: async () => (state.falloReciente ? { id: 'log_previo' } : null),
			create: async (args: Obj) => {
				if (state.logFalla) throw new Error('base caída');
				state.logs.push(args);
				return args;
			}
		}
	}
}));

const { GET } = (await import('../src/routes/api/sync/events/+server.js')) as unknown as {
	GET: (ctx: {
		url: URL;
		request: Request;
		cookies: { get: () => undefined };
	}) => Promise<Response>;
};

function run(query = '', token: string | null = envState.syncToken): Promise<Response> {
	const url = new URL(`http://localhost/api/sync/events${query}`);
	const headers = token ? { 'x-sync-token': token } : undefined;
	return GET({ url, request: new Request(url, { headers }), cookies: { get: () => undefined } });
}

function reservation(revision: number, overrides: Obj = {}): Obj {
	return {
		id: `res_${revision}`,
		code: `DIN-2026-${revision}`,
		status: 'PAGADA',
		syncRevision: revision,
		payment: {
			status: 'APROBADO',
			token: `tok_${revision}`,
			tokenStatus: 'ACTIVO',
			tokenValidUntil: '2027-01-31',
			tokenFranchise: 'VISA',
			cardBrand: 'VISA',
			cardLast4: '4242'
		},
		...overrides
	};
}

beforeEach(() => {
	state.rows = [];
	state.findManyArgs = [];
	state.logs = [];
	state.explota = false;
	state.falloReciente = false;
	state.logFalla = false;
});

describe('GET /api/sync/events — credencial', () => {
	it('responde 401 sin token de sincronización', async () => {
		const res = await run('', null);

		expect(res.status).toBe(401);
		expect(state.findManyArgs).toHaveLength(0);
	});

	// El comparador en sí (token erróneo, secreto vacío en producción) lo cubre
	// `tests/adminAuth.test.ts`: aquí basta con probar que el endpoint lo usa y
	// que la petición muere antes de tocar la base.
});

describe('GET /api/sync/events — cursor', () => {
	it.each(['?since=abc', '?since=-1', '?since=1.5'])('rechaza el cursor %s con 400', async (query) => {
		const res = await run(query);

		expect(res.status).toBe(400);
		expect(state.findManyArgs).toHaveLength(0);
	});

	it('trata la ausencia de `since` como pasada completa desde 0', async () => {
		state.rows = [reservation(1), reservation(2)];

		const res = await run();
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(body.since).toBe(0);
		expect(body.count).toBe(2);
		expect((state.findManyArgs[0].where as Obj).syncRevision).toEqual({ gt: 0 });
	});

	it('rechaza un límite fuera de rango', async () => {
		const res = await run('?since=0&limit=0');

		expect(res.status).toBe(400);
	});
});

describe('GET /api/sync/events — payload', () => {
	it('devuelve el token de garantía junto a la reserva', async () => {
		state.rows = [reservation(5)];

		const res = await run('?since=4');
		const body = (await res.json()) as Obj & {
			reservations: Array<{ payment: Obj }>;
		};

		expect(res.status).toBe(200);
		expect(body.reservations).toHaveLength(1);
		expect(body.reservations[0].payment).toMatchObject({
			token: 'tok_5',
			tokenStatus: 'ACTIVO',
			tokenValidUntil: '2027-01-31',
			tokenFranchise: 'VISA',
			cardLast4: '4242'
		});
		expect(body.nextSince).toBe(5);
		expect(body.hasMore).toBe(false);
		// `nextSince` es el único cursor: no se publica un máximo que incluiría
		// revisiones de reservas cerradas (que el feed nunca entrega).
		expect(body.revision).toBeUndefined();
	});

	it('emite las reservas operativas y las canceladas, no las cerradas', async () => {
		state.rows = [reservation(3)];

		await run('?since=0');

		// `CANCELADA` viaja en el feed: el mostrador tiene la reserva local viva
		// y necesita enterarse de que la web la anuló.
		expect((state.findManyArgs[0].where as Obj).status).toEqual({
			in: ['CONFIRMADA', 'PAGADA', 'PENDIENTE', 'CANCELADA']
		});
	});

	it('pagina con `limit` y deja el cursor en la última revisión entregada', async () => {
		state.rows = [reservation(1), reservation(2), reservation(3)];

		const res = await run('?since=0&limit=2');
		const body = (await res.json()) as Obj;

		expect(body.count).toBe(2);
		expect(body.hasMore).toBe(true);
		// El cursor avanza a 2: la revisión 3 llega en la siguiente consulta.
		expect(body.nextSince).toBe(2);
		expect(state.findManyArgs[0].take).toBe(3);
	});

	it('no pide ni entrega las fotos del expediente en el feed', async () => {
		const foto = `data:image/webp;base64,${'A'.repeat(2_000_000)}`;
		state.rows = [
			reservation(5, {
				docPhotoUrl: foto,
				licensePhotoUrl: foto,
				signatureDataUrl: foto
			})
		];

		const res = await run('?since=4');
		const texto = await res.text();
		const body = JSON.parse(texto) as Obj & { reservations: Obj[] };
		const select = state.findManyArgs[0].select as Obj;

		expect(res.status).toBe(200);
		for (const campo of ['docPhotoUrl', 'licensePhotoUrl', 'signatureDataUrl']) {
			expect(select, campo).not.toHaveProperty(campo);
			expect(body.reservations[0], campo).not.toHaveProperty(campo);
		}
		expect(texto).not.toContain('data:image');
		expect(texto.length).toBeLessThan(10_000);
	});

	it('sin novedades conserva el cursor y no inventa eventos', async () => {
		const res = await run('?since=9');
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(body.count).toBe(0);
		expect(body.nextSince).toBe(9);
		expect(body.hasMore).toBe(false);
	});
});

describe('nextSyncRevision', () => {
	const txn = (rows: Array<{ revision: number }>) =>
		({ $queryRaw: async () => rows }) as unknown as Parameters<typeof nextSyncRevision>[0];

	it('devuelve la revisión que entrega la secuencia', async () => {
		await expect(nextSyncRevision(txn([{ revision: 42 }]))).resolves.toBe(42);
	});

	it('lanza si la secuencia no devuelve revisión en lugar de escribir 0', async () => {
		await expect(nextSyncRevision(txn([]))).rejects.toThrow(/revisión/i);
	});
});

describe('GET /api/sync/events — fallo registrado', () => {
	it('un 500 deja rastro en SyncLog con el motivo y el cursor', async () => {
		state.explota = true;

		const res = await run('?since=3');
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(500);
		expect(body.ok).toBe(false);
		expect(state.logs).toHaveLength(1);
		const data = (state.logs[0] as Obj).data as Obj;
		expect(data).toMatchObject({ entity: 'SYSTEM', entityId: 'SYNC_EVENTS', status: 'FAILED' });
		expect(String(data.message)).toContain('500');
		expect(data.payload).toMatchObject({ path: '/api/sync/events', since: 3 });
	});

	it('no repite el registro si ya hay un fallo en la última hora', async () => {
		state.explota = true;
		state.falloReciente = true;

		const res = await run();

		expect(res.status).toBe(500);
		expect(state.logs).toHaveLength(0);
	});

	it('si tampoco se puede registrar, la respuesta sigue siendo el 500 del feed', async () => {
		state.explota = true;
		state.logFalla = true;

		const res = await run();

		expect(res.status).toBe(500);
		expect(state.logs).toHaveLength(0);
	});
});
