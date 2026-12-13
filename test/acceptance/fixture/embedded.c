#define SCALE_RAW(x) ((x) * 2)
typedef struct Sensor {
    int level;
} Sensor;
static int g_scale = 2;

static int measure(Sensor *sensor) {
    return SCALE_RAW(sensor->level) + sensor->level;
}
int publish(Sensor *sensor) {
    sensor->level += 1;
    return g_scale + measure(sensor);
}
