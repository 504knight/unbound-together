import type { Handle } from '@sveltejs/kit/hooks';

/**
 * Cross-origin isolation for the threaded mGBA core (SharedArrayBuffer).
 * Only runs under `vite dev`/`preview`: the static production build is served by
 * apps/server, which sets the same headers. Vite's `server.headers` covers assets.
 */
export const handle: Handle = async ({ event, resolve }) => {
	const response = await resolve(event);
	response.headers.set('Cross-Origin-Opener-Policy', 'same-origin');
	response.headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
	return response;
};
