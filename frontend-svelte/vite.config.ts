import adapter from '@sveltejs/adapter-auto';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
	// Centralized in .env (see .env.example) so deploying somewhere other
	// than this dev machine is a config change, not a code change.
	const env = loadEnv(mode, '.', '');
	const backendUrl = env.VITE_BACKEND_URL || 'http://127.0.0.1:3010';
	const devPort = Number(env.VITE_DEV_PORT) || 3011;

	return {
		server: {
			port: devPort,
			proxy: {
				'/api': { target: backendUrl, changeOrigin: true },
				'/ws': { target: backendUrl, ws: true, changeOrigin: true },
				'/socket.io': { target: backendUrl, ws: true, changeOrigin: true }
			}
		},
		plugins: [
			tailwindcss(),
			sveltekit({
				compilerOptions: {
					// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
					runes: ({ filename }) =>
						filename.split(/[/\\]/).includes('node_modules') ? undefined : true
				},

				// adapter-auto only supports some environments, see https://svelte.dev/docs/kit/adapter-auto for a list.
				// If your environment is not supported, or you settled on a specific environment, switch out the adapter.
				// See https://svelte.dev/docs/kit/adapters for more information about adapters.
				adapter: adapter()
			})
		]
	};
});
