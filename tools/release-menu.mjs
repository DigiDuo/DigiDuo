// DigiDuo release build. Keep the development menu and its saved values intact.
import { execFileSync } from 'node:child_process';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function releaseMenu(core, stage, original) {
  const dir = join(stage, 'menu');
  const source = join(dir, 'src/menu.c');
  const output = join(stage, 'system.dksp');
  const run = (...args) => execFileSync(join(core, 'dist/patchkit/patchkit'), args, { cwd: core });
  function build() {
    run('build', dir, '--force');
    run('syspkg', 'build', 'runtime/core/build/package.dko.json',
      '--part', join(dir, 'build/digikit-menu.dko.json'), '--out', output);
    return readFileSync(output);
  }
  cpSync(join(core, 'runtime/apps/digikit-menu'), dir, { recursive: true });
  if (!build().equals(original)) throw Error('Development system package does not match the selected release');
  let src = readFileSync(source, 'utf8');
  // Each anchor must occur exactly once. Fail closed when the menu changes.
  function omit(first, after, replacement = '') {
    const start = src.indexOf(first);
    const end = src.indexOf(after, start + first.length);
    if (start < 0 || end < 0 || start !== src.lastIndexOf(first) || end !== src.lastIndexOf(after))
      throw Error('Review release menu boundary ' + first);
    src = src.slice(0, start) + replacement + src.slice(end);
  }
  omit('#define PARA_KEY', '/* The VOICES of the 16 tracks');
  omit('*g_para,', '*g_voices_list;');
  omit('static uint32_t g_vcm_track;', '#ifndef DK_CALL_VOICES');
  omit('static dk_ui_menu *g_voices, *g_voices_list;', '#ifndef DK_CALL_VOICES',
    'static dk_ui_menu *g_voices;\n');
  omit('    uint8_t p[16] = {0};\n    ok = dk_app_settings_get(PARA_KEY', '/* The most voices track', '}\n\n');
  omit('/* The check marks of the value list:', 'static void fill_voices(dk_ui_menu *m, void *ctx)', `/* LEFT and RIGHT change the reservation. YES sends zero and leaves the row alone. */
static void voices_step(void *ctx, int32_t step)
{
    uint32_t t = (uint32_t)(uintptr_t)ctx;
    if (t < 16 && step != 0)
        voices_set(t, DK_VOICES[t] + step);
}

`);
  src = src.replace('x.b, voices_pick, (void *)(uintptr_t)t, 0', 'x.b, voices_step, (void *)(uintptr_t)t, 0');
  // The list label starts at OLED x=54. The toggle's last glyph ends at
  // x=119, followed by one pixel of font spacing. Match its right edge.
  omit('        t_s(&x, "TUNE SNAP ");', '        dk_ui_menu_add_action(m, x.b, snap_pick,', `        const char *mode = g_snap_names[DK_SNAP == 1 ? 1 : 0];
        t_s(&x, "TUNE SNAP");
        t_pad_px(&x, 67 - dk_ui_px_of(mode));
        t_s(&x, mode);
`);
  omit('    if (g_voices_ctl && g_para)', '/* ---- ABOUT ', '}\n\n');
  omit('static const dk_ui_menu_desc para_desc =', 'static void open_main(void *ctx, int32_t arg)\n{');
  omit('static const dk_ui_menu_desc voices_list_desc =', 'static void open_main(void *ctx, int32_t arg)\n{');
  omit('        if (g_voices_ctl) {\n            g_para =', '        g_main = dk_ui_menu_new');
  if (/DK_(PARA|ANALOG|VCM)|g_(para|analog|vcm)\b|voice\/(para|analog|vcm)|voices_list|voices_pick/.test(src))
    throw Error('Unexpected development controls in release menu');
  // Preserve the upstream runtime diagnostics below the scrollable credits.
  omit('    arow(m, "DIGIKIT 0.1.0");', '    DkrtStatus st;\n    dkrt_status(&st);\n    read_boot();', `    arow(m, "DIGIDUO v0.1.5");
    arow(m, "Modified build");
    arow(m, "2026-12-29");
    arow(m, "Derived from");
    arow(m, "digikit by Em D -");
    arow(m, "https://");
    arow(m, "github.com/");
    arow(m, "ElekLabs/");
    arow(m, "digikit");
    arow(m, "(C) 2026 Em D");
    arow(m, "AGPL-3.0+");
    arow(m, "May redistribute");
    arow(m, "covered code");
    arow(m, "No warranty");
    arow(m, "See LICENSE");
    arow(m, "and NOTICE");
`);
  src = src.replaceAll('"DIGIKIT"', '"DIGIDUO"');
  writeFileSync(source, src);
  const pkg = build();
  for (const key of ['voice/para', 'voice/analog', 'voice/vcm', 'DigikitAnalogMenu', 'DigikitParaMenu', 'DigikitVcmMenu', 'DigikitVoicesList'])
    if (pkg.includes(key)) throw Error('Unexpected release setting ' + key);
  for (const key of ['DIGIDUO', 'digikit by Em D -', 'ElekLabs/', 'AGPL-3.0+', 'voice/slots', 'DIRECT JUMP', 'TUNE SNAP', 'VOICES'])
    if (!pkg.includes(key)) throw Error('Missing release setting ' + key);
  return pkg;
}
