#include "transport.h"
#include "installation.h"
#include <Arduino.h>
#include <WiFi.h>
#include <atomic>
#include <time.h>
#include <cJSON.h>
#include <esp_log.h>
#include <esp_websocket_client.h>

namespace {
using transport::Command;
constexpr uint32_t leaseMs = 3500;
struct Ack { uint32_t session, id; tank::Error result; };
struct Report { char text[384]; };
QueueHandle_t commands, acknowledgements, snapshot;
std::atomic<uint32_t> session{0}, lastBeat{0};
std::atomic<bool> connected{false}, hasBeat{false}, failed{true};
uint32_t lastId;  // WS callback only

uint32_t beatAge() {
  uint32_t stamp = lastBeat.load();
  return millis() - stamp;
}

bool unsignedField(const cJSON* root, const char* key, uint32_t limit, uint32_t &out) {
  const cJSON* field = cJSON_GetObjectItemCaseSensitive(root, key);
  if (!cJSON_IsNumber(field)) return false;
  double n = field->valuedouble;
  if (!(n >= 0 && n <= limit) || uint32_t(n) != n) return false;
  out = uint32_t(n);
  return true;
}

bool decode(const cJSON* root) {
  const char* type = cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(root, "type"));
  if (!type || !connected || beatAge() >= leaseMs) return false;
  if (!strcmp(type, "heartbeat") && cJSON_GetArraySize(root) == 1) {
    lastBeat = millis();
    hasBeat = true;
    return true;
  }
  uint32_t action, a, b, id;
  if (strcmp(type, "command") || !hasBeat || cJSON_GetArraySize(root) != 5 ||
      !unsignedField(root, "id", UINT32_MAX, id) || id <= lastId ||
      !unsignedField(root, "action", tank::Release, action) ||
      !unsignedField(root, "a", INT_MAX, a) || !unsignedField(root, "b", INT_MAX, b))
    return false;
  lastId = id;
  Command cmd{session.load(), millis(), id, tank::Action(action), int(a), int(b)};
  return xQueueSend(commands, &cmd, 0) == pdTRUE;
}

bool onFrame(const esp_websocket_event_data_t &frame) {
  if (frame.op_code == 9 || frame.op_code == 10) return true;
  char text[192];
  if (frame.op_code != 1 || frame.payload_offset || frame.data_len != frame.payload_len ||
      frame.data_len <= 0 || frame.data_len >= int(sizeof(text))) return false;
  memcpy(text, frame.data_ptr, frame.data_len);
  text[frame.data_len] = 0;
  // Only short, flat JSON objects. Reject embedded NULs, escapes and nesting.
  if (text[0] != '{' || strpbrk(text + 1, "{[\\") || int(strlen(text)) != frame.data_len)
    return false;
  cJSON* msg = cJSON_ParseWithOpts(text, nullptr, true);
  bool ok = cJSON_IsObject(msg) && decode(msg);
  cJSON_Delete(msg);
  return ok;
}

void onEvent(void*, esp_event_base_t, int32_t event, void *data) {
  if (failed) return;
  if (event == WEBSOCKET_EVENT_CONNECTED) {
    lastId = 0;
    lastBeat = millis();
    connected = true;
  } else if (event != WEBSOCKET_EVENT_DATA ||
             !onFrame(*static_cast<esp_websocket_event_data_t*>(data))) {
    failed = true;
  }
}

bool sendFrame(esp_websocket_client_handle_t ws, char* text) {
  int n = strlen(text);
  return esp_websocket_client_send_text(ws, text, n, pdMS_TO_TICKS(300)) == n;
}

void runSession(const esp_websocket_client_config_t &cfg) {
  auto ws = esp_websocket_client_init(&cfg);
  if (!ws) return;
  xQueueReset(commands);
  xQueueReset(acknowledgements);
  ++session;
  connected = hasBeat = false;
  failed = false;
  if (esp_websocket_register_events(ws, WEBSOCKET_EVENT_ANY, onEvent, nullptr) != ESP_OK ||
      esp_websocket_client_start(ws) != ESP_OK)
    failed = true;
  const uint32_t start = millis();
  uint32_t lastSend = start - 250;
  while (!failed && WiFi.status() == WL_CONNECTED) {
    delay(15);
    if (!connected) {
      if (millis() - start > 15000) break;
      continue;
    }
    if (beatAge() >= leaseMs) break;
    if (!hasBeat) continue;
    Ack ack;
    bool changed = xQueueReceive(acknowledgements, &ack, 0) == pdTRUE &&
                   ack.session == session.load();
    if (changed) {
      char text[80];
      snprintf(text, sizeof(text), "{\"type\":\"ack\",\"id\":%u,\"error\":%d}", ack.id, int(ack.result));
      if (!sendFrame(ws, text)) break;
    }
    Report state;
    if ((changed || millis() - lastSend >= 250) && xQueuePeek(snapshot, &state, 0)) {
      if (!sendFrame(ws, state.text)) break;
      lastSend = millis();
    }
  }
  failed = true;
  esp_websocket_client_destroy(ws);
}

