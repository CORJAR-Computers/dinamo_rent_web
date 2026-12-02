import js from '@eslint/js';
import globals from 'globals';
import ts from 'typescript-eslint';
import svelte from 'eslint-plugin-svelte';

export default ts.config(
	{
		// mejoras/ son páginas borradoras fuera de src/routes: no se compilan ni se sirven.
		ignores: ['.svelte-kit/**', 'build/**', 'dist/**', '.vercel/**', 'node_modules/**', 'mejoras/**', 'src/generated/**']
	},
	js.configs.recommended,
	...ts.configs.recommended,
	...svelte.configs.recommended,
	{
		languageOptions: {
			globals: {
				...globals.browser,
				...globals.node
			}
		}
	},
	{
		files: ['**/*.svelte', '**/*.svelte.ts', '**/*.svelte.js'],
		languageOptions: {
			parserOptions: {
				parser: ts.parser
			}
		}
	},
	{
		// El documento se busca por `docNumberHash`: el cifrado es aleatorio, así que
		// un `where: { docNumber }` en claro solo acierta si la consulta pasa por la
		// extensión de `db`; con `dbSinPii` o SQL crudo vuelve vacío y duplica, y el
		// `upsert` por documento abrió la ventana del 1-dic-2026. La única excepción
		// —el filtro de migración `not: ''`— lleva su `eslint-disable-next-line` con
		// la razón al lado.
		files: ['src/**/*.ts'],
		rules: {
			'no-restricted-syntax': [
				'error',
				{
					selector:
						"Property[key.name='where'] ObjectExpression > Property[key.name='docNumber']",
					message:
						'El documento se busca por docNumberHash: en claro solo funciona si la consulta pasa por la extensión de db.'
				},
				{
					selector:
						"AssignmentExpression > MemberExpression.left[object.name='where'][property.name='docNumber']",
					message:
						'El documento se busca por docNumberHash, también al construir el where por partes.'
				}
			]
		}
	}
);
