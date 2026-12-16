/*
 * Node cuts its small Buffers out of one pool they all share: below half of Buffer.poolSize (4096 bytes), what
 * Buffer.from, Buffer.concat and Buffer.allocUnsafe return is a view into it, and `.buffer` of any such Buffer is the
 * whole pool with whatever else lies in it. An app that passes such a `.buffer` on would pass on what this package left
 * there, so keys and plain values only lie in memory of their own.
 *
 * This erases nothing: a key stays in the process as long as the app holds it, and a plain text is a string of the
 * engine before and after. It only keeps both out of the memory that all small Buffers of the app share.
 */

/** `parts` in one piece, over an ArrayBuffer of its own: Buffer.concat would cut a small result out of the pool */
export const joined = (parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const whole = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    whole.set(part, offset);
    offset += part.length;
  }
  return whole;
};
