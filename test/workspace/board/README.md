# A program for a micro:bit V2

`.vscode/launch.json` flashes `MICROBIT.hex` and debugs it with `MICROBIT.elf`, both built from
`source/main.cpp` at `-O0` with the C++ extension's compiler packages. It scrolls HELLO and
prints a count on serial; button A resets the count. Edit `main.cpp` and the breakpoints no
longer match the lines of the built program.
