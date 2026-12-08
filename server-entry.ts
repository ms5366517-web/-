const FETCH_TIMEOUT_MS = 45_000;
const nativeFetch = globalThis.fetch.bind(globalThis);

/**
 * Put a hard deadline on outbound HTTP calls so a stalled AI/provider request
 * cannot leave the app's loading indicator spinning indefinitely.
 */
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const controller = new AbortController();
  const requestSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const signal = requestSignal
    ? AbortSignal.any([requestSignal, controller.signal])
    : controller.signal;

  try {
    return await nativeFetch(input, { ...init, signal });
  } finally {
    clearTimeout(timeout);
  }
};

// Import only after installing the deadline, so server-side SDK calls use it too.
await import('./server.ts');
