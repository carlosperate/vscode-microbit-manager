export interface ConfigurableDevice {
	readonly configuration?: { readonly configurationValue: number } | null;
	selectConfiguration(configurationValue: number): Promise<void>;
}

const patched = new WeakSet<object>();

/**
 * Linux refuses to set even the active configuration while usb-storage holds the drive (`EBUSY`),
 * and the library always sets configuration 1. Chrome's WebUSB skips the call for the active one;
 * node-usb's does not, so its device class is patched to do the same, once.
 */
export function skipActiveConfiguration(prototype: ConfigurableDevice): void {
	if (patched.has(prototype)) return;
	patched.add(prototype);
	const select = prototype.selectConfiguration;
	prototype.selectConfiguration = async function (this: ConfigurableDevice, configurationValue: number) {
		if (this.configuration?.configurationValue !== configurationValue) await select.call(this, configurationValue);
	};
}
