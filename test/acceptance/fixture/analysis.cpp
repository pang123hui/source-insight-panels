#include "analysis.hpp"
#define VIRTUAL_SCALE(x) ((x) * 3)

int Device::sample() const { return 1; }
int SensorDevice::sample() const { return level; }

static int normalize(int raw) { return raw + 1; }
int calibrate(int raw) {
    const int adjusted = normalize(raw);
    return VIRTUAL_SCALE(adjusted);
}
int capture(SensorDevice &sensor) {
    return calibrate(sensor.sample()) + calibrate(sensor.level);
}
