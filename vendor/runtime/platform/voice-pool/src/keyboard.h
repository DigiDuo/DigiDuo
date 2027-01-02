#ifndef DIGIDUO_KEYBOARD_H
#define DIGIDUO_KEYBOARD_H
#include <stdint.h>

enum { CH_OFF, CH_ROOT, CH_CENTER, CH_SPREAD, CH_MEMORY };
enum { CH_EDIT, CH_LEARN, CH_STORE };
typedef struct {
    uint8_t mode, previous, shape, bass, center, root;
    int8_t scale;
    uint8_t folded;
    int8_t transpose;
} kb_setup;

/* The system package owns display and settings. Audio uses only the live
   snapshot maintained by the UI task, never callbacks into the package. */
struct dk_canvas;
typedef struct {
    kb_setup *live;
    uint8_t *stock;
    const char *key;
    const uint8_t *labels;
    unsigned track, step, slot, octave, held, occupied, lit;
    const uint8_t *learned;
    const char *shape;
    unsigned shape_count, show_position;
} kb_panel;
typedef struct {
    void (*sync)(kb_panel *);
    void (*turn)(kb_panel *, unsigned, int);
    void (*draw)(const kb_panel *, const struct dk_canvas *);
} kb_ui;
void vp_keyboard_bind(uint32_t fn);
#endif
