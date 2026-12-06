# BBC micro:bit Manager

Talk to a BBC micro:bit from VS Code. Connect to a board, flash a `.hex` file to
it, and open a serial terminal to see what it is printing.

Works in the browser and on the desktop, with no server and no setup.

## What it does

- **Flash a hex file.** Right-click any `.hex` in the Explorer and send it to a
  connected micro:bit. Useful on its own: somebody hands you a hex, you put it
  on a board.
- **Serial terminal.** Read what your program prints and type back to it.
- **Debugging.** Stop a C or C++ program on a micro:bit V2 at a breakpoint, step
  through it, and look at its variables and call stack, in VS Code's own Run and
  Debug view.

## Programming a micro:bit

This extension puts a program **on** a micro:bit board, but it does not create
one. For that, install extensions like
[BBC micro:bit MicroPython](https://open-vsx.org/extension/carlosperate/bbcmicrobit-micropython),
for Python programs, and/or
[BBC micro:bit C++](https://open-vsx.org/extension/carlosperate/bbcmicrobit-cpp),
for C++ programmes.

The commands for these three extensions all appear in the micro:bit menu
triggered by clicking the `micro:bit` status bar item.

Each extension has its own side panel.
- **Combine micro:bit sidebars**, in this extension's panel, puts them all in one
- **Separate micro:bit sidebars** splits them again
- **Hide this side panel** removes this extension's icon

To bring it back find the option in the `micro:bit` menu in the status bar.

## Debugging

Debugging runs GDB in WASM within VS Code itself, so there is nothing to install.
It needs a program's ELF file, built with debug information.

Add a configuration to `.vscode/launch.json`, set a breakpoint and press F5:

```jsonc
{
  "type": "bbcmicrobit-manager",
  "request": "launch",
  "name": "Debug on the micro:bit",
  "program": "${workspaceFolder}/MICROBIT.elf",
  // Flashed first. Leave it out to debug the program already on the board.
  "hex": "${workspaceFolder}/MICROBIT.hex",
  // Where the program's source files are: each path prefix in its debug
  // information, with the folder those files are in.
  "sourceMap": { "/project/source/": "${workspaceFolder}/" }
}
```

During the debug session, flashing and connecting or disconnecting the board
are refused.

[Peripheral Inspector](https://open-vsx.org/extension/eclipse-cdt/peripheral-inspector)
and [Memory Inspector](https://open-vsx.org/extension/eclipse-cdt/memory-inspector)
extensions are included.

Limits:

- Six breakpoints at a time, the board's hardware limit; stepping over a line
  uses one too. A seventh is refused with a message.

## Requirements

VS Code 1.103+, and in a browser it needs WebAssembly JSPI: Chrome/Edge 137+.

In a browser, using WebUSB to flash and debug requires Chrome or Edge.

On the desktop, the micro:bit programme is transferred via direct USB access,
supporting faster transfers via partial flashing.
The setting `bbcmicrobit-manager.flash.desktopMethod` can be used to switch
the default flashing method.

On Linux, reaching the board over USB, in Chrome or in VS Code desktop might
need a udev rule, without it VS Code desktop flashes through the MICROBIT drive
and cannot debug. E.g. `/etc/udev/rules.d/50-microbit.rules` with this line:

```
SUBSYSTEM=="usb", ATTR{idVendor}=="0d28", ATTR{idProduct}=="0204", MODE="0666"
```

## Licence

MIT.

Debugging ships
[GDB compiled to WebAssembly](https://github.com/carlosperate/arm-none-eabi-gdb-wasm),
under the GNU GPL version 3 or later, Nordic Semiconductor's description of the
nRF52833 (`assets/nrfx/nrf52833.svd`, BSD 3-clause), and other libraries under
their own licences. The notices of all of them ship inside the extension, in
`dist/licenses/`.
