#pragma once
#include "control.h"

// Keep site-specific settings and credentials out of the repository.
#if __has_include("local.h")
#include "local.h"
#else
#include "local.example.h"
#endif
