/**
 * This bundle's `navigator`, put in place of the global at build time. VS Code's Node host guards
 * the global, and a `usb` set on it would tell every extension in that host it runs on the web.
 * It has `usb` only while a Flash or a debug session holds a board, so nothing else finds WebUSB.
 */
export const navigator: { usb?: USB; serial?: Serial } = {};
