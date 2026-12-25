// C ABI for the local simulator. Each WebAssembly instance owns its controller.
#include "include/control.h"
using namespace tank;
static Controller control;

extern "C" {
void init(int trip, int low, int travel, int pulse, int settle, int step,
          int duration, int response, int manual, int feedback, int manualOnly) {
  control.init({trip, low, travel, pulse, settle, step, duration, response, manual, feedback != 0, manualOnly != 0});
}
void tick(unsigned now, int pa, int in, int out, int sensor, int link, int driver) {
  control.tick(now, {pa, in, out, sensor != 0, link != 0, driver != 0});
}
int command(unsigned now, int action, int a, int b) {
  if (action < Stop || action > Release) return Invalid;
  return control.command(now, Action(action), a, b);
}
int get(int field) {
  switch (field) {
    case 0: return control.targetPa;
    case 1: return control.tolerance;
    case 2: return control.inlet;
    case 3: return control.outlet;
    case 4: return control.ready;
    case 5: return control.mode;
    case 6: return control.phase;
    default: return control.fault;
  }
}
}
