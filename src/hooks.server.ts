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

	// La CSP la emite SvelteKit desde `kit.csp` (vite.config.ts): necesita un
	// nonce distinto por respuesta para sus scripts inline, y aquí no se puede
	// conocer. Si se sumara un segundo header, el navegador aplicaría la
	// intersección y bloquearía esos scripts.
	return response;
};
