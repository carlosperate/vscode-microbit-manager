# Release Notes

## v0.7.1 - Unreleased

- The bundled nRF52833 register description uses the `.svd.xml` suffix so
  web servers can recognise and compress it as XML.
- Removed the Web Serial fallback for the serial terminal, it wasn't working
  on Firefox, and not needed on Chrome-based browsers.
- Add `--oldest-vscode` desktop tests flag to run on oldest VS Code supported.

## v0.7.0 - 2026/12/11

- Added a Flash button in the text editor when a `.hex` file is opened.
- Flash hex to micro:bit flashes the `.hex` open in the editor, and asks for a
  file only when no `.hex` is open.
- When a flash is triggered from a `.hex` file with unsaved changes,
  the extension flashes the unsaved changes as the editor shows them.
- The flash progress names the `.hex` being flashed, and the output logs
  which file went to which board, how, and whether it worked.
- API 0.3.2: `flashHex` takes an optional `name` for the file.
  Compatible with 0.3.0.

## v0.6.0 - 2026/12/08

- Flash on the desktop writes the program over node-usb, partial flashing
  included. Flashes via MICROBIT drive as fallback.
- The `bbcmicrobit-manager.flash.desktopMethod` setting, select the desktop
  default Flash method.
- Fix a debug session on Linux failing to open the micro:bit over USB with
  "device is busy".
- Fix a debug session on Windows on ARM failing to open the micro:bit when the
  Visual C++ Redistributable is not installed, the extension now ships it.
- Fix flashing or debugging a damaged universal hex failing with VS Code's own
  error box: it now says the file has no program for the micro:bit.
- Desktop MICROBIT drive flash now writes the hex file in one synced pass,
  then waits for the micro:bit to confirm it took the file, and asks the user
  to replug a drive that stops answering.
- Fix desktop MICROBIT drive flashing reporting done early, so a debug session
  started immediately after didn't find the board.
- Fix flashing on macOS through the MICROBIT drive several times in a row
  reporting done while the micro:bit kept the old program.
- Fix desktop Flash or Debug of a non-hex file, which made the next flash fail.
  Now the file is refused before anything is sent.
- Fix desktop Flash and Debug on Windows saying no micro:bit was found when
  PowerShell, which lists the drives, is blocked or too slow.
- Fix a debug launch failure with "Cannot read properties of undefined" error.

## v0.5.1 - 2026/12/04

- Fix the Debug Console showing "warning: ... No such file or directory" at a
  breakpoint or pause.
- Update test workspace to have a micro:bit programme to debug.
- The Memory Inspector can open beside the code at the first stop of a debug
  session. Off by default: the micro:bit menu and the
  `bbcmicrobit-manager.debug.openMemoryInspector` setting turn it on and off.
- Fix the local variables showing collapsed at the first stop of a debug
  session, by opening Run and Debug as the session starts.
- Fix the call stack looking empty when paused in code whose source files are
  not available, such as CODAL's idle loop: those frames now show as
  "Unknown Source", and clicking one shows its variables.
- Fix the Memory Inspector's Variables column showing no variable names in a
  micro:bit debug session.
- Fix a debug session sometimes failing to start with "Protocol error with
  Rcmd: 05" after a changed program is flashed: the micro:bit is busy for a
  moment while the new program first starts, and the debugger now waits for it.
- Fix stopping a debug session while it flashes or first connects to the
  micro:bit, which let Flash or another session start on the board midway.
  The board now stays reserved until that finishes.
- Fix Flash sometimes being refused as "a debug session is using the
  micro:bit" right after stopping a debug session.
- Fix the Debug Console showing "get_tty_state failed: Not a tty" as a session
  connects, by updating `arm-none-eabi-gdb-wasm` to 17.2.0-alpha.3.
- Fix Flash and debugging on the desktop waiting forever, with no message,
  when the micro:bit's drive stops answering.
  They now say to unplug the micro:bit and plug it back in.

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
