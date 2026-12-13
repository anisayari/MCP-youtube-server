// A fetch can resolve as soon as the headers arrive. Bound the body read as
// well, including transports such as KV that cannot consume an abort signal.
export async function withinDeadline<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const signal = AbortSignal.timeout(ms);
  let stop!: () => void;
  const deadline = new Promise<never>((_, reject) => {
    stop = () => reject(new Error('Upstream timeout'));
    signal.addEventListener('abort', stop, { once: true });
  });
  try {
    return await Promise.race([run(signal), deadline]);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
