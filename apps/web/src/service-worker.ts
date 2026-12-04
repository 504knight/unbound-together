/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />
// Offline support for the app shell. Never caches ROMs or saves: those live in
// the emulator's IndexedDB filesystem and our own backup store.
import { assets, immutable } from '$app/manifest';
import { version } from '$app/env';

const sw = self as unknown as ServiceWorkerGlobalScope;
const CACHE = `shell-${version}`;
const PRECACHE = [...immutable, ...assets].map((f) => f.path);
const precached = new Set(PRECACHE);

sw.addEventListener('install', (event) => {
	event.waitUntil(
		caches
			.open(CACHE)
			// '/' is the SPA shell (adapter-static fallback); pages fall back to it offline.
			.then((c) => c.addAll([...PRECACHE, '/']))
			.then(() => sw.skipWaiting())
	);
});

sw.addEventListener('activate', (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
			.then(() => sw.clients.claim())
	);
});

sw.addEventListener('fetch', (event) => {
	const req = event.request;
	const url = new URL(req.url);
	if (
		req.method !== 'GET' ||
		url.origin !== sw.location.origin ||
		url.pathname.startsWith('/__dev/')
	) {
		return;
	}

	if (precached.has(url.pathname)) {
		event.respondWith(caches.match(req).then((hit) => hit ?? fetch(req)));
		return;
	}

	if (req.mode === 'navigate') {
		// Network first so a new deploy is picked up; the cached shell keeps the app usable offline.
		event.respondWith(
			fetch(req)
				.then(async (res) => {
					if (res.ok) await (await caches.open(CACHE)).put('/', res.clone());
					return res;
				})
				.catch(async () => (await caches.match('/')) ?? Response.error())
		);
	}
});
