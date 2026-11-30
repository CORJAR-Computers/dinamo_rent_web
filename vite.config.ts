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
					'img-src': ['self', 'data:', 'https:', 'blob:'],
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
					]
				}
			}
		})
	],
	test: {
		include: ['tests/**/*.test.ts'],
		setupFiles: ['tests/setup.ts'],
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
