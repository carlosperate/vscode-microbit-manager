// Debugged against a fake core by the tests: built for a Cortex-M4, never run on a board.
static volatile int counter;

static int add_one(int value) {
  return value + 1;
}

int main(void) {
  int total = 0;
  for (;;) {
    counter = add_one(counter);
    total += counter;
    total -= 1;
    total *= 3;
    total /= 2;
    total ^= 5;
    total |= 4;
  }
}
