/* Device-local chord memory. Stock DT2 projects have no UUID: scope by
   project slot, 16-byte project name and playing pattern. A rename or Save As
   selects a new scope. Never write to the stock project's RAM or card file. */
#ifndef VP_CHORD_BANK_H
#define VP_CHORD_BANK_H

#include <stdint.h>

typedef struct {
    uint8_t slot[16][17];
    char key[41]; /* ch1/ + 18 hex pairs + NUL */
} chord_page;

static chord_page chord_pages[2];
static chord_page *volatile chord_current;
static int32_t (*chord_read)(const char *, uint8_t *, uint32_t);

void chord_bank_bind(uint32_t fn)
{
    chord_read = (int32_t (*)(const char *, uint8_t *, uint32_t))(uintptr_t)fn;
    chord_current = 0;
}

/* DT2 1.17. See the pattern lookup in tests/note-edit.device.test.ts.
   Check the identity on reads too: the audio interrupt may beat the UI poll. */
static int chord_bank_key(char *key)
{
    uint32_t obj = *(volatile uint32_t *)0x44f370a0;
    if (!obj)
        return 0;
    uint32_t pattern = *(volatile uint32_t *)(uintptr_t)(obj + 0x138);
    uint8_t project = *(volatile uint8_t *)0x4099d5c5;
    /* Stock returns -1 for a project without a saved slot. Reserve ff
       for its scratch banks, separate from all numbered projects. */
    if ((project >= 128 && project != 255) || pattern >= 128)
        return 0;
    const volatile uint8_t *name = (const volatile uint8_t *)0x41776ca8;
    static const char hex[] = "0123456789abcdef";
    key[0] = 'c';
    key[1] = 'h';
    key[2] = '1';
    key[3] = '/';
    for (unsigned i = 0; i < 18; i++) {
        unsigned byte = i == 0 ? project : i == 1 ? pattern : project == 255 ? 0 : name[i - 2];
        key[4 + 2 * i] = hex[byte >> 4];
        key[5 + 2 * i] = hex[byte & 15];
    }
    key[40] = 0;
    return 1;
}

static int chord_matches(const chord_page *page, const char *key)
{
    if (!page)
        return 0;
    for (unsigned i = 0; i < sizeof page->key; i++)
        if (key[i] != page->key[i])
            return 0;
    return 1;
}

static uint8_t (*chord_bank(void))[17]
{
    static uint8_t empty[16][17];
    chord_page *p = chord_current;
    char key[41];
    return p && chord_bank_key(key) && chord_matches(p, key) ? p->slot : empty;
}

/* Store only occupied slots. A header byte holds slot and count minus one.
   Publish a whole validated page at once, never partially written pitches. */
static void chord_bank_refresh(void)
{
    chord_page *p = chord_current == chord_pages ? chord_pages + 1 : chord_pages;
    if (!chord_read || !chord_bank_key(p->key)) {
        chord_current = 0;
        return;
    }
    if (chord_matches(chord_current, p->key))
        return;
    chord_current = 0;
    uint8_t data[16 * 17];
    int len = chord_read(p->key, data, sizeof data);
    if (len == -68) /* E_SET_NOKEY */
        len = 0;
    if (len < 0 || len > (int)sizeof data)
        return;
    for (unsigned i = 0; i < 16; i++)
        p->slot[i][0] = 0;
    for (int at = 0; at < len;) {
        int header = data[at++], count = (header & 15) + 1;
        uint8_t *slot = p->slot[header >> 4];
        if (*slot || count > len - at)
            return;
        *slot = count;
        for (int j = 1; j <= count; j++) {
            if (data[at] > 127)
                return;
            slot[j] = data[at++];
        }
    }
    chord_current = p;
}

static int chord_bank_save(unsigned slot, const uint8_t *entry)
{
    chord_page *old = chord_current;
    chord_page *p = old == chord_pages ? chord_pages + 1 : chord_pages;
    if (slot >= 16 || !entry || *entry > 16 || !chord_bank_key(p->key) || !chord_matches(old, p->key))
        return 0;
    uint8_t data[16 * 17];
    unsigned used = 0;
    for (unsigned i = 0; i < 16; i++) {
        const uint8_t *src = i == slot ? entry : old->slot[i];
        p->slot[i][0] = src[0];
        if (!src[0])
            continue;
        data[used++] = (i << 4) | (src[0] - 1);
        for (unsigned j = 1; j <= src[0]; j++) {
            if (src[j] > 127)
                return 0;
            data[used++] = p->slot[i][j] = src[j];
        }
    }
    if (dkrt_settings_put((const uint8_t *)p->key, data, used))
        return 0;
    chord_current = p;
    return 1;
}

#endif
