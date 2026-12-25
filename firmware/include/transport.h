#pragma once
#include <stdint.h>
#include "control.h"

namespace transport {
struct Command {
  uint32_t session;
  uint32_t received;
  uint32_t id;
  tank::Action action;
  int a;
  int b;
};
bool begin();
bool alive();
bool receive(Command &cmd);
void acknowledge(const Command &cmd, tank::Error result);
void publish(const tank::Controller &controller, const tank::Sample &sample, bool commissioned);
}
