/** The frequency range of the spectrum views, and where a frequency sits on their log scale. */
export const BAND_MIN_HZ = 20;
export const BAND_MAX_HZ = 20000;

export const FREQ_TICKS: [number, string][] = [[50, '50'], [100, '100'], [200, '200'], [500, '500'], [1000, '1k'], [2000, '2k'], [5000, '5k'], [10000, '10k']];
/** 0..1 across the range. */
export const freqX = (hz: number) => Math.log(hz / BAND_MIN_HZ) / Math.log(BAND_MAX_HZ / BAND_MIN_HZ);