bool configured(bool tls) {
  if (!*site::ssid || strlen(site::token) < 32 || strlen(site::token) > 128) return false;
  for (const char* p = site::token; *p; ++p)
    if (!isalnum(*p) && !strchr("-_.~", *p)) return false;
  if (tls) return *site::caPem && *site::ntpHost;
  return site::isolatedPlainWs && !strncmp(site::url, "ws://", 5);
}

void networkTask(void*) {
  bool tls = !strncmp(site::url, "wss://", 6);
  if (!configured(tls)) {
    Serial.println("Network disabled: check include/local.h");
    vTaskDelete(nullptr);
    return;
  }
  char auth[160];
  // This SDK can include the HTTP upgrade header in diagnostic messages.
  esp_log_level_set("TRANSPORT_WS", ESP_LOG_NONE);
  esp_log_level_set("WEBSOCKET_CLIENT", ESP_LOG_NONE);
  snprintf(auth, sizeof(auth), "Authorization: Bearer %s\r\n", site::token);
  esp_websocket_client_config_t cfg{};
  cfg.uri = site::url;
  cfg.headers = auth;
  cfg.disable_auto_reconnect = true;
  cfg.cert_pem = tls ? site::caPem : nullptr;
  cfg.task_stack = 8192;
  cfg.buffer_size = 1024;
  // Signal loss to the control loop even while the socket writer is blocked.
  WiFi.onEvent([](WiFiEvent_t) { failed = true; }, ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
  WiFi.persistent(false);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(site::ssid, site::password);
  if (tls) configTime(0, 0, site::ntpHost);
  for (;;) {
    if (WiFi.status() != WL_CONNECTED) {
      delay(5000);
      if (WiFi.status() != WL_CONNECTED) WiFi.reconnect();
    } else if (tls && time(nullptr) < 1704067200) {
      delay(1000);
    } else {
      runSession(cfg);
      delay(2000);
    }
  }
}

const char* nullable(char (&buf)[16], int value, bool valid) {
  if (!valid) return "null";
  snprintf(buf, sizeof(buf), "%d", value);
  return buf;
}
}

bool transport::begin() {
  commands = xQueueCreate(4, sizeof(Command));
  acknowledgements = xQueueCreate(4, sizeof(Ack));
  snapshot = xQueueCreate(1, sizeof(Report));
  return commands && acknowledgements && snapshot &&
         xTaskCreatePinnedToCore(networkTask, "network", 6144, nullptr, 1, nullptr, 0) == pdPASS;
}

bool transport::alive() {
  return !failed && connected && hasBeat && beatAge() < leaseMs;
}

bool transport::receive(Command &cmd) {
  return xQueueReceive(commands, &cmd, 0) && cmd.session == session.load() && alive();
}

void transport::acknowledge(const Command &cmd, tank::Error result) {
  Ack ack{cmd.session, cmd.id, result};
  if (!xQueueSend(acknowledgements, &ack, 0)) failed = true;
}

void transport::publish(const tank::Controller &c, const tank::Sample &s, bool commissioned) {
  Report state;
  char p[16], i[16], o[16];
  int n = snprintf(state.text, sizeof(state.text),
      "{\"type\":\"state\",\"pa\":%s,\"actualInlet\":%s,\"actualOutlet\":%s,"
      "\"targetPa\":%d,\"tolerance\":%d,\"inlet\":%d,\"outlet\":%d,"
      "\"ready\":%s,\"mode\":%d,\"phase\":%d,\"fault\":%d,"
      "\"tripPa\":%d,\"minPa\":%d,\"manualOnly\":%s,\"commissioned\":%s}",
      nullable(p, s.pa, s.sensorOk), nullable(i, s.inlet, s.inlet >= 0),
      nullable(o, s.outlet, s.outlet >= 0), c.targetPa, c.tolerance, c.inlet, c.outlet,
      c.ready ? "true" : "false", int(c.mode), int(c.phase), int(c.fault),
      commissioned ? site::limits.tripPa : 0, commissioned ? site::limits.minPa : 0,
      site::limits.manualOnly ? "true" : "false", commissioned ? "true" : "false");
  if (n <= 0 || n >= int(sizeof(state.text))) failed = true;
  else xQueueOverwrite(snapshot, &state);
}
