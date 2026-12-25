#pragma once

// The ESP and the simulator use this same controller. Pressure is gauge Pa,
// openings are integer percentages, times are unsigned millis() readings.
namespace tank {

struct Config {
  int tripPa, minPa, travelMs, pulseMs, settleMs, stepPct;
  int maxCycleMs, responsePa, maxIdleManualMs;
  bool feedback, manualOnly;
};

struct Sample {
  int pa, inlet, outlet;
  bool sensorOk, linkOk, driverOk;
};

enum Mode { Notify = 0, Auto = 1 };
enum Phase { Idle = 0, Manual, Pulse, Settling, Fault };
enum Action { Stop = 0, Settings, SetMode, Valve, Adjust, Confirm, Reset, Release };
enum Error {
  Ok = 0, Invalid, NotReady, Busy, Offline, Tripped, Sensor, Limit, Driver,
  Position, Timeout, NoResponse, Low, BadConfig, ManualTimeout
};

class Controller {
 public:
  int targetPa = 101325, tolerance = 5, inlet = 0, outlet = 0;
  bool ready = false;
  Mode mode = Notify;
  Phase phase = Idle;
  Error fault = Ok;

  void init(Config c) {
    config = c;
    targetPa = 101325;
    tolerance = 5;
    inlet = outlet = 0;
    ready = sampled = false;
    mode = Notify;
    const bool tuned = c.pulseMs > 0 && c.settleMs > 0 &&
        c.stepPct > 0 && c.stepPct <= 100 &&
        c.maxCycleMs > 1LL * c.travelMs + c.pulseMs + c.settleMs &&
        c.responsePa > 0 && c.responsePa < c.tripPa - c.minPa;
    const bool valid = c.minPa > 0 && c.tripPa > c.minPa &&
        c.travelMs > 0 && c.maxIdleManualMs >= 0 &&
        (c.manualOnly ? c.maxIdleManualMs > 0 : tuned);
    fault = valid ? Ok : BadConfig;
    phase = valid ? Idle : Fault;
  }

  void tick(unsigned now, Sample s) {
    if (fault == BadConfig) return;
    const bool lostPressure = sampled && sample.pa >= config.minPa && s.pa < config.minPa;
    if (!sampled) {
      // Allow the drives to reach zero on power-up.
      inletAt = outletAt = now;
      inletMoving = outletMoving = true;
    }
    sample = s;
    sampled = true;
    if (now - inletAt >= unsigned(config.travelMs)) inletMoving = false;
    if (now - outletAt >= unsigned(config.travelMs)) outletMoving = false;
    if (phase == Fault) return;  // Keep the original cause until an explicit reset.

    Error error = health();
    if (error == Offline && phase == Idle && mode == Notify) {
      ready = false;  // No nuisance trip while waiting for the first connection.
      return;
    }
    if (error != Ok) return trip(now, error);
    if (s.pa < config.minPa) {
      if (mode == Auto || phase == Pulse || phase == Settling) return trip(now, Low);
      if (lostPressure || outlet > 0) ready = false;
    }
    if (phase == Manual) {
      if (config.maxIdleManualMs && now - started >= unsigned(config.maxIdleManualMs))
        trip(now, ManualTimeout);
      return;
    }
    if (phase == Idle) {
      if (mode == Auto && atTrigger()) start(now);
      return;
    }

    // This deadline covers the entire correction, including every settling pause.
    if (now - started >= unsigned(config.maxCycleMs)) return trip(now, Timeout);
    const int progress = direction * (s.pa - beforePulse);
    const int remaining = direction * (targetPa - s.pa);
    if (progress <= -config.responsePa || (remaining < 0 && atTrigger()))
      return trip(now, NoResponse);
    if (phase == Pulse) {
      if (now - phaseAt >= unsigned(config.pulseMs) || remaining <= 0 || nearTarget()) {
        drive(now, 0, 0);
        phase = Settling;
        phaseAt = now;
      }
      return;
    }
    if (now - phaseAt < unsigned(config.travelMs + config.settleMs)) return;
    if (remaining <= 0 || nearTarget()) {
      phase = Idle;
    } else if (progress < config.responsePa) {
      trip(now, NoResponse);
    } else {
      pulse(now);
    }
  }

