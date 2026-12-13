#include "analysis.hpp"
#define VIRTUAL_SCALE(x) ((x) * 3)

int Device::sample() const { return 1; }
int SensorDevice::sample() const { return level; }

int calibrate(int raw) {
    return VIRTUAL_SCALE(raw);
}

int capture(SensorDevice &sensor) {
    return calibrate(sensor.sample()) + calibrate(sensor.level);
}
