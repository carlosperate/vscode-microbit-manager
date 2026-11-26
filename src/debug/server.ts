/**
 * GDB's remote protocol for the micro:bit V2, over the board module: the part OpenOCD plays on a
 * desktop toolchain. It describes the core (with MSP, PSP and the FPU for unwinding and floats)
 * and a memory map marking flash read-only, so GDB asks for hardware breakpoints and never writes it.
 */
import type { Core, Stop } from './core';

interface Register {
	name: string;
	/** The DCRSR selector. */
	selector: number;
	bits: 32 | 64;
	type?: string;
	feature?: 'm-system' | 'vfp';
}

/** Remote register numbers are this order. */
const REGISTERS: Register[] = [
	...Array.from({ length: 13 }, (_, i): Register => ({ name: `r${i}`, selector: i, bits: 32 })),
	{ name: 'sp', selector: 13, bits: 32, type: 'data_ptr' },
	{ name: 'lr', selector: 14, bits: 32 },
	{ name: 'pc', selector: 15, bits: 32, type: 'code_ptr' },
	{ name: 'xpsr', selector: 0x10, bits: 32 },
	{ name: 'msp', selector: 0x11, bits: 32, type: 'data_ptr', feature: 'm-system' },
	{ name: 'psp', selector: 0x12, bits: 32, type: 'data_ptr', feature: 'm-system' },
	// Each double is two single-precision selectors, low word first.
	...Array.from({ length: 16 }, (_, i): Register => ({
		name: `d${i}`,
		selector: 0x40 + 2 * i,
		bits: 64,
		type: 'ieee_double',
		feature: 'vfp',
	})),
	{ name: 'fpscr', selector: 0x21, bits: 32, feature: 'vfp' },
];

/** The `g` packet carries the core and system registers; GDB asks for the FPU's with `p`. */
const G_COUNT = REGISTERS.findIndex((register) => register.feature === 'vfp');

const feature = (name: string, registers: Register[]) =>
	`<feature name="org.gnu.gdb.arm.${name}">${registers
		.map(
			(r) =>
				`<reg name="${r.name}" bitsize="${r.bits}" regnum="${REGISTERS.indexOf(r)}"${r.type ? ` type="${r.type}"` : ''}/>`
		)
		.join('')}</feature>`;

const TARGET_XML =
	'<?xml version="1.0"?><!DOCTYPE target SYSTEM "gdb-target.dtd"><target><architecture>arm</architecture>' +
	feature('m-profile', REGISTERS.filter((r) => !r.feature)) +
	feature('m-system', REGISTERS.filter((r) => r.feature === 'm-system')) +
	feature('vfp', REGISTERS.filter((r) => r.feature === 'vfp')) +
	'</target>';

/** The nRF52833's flash, RAM and peripherals. */
const FLASH_END = 0x80000;
const MEMORY_MAP =
	'<?xml version="1.0"?><!DOCTYPE memory-map PUBLIC "+//IDN gnu.org//DTD GDB Memory Map V1.0//EN" ' +
	'"http://sourceware.org/gdb/gdb-memory-map.dtd"><memory-map>' +
	`<memory type="flash" start="0x0" length="0x${FLASH_END.toString(16)}"><property name="blocksize">0x1000</property></memory>` +
	'<memory type="ram" start="0x10000000" length="0x10000000"/>' +
	'<memory type="ram" start="0x20000000" length="0x20000"/>' +
	'<memory type="ram" start="0x40000000" length="0x20000000"/>' +
	'<memory type="ram" start="0xe0000000" length="0x20000000"/></memory-map>';

/** GDB's steps through one line come milliseconds apart. */
const PAUSE_WINDOW_MS = 500;

const STOP_REPLIES: Record<Exclude<Stop, 'released'>, string> = {
	breakpoint: 'T05hwbreak:;thread:1;',
	paused: 'T02thread:1;',
	halted: 'T05thread:1;',
};

const encoder = new TextEncoder();
const hex = (bytes: Iterable<number>) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const littleEndian = (value: number) => [0, 8, 16, 24].map((shift) => (value >>> shift) & 0xff);
const fromHex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));
const checksum = (text: string) =>
	([...text].reduce((sum, c) => sum + c.charCodeAt(0), 0) & 0xff).toString(16).padStart(2, '0');
