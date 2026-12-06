import { describe, expect, it } from 'vitest';
import { isLocalDevRequest } from './local-request.ts';

describe('isLocalDevRequest', () => {
	it('allows a browser on this machine', () => {
		expect(isLocalDevRequest('127.0.0.1', { host: 'localhost:5173' })).toBe(true);
		expect(isLocalDevRequest('::1', { host: '[::1]:5173' })).toBe(true);
	});

	it('refuses another machine', () => {
		expect(isLocalDevRequest('192.168.1.20', { host: 'localhost:5173' })).toBe(false);
	});

	it('refuses a local reverse proxy forwarding another device (tailscale serve)', () => {
		expect(isLocalDevRequest('127.0.0.1', { host: 'mac.tail1234.ts.net' })).toBe(false);
		expect(
			isLocalDevRequest('127.0.0.1', { host: 'localhost:5173', 'x-forwarded-for': '100.64.0.7' })
		).toBe(false);
		expect(
			isLocalDevRequest('127.0.0.1', { host: 'localhost:5173', forwarded: 'for=100.64.0.7' })
		).toBe(false);
	});

	it('refuses a request without a Host header', () => {
		expect(isLocalDevRequest('127.0.0.1', {})).toBe(false);
	});
});
