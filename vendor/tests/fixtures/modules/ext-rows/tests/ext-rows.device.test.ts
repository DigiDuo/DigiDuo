import { encoder as encoderCode } from '@digi/test-support';
import { expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { record } from '@digi/regression/runtime/artifacts.ts';
import { deviceProfile } from '@digi/regression/runtime/device-data.ts';
import { shot } from '@digi/regression/runtime/fx-session.ts';
import { bounded } from '@digi/regression/runtime/guest-access.ts';
import { installModule, moduleArtifact } from '@digi/regression/runtime/install.ts';
import { memory } from '@digi/regression/runtime/memory.ts';
import { panelKeys } from '@digi/regression/runtime/flows/panel-keys.ts';
import { SETTLE, stableFrameHash } from '@digi/regression/runtime/panel-waits.ts';
import { loadPanelProject, savePanelProject } from '@digi/regression/runtime/project-kit.ts';
import { expectRuntimeReady, runtimeTests } from '@digi/regression/runtime/ready.ts';

/**
 * Extended parameter rows on the Digitakt II (docs/findings/175-dt2-extended-param-rows.md), what only the firmware shows: `test/ext-rows` has one DSP word (Level) and
 * twelve extended rows on four stock knob pages. The SRC page cycles through four distinct pages; encoder A of each page edits what the page binds there (Level on pages 1
 * and 4, extended rows 7 and 11 on pages 2 and 3), an extended row's edit lands in the sound's slab (its slice table, header 'DKX1') and changes no stock sound word; the
 * slab survives a project save and load through the stock sound saver and loader; a stock SAMPLE track keeps its two SRC pages and their frames. The display classes,
 * the slab layout and the record checks are unit tests of the machines service; the record kinds' path through `dk_record_add` is a runtime unit test.
 */

/** The slab: the slice table of a sound (`Sound + 0x140`), its header magic, and the extended rows' values (entry 1 + e / 4, four s16 in words 0 and 1). */
const SLAB = 0x140;
const MAGIC = 0x444b5831;
const ROWS = 12;
/** The rows' defaults (src/module.c): what a sound shows before its first edit writes the slab. */
const DEFAULTS = [0, 0x100, 12, 0x3f00, 0x4000, 0x100, 0x4000, 0x7f00, 0x200, 0x100, 0, 0x2000];
/** The stock machine list position of the first run-time machine on the Digitakt II (after the seven stock machines and MIDI). */
const POSITION = 7;
/** The rows encoder A binds on each knob page (-1: the Level word, a stock sound word). */
const A_ROWS = [-1, 7, 11, -1];

runtimeTests(
  'extended rows: four knob pages, an edit in the slab, a project save and load, stock pages unchanged',
  async (runtime) => {
    const { session, dk } = runtime;
    await expectRuntimeReady(session);
    const device = session.options.device;
    await installModule(dk, 'test/ext-rows', moduleArtifact(device, 'test/ext-rows'), { device, session });
    const ui = panelKeys(runtime);
    const mem = memory(session);
    const artifacts = path.join(session.runDir, 'ext-rows');
    fs.mkdirSync(artifacts, { recursive: true });
    const { fx } = deviceProfile(device) as unknown as {
      fx: { kit_ptr: number; sound_off: number; sound_stride: number; sound_words: number };
    };
    /** The Sound object of `track` (1 based) in the active kit. */
    const sound = async (track: number) => (await mem.cf(fx.kit_ptr)) + fx.sound_off + fx.sound_stride * (track - 1);
    const stockWords = async (track: number) => {
      const base = (await sound(track)) + 0x14;
      return Promise.all(Array.from({ length: fx.sound_words }, (_, i) => mem.half(base + 2 * i)));
    };
    const slab = async (track: number) => {
      const words = await mem.words((await sound(track)) + SLAB, 3 * 14);
      const values = Array.from({ length: ROWS }, (_, e) => {
        const w = words[3 * (1 + (e >> 2)) + ((e & 3) >> 1)]!;
        const half = e & 1 ? w & 0xffff : w >>> 16;
        return half >= 0x8000 ? half - 0x10000 : half;
      });
      // a slab without the header reads as the defaults (the getter's rule)
      return { header: words[0]! >>> 0, values: words[0]! >>> 0 === MAGIC ? values : DEFAULTS };
    };
    const snapshot = async (track: number) => ({ stock: await stockWords(track), slab: await slab(track) });
    async function choose(position: number) {
      await ui.tap('NO');
      await ui.chord('FUNC', 'SRC');
      for (let i = 0; i < 16; i++) await ui.tap('UP');
      for (let i = 0; i < position; i++) await ui.tap('DOWN');
      await ui.tap('YES');
      await ui.tap('YES');
    }
    /** Turn `encoder` down in bursts until the sound of `track` changes (the encoder filter swallows the first counts of an idle control, finding 03). */
    async function turnUntilChanged(track: number, encoder: string) {
      const before = await snapshot(track);
      for (let n = 0; n < 4; n++) {
        for (let i = 0; i < 3; i++) {
          await bounded(() => session.client.inputTurn(encoderCode(encoder), -4));
          await ui.settle(30);
        }
        await ui.settle(150);
        const after = await snapshot(track);
        if (JSON.stringify(after) !== JSON.stringify(before)) return { before, after };
      }
      return { before, after: before };
    }

    // a stock SAMPLE track: its two SRC pages, before anything of the module ran on the page
    await ui.chord('TRK', 'TRIG 2');
    await ui.tap('SRC');
    const stockA = await stableFrameHash(runtime);
    await ui.tap('SRC'); // a second SRC tap flips a stock track's two SRC pages (finding 50)
    const stockB = await stableFrameHash(runtime);

    // track 1: the machine of the module, its four knob pages
    await ui.chord('TRK', 'TRIG 1');
    await choose(POSITION);
    await ui.tap('SRC');
    // UP and DOWN step through the pages and stop at the ends (ParameterPageView::vfunc_2)
    for (let i = 0; i < 4; i++) await ui.tap('UP');
    const frames: string[] = [await stableFrameHash(runtime)];
    await shot(session, artifacts, 'page-0');
    for (let i = 1; i < 5; i++) {
      await ui.tap('DOWN');
      frames.push(await stableFrameHash(runtime));
      await shot(session, artifacts, `page-${i}`);
    }
    record(artifacts, 'pages', frames);
    expect(new Set(frames.slice(0, 4)).size, 'four distinct knob pages').toBe(4);
    expect(frames[4], 'DOWN stops at the fourth page').toBe(frames[3]);

    // encoder A on each page edits what the page binds there: Level, row 7, row 11, Level
    for (let i = 0; i < 4; i++) await ui.tap('UP');
    const seen: number[] = [];
    for (let i = 0; i < 4; i++) {
      const { before, after } = await turnUntilChanged(1, 'ENC A');
      const stock = after.stock.flatMap((v, k) => (v === before.stock[k] ? [] : [k]));
      const rows = after.slab.values.flatMap((v, e) => (v === before.slab.values[e] ? [] : [e]));
      seen.push(rows.length === 1 && stock.length === 0 ? rows[0]! : stock.length === 1 && rows.length === 0 ? -1 : NaN);
      await ui.tap('DOWN');
    }
    record(artifacts, 'edits', seen);
    expect(seen, 'encoder A of pages 1 to 4').toEqual(A_ROWS);
    const edited = await slab(1);
    expect(edited.header >>> 0, 'the first edit made the slab header').toBe(MAGIC);
    expect(edited.values[7], 'row 7 (default 0x7f00, its maximum) moved down').toBeLessThan(0x7f00);
    expect(edited.values[11], 'row 11 (default 0x2000) moved down').toBeLessThan(0x2000);
    expect(edited.values[0], 'an untouched row holds its default').toBe(0);
    await session.expectNoFault('extended row edits');

    // the stock save and load carry the slab: save the project, edit again, load it
    const saved = await snapshot(1);
    await savePanelProject(runtime);
    await ui.tap('SRC');
    // an edit of an extended row after the save: encoder A of the pages in turn until the slab moves
    for (let i = 0; i < 4; i++) {
      const { after } = await turnUntilChanged(1, 'ENC A');
      if (JSON.stringify(after.slab) !== JSON.stringify(saved.slab)) break;
      await ui.tap('DOWN');
    }
    expect((await slab(1)).values, 'an edit of the slab after the save').not.toEqual(saved.slab.values);
    await loadPanelProject(runtime);
    await ui.settle(500, SETTLE);
    const loaded = await snapshot(1);
    record(artifacts, 'project', { saved, loaded });
    expect(loaded.slab, 'the project load gives back the saved slab').toEqual(saved.slab);
    expect(loaded.stock, 'and the saved stock words').toEqual(saved.stock);

    // the stock track: the same two pages and frames
    await ui.chord('TRK', 'TRIG 2');
    await ui.tap('SRC');
    const again = [await stableFrameHash(runtime)];
    await ui.tap('SRC');
    again.push(await stableFrameHash(runtime));
    await ui.tap('SRC');
    again.push(await stableFrameHash(runtime));
    expect(new Set(again), 'the stock track shows the frames of its SRC pages as before').toEqual(new Set([stockA, stockB]));
    await session.expectNoFault('extended rows');
  },
  { dsp: 'sharc', devices: ['dt2'] },
);
