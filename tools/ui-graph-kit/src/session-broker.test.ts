/**
 * The session broker without a browser: a fake credential source, a local fake
 * upstream, and the real proxy and header store between them.
 *
 * What is proven here: the Cookie and the harvested header reach the upstream;
 * the test browser's Origin/Referer/Cookie do not; the path prefix maps onto
 * either shape of API base URL; stale headers are re-minted (once, however many
 * requests are waiting); a 401 forces a re-mint; and no cookie, header or
 * credential value appears in any log line, error body or probe output.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import type { SessionBrokerAuth } from "./api-auth.js";
import {
  forwardHeaders,
  HeaderStore,
  probeThrough,
  Redactor,
  routeUrl,
  startBrokerWith,
  targetUrl,
  type CredentialSource,
  type Credentials,
} from "./session-broker.js";

const COOKIE = "ASP.NET_SessionId=sess-SECRET-cookie-value-123; XSRF=xsrf-SECRET-456";
const ENCHT_1 = "encht-SECRET-AAAAAAAAAAAAAAAA";
const ENCHT_2 = "encht-SECRET-BBBBBBBBBBBBBBBB";
const SECRET_FRAGMENTS = ["sess-SECRET-cookie-value-123", "xsrf-SECRET-456", ENCHT_1, ENCHT_2];

const AUTH: SessionBrokerAuth = {
  mode: "session-broker",
  role: "admin",
  loginModule: "e2e/qalc/fixtures.ts",
  loginExport: "login",
  loginArg: "env-names",
  harvestHeaders: ["encht"],
  refreshMs: 15_000,
  apiPrefix: "/xwdapi",
  port: 0,
  warmRoute: "/secret-vault",
  probeRequest: "Project/getProjects",
};

/** A source whose clock and supply the test controls. */
class FakeSource implements CredentialSource {
  passive: Credentials | null = null;
  mintCalls = 0;
  mintDelayMs = 0;
  mintError: Error | null = null;
  probe: string | null = "/xwdapi/api/Project/getProjects/7";
  closed = false;
  constructor(private readonly clock: { t: number }, private readonly values = [ENCHT_1, ENCHT_2]) {}
  async latest(): Promise<Credentials | null> {
    return this.passive;
  }
  async mint(): Promise<Credentials> {
    this.mintCalls++;
    if (this.mintDelayMs) await new Promise((r) => setTimeout(r, this.mintDelayMs));
    if (this.mintError) throw this.mintError;
    const v = this.values[Math.min(this.mintCalls - 1, this.values.length - 1)] as string;
    this.passive = { cookie: COOKIE, headers: { encht: v }, at: this.clock.t };
    return this.passive;
  }
  async close(): Promise<void> {
    this.closed = true;
  }
  probePath(): string | null {
    return this.probe;
  }
}

interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/** A fake API: records every request, answers per `respond`. */
async function fakeUpstream(
  respond: (s: Seen, res: http.ServerResponse) => void = (_s, res) => {
    res.writeHead(200, { "content-type": "application/json", "set-cookie": "ASP.NET_SessionId=rotated; Path=/" });
    res.end(JSON.stringify({ Result: [], IsError: false }));
  },
): Promise<{ base: string; seen: Seen[]; close(): Promise<void> }> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => (body += c));
    req.on("end", () => {
      const s = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body };
      seen.push(s);
      respond(s, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${port}`,
    seen,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

function call(
  port: number,
  p: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: p, method: opts.method ?? "GET", headers: opts.headers }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

const noSecret = (text: string, where: string): void => {
  for (const s of SECRET_FRAGMENTS) assert.ok(!text.includes(s), `${where} leaked a secret value`);
};

test("targetUrl and routeUrl", async (t) => {
  await t.test("a base that already ends with the prefix is not doubled", () => {
    assert.equal(
      targetUrl("https://mim.arconnet.com/xwdapi/", "/xwdapi", "/xwdapi/api/Project/getProjects/3?x=1")?.href,
      "https://mim.arconnet.com/xwdapi/api/Project/getProjects/3?x=1",
    );
  });
  await t.test("a bare-origin base gets the prefix", () => {
    assert.equal(targetUrl("https://host/", "/xwdapi", "/xwdapi/api/a")?.href, "https://host/xwdapi/api/a");
    assert.equal(targetUrl("https://host", "xwdapi/", "/xwdapi/api/a")?.href, "https://host/xwdapi/api/a");
  });
  await t.test("outside the prefix is not proxied", () => {
    assert.equal(targetUrl("https://host/xwdapi/", "/xwdapi", "/xwdapix/api"), null);
    assert.equal(targetUrl("https://host/xwdapi/", "/xwdapi", "/assets/i18n/en.json"), null);
  });
  await t.test("routeUrl honours hash routing", () => {
    assert.equal(routeUrl("https://mim.arconnet.com/xwdui/#/", "/secret-vault"), "https://mim.arconnet.com/xwdui/#/secret-vault");
    assert.equal(routeUrl("https://h/app/", "/secret-vault"), "https://h/app/secret-vault");
    assert.equal(routeUrl("https://h/app/", null), "https://h/app/");
  });
});

test("forwardHeaders replaces the browser's auth and drops its Karma Origin/Referer", () => {
  const out = forwardHeaders(
    {
      host: "localhost:9876",
      cookie: "karma=1",
      origin: "http://localhost:9876",
      referer: "http://localhost:9876/context.html",
      encht: "stale-from-browser",
      connection: "keep-alive",
      accept: "application/json",
      "content-type": "application/json",
    },
    { cookie: COOKIE, headers: { encht: ENCHT_1 }, at: 0 },
    { harvestHeaders: ["encht"], appOrigin: "https://mim.arconnet.com", upstreamHost: "mim.arconnet.com" },
  );
  assert.equal(out["cookie"], COOKIE);
  assert.equal(out["encht"], ENCHT_1);
  assert.equal(out["origin"], "https://mim.arconnet.com");
  assert.equal(out["referer"], undefined);
  assert.equal(out["host"], "mim.arconnet.com");
  assert.equal(out["connection"], undefined);
  assert.equal(out["accept"], "application/json");
  const noOrigin = forwardHeaders(
    { origin: "http://localhost:9876" },
    { cookie: COOKIE, headers: {}, at: 0 },
    { harvestHeaders: [], appOrigin: null, upstreamHost: "h" },
  );
  assert.equal(noOrigin["origin"], undefined, "with no app origin known, Origin is dropped, not forwarded");
});

test("HeaderStore staleness", async (t) => {
  await t.test("first use mints; fresh is reused; stale re-mints", async () => {
    const clock = { t: 1_000_000 };
    const src = new FakeSource(clock);
    const store = new HeaderStore(src, 15_000, new Redactor(), () => clock.t);
    assert.equal((await store.get()).headers["encht"], ENCHT_1);
    assert.equal(src.mintCalls, 1);
    clock.t += 10_000;
    assert.equal((await store.get()).headers["encht"], ENCHT_1);
    assert.equal(src.mintCalls, 1, "a 10 s old header is still fresh");
    clock.t += 6_000;
    assert.equal((await store.get()).headers["encht"], ENCHT_2);
    assert.equal(src.mintCalls, 2, "a 16 s old header is stale and re-minted");
  });

  await t.test("a passive header the app sent recently is used without minting", async () => {
    const clock = { t: 5_000 };
    const src = new FakeSource(clock);
    src.passive = { cookie: COOKIE, headers: { encht: ENCHT_2 }, at: 4_000 };
    const store = new HeaderStore(src, 15_000, new Redactor(), () => clock.t);
    assert.equal((await store.get()).headers["encht"], ENCHT_2);
    assert.equal(src.mintCalls, 0);
  });

  await t.test("concurrent requests on a stale header share ONE mint", async () => {
    const clock = { t: 0 };
    const src = new FakeSource(clock);
    src.mintDelayMs = 30;
    const store = new HeaderStore(src, 15_000, new Redactor(), () => clock.t);
    const all = await Promise.all([store.get(), store.get(), store.get(), store.get()]);
    assert.equal(src.mintCalls, 1);
    assert.ok(all.every((c) => c.headers["encht"] === ENCHT_1));
  });

  await t.test("invalidate forces a mint even when the header is young", async () => {
    const clock = { t: 0 };
    const src = new FakeSource(clock);
    const store = new HeaderStore(src, 15_000, new Redactor(), () => clock.t);
    await store.get();
    store.invalidate();
    assert.equal((await store.get()).headers["encht"], ENCHT_2);
    assert.equal(src.mintCalls, 2);
    await store.get();
    assert.equal(src.mintCalls, 2, "one forced mint, then back to freshness rules");
  });
});

test("proxy against a fake upstream", async (t) => {
  const logs: string[] = [];
  const clock = { t: 0 };
  const src = new FakeSource(clock);
  const up = await fakeUpstream((s, res) => {
    if (s.url.includes("/expired")) {
      res.writeHead(401, { "content-type": "text/plain" });
      res.end("unauthorized");
      return;
    }
    res.writeHead(200, { "content-type": "application/json", "set-cookie": "ASP.NET_SessionId=rotated; Path=/" });
    res.end(JSON.stringify({ Result: [{ Id: 1 }], IsError: false }));
  });
  const broker = await startBrokerWith(src, {
    auth: AUTH,
    apiBase: `${up.base}/xwdapi/`,
    appOrigin: "https://mim.arconnet.com",
    port: 0,
    log: (l) => logs.push(l),
    now: () => clock.t,
  });
  t.after(async () => {
    await broker.stop();
    await up.close();
  });

  await t.test("Cookie and encht arrive; prefix maps; Origin rewritten; Referer and browser cookie dropped", async () => {
    const r = await call(broker.port, "/xwdapi/api/Project/getProjects/7?flag=1", {
      headers: { origin: "http://localhost:9876", referer: "http://localhost:9876/context.html", cookie: "karma=1", accept: "application/json" },
    });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { Result: [{ Id: 1 }], IsError: false });
    const s = up.seen.at(-1)!;
    assert.equal(s.url, "/xwdapi/api/Project/getProjects/7?flag=1");
    assert.equal(s.headers["cookie"], COOKIE);
    assert.equal(s.headers["encht"], ENCHT_1);
    assert.equal(s.headers["origin"], "https://mim.arconnet.com");
    assert.equal(s.headers["referer"], undefined);
    assert.equal(r.headers["set-cookie"], undefined, "the test browser never receives the broker's session cookies");
  });

  await t.test("a POST body passes through unchanged", async () => {
    const body = JSON.stringify({ LobId: 7, Name: "qalc-x" });
    const r = await call(broker.port, "/xwdapi/api/project/createproject", {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) },
      body,
    });
    assert.equal(r.status, 200);
    const s = up.seen.at(-1)!;
    assert.equal(s.method, "POST");
    assert.equal(s.body, body);
    assert.equal(s.headers["encht"], ENCHT_1);
  });

  await t.test("outside the prefix -> 404 from the broker, upstream untouched", async () => {
    const before = up.seen.length;
    const r = await call(broker.port, "/assets/i18n/en.json");
    assert.equal(r.status, 404);
    assert.match(r.body, /only \/xwdapi\/\* is proxied/);
    assert.equal(up.seen.length, before);
  });

  await t.test("a stale header is re-minted before forwarding", async () => {
    clock.t += 16_000;
    await call(broker.port, "/xwdapi/api/x");
    assert.equal(up.seen.at(-1)!.headers["encht"], ENCHT_2);
    assert.equal(src.mintCalls, 2);
  });

  await t.test("a 401 makes the next call re-mint", async () => {
    const r = await call(broker.port, "/xwdapi/api/expired");
    assert.equal(r.status, 401);
    await call(broker.port, "/xwdapi/api/x");
    assert.equal(src.mintCalls, 3);
  });

  await t.test("probe replays the app's own GET and reports PASS with the status", async () => {
    const r = await probeThrough(broker);
    assert.equal(r.ok, true);
    assert.equal(r.status, 200);
    assert.equal(r.path, "/xwdapi/api/Project/getProjects/7");
    assert.match(r.detail, /GET \/xwdapi\/api\/Project\/getProjects\/7 -> HTTP 200/);
    noSecret(JSON.stringify(r), "probe outcome");
  });

  await t.test("no secret in any log line", () => {
    assert.ok(logs.some((l) => /401/.test(l)), "the 401 was logged");
    noSecret(logs.join("\n"), "proxy log");
  });

  await t.test("stop() closes the credential source", async () => {
    await broker.stop();
    assert.equal(src.closed, true);
  });
});

test("failures never print a secret", async (t) => {
  await t.test("a mint error that quotes the cookie is redacted in the 503 body and the log", async (t) => {
    const logs: string[] = [];
    const clock = { t: 0 };
    const src = new FakeSource(clock);
    const up = await fakeUpstream();
    const broker = await startBrokerWith(src, { auth: AUTH, apiBase: `${up.base}/xwdapi/`, appOrigin: null, port: 0, log: (l) => logs.push(l), now: () => clock.t });
    t.after(async () => {
      await broker.stop();
      await up.close();
    });
    await call(broker.port, "/xwdapi/api/ok"); // the redactor learns the values
    clock.t += 60_000;
    src.mintError = new Error(`refresh failed; last cookie was ${COOKIE} and encht ${ENCHT_1}`);
    const r = await call(broker.port, "/xwdapi/api/x");
    assert.equal(r.status, 503);
    assert.match(r.body, /\[redacted\]/);
    noSecret(r.body, "503 body");
    noSecret(logs.join("\n"), "log");
  });

  await t.test("an unreachable upstream is a 502 naming the failure, not the session", async (t) => {
    const logs: string[] = [];
    const clock = { t: 0 };
    const src = new FakeSource(clock);
    const up = await fakeUpstream();
    const dead = up.base;
    await up.close();
    const broker = await startBrokerWith(src, { auth: AUTH, apiBase: `${dead}/xwdapi/`, appOrigin: null, port: 0, log: (l) => logs.push(l), now: () => clock.t });
    t.after(() => broker.stop());
    const r = await call(broker.port, "/xwdapi/api/x");
    assert.equal(r.status, 502);
    assert.match(r.body, /upstream .* failed: ECONNREFUSED/);
    const p = await probeThrough(broker);
    assert.equal(p.ok, false);
    noSecret(r.body + logs.join("\n") + JSON.stringify(p), "502 path");
  });

  await t.test("probe FAILs on an envelope error and when the app sent nothing to replay", async (t) => {
    const clock = { t: 0 };
    const src = new FakeSource(clock);
    const up = await fakeUpstream((_s, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ Result: null, IsError: true, EData: ["session expired"] }));
    });
    const broker = await startBrokerWith(src, { auth: AUTH, apiBase: `${up.base}/xwdapi/`, appOrigin: null, port: 0, log: () => {}, now: () => clock.t });
    t.after(async () => {
      await broker.stop();
      await up.close();
    });
    const r = await probeThrough(broker);
    assert.equal(r.ok, false);
    assert.equal(r.status, 200);
    assert.match(r.detail, /IsError=true/);
    src.probe = null;
    const none = await probeThrough(broker);
    assert.equal(none.ok, false);
    assert.match(none.detail, /no GET under \/xwdapi/);
  });

  await t.test("Redactor removes whole values, longest first, and ignores trivially short ones", () => {
    const r = new Redactor();
    r.addCredentials({ cookie: COOKIE, headers: { encht: ENCHT_1 }, at: 0 });
    r.add("ab");
    const out = r.scrub(`Cookie: ${COOKIE} encht=${ENCHT_1} ab`);
    noSecret(out, "scrubbed");
    assert.match(out, /ab$/);
  });
});
