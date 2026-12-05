/**
 * File names the ROM is installed under in the browser's storage. The battery save is stored next
 * to the ROM under the same name, so the dev lab uses its own name and never shares the player's
 * save. (`/dev/probe` keeps the app's name on purpose: it loads the player's battery save.)
 */
export const APP_ROM_NAME = 'unbound.gba';
export const LAB_ROM_NAME = 'lab.gba';