/** A `qXfer` read: `l` marks the last part. */
const part = (text: string, offset: number, length: number) =>
	(offset + length >= text.length ? 'l' : 'm') + text.slice(offset, offset + length);

export class GdbServer {
	readonly #core: Core;
	readonly #send: (bytes: Uint8Array) => void;
	readonly #log: (line: string) => void;
	#acks = true;
	#buffer = '';
	/** Packets run one after another, as GDB expects; a Ctrl-C does not wait. */
	#queue: Promise<void> = Promise.resolve();
	#closed?: Promise<void>;
	#steppedAt = -Infinity;
	#pausedAt = -Infinity;

	constructor(core: Core, send: (bytes: Uint8Array) => void, log: (line: string) => void = () => {}) {
		this.#core = core;
		this.#send = send;
		this.#log = log;
	}

	/** Bytes from GDB. */
	receive(bytes: Uint8Array): void {
		for (const byte of bytes) {
			const c = String.fromCharCode(byte);
			if (!this.#buffer && (c === '+' || c === '-')) continue;
			if (!this.#buffer && c === '\x03') {
				void this.pause();
				continue;
			}
			this.#buffer += c;
			const end = this.#buffer.indexOf('#');
			if (end < 0 || this.#buffer.length < end + 3) continue;
			const packet = this.#buffer.slice(this.#buffer.indexOf('$') + 1, end);
			this.#buffer = '';
			if (this.#acks) this.#send(encoder.encode('+'));
			this.#queue = this.#queue
				.then(() => this.#handle(packet))
				.catch((error: unknown) => {
					this.#log(`GDB server: ${packet.slice(0, 24)} failed: ${String(error)}`);
					this.#reply('E05');
				});
		}
	}

	/**
	 * Halts a running program; its continue then answers with a stop. GDB's Ctrl-C does this too.
	 * Stepping through a line that does not end, the core is never running, so the next step
	 * answers instead: only within a moment, so a late pause cannot stop a step asked for later.
	 */
	async pause(): Promise<boolean> {
		if (await this.#core.pause()) return true;
		if (Date.now() - this.#steppedAt > PAUSE_WINDOW_MS) return false;
		this.#pausedAt = Date.now();
		return true;
	}

	/** Lets the board go as it was found. Safe to call more than once, and again after a failure. */
	close(): Promise<void> {
		this.#closed ??= this.#core.release().catch((error: unknown) => {
			this.#closed = undefined;
			throw error;
		});
		return this.#closed;
	}

	#reply(data: string): void {
		this.#send(encoder.encode(`$${data}#${checksum(data)}`));
	}

	async #handle(packet: string): Promise<void> {
		const reply = await this.#answer(packet);
		if (reply !== undefined) this.#reply(reply);
	}

	/** The reply, or undefined for a continue, which is answered when the core stops. */
	async #answer(p: string): Promise<string | undefined> {
		const core = this.#core;
		if (p.startsWith('vCont;s') || p === 's' || p.startsWith('S')) {
			if (Date.now() - this.#pausedAt < PAUSE_WINDOW_MS) {
				this.#pausedAt = -Infinity;
				return STOP_REPLIES.paused;
			}
			await core.step();
			this.#steppedAt = Date.now();
			return STOP_REPLIES.halted;
		}
		if (p.startsWith('qSupported')) {
			return 'PacketSize=4000;qXfer:features:read+;qXfer:memory-map:read+;QStartNoAckMode+;hwbreak+;vContSupported+';
		}
		if (p === 'QStartNoAckMode') {
			this.#acks = false;
			return 'OK';
		}
		if (p.startsWith('qXfer:features:read:target.xml:')) return part(TARGET_XML, ...this.#range(p));
		if (p.startsWith('qXfer:memory-map:read::')) return part(MEMORY_MAP, ...this.#range(p));
		if (p === '?') {
			await core.halt();
			return STOP_REPLIES.halted;
		}
		if (p === 'g') return this.#readRegisters(0, G_COUNT);
		if (p[0] === 'p') return this.#readRegisters(parseInt(p.slice(1), 16), 1);
		if (p[0] === 'P') return this.#writeRegister(p.slice(1));
		if (p[0] === 'm') {
			const [address, length] = p.slice(1).split(',').map((n) => parseInt(n, 16));
			return hex(await core.readMemory(address, length));
		}
		if (p[0] === 'M') return this.#writeMemory(p.slice(1));
		if (p[0] === 'Z' || p[0] === 'z') return this.#breakpoint(p);
		if (p === 'vCont?') return 'vCont;c;C;s;S;t';
		if (p.startsWith('vCont;c') || p === 'c' || p.startsWith('C')) {
			this.#run();
			return undefined;
		}
		if (p.startsWith('vCont;t')) {
			await this.pause();
			return undefined;
		}
		if (p.startsWith('qRcmd,')) return this.#monitor(new TextDecoder().decode(fromHex(p.slice(6))));
		if (p[0] === 'D' || p === 'k' || p.startsWith('vKill')) {
			await this.close();
			return 'OK';
		}
		if (p === 'qAttached') return '1';
		if (p === 'qC') return 'QC1';
		if (p === 'qfThreadInfo') return 'm1';
		if (p === 'qsThreadInfo') return 'l';
		if (p[0] === 'H' || p[0] === 'T' || p.startsWith('qSymbol')) return 'OK';
		return '';
	}

	#range(packet: string): [number, number] {
		const [offset, length] = packet.split(':').pop()!.split(',').map((n) => parseInt(n, 16));
		return [offset, length];
	}

	/** Not awaited, so a Ctrl-C reaches the core while the program runs. */
	#run(): void {
		this.#core.run().then(
			(stop) => {
				if (stop !== 'released') this.#reply(STOP_REPLIES[stop]);
			},
			(error: unknown) => {
				this.#log(`GDB server: lost the micro:bit while it ran: ${String(error)}`);
				// Killed by a signal, so GDB ends the session rather than wait for a stop.
				this.#reply('X09');
			}
		);
	}

