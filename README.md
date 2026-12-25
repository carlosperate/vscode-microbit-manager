# BBC micro:bit Manager

![Flashing a hex file and debugging a micro:bit in VS Code](assets/readme/screenshot.png)

Manage a BBC micro:bit from VS Code.

Connect to a board, programme a `.hex` file to the device, open a
serial terminal, or start a debug session.

Works on VS Code desktop and VS Code Web (browser based), and it does not need
any dependencies or additional software.

Also designed so that other extensions can use it to manage a micro:bit as
well, like the
[BBC micro:bit C++](https://open-vsx.org/extension/carlosperate/bbcmicrobit-cpp)
and [BBC micro:bit MicroPython](https://open-vsx.org/extension/carlosperate/bbcmicrobit-micropython)
extensions.

## What it does

- ⚡️ **Flash a hex file:**
  - Press the `Flash hex to micro:bit` button in the sidebar panel.
  - Or right-click any `.hex` in the Explorer and choose `Flash hex to micro:bit`.
  - Or open a `.hex` and press the micro:bit button in the editor's title bar.
- ⇄ **Serial terminal:** Read what your program prints and send data back to it.
- 🐞 **Debugging:** Stop a C/C++ program on a micro:bit V2 at a breakpoint, step
  through the code, etc. Everything required is integrated in the extension,
  you don't need to install any additional software like GDB, or OpenOCD.

## Programming a micro:bit

This extension puts a program **on** a micro:bit board, but it does not create
one.

To create a micro:bit hex file, your project should be configured for that,
or extensions like [BBC micro:bit MicroPython](https://open-vsx.org/extension/carlosperate/bbcmicrobit-micropython),
and the [BBC micro:bit C++](https://open-vsx.org/extension/carlosperate/bbcmicrobit-cpp),
can be used to create micro:bit programmes.

The commands for these 3 extensions all appear in the micro:bit menu
triggered by clicking the `micro:bit` status bar item.

- ⚡️🌐 On the web this extension uses WebUSB to talk to the micro:bit.
- ⚡️🔱 On desktop it uses direct USB access by default.
  - ⚡️💾 The standard method of flashing by copying the hex file to the `MICROBIT` drive
is still available via `bbcmicrobit-manager.flash.desktopMethod` setting.
- 🚀 Both WebUSB and direct USB provides faster transfers via partial flashing.

This manager extension, the MicroPython and C++ extensions have their own side
panel, but can be combined using the Manager extension menu and/or settings.

## Debugging

Debugging runs GDB in WASM within VS Code itself, so there is nothing to install.
It needs a program's ELF file, built with debug information.

The [micro:bit C++](https://open-vsx.org/extension/carlosperate/bbcmicrobit-cpp)
extension is already configured to provide everything with a single button.

Alternatively, add a configuration to `.vscode/launch.json` and press F5:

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

[Peripheral Inspector](https://marketplace.visualstudio.com/items?itemName=eclipse-cdt.peripheral-inspector)
and [Memory Inspector](https://marketplace.visualstudio.com/items?itemName=eclipse-cdt.memory-inspector)
extensions are installed as dependencies, together with
[Serial Monitor](https://marketplace.visualstudio.com/items?itemName=eclipse-cdt.serial-monitor)
for the serial terminal.

Limits:

- Six breakpoints at a time, the board's hardware limit; stepping over a line
  uses one too. A seventh is refused with a message.

## Requirements

VS Code 1.103+

For VSCode Web, the browser needs WebUSB and WebAssembly JSPI: Chrome/Edge 137+.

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
