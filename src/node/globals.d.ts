/** The build puts `./navigator` in place of this global, which Node 22.17's types leave out. */
declare const navigator: typeof import('./navigator').navigator;
