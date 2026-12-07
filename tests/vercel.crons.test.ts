import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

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

	it('no hay tareas de más ni ninguna cada 10 minutos', () => {
		expect(crons.map((cron) => cron.path).sort()).toEqual([
			'/api/cron/p2p-check-pending',
			'/api/cron/purgar-fotos',
			'/api/cron/sync-feed-health'
		]);

		expect(crons.some((cron) => cron.schedule.includes('*/10'))).toBe(false);
	});
});