  Error command(unsigned now, Action action, int a = 0, int b = 0) {
    if (action == Release && mode == Auto) return Ok;  // Local regulation has no browser owner.
    if (action == Stop || action == Release || (action == Confirm && a == 0)) {
      if (action == Confirm) ready = false;
      stop(now);
      return Ok;
    }
    if (fault == BadConfig) return BadConfig;
    if (action == Reset) {
      if (phase != Fault) return Invalid;
      const Error error = health();
      if (error != Ok) return error;
      if (!closed()) return Busy;
      fault = Ok;
      phase = Idle;
      return Ok;
    }
    if (phase == Fault) return Tripped;
    if (!sampled || !sample.linkOk) return Offline;
    if (action == Settings) {
      if (!validBand(a, b)) return Invalid;
      if (phase != Idle) return Busy;
      targetPa = a;
      tolerance = b;
      return Ok;
    }
    if (action == Valve) {
      if ((a != 0 && a != 1) || b < 0 || b > 100) return Invalid;
      // The first direct command also cancels an automatic or one-shot pulse.
      // Subsequent direct commands preserve the other manually selected opening.
      const bool manual = phase == Manual;
      if (!manual) started = now;
      mode = Notify;
      drive(now, a == 0 ? b : (manual ? inlet : 0), a == 1 ? b : (manual ? outlet : 0));
      phase = inlet || outlet ? Manual : Idle;
      if (outlet && sample.pa < config.minPa) ready = false;
      return Ok;
    }
    if (action == Confirm) {
      if (a != 1) return Invalid;
      if (phase != Idle || !closed()) return Busy;
      ready = true;  // An operator assertion. Pressure alone cannot detect a full vessel.
      return Ok;
    }
    if (action == SetMode && a == Notify) {
      stop(now);
      return Ok;
    }
    if (action != Adjust && !(action == SetMode && a == Auto)) return Invalid;
    if (config.manualOnly) return NotReady;
    if (mode == Auto) return action == SetMode ? Ok : Busy;
    if (phase != Idle || !closed()) return Busy;
    if (!ready) return NotReady;
    if (sample.pa < config.minPa) return Low;
    if (!validBand(targetPa, tolerance)) return Invalid;
    if (action == SetMode) mode = Auto;
    if (action == Adjust ? !nearTarget() : atTrigger()) start(now);
    return Ok;
  }

 private:
  Config config{};
  Sample sample{};
  bool sampled = false, inletMoving = false, outletMoving = false;
  unsigned inletAt = 0, outletAt = 0, started = 0, phaseAt = 0;
  int direction = 0, beforePulse = 0;

  static int magnitude(int value) { return value < 0 ? -value : value; }

  bool validBand(int pa, int pct) const {
    return pct >= 5 && pct <= 10 && pa > 0 &&
        1LL * pa * (100 - pct) > 100LL * config.minPa &&
        1LL * pa * (100 + pct) < 100LL * config.tripPa;
  }

  // Start at 80% and end at 20% of the permitted deviation. Scale without
  // floating point or rounding near a boundary, even for hostile settings.
  bool atTrigger() const {
    return 500LL * magnitude(targetPa - sample.pa) >= 4LL * targetPa * tolerance;
  }
  bool nearTarget() const {
    return 500LL * magnitude(targetPa - sample.pa) <= 1LL * targetPa * tolerance;
  }

  static bool positionOk(int actual, int desired, bool moving) {
    return actual >= 0 && actual <= 100 &&
        (moving || magnitude(actual - desired) <= (desired ? 5 : 3));
  }

  Error health() const {
    if (!sampled) return Offline;
    if (!sample.sensorOk || sample.pa < 0) return Sensor;
    if (sample.pa >= config.tripPa) return Limit;
    if (!sample.driverOk) return Driver;
    if (config.feedback && (!positionOk(sample.inlet, inlet, inletMoving) ||
                            !positionOk(sample.outlet, outlet, outletMoving))) return Position;
    if (!sample.linkOk) return Offline;
    return Ok;
  }

  bool closed() const {
    return config.feedback ? (sample.inlet <= 3 && sample.outlet <= 3)
                           : (!inletMoving && !outletMoving);
  }

  void drive(unsigned now, int in, int out) {
    if (inlet != in) {
      inletAt = now;
      inletMoving = true;
      inlet = in;
    }
    if (outlet != out) {
      outletAt = now;
      outletMoving = true;
      outlet = out;
    }
  }

  void stop(unsigned now) {
    drive(now, 0, 0);
    mode = Notify;
    if (phase != Fault) phase = Idle;
  }

  void trip(unsigned now, Error code) {
    stop(now);
    ready = false;
    fault = code;
    phase = Fault;
  }

  void start(unsigned now) {
    started = now;
    direction = sample.pa < targetPa ? 1 : -1;
    pulse(now);
  }

  void pulse(unsigned now) {
    phase = Pulse;
    phaseAt = now;
    beforePulse = sample.pa;
    drive(now, direction > 0 ? config.stepPct : 0, direction < 0 ? config.stepPct : 0);
  }
};

}  // namespace tank
