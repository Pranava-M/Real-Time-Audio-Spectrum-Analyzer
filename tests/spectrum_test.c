/* Host-side regression tests for the spectrum module (FFT, window, bar mapping, levels).
 * Synthetic ADC blocks exercise the same signal-processing code used by the STM32.
 * Run with: bash tests/run.sh
 */
#include <stdio.h>
#include <math.h>
#include <stdint.h>
#include "spectrum.c"

/* The 32-bar firmware has a fixed layout; only the menu build can change it. */
#ifndef HAS_BAR_MENU
static uint32_t spectrum_num_bars(void) { return SPEC_NUM_BARS; }
#endif

static spectrum_result_t r;
static uint16_t raw[SPEC_FFT_N];

static uint16_t to_adc(float sample) {
    if (sample < 0.0f) sample = 0.0f;
    if (sample > 4095.0f) sample = 4095.0f;
    return (uint16_t)lrintf(sample);
}

static void tone_with_offset(float hz, float amp, float offset) {
    for (unsigned i = 0; i < SPEC_FFT_N; i++) {
        float sample = offset + amp * sinf(2.0f * 3.14159265f * hz *
                                           (float)i / (float)SPEC_FS_HZ);
        raw[i] = to_adc(sample);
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
    for (unsigned b = 1; b < spectrum_num_bars(); b++) {
        if (r.bar_db[b] > r.bar_db[best]) best = b;
    }
    unsigned bin = (unsigned)lrintf(hz * SPEC_FFT_N / SPEC_FS_HZ);
    int in_bar = bin >= spectrum_bar_first_bin(best) &&
                 bin < spectrum_bar_end_bin(best);
    int peak_ok = fabsf(r.peak_hz - hz) <= tolerance_hz;

    printf("%7.2f Hz tone (amp %.0f, offset %.0f) -> peak %.2f Hz, bar %u [%u,%u): %s, clipped=%u\n",
           hz, amp, offset, r.peak_hz, best, spectrum_bar_first_bin(best),
           spectrum_bar_end_bin(best), (in_bar && peak_ok) ? "OK" : "FAIL",
           r.clipped);
    return in_bar && peak_ok && !r.clipped;
}

static int check_bar_layout(uint32_t count) {
#ifdef HAS_BAR_MENU
    spectrum_set_bars(count);
#endif
    if (spectrum_num_bars() != count ||
        spectrum_bar_first_bin(0u) != 1u ||
        spectrum_bar_end_bin(count - 1u) != SPEC_FFT_N / 2u) {
        printf("bar layout %u has invalid count or coverage\n", count);
        return 0;
    }
    for (uint32_t b = 0u; b < count; b++) {
        uint16_t first = spectrum_bar_first_bin(b);
        uint16_t end = spectrum_bar_end_bin(b);
        if (end <= first ||
            (b > 0u && first != spectrum_bar_end_bin(b - 1u))) {
            printf("bar layout %u is invalid at bar %u: [%u,%u)\n",
                   count, b, first, end);
            return 0;
        }
    }
    printf("%u-bar layout -> contiguous bins 1..Nyquist: OK\n", count);
    return 1;
}

static int check_noise_is_finite(void) {
    uint32_t state = 0x13579BDFu;
    for (unsigned i = 0; i < SPEC_FFT_N; i++) {
        state = state * 1664525u + 1013904223u;
        int32_t noise = (int32_t)((state >> 16) & 0x7FFu) - 1024;
        raw[i] = (uint16_t)(2048 + noise / 2);
    }
    spectrum_load(raw);
    spectrum_compute(&r);
    int valid = isfinite(r.peak_hz) && isfinite(r.peak_db) &&
                isfinite(r.rms_dbfs) && r.level_pct <= 100u && !r.clipped;
    puts(valid ? "deterministic in-range noise -> finite metrics: OK"
               : "deterministic in-range noise -> invalid metrics: FAIL");
    return valid;
}

int main(void) {
    spectrum_init();
    int ok = 1;

    /* The selectable display layouts must cover every positive-frequency bin. */
#ifdef HAS_BAR_MENU
    if (!check_bar_layout(8u)) ok = 0;
    if (!check_bar_layout(16u)) ok = 0;
#endif
    if (!check_bar_layout(32u)) ok = 0;
#ifdef HAS_BAR_MENU
    spectrum_set_bars(7u); /* unsupported values intentionally fall back to 32 */
    if (spectrum_num_bars() != 32u) {
        puts("unsupported bar count did not fall back to 32: FAIL");
        ok = 0;
    }
#endif

    /* Include low/high frequencies, bin-centred and interpolated tones. */
    const float tests[] = {80.0f, 250.0f, 440.0f, 997.0f, 1000.0f,
                           3000.0f, 7000.0f, 7900.0f};
    for (unsigned t = 0; t < sizeof tests / sizeof tests[0]; t++) {
        if (!check_tone(tests[t], 1800.0f, 2048.0f, 25.0f)) ok = 0;
    }

    /* DC removal and low-amplitude response should both remain measurable. */
    if (!check_tone(997.0f, 1000.0f, 2500.0f, 20.0f)) ok = 0;
    if (!check_tone(1000.0f, 100.0f, 2048.0f, 35.0f)) ok = 0;

    /* ADC input is saturated to its legal 12-bit range before clipping checks. */
    tone(1000.0f, 2100.0f);
    spectrum_load(raw);
    spectrum_compute(&r);
    printf("overdriven input -> clipped=%u\n", r.clipped);
    if (!r.clipped) ok = 0;

    for (unsigned i = 0; i < SPEC_FFT_N; i++) raw[i] = 2500u;
    spectrum_load(raw);
    spectrum_compute(&r);
    printf("constant input -> rms %.1f dBFS, level %u%%, clipped=%u\n",
           r.rms_dbfs, r.level_pct, r.clipped);
    if (r.level_pct != 0u || r.clipped || !isfinite(r.rms_dbfs)) ok = 0;

    if (!check_noise_is_finite()) ok = 0;

    /* A rail-level constant input is silent after DC removal but is still clipped. */
    for (unsigned i = 0; i < SPEC_FFT_N; i++) raw[i] = 4095u;
    spectrum_load(raw);
    spectrum_compute(&r);
    if (!r.clipped || r.level_pct != 0u) {
        puts("ADC rail input clipping detection: FAIL");
        ok = 0;
    } else {
        puts("ADC rail input clipping detection: OK");
    }

    puts(ok ? "ALL GOOD" : "PROBLEMS FOUND");
    return !ok;
}
