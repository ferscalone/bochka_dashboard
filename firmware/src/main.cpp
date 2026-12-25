#include "installation.h"
#include "plant.h"
#include "transport.h"
#include <Arduino.h>
#include <esp_task_wdt.h>

namespace {
tank::Controller controller;
bool commissioned, network, driverOk, recovering, watched;
uint32_t zeroSince, lastTick;

void applyOutputs(tank::Sample &sample, tank::Error &reply) {
  bool written = plant::drive(controller.inlet, controller.outlet);
  if (!written) {
    sample.driverOk = false;
    controller.tick(millis(), sample); // latch fault before attempting to close
    written = plant::drive(0, 0);
    recovering = true;
    driverOk = false;
    reply = tank::Driver;
  }
  if (written && !driverOk) {
    zeroSince = millis(); // wait from the first successful zero, not the failed write
    driverOk = true;
  }
}
}

void setup() {
  Serial.begin(115200);
  watched = esp_task_wdt_add(nullptr) == ESP_OK;
  controller.init(site::limits);
  commissioned = plant::begin(watched && controller.fault == tank::Ok);
  if (!commissioned) {
    controller.init(tank::Config{});
    Serial.println("Outputs disabled: check installation and safety settings");
  } else {
    driverOk = plant::drive(0, 0);
    recovering = !driverOk;
  }
  network = transport::begin();
  lastTick = millis();
}

void loop() {
  auto sample = plant::sample();
  uint32_t now = millis();
  // Reject overdue control cycles even when the network is still responsive.
  if (now - lastTick > 200) sample.sensorOk = false;
  lastTick = now;
  if (recovering && driverOk && now - zeroSince >= uint32_t(site::limits.travelMs))
    recovering = false;
  sample.driverOk = driverOk && !recovering;
  sample.linkOk = network && transport::alive();
  controller.tick(now, sample);

  transport::Command cmd{};
  bool received = network && transport::receive(cmd);
  tank::Error reply = tank::Ok;
  if (received) {
    if (millis() - cmd.received > 500) {
      controller.command(millis(), tank::Stop);
      reply = tank::Offline;
    } else {
      reply = controller.command(millis(), cmd.action, cmd.a, cmd.b);
    }
  }
  if (commissioned) applyOutputs(sample, reply);
  if (site::traceCsv && commissioned && Serial.availableForWrite() >= 64) {
    // Sample time, pressure, measurement valid, requested percentages, fault.
    // Skip a line on a full TX buffer instead of stalling the control task.
    Serial.printf("%u,%d,%d,%d,%d,%d\n", now, sample.pa, int(sample.sensorOk),
                  controller.inlet, controller.outlet, int(controller.fault));
  }
  if (network) {
    transport::publish(controller, sample, commissioned);
    if (received) transport::acknowledge(cmd, reply);
  }
  if (watched) esp_task_wdt_reset();
  delay(20);
}
