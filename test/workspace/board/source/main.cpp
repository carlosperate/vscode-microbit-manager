#include "MicroBit.h"

MicroBit uBit;
static int counter = 0;

int addOne(int value) {
    int result = value + 1;
    return result;
}

void onButtonA(MicroBitEvent event) {
    counter = 0;
}

int main() {
    uBit.init();
    ManagedString message("HELLO");
    uBit.messageBus.listen(MICROBIT_ID_BUTTON_A, MICROBIT_BUTTON_EVT_CLICK, onButtonA);
    while (true) {
        counter = addOne(counter);
        int brightness = (counter * 25) % 255;
        uBit.display.setBrightness(brightness);
        uBit.display.scroll(message);
        uBit.sleep(1000);
        uBit.serial.printf("count %d\r\n", counter);
    }
}
