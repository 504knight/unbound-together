import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { APP_ROM_NAME, LAB_ROM_NAME } from '#lib/emulator/rom-names.ts';

// The co-op lab and the bench load save states and may run the in-game save. Under the app's ROM
// name, that battery save would land in the same browser file as the player's real one.
describe('lab ROM name', () => {
	it.each(['coop', 'bench'])('/dev/%s keeps its battery save apart from the app', (route) => {
		const src = readFileSync(new URL(`./${route}/+page.svelte`, import.meta.url), 'utf8');
		expect(LAB_ROM_NAME).not.toBe(APP_ROM_NAME);
		expect(src).not.toContain(`'${APP_ROM_NAME}'`);
		expect(src).toContain('LAB_ROM_NAME');
	});
});
