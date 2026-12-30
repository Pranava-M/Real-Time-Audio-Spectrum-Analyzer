/* Host-side regression tests for the spectrum module (FFT, window, bar mapping, levels).
 * It feeds synthetic signals into the same code the STM32 runs.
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

static void tone_with_offset(float hz, float amp, float offset) {
    for (unsigned i = 0; i < SPEC_FFT_N; i++) {
        float sample = offset + amp * sinf(2.0f * 3.14159265f * hz *
                                           (float)i / (float)SPEC_FS_HZ);
        raw[i] = (uint16_t)lrintf(sample);
    }
}

static void tone(float hz, float amp) {
    tone_with_offset(hz, amp, 2048.0f);
}

static int check_tone(float hz, float amp, float offset, float tolerance_hz) {
    tone_with_offset(hz, amp, offset);
    spectrum_load(raw);
    spectrum_compute(&r);

    unsigned best = 0;
    for (unsigned b = 1; b < SPEC_NUM_BARS; b++) {
        if (r.bar_db[b] > r.bar_db[best]) best = b;
    }
    unsigned bin = (unsigned)lrintf(hz * SPEC_FFT_N / SPEC_FS_HZ);
    int in_bar = bin >= spectrum_bar_first_bin(best) &&
                 bin < spectrum_bar_end_bin(best);
    int peak_ok = fabsf(r.peak_hz - hz) <= tolerance_hz;

    printf("%7.2f Hz tone (offset %.0f) -> peak %.2f Hz, bar %u [%u,%u): %s, clipped=%u\n",
           hz, offset, r.peak_hz, best, spectrum_bar_first_bin(best),
           spectrum_bar_end_bin(best), (in_bar && peak_ok) ? "OK" : "FAIL",
           r.clipped);
    return in_bar && peak_ok && !r.clipped;
}

int main(void) {
    spectrum_init();
    int ok = 1;

    /* Every positive-frequency FFT bin must belong to exactly one nonempty bar. */
    if (spectrum_bar_first_bin(0) != 1u ||
        spectrum_bar_end_bin(SPEC_NUM_BARS - 1u) != SPEC_FFT_N / 2u) {
        puts("bar coverage does not span bins 1..Nyquist");
        ok = 0;
    }
    for (unsigned b = 0; b < SPEC_NUM_BARS; b++) {
        unsigned first = spectrum_bar_first_bin(b);
        unsigned end = spectrum_bar_end_bin(b);
        if (end <= first ||
            (b > 0u && first != spectrum_bar_end_bin(b - 1u))) {
            printf("invalid or discontinuous bar %u: [%u,%u)\n", b, first, end);
            ok = 0;
        }
    }

    /* Include a non-bin-centred tone to exercise peak interpolation. */
    const float tests[] = {250.0f, 440.0f, 997.0f, 1000.0f, 3000.0f, 7000.0f};
    for (unsigned t = 0; t < sizeof tests / sizeof tests[0]; t++) {
        if (!check_tone(tests[t], 1800.0f, 2048.0f, 20.0f)) ok = 0;
    }

    /* DC offset must be removed before the FFT and must not trigger clipping. */
    if (!check_tone(997.0f, 1000.0f, 2500.0f, 20.0f)) ok = 0;

    tone(1000.0f, 2100.0f);
    spectrum_load(raw);
    spectrum_compute(&r);
    printf("overdriven input -> clipped=%u\n", r.clipped);
    if (!r.clipped) ok = 0;

    /* A constant ADC value is silence after DC removal. */
    for (unsigned i = 0; i < SPEC_FFT_N; i++) raw[i] = 2500u;
    spectrum_load(raw);
    spectrum_compute(&r);
    printf("constant input -> rms %.1f dBFS, level %u%%, clipped=%u\n",
           r.rms_dbfs, r.level_pct, r.clipped);
    if (r.level_pct != 0u || r.clipped) ok = 0;

    puts(ok ? "ALL GOOD" : "PROBLEMS FOUND");
    return !ok;
}
