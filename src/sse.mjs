async function* readUntilAbort(stream, signal) {
  const reader = stream.getReader();
  const cancel = () => { reader.cancel(signal.reason).catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) return;
      yield value;
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Decode one bounded UTF-8 SSE stream. Reconnection is owned by the caller. */
export async function* decodeSSE(stream, { maxFrameBytes = 1024 * 1024, onChunk, signal } = {}) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const encoder = new TextEncoder();
  let buffer = '', skipLF = false, bytes = 0, data = [], event = 'message', id, retry;
  const tooLarge = () => Object.assign(new Error('Event frame is too large.'), { code: 'EVENT_TOO_LARGE' });
  const line = value => {
    bytes += encoder.encode(value).byteLength + 1;
    if (bytes > maxFrameBytes) throw tooLarge();
    if (value === '') {
      const frame = data.length ? { data: data.join('\n'), event, ...(id === undefined ? {} : { id }), ...(retry === undefined ? {} : { retry }) } : null;
      bytes = 0; data = []; event = 'message'; id = undefined; retry = undefined;
      return frame;
    }
    if (value.startsWith(':')) return null;
    const colon = value.indexOf(':');
    const key = colon < 0 ? value : value.slice(0, colon);
    let field = colon < 0 ? '' : value.slice(colon + 1);
    if (field.startsWith(' ')) field = field.slice(1);
    if (key === 'data') data.push(field);
    else if (key === 'event') event = field;
    else if (key === 'id' && !field.includes('\0')) id = field;
    else if (key === 'retry' && /^\d+$/.test(field)) retry = Number(field);
    return null;
  };
  for await (const chunk of signal ? readUntilAbort(stream, signal) : stream) {
    onChunk?.();
    let incoming = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    if (skipLF && incoming.length) {
      if (incoming[0] === '\n') incoming = incoming.slice(1);
      skipLF = false;
    }
    buffer += incoming;
    let match;
    while ((match = /[\r\n]/.exec(buffer))) {
      const index = match.index;
      let ending = 1;
      if (buffer[index] === '\r') {
        if (buffer[index + 1] === '\n') ending = 2;
        else if (index === buffer.length - 1) skipLF = true;
      }
      const frame = line(buffer.slice(0, index));
      buffer = buffer.slice(index + ending);
      if (frame) yield frame;
    }
    if (bytes + encoder.encode(buffer).byteLength > maxFrameBytes) throw tooLarge();
  }
  // Validate any trailing multi-byte sequence. A frame without its terminating
  // blank line is deliberately not dispatched after a disconnected transfer.
  decoder.decode();
}
