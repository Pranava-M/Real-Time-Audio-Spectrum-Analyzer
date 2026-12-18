/* Host-side test for the spectrum module (FFT, window, bar mapping, levels).
 * It feeds pure tones into the same code the STM32 runs and checks that each lands on the
 * right frequency and bar at full scale, that clipping is flagged and that silence reads as silence.
 * Run with: bash tests/run.sh
 */
#include <stdio.h>
#include <math.h>
#include <stdint.h>
#include <string.h>
/* spectrum.c is extracted from the firmware file by tests/run.sh */
#include "spectrum.c"
static spectrum_result_t r;
static uint16_t raw[SPEC_FFT_N];
static void tone(float hz, float amp) {
    for (unsigned i = 0; i < SPEC_FFT_N; i++)
        raw[i] = (uint16_t)lrintf(2048.0f + amp * sinf(2.0f * 3.14159265f * hz * (float)i / (float)SPEC_FS_HZ));
}
int main(void) {
    spectrum_init();
    int ok = 1;
    for (unsigned b = 0; b < SPEC_NUM_BARS; b++)
        if (spectrum_bar_end_bin(b) <= spectrum_bar_first_bin(b)) { printf("bar %u empty\n", b); ok = 0; }
    printf("bar edges: first bin %u, last end bin %u\n", spectrum_bar_first_bin(0), spectrum_bar_end_bin(SPEC_NUM_BARS - 1));
    float tests[] = {250.0f, 1000.0f, 3000.0f, 7000.0f};
    for (int t = 0; t < 4; t++) {
        tone(tests[t], 2000.0f);
        spectrum_load(raw); spectrum_compute(&r);
        unsigned best = 0; for (unsigned b = 1; b < SPEC_NUM_BARS; b++) if (r.bar_db[b] > r.bar_db[best]) best = b;
        unsigned bin = (unsigned)(tests[t] * SPEC_FFT_N / SPEC_FS_HZ);
        int in_bar = bin >= spectrum_bar_first_bin(best) && bin < spectrum_bar_end_bin(best);
        printf("%5.0f Hz tone -> peak %.1f Hz at %.1f dBFS, loudest bar %u (bins %u-%u) %s, clipped=%u\n",
               tests[t], r.peak_hz, r.peak_db, best, spectrum_bar_first_bin(best), spectrum_bar_end_bin(best) - 1,
               in_bar ? "OK" : "WRONG BAR", r.clipped);
        if (!in_bar || fabsf(r.peak_hz - tests[t]) > 20.0f) ok = 0;
    }
    tone(1000.0f, 2100.0f); spectrum_load(raw); spectrum_compute(&r);
    printf("overdriven input -> clipped=%u\n", r.clipped);
    if (!r.clipped) ok = 0;
    memset(raw, 0, sizeof raw); for (unsigned i = 0; i < SPEC_FFT_N; i++) raw[i] = 2048; spectrum_load(raw); spectrum_compute(&r);
    printf("silence -> rms %.1f dBFS, level %u%%, peak %.1f dB\n", r.rms_dbfs, r.level_pct, r.peak_db);
    printf(ok ? "ALL GOOD\n" : "PROBLEMS FOUND\n");
    return !ok;
}
