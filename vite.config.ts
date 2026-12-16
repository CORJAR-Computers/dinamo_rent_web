/// <reference types="vitest/config" />
import adapter from '@sveltejs/adapter-auto';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
	plugins: [
		tailwindcss(),
		sveltekit({
			preprocess: vitePreprocess(),
			adapter: adapter(),
			// CSP con nonce por respuesta: SvelteKit firma sus scripts inline, así
			// que `script-src` no necesita 'unsafe-inline'. `style-src` sí lo
			// conserva: SvelteKit no toca las directivas que ya lo traen y los
			// atributos `style="…"` de Svelte no se pueden autorizar con nonce.
			csp: {
				mode: 'nonce',
				directives: {
					'default-src': ['self'],
					'base-uri': ['self'],
					'font-src': [
						'self',
						'https://fonts.gstatic.com',
						'https://cdnjs.cloudflare.com',
						'data:'
					],
					'style-src': [
						'self',
						'unsafe-inline',
						'https://fonts.googleapis.com',
						'https://cdnjs.cloudflare.com'
					],
					'script-src': ['self'],
					// Solo los hosts que la app usa de verdad: las imágenes locales
					// (incluidas las data URL de documentos), los marcadores de flota
					// en Unsplash y el sello de Placetopay. Un `https:` genérico dejaba
					// cargar cualquier imagen de cualquier sitio (balizas, píxeles).
					'img-src': [
						'self',
						'data:',
						'blob:',
						'https://images.unsplash.com',
						'https://static.placetopay.com'
					],
					'connect-src': [
						'self',
						'https://checkout.placetopay.com',
						'https://checkout-test.placetopay.com'
					],
					'frame-ancestors': ['none'],
					'frame-src': ['self', 'https://www.google.com', 'https://maps.google.com'],
					'form-action': [
						'self',
						'https://checkout.placetopay.com',
						'https://checkout-test.placetopay.com'
					],
					// `report-uri` cubre a los navegadores que no implementan
					// `report-to`; ambos apuntan al endpoint que deja el aviso en los
					// logs (el grupo se declara con `Reporting-Endpoints` en
					// hooks.server.ts). Sin esto, un bloqueo en producción es invisible.
					'report-uri': ['/api/csp-report'],
					'report-to': ['csp-endpoint']
				}
			}
		})
	],
	test: {
		include: ['tests/**/*.test.ts'],
		setupFiles: ['tests/setup.ts'],
		// Las suites con Postgres real aplican las migraciones en `beforeAll`
		// (Prisma por subproceso). Con el límite por defecto de 10 s, un equipo
		// lento corta el arranque y el fichero falla en lugar de omitirse.
		hookTimeout: 120_000,
		restoreMocks: true,
		unstubEnvs: true,
		unstubGlobals: true
	},
	server: {
		port: 5174,
		host: true,
		watch: {
			ignored: ['**/*.patch', '**/*.zip', '**/*.pdf', '**/*.md']
		}
	}
});
