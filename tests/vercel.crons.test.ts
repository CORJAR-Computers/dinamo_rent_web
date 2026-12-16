import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TAREAS_CRON } from '../src/lib/server/cronEjecuciones.js';


/**
 * `vercel.json` es la programación real de las tareas del proyecto: lo que diga
 * este archivo es lo que Vercel ejecutará tras el despliegue. Evertec pidió el
 * 30-nov-2026 un único barrido de la sonda P2P cada 24 h (`0 8 * * *`) y
 * descartó la recurrencia de 10 minutos con la que se certificó antes; si esa
 * recurrencia vuelve, el incumplimiento no lo nota ningún otro test ni el build.
 *
 * Los valores van fijados a propósito: cambiarlos es una decisión de
 * certificación, no un ajuste de comodidad.
 */
const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')) as {
	crons?: Array<{ path: string; schedule: string }>;
};

const crons = config.crons ?? [];
const scheduleOf = (path: string) => crons.filter((cron) => cron.path === path).map((cron) => cron.schedule);

describe('vercel.json — programación de las tareas', () => {
	it('la sonda P2P tiene una sola entrada, diaria a las 08:00 UTC', () => {
		expect(scheduleOf('/api/cron/p2p-check-pending')).toEqual(['0 8 * * *']);
	});

		it('la salud del feed sigue diaria a las 07:00 UTC', () => {
		expect(scheduleOf('/api/cron/sync-feed-health')).toEqual(['0 7 * * *']);
	});

	it('la purga de fotos corre una vez al día a las 06:00 UTC', () => {
		expect(scheduleOf('/api/cron/purgar-fotos')).toEqual(['0 6 * * *']);
	});

	it('el vigilante corre a las 09:00 UTC, después de las otras tres tareas', () => {
		expect(scheduleOf('/api/cron/vigilante')).toEqual(['0 9 * * *']);
		// Si se moviera la sonda a más tarde, el vigilante avisaría de un retraso
		// normal y no de un fallo; tiene que ir después de la última (08:00).
		const horas = crons
			.filter((cron) => cron.path !== '/api/cron/vigilante')
			.map((cron) => Number(cron.schedule.split(' ')[1]));
		expect(Math.max(...horas)).toBeLessThan(9);
	});

	it('TAREAS_CRON coincide con los crons de vercel.json sin contar el vigilante', () => {
		const rutas = crons
			.map((cron) => cron.path)
			.filter((path) => path !== '/api/cron/vigilante')
			.sort();

		expect(TAREAS_CRON.map((tarea) => `/api/cron/${tarea}`).sort()).toEqual(rutas);
	});

	it('no hay tareas de más ni ninguna cada 10 minutos', () => {
		expect(crons.map((cron) => cron.path).sort()).toEqual([
			'/api/cron/p2p-check-pending',
			'/api/cron/purgar-fotos',
			'/api/cron/sync-feed-health',
			'/api/cron/vigilante'
		]);

		expect(crons.some((cron) => cron.schedule.includes('*/10'))).toBe(false);
	});
});
