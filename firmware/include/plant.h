#pragma once
#include "control.h"

namespace plant {
// A false return forbids all writes, including writes of zero.
bool begin(bool configValid);
tank::Sample sample();
bool drive(int inlet, int outlet);
}
