/** Delta-varint posting lists keep large collections compact on disk and use
 * typed arrays during intersections, rather than millions of JS object records. */
export function decodePostings(encoded: string, total: number): Uint32Array {
  const bytes = atob(encoded);
  let count = 0;
  for (let index = 0; index < bytes.length; index++) if (bytes.charCodeAt(index) < 128) count++;
  if (count > total) throw new Error('Invalid catalog posting count');
  const values = new Uint32Array(count);
  let ordinal = 0, delta = 0, shift = 0, position = 0;
  for (let index = 0; index < bytes.length; index++) {
    const byte = bytes.charCodeAt(index);
    delta += (byte & 127) * 2 ** shift;
    if (byte >= 128) { shift += 7; if (shift > 28) throw new Error('Invalid catalog posting'); continue; }
    ordinal += delta;
    if (ordinal >= total || (position > 0 && ordinal <= values[position - 1])) throw new Error('Invalid catalog posting order');
    values[position++] = ordinal;
    delta = 0; shift = 0;
  }
  if (shift) throw new Error('Truncated catalog posting');
  return values;
}

export function intersectPostings(left: Uint32Array, right: Uint32Array): Uint32Array {
  const result = new Uint32Array(Math.min(left.length, right.length));
  let a = 0, b = 0, count = 0;
  while (a < left.length && b < right.length) {
    if (left[a] === right[b]) { result[count++] = left[a++]; b++; }
    else if (left[a] < right[b]) a++;
    else b++;
  }
  return result.subarray(0, count);
}
