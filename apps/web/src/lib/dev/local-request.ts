/**
 * Whether a request to the dev server's /__dev/* file routes comes from a browser on this machine.
 * Those routes serve the developer's own ROM, saves and fixtures, which must never reach another
 * device. A loopback socket alone isn't enough: a local reverse proxy such as `tailscale serve`
 * connects from loopback on behalf of another device, so its Host and forwarding headers count too.
 */
const LOOPBACK_IPS = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const FORWARDING_HEADERS = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip'];

export type RequestHeaders = Readonly<Record<string, string | string[] | undefined>>;

export function isLocalDevRequest(remoteAddress: string, headers: RequestHeaders): boolean {
	if (!LOOPBACK_IPS.includes(remoteAddress)) return false;
	if (FORWARDING_HEADERS.some((h) => headers[h] !== undefined)) return false;
	const host = headers.host;
	if (typeof host !== 'string') return false;
	const hostname = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
	return LOOPBACK_HOSTS.includes(hostname.toLowerCase());
}
