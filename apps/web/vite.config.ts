import { existsSync, readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vitest/config';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { isLocalDevRequest } from './src/lib/dev/local-request.ts';

/**
 * Dev-only convenience: serves the developer's own local files (UT_ROM_PATH at
 * /__dev/rom, UT_SAVE_PATH at /__dev/save, UT_FIXTURE_DIR/<name>.state at
 * /__dev/fixture/<name>.state) so automated browser checks can run
 * without a file picker. `apply: 'serve'` keeps it out of builds. Only a browser on this
 * machine is served: a proxy such as `cloudflared` or `tailscale serve` is refused (`isLocalDevRequest`).
 */
function devFiles(): Plugin {
	const routes: Record<string, string> = {
		'/__dev/rom': 'UT_ROM_PATH',
		'/__dev/save': 'UT_SAVE_PATH'
	};
	return {
		name: 'ut-dev-files',
		apply: 'serve',
		configureServer(server) {
			// Save-state fixtures from UT_FIXTURE_DIR (outside the repo): /__dev/fixture/<name>.state
			server.middlewares.use('/__dev/fixture', (req, res) => {
				const dir = process.env.UT_FIXTURE_DIR;
				const name = (req.url ?? '').replace(/^\//, '').split('?')[0];
				if (
					!dir ||
					!/^[a-z0-9-]+\.state$/.test(name) ||
					!isLocalDevRequest(req.socket.remoteAddress ?? '', req.headers) ||
					!existsSync(`${dir}/${name}`)
				) {
					res.statusCode = 404;
					return res.end();
				}
				res.setHeader('Content-Type', 'application/octet-stream');
				res.end(readFileSync(`${dir}/${name}`));
			});
			for (const [route, envVar] of Object.entries(routes)) {
				server.middlewares.use(route, (req, res) => {
					const path = process.env[envVar];
					if (!path || !isLocalDevRequest(req.socket.remoteAddress ?? '', req.headers)) {
						res.statusCode = 404;
						return res.end();
					}
					res.setHeader('Content-Type', 'application/octet-stream');
					res.end(readFileSync(path));
				});
			}
		}
	};
}

// mGBA WASM uses pthreads -> SharedArrayBuffer -> requires cross-origin isolation.
// The Go server sets the same headers in production (apps/server).
const crossOriginIsolation = {
	'Cross-Origin-Opener-Policy': 'same-origin',
	'Cross-Origin-Embedder-Policy': 'require-corp'
};

export default defineConfig({
	plugins: [
		devFiles(),
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			adapter: adapter({ fallback: 'index.html' })
		})
	],
	server: {
		headers: crossOriginIsolation,
		// UT_DEV_HOST: a tunnel host name to accept (play-dev.lballard.com), for dev-only checks on
		// a phone (docs/testing/remote-play.md). The /__dev/* file routes still refuse it.
		allowedHosts: process.env.UT_DEV_HOST ? [process.env.UT_DEV_HOST] : [],
		// The workspace emulator package lives outside apps/web; its .wasm is fetched by URL,
		// not imported, so Vite's file allowlist must include it explicitly.
		fs: { allow: ['../../packages/mgba-wasm/dist'] },
		// The Go server (apps/server, PORT 8080) serves the WebSocket API in development.
		// UT_SERVER_PORT: a second server for a second checkout (default 8080).
		proxy: { '/ws': { target: `ws://127.0.0.1:${process.env.UT_SERVER_PORT ?? '8080'}`, ws: true } }
	},
	preview: { headers: crossOriginIsolation },
	// The emulator resolves its pthread worker and .wasm via `new URL(..., import.meta.url)`;
	// pre-bundling would break those relative URLs.
	optimizeDeps: { exclude: ['@unbound-together/mgba-wasm'] },
	test: {
		expect: { requireAssertions: true },
		projects: [
			{
				extends: './vite.config.ts',
				test: {
					name: 'server',
					environment: 'node',
					include: ['src/**/*.{test,spec}.{js,ts}'],
					exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
				}
			}
		]
	}
});
