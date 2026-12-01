import type { Handle } from '@sveltejs/kit/hooks';

export const handle: Handle = async ({ event, resolve }) => {
	const response = await resolve(event);

	// Cabeceras de Seguridad HTTP (OWASP Best Practices)
	response.headers.set('X-Frame-Options', 'DENY');
	response.headers.set('X-Content-Type-Options', 'nosniff');
	response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');

	// Strict-Transport-Security (HSTS)
	response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');

	// Grupo de informes de la CSP (`report-to` en vite.config.ts). `report-uri`
	// sigue en el header para los navegadores que aún no leen esta cabecera.
	response.headers.set('Reporting-Endpoints', 'csp-endpoint="/api/csp-report"');

	// La CSP la emite SvelteKit desde la opción `csp` del plugin (vite.config.ts):
	// lleva un nonce por respuesta y aquí no se conoce. Un segundo header haría
	// que el navegador aplicara la intersección y bloqueara sus scripts.
	return response;
};
