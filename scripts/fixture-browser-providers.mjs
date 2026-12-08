// Test-process preload. This file is outside the application module tree.
const target = new URL(process.env.UNITEST_BROWSER_PROVIDER ?? "");
if (!(process.env.NODE_ENV === "development" ||
      (process.env.NODE_ENV === "production" && process.env.UNITEST_EXAM_FIXTURE_START === "1")) ||
    process.env.UNITEST_DISPOSABLE_WIRE !== "1" ||
    process.env.VERCEL || process.env.VERCEL_ENV || process.env.K_SERVICE ||
    target.protocol !== "http:" || target.hostname !== "127.0.0.1" || !target.port ||
    process.env.GOOGLE_GEMINI_BASE_URL !== target.origin) {
  throw new Error("The browser provider fixture requires a disposable local process.");
}
await import("./fixture-neon-loopback.mjs");
if (process.env.UNITEST_EXAM_BENCH_TRACE === "1") {
  let cpu = process.cpuUsage();
  let sampledAt = performance.now();
  setInterval(() => {
    const now = performance.now();
    const used = process.cpuUsage(cpu);
    console.log("BENCH_PROCESS " + JSON.stringify({ pid: process.pid, rss: process.memoryUsage.rss(),
      cpuPercentOneCore: Math.round((used.user + used.system) / (now - sampledAt) / 10) }));
    cpu = process.cpuUsage();
    sampledAt = now;
  }, 5_000).unref();
}
const fetchReal = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.href === "https://api.resend.com/emails") return fetchReal(new URL("/fixture-email", target), init);
  if (["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return fetchReal(input, init);
  return Promise.reject(new Error("External fetch rejected by the browser fixture."));
};
