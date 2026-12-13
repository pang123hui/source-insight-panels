#pragma once
struct Device {
    virtual int sample() const;
};
struct SensorDevice : Device {
    int sample() const override;
    int level = 5;
};
struct AdvancedSensor : SensorDevice {};

int calibrate(int raw);
int capture(SensorDevice &sensor);
