# Release Notes

## v0.5.1 - Unreleased

- Fix the Debug Console showing "warning: ... No such file or directory" at a
  breakpoint or pause, now it shows where the program stopped instead.
- Update test workspace to have a micro:bit programme to debug.

## v0.5.0 - 2026/12/03

- Peripheral Inspector and Memory Inspector extensions included, but can be
  uninstalled separately.
- The micro:bit V2's nRF52833 SVD file is now included and passed to the
  Peripheral Inspector. A configuration's own `definitionPath` still wins.
- The Memory Inspector shows its Variables column, which names the variable
  at each address in a micro:bit debug session.
- Fix warning in the Debug Console showing "could not convert ... to UTF-32"
  by updating GDB wasm package to v17.2.0-alpha.2.

## v0.4.0 - 2026/12/01

- Added to the sidebar panel an "Open micro:bit command palette" link under
  the buttons. It opens the menu that can also be triggered from the status
  bar.
- Debugging on the micro:bit V2: a `bbcmicrobit-manager` debug type runs GDB,
  compiled to WebAssembly, in VS Code on the web and the desktop.
  Breakpoints, stepping, variables, the call stack and pause,
  from a `launch.json` naming the program's ELF.
- Flashing and WebUSB connecting are refused during a debug session.
- Needs VS Code 1.103 or later, the first desktop version that can run the
  debugger.
- Fix desktop flashing reporting a failure for a large hex the board took
  after 30 seconds: it now waits up to a minute.

## v0.3.0 - 2026/09/24

- API 0.3.1: `commands.showMenu`, the status bar menu's command id, for a
  language extension's own "show all actions" button. Compatible with 0.3.0.
- Fix project description images not loading on vscode.dev.
- Fix a "no micro:bit found" warning on desktop when flashing with two boards
  plugged in and the choice between them is cancelled.

## v0.2.0 - 2026/09/18

- The micro:bit panel is now always this extension's own. The MicroPython and
  C++ extensions each have their own icon and panel, so the switch at the top
  of the panel is gone.
- The panel offers to install whichever language extension is missing.
- The status bar menu lists every installed language extension's commands.
- The panel can combine the micro:bit side panels into one and separate them
  again, and can hide itself; the status bar menu brings it back.
- API 0.3.0: `registerMenuGroup` replaces the mode registration, and can name
  the extension's sidebar for combining. A language extension now checks the
  API version itself.
- Improvements to build/test system

## v0.1.0 - 2026/09/17

- Initial release.
