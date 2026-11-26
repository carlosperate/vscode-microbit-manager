#!/usr/bin/env bash
# Rebuilds program.elf, checked in so the tests need no Arm compiler. Made with arm-none-eabi-gcc
# from Arm GNU Toolchain 12.3.Rel1. Its sources are named /project/source/, as the C++ extension's.
set -euxo pipefail
cd "$(dirname "$0")"
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard -g -O0 -nostdlib \
  -Wl,-e,main -fdebug-prefix-map="$PWD"=/project/source -o program.elf program.c
