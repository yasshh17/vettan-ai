const WINDOW_S = 0.02

/** RMS per 20 ms window, scaled so the loudest window is 1. */
export function loudnessCurve(samples: Float32Array, rate: number): Float32Array {
  const size = Math.max(1, Math.round(rate * WINDOW_S))
  const curve = new Float32Array(Math.ceil(samples.length / size))
  let peak = 0
  for (let w = 0; w < curve.length; w++) {
    const end = Math.min(samples.length, (w + 1) * size)
    let sum = 0
    for (let i = w * size; i < end; i++) sum += samples[i] * samples[i]
    curve[w] = Math.sqrt(sum / (end - w * size))
    peak = Math.max(peak, curve[w])
  }
  if (peak > 0) for (let w = 0; w < curve.length; w++) curve[w] /= peak
  return curve
}

export function curveAt(curve: Float32Array, seconds: number): number {
  if (!curve.length) return 0
  const i = Math.floor(seconds / WINDOW_S)
  return curve[Math.min(curve.length - 1, Math.max(0, i))]
}

/** 0 up to 6 dB over the room's noise floor, 1 from 30 dB over it. */
export function micLevel(db: number, floorDb: number): number {
  return Math.min(1, Math.max(0, (db - floorDb - 6) / 24))
}

/** Per animation frame: jumps toward a louder level, eases back from a quieter one. */
export function follow(prev: number, target: number): number {
  return prev + (target - prev) * (target > prev ? 0.5 : 0.18)
}
