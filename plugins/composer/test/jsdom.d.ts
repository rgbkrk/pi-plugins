declare module "jsdom" {
	export interface ConstructorOptions {
		readonly url?: string | undefined;
		readonly pretendToBeVisual?: boolean | undefined;
	}

	export class JSDOM {
		constructor(html?: string, options?: ConstructorOptions);
		readonly window: Window & typeof globalThis;
	}
}