	async #readRegisters(first: number, count: number): Promise<string> {
		let out = '';
		for (const register of REGISTERS.slice(first, first + count)) {
			out += hex(littleEndian(await this.#core.readRegister(register.selector)));
			if (register.bits === 64) out += hex(littleEndian(await this.#core.readRegister(register.selector + 1)));
		}
		return out || 'E01';
	}

	async #writeRegister(spec: string): Promise<string> {
		const [number, value] = spec.split('=');
		const register = REGISTERS[parseInt(number, 16)];
		if (!register) return 'E01';
		const bytes = fromHex(value);
		const word = (o: number) => (bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24)) >>> 0;
		await this.#core.writeRegister(register.selector, word(0));
		if (register.bits === 64) await this.#core.writeRegister(register.selector + 1, word(4));
		return 'OK';
	}

	/** Flash is the manager's to write, by flashing, never GDB's. */
	async #writeMemory(spec: string): Promise<string> {
		const [where, data] = spec.split(':');
		const address = parseInt(where.split(',')[0], 16);
		if (address < FLASH_END) return 'E01';
		await this.#core.writeMemory(address, fromHex(data));
		return 'OK';
	}

	/** Every breakpoint is a hardware one, since the program is in flash: GDB's `Z0` too. */
	async #breakpoint(p: string): Promise<string> {
		const [type, address] = p.slice(1).split(',');
		if (type !== '0' && type !== '1') return '';
		if (p[0] === 'z') {
			await this.#core.removeBreakpoint(parseInt(address, 16));
			return 'OK';
		}
		return (await this.#core.addBreakpoint(parseInt(address, 16))) ? 'OK' : 'E01';
	}

	async #monitor(command: string): Promise<string> {
		const words = command.trim().split(/\s+/);
		if (words[0] === 'reset') {
			await this.#core.reset(words[1] === 'halt');
			return 'OK';
		}
		if (words[0] === 'halt') {
			await this.#core.halt();
			return 'OK';
		}
		// GDB prints `O` packets' text, then takes the final reply.
		this.#reply(`O${hex(encoder.encode(`Unknown monitor command: ${command}\n`))}`);
		return 'E01';
	}
}
