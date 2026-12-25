#pragma once

// Copy to local.h. All pressures are gauge pressures in Pa.
namespace site {
constexpr char ssid[] = "";
constexpr char password[] = "";
constexpr char url[] = "";        // wss://scada.example.org/device
constexpr char token[] = "";      // DEVICE_TOKEN on the server
constexpr char caPem[] = "";      // PEM CA for wss://
constexpr char ntpHost[] = "";    // Local time service for certificate validation
constexpr bool isolatedPlainWs = false;

// Example XDB401 I2C profile. Disabled until checked against this particular sensor.
constexpr bool sensorVerified = false;
constexpr int fullScalePa = 200000;
constexpr int zeroOffsetPa = 0;
constexpr int negativeNoisePa = 0;

// GP8413 0–5 V mode. Preliminary endpoints only, OUT0 then OUT1.
constexpr int openCode15[2] = {3277, 3277};
constexpr bool dacScaleVerified = false;

// Check independent protection, pressure limits and drive behaviour before enabling.
constexpr bool plantVerified = false;
constexpr bool traceCsv = false;  // Optional 115200 baud pressure trace for bench measurements
constexpr tank::Config limits = {
  0,     // tripPa
  0,     // minPa
  4500,  // travelMs: provisional. Remeasure full closure after DAC calibration.
  0,     // pulseMs
  0,     // settleMs
  0,     // stepPct
  0,     // maxCycleMs
  0,     // responsePa
  0,     // maxIdleManualMs (positive value mandatory for manual-only commissioning)
  false, // no position feedback
  true   // manualOnly: change only after tuning has been measured and verified
};
}
