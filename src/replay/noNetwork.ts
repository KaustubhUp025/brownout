// Imported first by the replay child: from here on `fetch` reaches 127.0.0.1 only.
const realFetch = globalThis.fetch;

globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.hostname !== "127.0.0.1") {
    return Promise.reject(new TypeError(`replay: the host ${url.hostname} is refused; only 127.0.0.1 is reachable`));
  }
  return realFetch(input, init);
}) as typeof fetch;

export {};
