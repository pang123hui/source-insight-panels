#define SCALE_RAW(x) ((x) * 2)
typedef struct Sensor {
    int level;
} Sensor;

static int measure(Sensor *sensor) {
    return SCALE_RAW(sensor->level) + sensor->level;
}

int publish(Sensor *sensor) {
    sensor->level += 1;
    return measure(sensor);
}
