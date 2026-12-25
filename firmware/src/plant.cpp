#include "plant.h"
#include "installation.h"
#include <Arduino.h>
#include <Wire.h>

namespace {
constexpr uint8_t xdb = 0x7f;
constexpr uint8_t dac = 0x58;
bool sensorOnline = false, outputEnabled = false;
int applied[] = {-1, -1};
static_assert(!site::limits.feedback, "This installation has no position feedback");

// Separate GP8413 register writes. Repeated writes also check communication.
bool writeChannel(int channel, int percent) {
  const uint16_t code = (site::openCode15[channel] * percent + 50) / 100;
  const uint16_t word = code << 1;
  Wire.beginTransmission(dac);
  Wire.write(channel == 0 ? 0x02 : 0x04);
  Wire.write(uint8_t(word));
  Wire.write(uint8_t(word >> 8));
  if (Wire.endTransmission()) return false;
  applied[channel] = percent;
  return true;
}

bool readRegister(uint8_t reg, uint8_t* bytes, size_t count) {
  Wire1.beginTransmission(xdb);
  Wire1.write(reg);
  if (Wire1.endTransmission(false) || Wire1.requestFrom(xdb, count, true) != count)
    return false;
  return Wire1.readBytes(bytes, count) == count;
}

bool pressure(int &pa) {
  if (!sensorOnline) return false;
  Wire1.beginTransmission(xdb);
  Wire1.write(0x30);
  Wire1.write(0x0a);
  if (Wire1.endTransmission()) return false;
  const uint32_t start = millis();
  uint8_t status;
  do {
    delay(5);
    if (!readRegister(0x30, &status, 1) || millis() - start > 50) return false;
  } while (status & 0x08);
  uint8_t buf[3];
  if (!readRegister(0x06, buf, 3)) return false;
  int raw = (buf[0] << 16) | (buf[1] << 8) | buf[2];
  if (raw & 0x800000) raw -= 0x1000000;
  pa = int((int64_t(raw) * site::fullScalePa) / 8388608) - site::zeroOffsetPa;
  static uint32_t lastLog;
  if (!outputEnabled && millis() - lastLog >= 1000) {
    lastLog = millis();
    Serial.printf("XDB401 raw=%d pa=%d\n", raw, pa);
  }
  if (pa < -site::negativeNoisePa) return false;
  if (pa < 0) pa = 0;
  return true;
}
}

bool plant::begin(bool configValid) {
  if (!site::sensorVerified || site::fullScalePa <= 0 || site::fullScalePa > 10000000 ||
      site::negativeNoisePa < 0 || site::negativeNoisePa >= site::fullScalePa ||
      site::zeroOffsetPa <= -site::fullScalePa || site::zeroOffsetPa >= site::fullScalePa)
    return false;
  sensorOnline = Wire1.begin(15, 16, 100000);
  if (sensorOnline) Wire1.setTimeOut(20);
  if (!site::plantVerified || !site::dacScaleVerified || !configValid || !sensorOnline ||
      site::limits.minPa <= site::negativeNoisePa ||
      site::limits.tripPa >= site::fullScalePa - site::zeroOffsetPa)
    return false;
  for (int code : site::openCode15)
    if (code <= 0 || code > 32767) return false;
  outputEnabled = Wire.begin(17, 18, 100000);
  if (outputEnabled) Wire.setTimeOut(20);
  return outputEnabled;
}

tank::Sample plant::sample() {
  tank::Sample s{};
  s.sensorOk = pressure(s.pa);
  s.inlet = s.outlet = -1;
  return s;
}

bool plant::drive(int inlet, int outlet) {
  if (!outputEnabled || inlet < 0 || inlet > 100 || outlet < 0 || outlet > 100)
    return false;
  // Always attempt both zero commands, even if the first fails. Never open
  // after a failed close. Select 0–5 V before applying nonzero commands.
  const int wanted[] = {inlet, outlet};
  bool ok = true;
  for (int i = 0; i < 2; ++i)
    if (!wanted[i] && !writeChannel(i, 0)) ok = false;
  if (!ok || (!inlet && !outlet)) return ok;
  Wire.beginTransmission(dac);
  Wire.write(0x01);
  Wire.write(0x00);
  if (Wire.endTransmission()) return false;
  const int first = outlet < applied[1] && inlet >= applied[0] ? 1 : 0;
  const int order[] = {first, 1 - first};
  for (int i : order) {
    if (wanted[i] && !writeChannel(i, wanted[i])) return false;
  }
  return true;
}
