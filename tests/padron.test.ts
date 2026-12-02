import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Vigilancia del padrón: el cliente con documento y sin índice ciego es el que
 * un import por SQL dejó fuera del backfill, y el que parte el padrón en dos sin
 * que nada falle. La comprobación corre dentro del cron diario de salud del feed.
 */

type Obj = Record<string, unknown>;

const state = vi.hoisted(() => ({
	sinIndice: 0,
	consulta: null as Obj | null,
	consultaFalla: false,
	feedOk: true,
	logs: [] as Obj[]
}));

vi.mock('#lib/server/db.js', () => ({
	db: {
		syncLog: {
			create: async (args: Obj) => {
				state.logs.push(args.data as Obj);
				return args;
			}
		}
	},
	dbSinPii: {
		customer: {
			count: async (args: Obj) => {
				state.consulta = args;
				if (state.consultaFalla) throw new Error('relation "customers" does not exist');
				return state.sinIndice;
			}
		}
	}
}));

vi.mock('#lib/server/cronAuth.js', () => ({
	isCronAuthorized: () => true
}));

vi.mock('#lib/server/feedHealth.js', () => ({
	estadoFeed: async () => ({
		ok: state.feedOk,
		probeError: state.feedOk ? null : 'sin columna syncRevision',
		fallos24h: 0,
		ultimo: null
	}),
	registrarSaludFeed: async () => {}
}));

const { vigilarPadron } = await import('../src/lib/server/padron.js');
const { GET: health } = (await import(
	'../src/routes/api/cron/sync-feed-health/+server.js'
)) as unknown as {
	GET: (ctx: { request: Request; url: URL }) => Promise<Response>;
};

function run(): Promise<Response> {
	const url = new URL('http://localhost/api/cron/sync-feed-health');
	return health({ request: new Request(url), url });
}

beforeEach(() => {
	state.sinIndice = 0;
	state.consulta = null;
	state.consultaFalla = false;
	state.feedOk = true;
	state.logs = [];
});

describe('vigilarPadron', () => {
	it('cuenta con el filtro de migración y no escribe nada si no hay pendientes', async () => {
		const estado = await vigilarPadron();

		expect(estado).toEqual({ ok: true, clientesSinIndice: 0 });
		// El `docNumber <> ''` es obligatorio: un cliente sin documento nunca
		// tendrá hash, así que sin el filtro el contador jamás bajaría a 0.
		expect(state.consulta).toEqual({
			where: { docNumber: { not: '' }, docNumberHash: null }
		});
		expect(state.logs).toHaveLength(0);
	});

	it('avisa en SyncLog con el número y la reparación', async () => {
		state.sinIndice = 3;

		await expect(vigilarPadron()).resolves.toEqual({ ok: true, clientesSinIndice: 3 });

		expect(state.logs).toHaveLength(1);
		expect(state.logs[0]).toMatchObject({
			entity: 'SYSTEM',
			entityId: 'PADRON_CLIENTES',
			status: 'FAILED'
		});
		expect(String(state.logs[0].message)).toContain('3');
		expect(String(state.logs[0].message)).toContain('backfill');
	});

	it('no lanza si la consulta falla', async () => {
		state.consultaFalla = true;

		await expect(vigilarPadron()).resolves.toEqual({ ok: false, clientesSinIndice: null });
	});
});

describe('GET /api/cron/sync-feed-health — padrón', () => {
	it('informa el conteo y avisa cuando hay clientes sin índice', async () => {
		state.sinIndice = 2;

		const res = await run();
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(body.padron).toMatchObject({ ok: true, clientesSinIndice: 2 });
		expect(state.logs).toHaveLength(1);
	});

	it('con el feed caído responde 503 sin perder el estado del padrón', async () => {
		state.feedOk = false;
		state.sinIndice = 1;

		const res = await run();
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(503);
		expect(body.padron).toMatchObject({ ok: true, clientesSinIndice: 1 });
	});
});
