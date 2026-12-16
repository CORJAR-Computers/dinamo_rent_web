import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Salud del feed `/api/sync/events`: registro de fallos, detección de que el
 * feed lleva días caído y cierre del episodio al recuperarse.
 *
 * Se sustituyen la base de datos y el entorno; la autorización de la tarea
 * programada es la real.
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
	logs: [] as Obj[],
	ultimo: null as { status: string; createdAt: Date; message: string | null } | null,
	fallos24h: 0,
	probeFalla: false,
	escrituraFalla: false,
	cronEjecuciones: [] as Obj[]
}));

vi.mock('#lib/server/db.js', () => {
	const db = {
		syncLog: {
			findFirst: async (args: Obj) => {
				// El throttle del endpoint pregunta por fallos recientes; el estado
				// pregunta por el último registro, sin filtro de estado.
				const where = args.where as Obj;
				if ((where.status as string) === 'FAILED') return state.logs.length > 0 ? { id: 'x' } : null;
				return state.ultimo;
			},
			count: async () => state.fallos24h,
			create: async (args: Obj) => {
				if (state.escrituraFalla) throw new Error('base caída');
				state.logs.push(args);
				return args;
			}
		},
		reservation: {
			findFirst: async () => {
				if (state.probeFalla) throw new Error('column "syncRevision" does not exist');
				return { id: 'res_1' };
			}
		},
		// Registro de la última ejecución de la tarea (`cronEjecuciones.ts`).
		cronEjecucion: {
			upsert: async (args: Obj) => {
				const datos = { ...(args.create as Obj), ...(args.update as Obj) };
				const existente = state.cronEjecuciones.find((fila) => fila.tarea === datos.tarea);
				if (existente) Object.assign(existente, datos);
				else state.cronEjecuciones.push(datos);
				return datos;
			}
		}
	};
	// La otra comprobación de la tarea (padrón de clientes), con el padrón
	// completo: su comportamiento tiene su propio test.
	const dbSinPii = { customer: { count: async () => 0 } };
	return { db, dbSinPii };
});

const { registrarFalloFeed, estadoFeed, registrarSaludFeed } = await import(
	'../src/lib/server/feedHealth.js'
);
const { GET: health } = (await import(
	'../src/routes/api/cron/sync-feed-health/+server.js'
)) as unknown as {
	GET: (ctx: { request: Request; url: URL }) => Promise<Response>;
};

function run(query = '?test=true', init?: RequestInit): Promise<Response> {
	const url = new URL(`http://localhost/api/cron/sync-feed-health${query}`);
	return health({ request: new Request(url, init), url });
}

beforeEach(() => {
	vi.unstubAllEnvs();
	vi.stubEnv('NODE_ENV', 'test');
	state.logs = [];
	state.ultimo = null;
	state.fallos24h = 0;
	state.probeFalla = false;
	state.escrituraFalla = false;
	state.cronEjecuciones = [];
});

describe('registrarFalloFeed', () => {
	it('deja una fila FAILED con el motivo y el cursor de la petición', async () => {
		await registrarFalloFeed({ error: 'boom', since: 3, limit: 100 });

		expect(state.logs).toHaveLength(1);
		const data = (state.logs[0] as Obj).data as Obj;
		expect(data).toMatchObject({ entity: 'SYSTEM', entityId: 'SYNC_EVENTS', status: 'FAILED' });
		expect(String(data.message)).toContain('500');
		expect(String(data.message)).toContain('boom');
		expect(data.payload).toMatchObject({ path: '/api/sync/events', since: 3, limit: 100 });
	});

	it('no repite la fila si ya hay un fallo en la última hora', async () => {
		state.logs.push({ data: { status: 'FAILED' } } as Obj);

		await registrarFalloFeed({ error: 'boom', since: 0, limit: 100 });

		expect(state.logs).toHaveLength(1);
	});

	it('no lanza si la base tampoco responde (la observabilidad no tumba el endpoint)', async () => {
		state.escrituraFalla = true;

		await expect(registrarFalloFeed({ error: 'boom', since: 0, limit: 100 })).resolves.toBeUndefined();
	});
});

describe('estadoFeed', () => {
	it('es ok cuando la consulta del feed responde', async () => {
		state.fallos24h = 2;

		const estado = await estadoFeed();

		expect(estado.ok).toBe(true);
		expect(estado.probeError).toBeNull();
		expect(estado.fallos24h).toBe(2);
	});

	it('reporta el error cuando la consulta del feed falla', async () => {
		state.probeFalla = true;

		const estado = await estadoFeed();

		expect(estado.ok).toBe(false);
		expect(estado.probeError).toContain('syncRevision');
	});
});

describe('registrarSaludFeed', () => {
	it('abre el episodio si el feed falla y el último registro no era un fallo', async () => {
		state.ultimo = { status: 'SYNCED', createdAt: new Date(), message: null };

		await registrarSaludFeed({ ok: false, probeError: 'sin columna', fallos24h: 0, ultimo: state.ultimo });

		expect(state.logs).toHaveLength(1);
		expect(((state.logs[0] as Obj).data as Obj).status).toBe('FAILED');
	});

	it('no duplica el fallo si el episodio ya estaba abierto', async () => {
		state.ultimo = { status: 'FAILED', createdAt: new Date(), message: null };

		await registrarSaludFeed({ ok: false, probeError: 'sin columna', fallos24h: 3, ultimo: state.ultimo });

		expect(state.logs).toHaveLength(0);
	});

	it('cierra el episodio cuando el feed se recupera', async () => {
		state.ultimo = { status: 'FAILED', createdAt: new Date(), message: null };

		await registrarSaludFeed({ ok: true, probeError: null, fallos24h: 5, ultimo: state.ultimo });

		expect(state.logs).toHaveLength(1);
		const data = (state.logs[0] as Obj).data as Obj;
		expect(data.status).toBe('SYNCED');
		expect(String(data.message)).toContain('vuelve a responder');
	});
});

describe('GET /api/cron/sync-feed-health', () => {
	it('responde 401 sin credencial', async () => {
		vi.stubEnv('NODE_ENV', 'production');
		vi.stubEnv('CRON_SECRET', 'secreto-real');

		const res = await run('');

		expect(res.status).toBe(401);
	});

	it('responde 200 cuando el feed responde', async () => {
		const res = await run();
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(body.ok).toBe(true);
	});

	it('responde 503 y deja el episodio abierto cuando el feed no responde', async () => {
		state.probeFalla = true;

		const res = await run('?test=true');
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(503);
		expect(body.ok).toBe(false);
		expect(state.logs).toHaveLength(1);
		expect(((state.logs[0] as Obj).data as Obj).status).toBe('FAILED');
	});

	it('registra la ejecución correcta en cron_ejecuciones', async () => {
		const res = await run();

		expect(res.status).toBe(200);
		expect(state.cronEjecuciones).toHaveLength(1);
		expect(state.cronEjecuciones[0]).toMatchObject({
			tarea: 'sync-feed-health',
			ok: true,
			error: null
		});
		expect(state.cronEjecuciones[0].ultimaEn).toBeInstanceOf(Date);
	});

	it('registra el fallo cuando el feed no responde', async () => {
		state.probeFalla = true;

		const res = await run('?test=true');

		expect(res.status).toBe(503);
		expect(state.cronEjecuciones).toHaveLength(1);
		expect(state.cronEjecuciones[0]).toMatchObject({
			tarea: 'sync-feed-health',
			ok: false
		});
		expect(String(state.cronEjecuciones[0].error)).toContain('syncRevision');
	});
});
