/** Stable pick in [0, n): the same seed (an id) always maps to the same index (FNV-1a). */
export function pickBySeed(seed: string, n: number): number {
  let h = 0x811c9dc5
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 0x01000193)
  return (h >>> 0) % n
}
