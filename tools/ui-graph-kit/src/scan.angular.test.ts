/**
 * Angular api-client extraction — U3/U4 of the Angular unit lane.
 *
 * Written BEFORE running against the real app, because the React path's
 * behaviour on Angular source is not "nothing" but "a confident wrong row":
 * the verb derivation reads only `/axios\.(\w+)/` so every call reports `GET`,
 * and the `/api/` path guard passes on the raw source text so a row IS emitted
 * carrying `this.baseUrl + "smOrchestrationApi/api/…` as its path template.
 * A test that only asserted "we now find calls" would pass against that too.
 *
 * Every fixture below is reduced from real source in
 * `repo.arconnet.com/DevOps/websm_ui` @ `Dev_10.12.001_MIM_AI`.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Scanner } from "./scan.js";
import type {
  ApiNode,
  ComponentNode,
  Edge,
  ElementNode,
  GraphNode,
  ModuleNode,
  RouteNode,
} from "./types.js";

const ENV = `export const environment = {
  baseUrl: "https://host/",
  reportBaseUrl: "https://host/",
  workflowBaseURL: "https://host/",
};
`;

function scanAngular(files: Record<string, string>): {
  apis: ApiNode[];
  modules: ModuleNode[];
  diagnostics: { code: string; message: string }[];
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-ng-"));
  const all = { "src/environments/environment.ts": ENV, ...files };
  for (const [rel, body] of Object.entries(all)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body, "utf8");
  }
  const s = new Scanner({
    root,
    appName: "fixture",
    srcDirs: ["src"],
    aliases: { src: "src" },
    baseUrl: null,
    basename: null,
    exclude: [],
    stack: "angular",
  });
  const out = s.run() as unknown as {
    nodes: GraphNode[];
    diagnostics: { code: string; message: string }[];
  };
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    /* a leaked temp dir must never fail a test */
  }
  return {
    apis: (out.nodes ?? []).filter((n): n is ApiNode => n.type === "api"),
    modules: (out.nodes ?? []).filter((n): n is ModuleNode => n.type === "module"),
    diagnostics: out.diagnostics ?? [],
  };
}

/** A service with one method, in the dominant shape of the target codebase. */
const svc = (body: string, ctor = `private readonly _http: HttpClient`) => `
import { HttpClient } from "@angular/common/http";
import { Injectable } from "@angular/core";
import { environment } from "src/environments/environment";

@Injectable()
export class S {
  baseUrl: string = environment.baseUrl;
  constructor(${ctor}) {}
${body}
}
`;

/**
 * The inherited-wrapper shape, reduced from `xwd` / ArconPasswordApp @
 * `Dev_10.12.001_MIM_AI`: 32 services extend one BaseService that owns the
 * only HttpClient.
 */
const BASE = {
  "src/models/GlobalConstants.ts": `export class GlobalConstants { static WebApiUrl = "https://host"; }`,
  "src/http/base.service.ts": `
import { Injectable } from "@angular/core";
import { HttpClient } from "@angular/common/http";
import { GlobalConstants } from "../models/GlobalConstants";
@Injectable({ providedIn: "root" })
export class BaseService {
  protected static httpOptions;
  constructor(private http: HttpClient) {}
  protected get(url: any, headers: any) {
    if (headers !== null) {
      return this.http.get(GlobalConstants.WebApiUrl + url, headers);
    }
  }
  protected post(url: any, data: any, headers: any) {
    return this.http.post(GlobalConstants.WebApiUrl + url, data, headers);
  }
  protected put(url: any, data: any, headers: any) {
    return this.http.put(GlobalConstants.WebApiUrl + url, data, headers);
  }
  protected delete(url: any, headers: any) {
    return this.http.delete(GlobalConstants.WebApiUrl + url, headers);
  }
}
`,
};

const rotate = `
import { Injectable } from "@angular/core";
import { HttpClient } from "@angular/common/http";
import { BaseService } from "./base.service";
@Injectable({ providedIn: "root" })
export class RotateHttpService extends BaseService {
  constructor(http: HttpClient) { super(http); }
  private apiUrl: string = "/rotate/api/rotate/";
  getRotates(data: any) { return this.post(this.apiUrl + "GetXwdRotation", data, BaseService.httpOptions); }
  history() { return this.get(this.apiUrl + "GetHistory", BaseService.httpOptions); }
  update(d: any) { return this.put(this.apiUrl + "Update", d, BaseService.httpOptions); }
  remove(id: string) { return this.delete(this.apiUrl + "Remove/" + id, BaseService.httpOptions); }
}
`;

test("Angular api extraction", async (t) => {
  await t.test("the verb comes from the member, not a default", () => {
    const { apis } = scanAngular({
      "src/s.service.ts": svc(`
  a(p) { return this._http.post(this.baseUrl + "smX/api/C/A", p); }
  b()  { return this._http.get(this.baseUrl + "smX/api/C/B"); }
  c(p) { return this._http.patch(this.baseUrl + "smX/api/C/C", p); }
  d()  { return this._http.delete(this.baseUrl + "smX/api/C/D"); }`),
    });
    const byPath = new Map(apis.map((a) => [a.pathTemplate, a.method]));
    assert.equal(byPath.get("smX/api/C/A"), "POST", "POST must not report as GET");
    assert.equal(byPath.get("smX/api/C/B"), "GET");
    assert.equal(byPath.get("smX/api/C/C"), "PATCH");
    assert.equal(byPath.get("smX/api/C/D"), "DELETE");
  });

  await t.test("the path is the literal suffix, with no TypeScript in it", () => {
    const { apis } = scanAngular({
      "src/s.service.ts": svc(
        `  a(p) { return this._http.post(this.baseUrl + "smOrchestrationApi/api/Orchestration/AllLifeCycleLogs", p); }`,
      ),
    });
    assert.equal(apis.length, 1);
    assert.equal(apis[0].pathTemplate, "smOrchestrationApi/api/Orchestration/AllLifeCycleLogs");
    assert.doesNotMatch(apis[0].pathTemplate, /this\.|baseUrl|\+|"/, "no source text may survive");
  });

  await t.test("the base property is named, never resolved to a host", () => {
    const { apis } = scanAngular({
      "src/s.service.ts": svc(`  a() { return this._http.get(this.baseUrl + "smX/api/C/A"); }`),
    });
    assert.equal(apis[0].urlBase, "baseUrl");
    assert.doesNotMatch(apis[0].pathTemplate, /https?:/, "the host must not appear");
  });

  await t.test("both HttpClient spellings resolve, by TYPE not by name", () => {
    for (const ctor of [
      "private readonly _http: HttpClient",
      "public http: HttpClient",
      "private api: HttpClient",
    ]) {
      const prop = ctor.split(":")[0].trim().split(" ").pop()!;
      const { apis } = scanAngular({
        "src/s.service.ts": svc(
          `  a() { return this.${prop}.get(this.baseUrl + "smX/api/C/A"); }`,
          ctor,
        ),
      });
      assert.equal(apis.length, 1, `failed for \`${ctor}\``);
    }
  });

  await t.test("a param with NO access modifier creates no property and is not a source", () => {
    // `constructor(http: HttpClient)` declares a parameter, not a class member,
    // so `this.http` does not exist. Six sites in the target app look like this.
    const { apis } = scanAngular({
      "src/s.service.ts": svc(`  a() { return this.http.get(this.baseUrl + "smX/api/C/A"); }`, `http: HttpClient`),
    });
    assert.equal(apis.length, 0);
  });

  await t.test("a derived base folds its prefix in — the reports-http.service.ts case", () => {
    const { apis } = scanAngular({
      "src/r.service.ts": `
import { HttpClient } from "@angular/common/http";
import { Injectable } from "@angular/core";
import { environment } from "src/environments/environment";

@Injectable()
export class R {
  baseUrl = environment.reportBaseUrl + "AdminReports/api/Reports/";
  constructor(private _http: HttpClient) {}
  getReports() { return this._http.get(\`\${this.baseUrl}GetReports\`); }
}
`,
    });
    assert.equal(apis.length, 1);
    assert.equal(
      apis[0].pathTemplate,
      "AdminReports/api/Reports/GetReports",
      "the derived prefix must not be lost",
    );
    assert.equal(apis[0].urlBase, "reportBaseUrl");
  });

  await t.test("a base assigned in the constructor body folds too", () => {
    const { apis } = scanAngular({
      "src/s.service.ts": `
import { HttpClient } from "@angular/common/http";
import { Injectable } from "@angular/core";
import { environment } from "src/environments/environment";

@Injectable()
export class S {
  baseUrl: string;
  constructor(private _http: HttpClient) { this.baseUrl = environment.workflowBaseURL; }
  a() { return this._http.get(this.baseUrl + "workflow/api/C/A"); }
}
`,
    });
    assert.equal(apis[0].urlBase, "workflowBaseURL");
    assert.equal(apis[0].pathTemplate, "workflow/api/C/A");
  });

  await t.test("a method parameter in the path is named after the argument that fills it", () => {
    const { apis } = scanAngular({
      "src/s.service.ts": svc(
        `  a(id) { return this._http.get(this.baseUrl + "smLobsApi/api/lob/Delete/" + id); }`,
      ),
    });
    assert.equal(apis[0].pathTemplate, "smLobsApi/api/lob/Delete/:id");
    assert.deepEqual(apis[0].pathParams, [{ name: "id", kind: "argument", from: "id" }]);
    assert.equal(apis[0].id, "api:GET:smLobsApi/api/lob/Delete/:param", "identity stays name-independent");
  });

  await t.test("a relative path keeps its leading slash and gets NO base", () => {
    const { apis } = scanAngular({
      "src/s.service.ts": svc(`  a() { return this._http.get("/Login/api/Auth/Ping"); }`),
    });
    assert.equal(apis[0].pathTemplate, "/Login/api/Auth/Ping");
    assert.equal(apis[0].urlBase, null, "a page-origin path must not be given a base");
  });

  await t.test("query params are split off the path", () => {
    const { apis } = scanAngular({
      "src/s.service.ts": svc(
        `  a(LobId) { return this._http.get(this.baseUrl + "smLobsApi/api/lob/Get?LobId=" + LobId); }`,
      ),
    });
    assert.equal(apis[0].pathTemplate, "smLobsApi/api/lob/Get");
    assert.deepEqual(apis[0].query, ["LobId"]);
  });

  await t.test("an unfoldable URL is a DECLARED gap, never a row", () => {
    const { apis, diagnostics } = scanAngular({
      "src/s.service.ts": svc(
        `  a(cfg) { return this._http.post(this.baseUrl + cfg.mapAPIURL, {}); }
  b(u) { return this._http.get(u); }`,
      ),
    });
    // `this.baseUrl + cfg.mapAPIURL` folds its base then hits a non-literal, so
    // it yields `:param` rather than a gap; the opaque `u` is the real gap.
    assert.ok(
      diagnostics.some((d) => d.code === "NG_URL_UNRESOLVED"),
      "an opaque URL must be recorded, not silently dropped",
    );
    for (const a of apis)
      assert.doesNotMatch(a.pathTemplate, /cfg\.|\bu\b/, "no source text may leak into a path");
  });

  await t.test("commented-out calls produce no rows", () => {
    // 86 of this app's 303 grep-visible calls are commented out, including a
    // 42-line block comment holding six complete methods.
    const { apis } = scanAngular({
      "src/s.service.ts": svc(`
  a() { return this._http.get(this.baseUrl + "smX/api/C/Live"); }
  // b() { return this._http.post(this.baseUrl + "smX/api/C/LineComment", {}); }
  /*
  c() { return this._http.post(this.baseUrl + "smX/api/C/BlockComment", {}); }
  */`),
    });
    assert.deepEqual(apis.map((a) => a.pathTemplate), ["smX/api/C/Live"]);
  });

  await t.test("`issued by` names the service method", () => {
    const { apis } = scanAngular({
      "src/s.service.ts": svc(
        `  getAllLifeCycleLogs(p) { return this._http.post(this.baseUrl + "smX/api/C/A", p); }`,
      ),
    });
    assert.equal(apis[0].ownerFn, "getAllLifeCycleLogs");
  });

  await t.test("onMount is false — React's useEffect cannot apply here", () => {
    const { apis } = scanAngular({
      "src/s.service.ts": svc(`  a() { return this._http.get(this.baseUrl + "smX/api/C/A"); }`),
    });
    assert.equal(apis[0].onMount, false);
  });

  await t.test("a service is classified api-client, never hooks or store", () => {
    const { modules } = scanAngular({
      "src/s.service.ts": svc(`  a() { return this._http.get(this.baseUrl + "smX/api/C/A"); }`),
    });
    const m = modules.find((x) => x.file.endsWith("s.service.ts"));
    assert.ok(m);
    assert.equal(m.kind, "api-client");
  });

  await t.test("inherited BaseService wrappers are requests, with the wrapper's base", () => {
    const { apis, modules } = scanAngular({ ...BASE, "src/http/rotate.service.ts": rotate });
    const byPath = new Map(apis.map((a) => [a.pathTemplate, a]));
    const post = byPath.get("/rotate/api/rotate/GetXwdRotation");
    assert.ok(post, `got ${[...byPath.keys()].join(", ") || "no rows"}`);
    assert.equal(post.method, "POST");
    assert.equal(post.urlBase, "GlobalConstants.WebApiUrl");
    assert.equal(post.ownerFn, "getRotates");
    assert.ok(post.file.endsWith("rotate.service.ts"), "the row belongs to the caller, not the base");
    assert.equal(byPath.get("/rotate/api/rotate/GetHistory")?.method, "GET");
    assert.equal(byPath.get("/rotate/api/rotate/Update")?.method, "PUT");
    assert.equal(byPath.get("/rotate/api/rotate/Remove/:id")?.method, "DELETE");
    assert.equal(apis.length, 4, "the wrapper's own pass-through call must not emit a row");
    assert.equal(modules.find((m) => m.file.endsWith("rotate.service.ts"))?.kind, "api-client");
  });

  await t.test("a static-constant base folds like an environment base", () => {
    const { apis } = scanAngular({
      "src/models/GlobalConstants.ts": BASE["src/models/GlobalConstants.ts"],
      "src/s.service.ts": `
import { HttpClient } from "@angular/common/http";
import { GlobalConstants } from "./models/GlobalConstants";
export class S {
  constructor(private http: HttpClient) {}
  a() { return this.http.post(GlobalConstants.WebApiUrl + "/Login/api/Logout", {}); }
  b() { return this.http.get(\`\${GlobalConstants.WebApiUrl}/reports/api/Names\`); }
}
`,
    });
    const byPath = new Map(apis.map((a) => [a.pathTemplate, a]));
    assert.equal(byPath.get("/Login/api/Logout")?.urlBase, "GlobalConstants.WebApiUrl");
    assert.equal(byPath.get("/reports/api/Names")?.urlBase, "GlobalConstants.WebApiUrl");
  });

  await t.test("a method the class declares itself shadows the inherited wrapper", () => {
    const { apis } = scanAngular({
      ...BASE,
      "src/http/local.service.ts": `
import { Injectable } from "@angular/core";
import { BaseService } from "./base.service";
@Injectable()
export class LocalService extends BaseService {
  post(key: string, v: any) { localStorage.setItem(key, v); }
  save(v: any) { return this.post("/x/api/Save", v); }
}
`,
    });
    assert.equal(apis.length, 0);
  });

  await t.test("an ambiguous parent name is not resolved", () => {
    const { apis } = scanAngular({
      ...BASE,
      "src/other/base.service.ts": `export class BaseService { protected post(u: any, d: any) { return null; } }`,
      "src/http/rotate.service.ts": rotate,
    });
    assert.equal(apis.length, 0, "two classes named BaseService — neither may be guessed");
  });

  await t.test("a class export states its public methods with their parameters", () => {
    const { modules } = scanAngular({
      "src/lob.service.ts": `
import { HttpClient } from "@angular/common/http";
import { MatSnackBar } from "@angular/material/snack-bar";
export class LobService {
  constructor(private http: HttpClient, public snack: MatSnackBar) {}
  getAssetsForVendor(lobId: number, vendor: string, page?: number) { return null; }
  refresh = (force: boolean) => null;
  static fromId(id: string) { return null; }
  private helper(x: number) { return x; }
  protected guard(y: string) { return y; }
}
`,
    });
    const e = modules.find((m) => m.file.endsWith("lob.service.ts"))?.exports?.find(
      (x) => x.name === "LobService",
    );
    assert.ok(e, "the class must be an export");
    const byName = new Map((e.members ?? []).map((m) => [m.name, m]));
    assert.deepEqual([...byName.keys()], ["fromId", "getAssetsForVendor", "refresh"],
      "public methods only — private and protected are not the tested surface");
    assert.deepEqual(
      byName.get("getAssetsForVendor")?.params?.map((p) => [p.name, p.type, p.optional]),
      [["lobId", "number", false], ["vendor", "string", false], ["page", "number", true]],
    );
    assert.equal(byName.get("refresh")?.params?.[0]?.type, "boolean", "arrow-property methods count");
    assert.equal(byName.get("fromId")?.static, true);
    assert.deepEqual(
      e.constructorParams?.map((p) => p.type),
      ["HttpClient", "MatSnackBar"],
      "the injected dependencies come from the constructor, not the imports",
    );
  });

  await t.test("a subclass states its own methods, not the base's protected wrappers", () => {
    const { modules } = scanAngular({ ...BASE, "src/http/rotate.service.ts": rotate });
    const e = modules.find((m) => m.file.endsWith("rotate.service.ts"))?.exports?.[0];
    assert.deepEqual(e?.members?.map((m) => m.name), ["getRotates", "history", "remove", "update"]);
    assert.deepEqual(e?.members?.find((m) => m.name === "remove")?.params?.map((p) => p.type), ["string"]);
    assert.deepEqual(e?.constructorParams?.map((p) => p.type), ["HttpClient"]);
  });

  await t.test("a class with no constructor states the one it inherits", () => {
    const { modules } = scanAngular({
      ...BASE,
      "src/http/policy.service.ts": `
import { Injectable } from "@angular/core";
import { BaseService } from "./base.service";
@Injectable({ providedIn: "root" })
export class PolicyHttpService extends BaseService {
  getAssetsForVendor(lobId: number, vendor: number) {
    return this.get("/xwdapi/api/Policy/Assets?lobId=" + lobId, BaseService.httpOptions);
  }
}
`,
      "src/orphan.service.ts": `
import { Unknown } from "some-lib";
export class Orphan extends Unknown { run() { return 1; } }
`,
      "src/plain.service.ts": `export class Plain { run() { return 1; } }`,
    });
    const exp = (f: string) => modules.find((m) => m.file.endsWith(f))?.exports?.[0];
    const policy = exp("policy.service.ts");
    assert.deepEqual(policy?.constructorParams?.map((p) => p.type), ["HttpClient"],
      "built with BaseService's constructor — NOT 'takes no parameters'");
    assert.equal(policy?.constructorFrom, "BaseService");
    assert.equal(exp("orphan.service.ts")?.constructorParams, null,
      "an unresolvable parent leaves the constructor UNSTATED, never empty");
    assert.deepEqual(exp("plain.service.ts")?.constructorParams, [], "no parent, no constructor: genuinely none");
  });

  /** A BaseService subclass holding `body`, reduced from ArconPasswordApp. */
  const sub = (body: string, extra = "") => ({
    ...BASE,
    "src/models/Vault.ts": `
export class VaultConfig {
  ServiceId: any;
  HostName: string;
  AllowRotate?: boolean;
  private secret: string;
  static empty: VaultConfig;
  fromObject(obj: Object) { Object.assign(this, obj); }
}
`,
    "src/http/x.service.ts": `
import { Injectable } from "@angular/core";
import { BaseService } from "./base.service";
import { GlobalConstants } from "../models/GlobalConstants";
import { VaultConfig } from "../models/Vault";
${extra}
@Injectable({ providedIn: "root" })
export class XHttpService extends BaseService {
  private apiUrl: string = "/xwdapi/api/X/";
${body}
}
`,
  });
  const rowsOf = (files: Record<string, string>) => {
    const { apis } = scanAngular(files);
    return new Map(apis.map((a) => [a.ownerFn, a]));
  };

  await t.test("every placeholder is named after its argument, path and query alike", () => {
    const rows = rowsOf(
      sub(`  getLabels(tagId: number, environmentId: number, secretId: number) {
    return this.get(this.apiUrl + "labels/" + tagId + "/" + environmentId + "?secretId=" + secretId, BaseService.httpOptions);
  }`),
    );
    const a = rows.get("getLabels")!;
    assert.equal(a.pathTemplate, "/xwdapi/api/X/labels/:tagId/:environmentId");
    assert.deepEqual(a.pathParams?.map((p) => [p.name, p.kind, p.from]), [
      ["tagId", "argument", "tagId"],
      ["environmentId", "argument", "environmentId"],
    ]);
    assert.deepEqual(a.queryParams, [
      { name: "secretId", kind: "argument", from: "secretId", conditional: false },
    ]);
    assert.equal(a.queryComplete, true);
  });

  await t.test("a query string built from optional arguments is conditional, not a path segment", () => {
    const rows = rowsOf(
      sub(`  getPromotions(branchId?: number, tagId?: number) {
    const params: string[] = [];
    if (branchId) params.push("branchId=" + branchId);
    if (tagId) params.push("tagId=" + tagId);
    const query = params.length ? "?" + params.join("&") : "";
    return this.get(this.apiUrl + "getPromotions" + query, BaseService.httpOptions);
  }
  getLobNhis(lobId: number, platform?: number) {
    const params: string[] = [];
    if (platform) params.push("platform=" + platform);
    const query = params.length ? "?" + params.join("&") : "";
    return this.get(this.apiUrl + "getLobNhis/" + lobId + query, BaseService.httpOptions);
  }`),
    );
    const p = rows.get("getPromotions")!;
    assert.equal(p.pathTemplate, "/xwdapi/api/X/getPromotions", "no `:param` glued onto the path");
    assert.deepEqual(p.queryParams?.map((q) => [q.name, q.from, q.when]), [
      ["branchId", "branchId", "branchId"],
      ["tagId", "tagId", "tagId"],
    ], "each pushed item states its OWN guard — `params.length` is implied, not a rule");
    const n = rows.get("getLobNhis")!;
    assert.equal(n.pathTemplate, "/xwdapi/api/X/getLobNhis/:lobId");
    assert.deepEqual(n.queryParams?.map((q) => [q.name, q.when]), [["platform", "platform"]]);
  });

  await t.test("a URL assembled in a local variable is recovered, with its conditional tail", () => {
    const { apis, diagnostics } = scanAngular(
      sub(`  checkSecretNameAvailable(lobId: number, name: string, projectId?: number) {
    let url = this.apiUrl + "checkSecretNameAvailable/" + lobId + "/" + encodeURIComponent(name);
    const params: string[] = [];
    if (projectId) {
      params.push("projectId=" + projectId);
    }
    if (params.length) {
      url += "?" + params.join("&");
    }
    return this.get(url, BaseService.httpOptions);
  }
  getAllAccessPolicies(lobId: number, pageNumber?: number, pageSize?: number) {
    let url = this.apiUrl + "getAllAccessPolicies?lobId=" + lobId;
    if (pageNumber != null && pageSize != null) {
      url += "&pageNumber=" + pageNumber + "&pageSize=" + pageSize;
    }
    return this.get(url, BaseService.httpOptions);
  }`),
    );
    assert.equal(diagnostics.filter((d) => d.code === "NG_URL_UNRESOLVED").length, 0);
    const rows = new Map(apis.map((a) => [a.ownerFn, a]));
    const c = rows.get("checkSecretNameAvailable")!;
    assert.equal(c.pathTemplate, "/xwdapi/api/X/checkSecretNameAvailable/:lobId/:name");
    assert.equal(c.pathParams?.[1].encoded, true, "encodeURIComponent is stated");
    assert.deepEqual(c.queryParams?.map((q) => [q.name, q.when]), [["projectId", "projectId"]]);
    const g = rows.get("getAllAccessPolicies")!;
    assert.equal(g.pathTemplate, "/xwdapi/api/X/getAllAccessPolicies");
    // The paging rule is ONE condition over both arguments: both or neither.
    // "each sent when set" would let a test pass for `pageNumber` alone.
    assert.deepEqual(g.queryParams?.map((q) => [q.name, q.from, q.conditional, q.when]), [
      ["lobId", "lobId", false, undefined],
      ["pageNumber", "pageNumber", true, "pageNumber != null && pageSize != null"],
      ["pageSize", "pageSize", true, "pageNumber != null && pageSize != null"],
    ]);
  });

  await t.test("the stated condition is the source's own — else branches and ternaries included", () => {
    const rows = rowsOf(
      sub(`  list(all: boolean, id?: number) {
    let url = this.apiUrl + "List";
    if (all) { url += "?scope=all"; } else { url += "?scope=one"; }
    url += id !== undefined ? "&id=" + id : "";
    return this.get(url, BaseService.httpOptions);
  }`),
    );
    assert.deepEqual(rows.get("list")?.queryParams?.map((q) => [q.name, q.from, q.when]), [
      ["scope", "all", "all"],
      ["scope", "one", "!(all)"],
      ["id", "id", "id !== undefined"],
    ]);
  });

  await t.test("a segment that is not an argument states where its value comes from", () => {
    const rows = rowsOf(
      sub("  getVaultConfigs() { return this.get(`${this.apiUrl}GetVaultConfig/${GlobalConstants.moduleCode}`, BaseService.httpOptions); }"),
    );
    const a = rows.get("getVaultConfigs")!;
    assert.equal(a.pathTemplate, "/xwdapi/api/X/GetVaultConfig/:moduleCode");
    assert.deepEqual(a.pathParams, [
      { name: "moduleCode", kind: "constant", from: "GlobalConstants.moduleCode" },
    ]);
  });

  await t.test("the query list says when it is complete and when it is not", () => {
    const rows = rowsOf(
      sub(`  plain() { return this.get(this.apiUrl + "Plain", BaseService.httpOptions); }
  opaque(qs: string) { return this.get(this.apiUrl + "Opaque" + this.suffix(qs), BaseService.httpOptions); }
  private suffix(q: string) { return q; }`),
    );
    assert.equal(rows.get("plain")?.queryComplete, true, "none sent");
    assert.equal(rows.get("opaque")?.queryComplete, false, "not recorded — an opaque tail may carry one");
  });

  await t.test("a POST states which argument is the body, and that body's shape", () => {
    const rows = rowsOf(
      sub(`  save(payload: VaultConfig) { return this.post(this.apiUrl + "Save", payload, BaseService.httpOptions); }
  ping() { return this.post(this.apiUrl + "Ping", {}, BaseService.httpOptions); }
  load(id: number) { return this.get(this.apiUrl + "Load/" + id, BaseService.httpOptions); }`),
    );
    const s = rows.get("save")!.bodyShape!;
    assert.equal(s.kind, "argument");
    assert.equal(s.param, "payload");
    assert.equal(s.type, "VaultConfig");
    assert.deepEqual(s.members?.map((m) => [m.name, m.optional]), [
      ["ServiceId", false],
      ["HostName", false],
      ["AllowRotate", true],
    ], "a model CLASS expands to its public fields, across files");
    assert.deepEqual(rows.get("ping")!.bodyShape, { kind: "expression", expr: "{}" });
    const nested = rowsOf(
      sub(
        `  create(payload: CreatePayload) { return this.post(this.apiUrl + "Create", payload, BaseService.httpOptions); }`,
        `export interface Destination { kind: "email" | "slack"; target: string; }
export interface CreatePayload { title: string; destination: Destination; }`,
      ),
    ).get("create")!.bodyShape!;
    assert.deepEqual(nested.nested, [
      {
        type: "Destination",
        members: [
          { name: "kind", type: `"email" | "slack"`, optional: false },
          { name: "target", type: "string", optional: false },
        ],
      },
    ], "a field's named type is expanded one level further");
    assert.equal(rows.get("load")!.bodyShape, undefined, "a GET carries no body");
  });

  await t.test("every member states what it returns, where that is certain", () => {
    const { modules } = scanAngular(
      sub(`  load(id: number) { return this.get(this.apiUrl + "Load/" + id, BaseService.httpOptions).pipe(); }
  async later() { return 1; }
  reset() { this.x = 0; }
  typed(): string[] { return []; }
  unsure() { return this.load(1) ? 1 : 2; }
  x = 0;`),
    );
    const e = modules.find((m) => m.file.endsWith("x.service.ts"))?.exports?.[0];
    const r = new Map((e?.members ?? []).map((m) => [m.name, m.returns]));
    assert.equal(r.get("load"), "Observable");
    assert.equal(r.get("later"), "Promise");
    assert.equal(r.get("reset"), "void");
    assert.equal(r.get("typed"), "string[]");
    assert.equal(r.get("unsure"), undefined, "not certain — not stated");
  });

  await t.test("a private rule counts only when a public method reaches it and the throw escapes", () => {
    const { modules } = scanAngular({
      "src/rsa.service.ts": `
export class RsaService {
  public generateAESKey() { return this.encryptSymmetricKey("k"); }
  private encryptSymmetricKey(key: string) {
    try {
      const encryptedKey = key.length ? key : null;
      if (!encryptedKey) throw new Error("Encryption failed.");
      return encryptedKey;
    } catch (error) { return ""; }
  }
}
`,
      "src/gov.service.ts": `
export class GovService {
  getUsers(r: any) { return this.targetListResult(r); }
  getRoles(r: any) { return this.wrap(r); }
  private wrap(r: any) { return this.targetListResult(r); }
  private targetListResult(response: any): string[] {
    const errorMessages = response?.["EData"] || response?.["eData"] || response?.["ErrorMessages"] || response?.["errorMessages"] || [];
    if (Array.isArray(errorMessages) && errorMessages.length) { throw { error: { EData: errorMessages } }; }
    return response?.["Result"] || [];
  }
}
`,
    });
    const rsa = modules.find((m) => m.file.endsWith("rsa.service.ts"))!;
    assert.equal(rsa.policyRules?.[0]?.caught, true, "its own catch swallows the throw");
    assert.equal(rsa.oracle, "none", "a swallowed private rule is not an oracle");
    const gov = modules.find((m) => m.file.endsWith("gov.service.ts"))!;
    const rule = gov.policyRules?.[0];
    assert.deepEqual(rule?.calledBy, ["getRoles", "getUsers"], "reached directly and through a private helper");
    assert.match(rule?.reads?.[0]?.from ?? "", /\["errorMessages"\] \|\| \[\]$/, "reads is never cut off");
    assert.equal(gov.oracle, "derivable");
  });

  await t.test("a non-HTTP injectable is not an api-client", () => {
    const { modules } = scanAngular({
      "src/state.service.ts": `
import { Injectable } from "@angular/core";
import { BehaviorSubject } from "rxjs";
@Injectable()
export class StateService { readonly open = new BehaviorSubject<boolean>(false); }
`,
    });
    const m = modules.find((x) => x.file.endsWith("state.service.ts"));
    assert.ok(m);
    assert.notEqual(m.kind, "api-client");
    assert.notEqual(m.kind, "store", "`store` is a React kind and must not be emitted here");
    assert.notEqual(m.kind, "hooks");
  });
});

// ===========================================================================
// Route linking — lazy `loadChildren`, and components rendered inside a
// routed component.
//
// Both gaps had the same shape and the same consequence: the graph carried the
// URL and it carried the screen, and nothing joined them, so `postprocess`
// found every element under them unreachable and the backlog reported them as
// `no-route`. Against the reference app that was 131 of 138 targets.
//
// These fixtures are reduced from `ArconPasswordApp` @ `Dev_10.12.001_MIM_AI`,
// whose /secrets, /secret-vault, /projects, /secret-policy and /secret-compare
// are each an empty-path child behind a `loadChildren`.
// ===========================================================================

/** The full graph, for the route and edge assertions the api helper cannot make. */
function graphOf(files: Record<string, string>): {
  routes: RouteNode[];
  components: ComponentNode[];
  edges: Edge[];
  elements: ElementNode[];
  route: (url: string) => RouteNode | undefined;
  rendersTo: (name: string) => Edge[];
} {
  // UNDER THE KIT, not in os.tmpdir(). `parseNgTemplate` resolves
  // @angular/compiler with `createRequire` from the fixture root, which walks UP
  // the directory chain — from a system temp dir it finds nothing, every
  // template silently fails to parse, and a test asserting on elements would
  // pass vacuously against a graph with none. Here it reaches the kit's own
  // devDependency copy.
  const kitRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const fixtures = path.join(kitRoot, ".tmp-fixtures");
  fs.mkdirSync(fixtures, { recursive: true });
  const root = fs.mkdtempSync(path.join(fixtures, "ng-route-"));
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body, "utf8");
  }
  const out = new Scanner({
    root,
    appName: "fixture",
    srcDirs: ["src"],
    aliases: { src: "src" },
    baseUrl: null,
    basename: null,
    exclude: [],
    stack: "angular",
  }).run() as unknown as { nodes: GraphNode[]; edges: Edge[] };
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    /* a leaked temp dir must never fail a test */
  }
  const nodes = out.nodes ?? [];
  const components = nodes.filter((n): n is ComponentNode => n.type === "component");
  const idOf = (name: string) => components.find((c) => c.name === name)?.id;
  return {
    routes: nodes.filter((n): n is RouteNode => n.type === "route"),
    components,
    edges: out.edges ?? [],
    elements: nodes.filter((n): n is ElementNode => n.type === "element"),
    route: (url) => nodes.find((n): n is RouteNode => n.type === "route" && n.path === url),
    rendersTo: (name) =>
      (out.edges ?? []).filter((e) => e.type === "RENDERS" && e.to === idOf(name)),
  };
}

/** A feature module that reaches its routes through a sibling routing module. */
const featureModule = (cls: string, routing: string) => `
import { NgModule } from "@angular/core";
import { CommonModule } from "@angular/common";
import { ${routing} } from "./${routing.replace(/Module$/, "").replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase()}.module";
@NgModule({ imports: [CommonModule, ${routing}] })
export class ${cls} {}
`;

const page = (cls: string, selector: string, template = "<div>page</div>") => `
import { Component } from "@angular/core";
@Component({ selector: "${selector}", template: \`${template}\` })
export class ${cls} {}
`;

test("angular lazy routes resolve the component on their empty-path child", async (t) => {
  await t.test("the function form — `() => import(...).then(m => m.XModule)`", () => {
    const g = graphOf({
      "src/app/app-routing.module.ts": `
import { NgModule } from "@angular/core";
import { RouterModule, Routes } from "@angular/router";
const routes: Routes = [
  {
    path: "secrets",
    loadChildren: () => import("./secrets/secrets.module").then(m => m.SecretsModule),
    canActivate: [AuthGuard],
  },
];
@NgModule({ imports: [RouterModule.forRoot(routes)] })
export class AppRoutingModule {}
`,
      "src/app/secrets/secrets.module.ts": featureModule("SecretsModule", "SecretsRoutingModule"),
      "src/app/secrets/secrets-routing.module.ts": `
import { NgModule } from "@angular/core";
import { RouterModule, Routes } from "@angular/router";
import { SecretsPageComponent } from "./secrets-page.component";
const routes: Routes = [
  { path: "", component: SecretsPageComponent, canActivate: [FeatureGuard] },
];
@NgModule({ imports: [RouterModule.forChild(routes)] })
export class SecretsRoutingModule {}
`,
      "src/app/secrets/secrets-page.component.ts": page("SecretsPageComponent", "app-secrets-page"),
    });

    const r = g.route("/secrets");
    assert.ok(r, "the lazy parent still produces a route");
    assert.equal(
      r.componentName,
      "SecretsPageComponent",
      "the empty-path child's component is what /secrets renders",
    );
    const comp = g.components.find((c) => c.name === "SecretsPageComponent")!;
    assert.ok(
      g.edges.some((e) => e.type === "ROUTE_RENDERS" && e.from === r.id && e.to === comp.id),
      "ROUTE_RENDERS is what makes the elements under it reachable",
    );
    assert.deepEqual(
      [...r.guards].sort(),
      ["AuthGuard", "FeatureGuard"],
      "a guard on the parent and one on the child both apply",
    );
  });

  await t.test("the string form — `'./x.module#XModule'`", () => {
    const g = graphOf({
      "src/app/app-routing.module.ts": `
import { NgModule } from "@angular/core";
import { RouterModule, Routes } from "@angular/router";
const routes: Routes = [
  { path: "projects", loadChildren: "./projects/projects.module#ProjectsModule" },
];
@NgModule({ imports: [RouterModule.forRoot(routes)] })
export class AppRoutingModule {}
`,
      "src/app/projects/projects.module.ts": featureModule("ProjectsModule", "ProjectsRoutingModule"),
      "src/app/projects/projects-routing.module.ts": `
import { NgModule } from "@angular/core";
import { RouterModule, Routes } from "@angular/router";
import { ProjectsPageComponent } from "./projects-page.component";
const routes: Routes = [{ path: "", component: ProjectsPageComponent }];
@NgModule({ imports: [RouterModule.forChild(routes)] })
export class ProjectsRoutingModule {}
`,
      "src/app/projects/projects-page.component.ts": page("ProjectsPageComponent", "app-projects-page"),
    });
    const r = g.route("/projects");
    assert.equal(r?.componentName, "ProjectsPageComponent");
    assert.equal(
      g.edges.filter((e) => e.type === "ROUTE_RENDERS" && e.from === r!.id).length,
      1,
      "exactly one ROUTE_RENDERS — the upgrade must not double-link",
    );
  });

  await t.test("an empty path that redirects lands on the route it redirects to", () => {
    const g = graphOf({
      "src/app/app-routing.module.ts": `
import { NgModule } from "@angular/core";
import { RouterModule, Routes } from "@angular/router";
const routes: Routes = [
  { path: "secret-vault", loadChildren: () => import("./vault/vault.module").then(m => m.VaultModule) },
];
@NgModule({ imports: [RouterModule.forRoot(routes)] })
export class AppRoutingModule {}
`,
      "src/app/vault/vault.module.ts": featureModule("VaultModule", "VaultRoutingModule"),
      "src/app/vault/vault-routing.module.ts": `
import { NgModule } from "@angular/core";
import { RouterModule, Routes } from "@angular/router";
import { VaultListComponent } from "./vault-list.component";
const routes: Routes = [
  { path: "", redirectTo: "list", pathMatch: "full" },
  { path: "list", component: VaultListComponent, canActivate: [VaultGuard] },
];
@NgModule({ imports: [RouterModule.forChild(routes)] })
export class VaultRoutingModule {}
`,
      "src/app/vault/vault-list.component.ts": page("VaultListComponent", "app-vault-list"),
    });
    const r = g.route("/secret-vault");
    assert.equal(
      r?.componentName,
      "VaultListComponent",
      "navigating to /secret-vault lands on the redirect target, so that is what it renders",
    );
    assert.ok(r?.guards.includes("VaultGuard"), "the target's guard is met on arrival");
    assert.equal(
      g.route("/secret-vault/list")?.componentName,
      "VaultListComponent",
      "the target keeps its own URL as well",
    );
  });

  await t.test("nested lazy modules compose their URLs and resolve at each level", () => {
    const g = graphOf({
      "src/app/app-routing.module.ts": `
import { NgModule } from "@angular/core";
import { RouterModule, Routes } from "@angular/router";
const routes: Routes = [
  { path: "secret-policy", loadChildren: () => import("./policy/policy.module").then(m => m.PolicyModule) },
];
@NgModule({ imports: [RouterModule.forRoot(routes)] })
export class AppRoutingModule {}
`,
      "src/app/policy/policy.module.ts": featureModule("PolicyModule", "PolicyRoutingModule"),
      "src/app/policy/policy-routing.module.ts": `
import { NgModule } from "@angular/core";
import { RouterModule, Routes } from "@angular/router";
import { PolicyPageComponent } from "./policy-page.component";
const routes: Routes = [
  { path: "", component: PolicyPageComponent },
  { path: "advanced", loadChildren: () => import("./advanced/advanced.module").then(m => m.AdvancedModule) },
];
@NgModule({ imports: [RouterModule.forChild(routes)] })
export class PolicyRoutingModule {}
`,
      "src/app/policy/policy-page.component.ts": page("PolicyPageComponent", "app-policy-page"),
      "src/app/policy/advanced/advanced.module.ts": featureModule("AdvancedModule", "AdvancedRoutingModule"),
      "src/app/policy/advanced/advanced-routing.module.ts": `
import { NgModule } from "@angular/core";
import { RouterModule, Routes } from "@angular/router";
import { AdvancedPageComponent } from "./advanced-page.component";
const routes: Routes = [{ path: "", component: AdvancedPageComponent }];
@NgModule({ imports: [RouterModule.forChild(routes)] })
export class AdvancedRoutingModule {}
`,
      "src/app/policy/advanced/advanced-page.component.ts": page("AdvancedPageComponent", "app-advanced-page"),
    });
    assert.equal(g.route("/secret-policy")?.componentName, "PolicyPageComponent");
    assert.equal(
      g.route("/secret-policy/advanced")?.componentName,
      "AdvancedPageComponent",
      "a lazy module inside a lazy module resolves too, with its URL composed through both",
    );
  });

  await t.test("a route that names its own component is never overwritten by a child", () => {
    const g = graphOf({
      "src/app/app-routing.module.ts": `
import { NgModule } from "@angular/core";
import { RouterModule, Routes } from "@angular/router";
import { ShellComponent } from "./shell.component";
const routes: Routes = [
  {
    path: "reports",
    component: ShellComponent,
    loadChildren: () => import("./reports/reports.module").then(m => m.ReportsModule),
  },
];
@NgModule({ imports: [RouterModule.forRoot(routes)] })
export class AppRoutingModule {}
`,
      "src/app/shell.component.ts": page("ShellComponent", "app-shell"),
      "src/app/reports/reports.module.ts": featureModule("ReportsModule", "ReportsRoutingModule"),
      "src/app/reports/reports-routing.module.ts": `
import { NgModule } from "@angular/core";
import { RouterModule, Routes } from "@angular/router";
import { ReportsInnerComponent } from "./reports-inner.component";
const routes: Routes = [{ path: "", component: ReportsInnerComponent }];
@NgModule({ imports: [RouterModule.forChild(routes)] })
export class ReportsRoutingModule {}
`,
      "src/app/reports/reports-inner.component.ts": page("ReportsInnerComponent", "app-reports-inner"),
    });
    assert.equal(
      g.route("/reports")?.componentName,
      "ShellComponent",
      "the first declaration of a URL owns it; the upgrade only ever fills a blank",
    );
  });
});

test("angular components rendered inside a routed component get an edge", async (t) => {
  await t.test("a selector used plainly is reached always", () => {
    const g = graphOf({
      "src/app/parent.component.ts": `
import { Component } from "@angular/core";
@Component({ selector: "app-parent", template: \`<app-child></app-child>\` })
export class ParentComponent {}
`,
      "src/app/child.component.ts": page("ChildComponent", "app-child"),
    });
    const edges = g.rendersTo("ChildComponent");
    assert.equal(edges.length, 1, "one RENDERS edge from the parent");
    assert.equal(edges[0]?.meta?.["reach"], "always");
  });

  await t.test("a selector behind *ngIf carries the condition verbatim", () => {
    const g = graphOf({
      "src/app/secrets-page.component.ts": `
import { Component } from "@angular/core";
@Component({
  selector: "app-secrets-page",
  template: \`
    <div *ngIf="showCreateForm">
      <app-create-secret></app-create-secret>
    </div>\`,
})
export class SecretsPageComponent {}
`,
      "src/app/create-secret.component.ts": page("CreateSecretComponent", "app-create-secret"),
    });
    const e = g.rendersTo("CreateSecretComponent")[0];
    assert.ok(e, "a child inside *ngIf is still rendered by its parent");
    assert.equal(e.meta?.["reach"], "conditional");
    assert.equal(
      e.meta?.["condition"],
      "showCreateForm",
      "the app's own expression, so a tester can search for what sets it",
    );
  });

  await t.test("*ngIf on an ng-container or ng-template reaches the child inside it", () => {
    const g = graphOf({
      "src/app/host.component.ts": `
import { Component } from "@angular/core";
@Component({
  selector: "app-host",
  template: \`
    <ng-container *ngIf="tab === 'detail'">
      <app-secret-detail></app-secret-detail>
    </ng-container>\`,
})
export class HostComponent {}
`,
      "src/app/secret-detail.component.ts": page("SecretDetailComponent", "app-secret-detail"),
    });
    const e = g.rendersTo("SecretDetailComponent")[0];
    assert.ok(e, "an ng-container wrapper does not hide the child");
    assert.equal(e.meta?.["reach"], "conditional");
    assert.match(String(e.meta?.["condition"]), /tab === 'detail'/);
  });

  await t.test("nested *ngIf conditions are joined, because both must hold", () => {
    const g = graphOf({
      "src/app/host.component.ts": `
import { Component } from "@angular/core";
@Component({
  selector: "app-host",
  template: \`
    <div *ngIf="loaded">
      <section *ngIf="canEdit"><app-editor></app-editor></section>
    </div>\`,
})
export class HostComponent {}
`,
      "src/app/editor.component.ts": page("EditorComponent", "app-editor"),
    });
    const e = g.rendersTo("EditorComponent")[0];
    assert.equal(e?.meta?.["condition"], "loaded && canEdit");
  });

  await t.test("a tag that matches no component selector is not invented as a child", () => {
    const g = graphOf({
      "src/app/host.component.ts": `
import { Component } from "@angular/core";
@Component({ selector: "app-host", template: \`<mat-card><p-table></p-table></mat-card>\` })
export class HostComponent {}
`,
    });
    assert.equal(
      g.edges.filter((e) => e.type === "RENDERS").length,
      0,
      "a dash in a tag name is not evidence that it is one of this app's components",
    );
  });

  await t.test("MatDialog.open names the action, and the button that triggers it", () => {
    const g = graphOf({
      "src/app/list.component.ts": `
import { Component } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import { CreateSecretComponent } from "./create-secret.component";
@Component({
  selector: "app-list",
  template: \`<button (click)="openCreate()">New secret</button>\`,
})
export class ListComponent {
  constructor(private dialog: MatDialog) {}
  openCreate(): void {
    this.dialog.open(CreateSecretComponent, { width: "600px" });
  }
}
`,
      "src/app/create-secret.component.ts": page("CreateSecretComponent", "app-create-secret"),
    });
    const e = g.rendersTo("CreateSecretComponent")[0];
    assert.ok(e, "a dialog body is rendered by whoever opens it");
    assert.equal(e.meta?.["reach"], "action");
    assert.equal(e.meta?.["action"], "openCreate");

    const target = g.components.find((c) => c.name === "CreateSecretComponent")!;
    const opens = g.edges.filter((x) => x.type === "OPENS" && x.to === target.id);
    assert.equal(opens.length, 1, "the button is pinned, so the packet gets a click step");
    const btn = g.elements.find((el) => el.id === opens[0]!.from);
    assert.match(String(btn?.label), /New secret/);
  });

  await t.test("NgbModal.open resolves the same way", () => {
    const g = graphOf({
      "src/app/compare.component.ts": `
import { Component } from "@angular/core";
import { NgbModal } from "@ng-bootstrap/ng-bootstrap";
import { SecretCompareComponent } from "./secret-compare.component";
@Component({ selector: "app-compare-host", template: \`<div>host</div>\` })
export class CompareHostComponent {
  constructor(private readonly modal: NgbModal) {}
  compare(): void { this.modal.open(SecretCompareComponent); }
}
`,
      "src/app/secret-compare.component.ts": page("SecretCompareComponent", "app-secret-compare"),
    });
    const e = g.rendersTo("SecretCompareComponent")[0];
    assert.equal(e?.meta?.["reach"], "action");
    assert.equal(e?.meta?.["action"], "compare");
  });

  await t.test("`.open` on a receiver that is not a dialog service is left alone", () => {
    const g = graphOf({
      "src/app/menu.component.ts": `
import { Component } from "@angular/core";
import { MatMenuTrigger } from "@angular/material/menu";
import { SomePanelComponent } from "./some-panel.component";
@Component({ selector: "app-menu", template: \`<div>menu</div>\` })
export class MenuComponent {
  constructor(private trigger: MatMenuTrigger) {}
  show(): void { this.trigger.open(SomePanelComponent); }
}
`,
      "src/app/some-panel.component.ts": page("SomePanelComponent", "app-some-panel"),
    });
    assert.equal(
      g.rendersTo("SomePanelComponent").length,
      0,
      "matched by declared type, never by the spelling of `.open(`",
    );
  });

  await t.test("a dialog child inherits the URL of the route that opens it", () => {
    const g = graphOf({
      "src/app/app-routing.module.ts": `
import { NgModule } from "@angular/core";
import { RouterModule, Routes } from "@angular/router";
const routes: Routes = [
  { path: "secrets", loadChildren: () => import("./secrets/secrets.module").then(m => m.SecretsModule) },
];
@NgModule({ imports: [RouterModule.forRoot(routes)] })
export class AppRoutingModule {}
`,
      "src/app/secrets/secrets.module.ts": featureModule("SecretsModule", "SecretsRoutingModule"),
      "src/app/secrets/secrets-routing.module.ts": `
import { NgModule } from "@angular/core";
import { RouterModule, Routes } from "@angular/router";
import { SecretsPageComponent } from "./secrets-page.component";
const routes: Routes = [{ path: "", component: SecretsPageComponent }];
@NgModule({ imports: [RouterModule.forChild(routes)] })
export class SecretsRoutingModule {}
`,
      "src/app/secrets/secrets-page.component.ts": `
import { Component } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import { CreateSecretComponent } from "./create-secret.component";
@Component({
  selector: "app-secrets-page",
  template: \`<button (click)="add()">Add</button>\`,
})
export class SecretsPageComponent {
  constructor(private dialog: MatDialog) {}
  add(): void { this.dialog.open(CreateSecretComponent); }
}
`,
      "src/app/secrets/create-secret.component.ts": page(
        "CreateSecretComponent",
        "app-create-secret",
        "<button>Save</button>",
      ),
    });
    // The chain the backlog walks: route -> page -> dialog body.
    const route = g.route("/secrets")!;
    const pageComp = g.components.find((c) => c.name === "SecretsPageComponent")!;
    const dialog = g.components.find((c) => c.name === "CreateSecretComponent")!;
    assert.ok(
      g.edges.some((e) => e.type === "ROUTE_RENDERS" && e.from === route.id && e.to === pageComp.id),
      "the lazy route reaches the page",
    );
    assert.ok(
      g.edges.some((e) => e.type === "RENDERS" && e.from === pageComp.id && e.to === dialog.id),
      "and the page reaches the dialog, so /secrets is the dialog's starting URL",
    );
  });
});

test("an element's own *ngIf and *ngFor gate it, not only its wrappers'", () => {
  const g = graphOf({
    "src/app/detail.component.ts": `
import { Component } from "@angular/core";
@Component({
  selector: "app-detail",
  template: \`
    <div *ngIf="selected">
      <input *ngIf="editing" type="text" placeholder="Description" />
      <button *ngFor="let r of rows" type="button">Remove</button>
    </div>\`,
})
export class DetailComponent {}
`,
  });
  const input = g.elements.find((e) => e.tag === "input");
  const button = g.elements.find((e) => e.tag === "button");
  assert.ok(input && button, "both elements are modelled");
  assert.deepEqual(input.visibility.gates, ["ngIf:selected", "ngIf:editing"], "absent in view mode");
  assert.equal(button.visibility.repeated, true, "its own *ngFor repeats it");
});

test("an <a> without href or routerLink has no link role, so it is not located by role", () => {
  const g = graphOf({
    "src/app/env.component.ts": `
import { Component } from "@angular/core";
@Component({
  selector: "app-env",
  template: \`
    <a class="add-link" (click)="openCreateBranch()">+ Create Branch</a>
    <a href="/docs">Docs</a>
    <a routerLink="/secrets">Secrets</a>\`,
})
export class EnvComponent { openCreateBranch() {} }
`,
  });
  const byName = (n: string) => g.elements.find((e) => e.name.value === n);
  const plain = byName("+ Create Branch");
  assert.ok(plain, "the click-only anchor is modelled");
  assert.equal(plain.role, null, "no accessible role without href");
  // locators are built later, in postprocess: a role-less text name becomes getByText there.
  assert.equal(byName("Docs")?.role, "link");
  assert.equal(byName("Secrets")?.role, "link");
});

test("a plain tag with a (click) handler is modelled as a role-less clickable", () => {
  const g = graphOf({
    "src/app/rows.component.ts": `
import { Component } from "@angular/core";
@Component({
  selector: "app-rows",
  template: \`
    <div class="branch-row" *ngFor="let b of branches" (click)="open(b)">{{ b.name }}</div>
    <div class="static">Not clickable</div>\`,
})
export class RowsComponent { branches = []; open(b: unknown) {} }
`,
  });
  const rows = g.elements.filter((e) => e.tag === "div");
  assert.equal(rows.length, 1, "only the div with a click handler is modelled");
  assert.equal(rows[0]!.kind, "clickable");
  assert.equal(rows[0]!.role, null);
  assert.deepEqual(rows[0]!.actions, ["click"]);
  assert.equal(rows[0]!.visibility.repeated, true);
});

test("[hidden] gates its element and descendants; ngbDropdown menu items are gated by the menu", () => {
  const g = graphOf({
    "src/app/wizard.component.ts": `
import { Component } from "@angular/core";
@Component({
  selector: "app-wizard",
  template: \`
    <div [hidden]="step !== 2">
      <button type="button" (click)="addMeta()">Add Metadata</button>
    </div>
    <div ngbDropdown container="body">
      <button type="button" ngbDropdownToggle>More</button>
      <div ngbDropdownMenu>
        <button type="button" ngbDropdownItem (click)="generate()">Generate</button>
      </div>
    </div>\`,
})
export class WizardComponent { step = 1; addMeta() {} generate() {} }
`,
  });
  const add = g.elements.find((e) => e.tag === "button" && /Add Metadata/.test(JSON.stringify(e)));
  const gen = g.elements.find((e) => e.tag === "button" && /Generate/.test(JSON.stringify(e)));
  const more = g.elements.find((e) => e.tag === "button" && /More/.test(JSON.stringify(e)));
  assert.ok(add && gen && more, "all three buttons are modelled");
  assert.ok(add.visibility.gates.includes("ngIf:!(step !== 2)"), `hidden until step 2: ${add.visibility.gates}`);
  assert.ok(gen.visibility.gates.some((x) => /^ngTemplate:#dropdownMenu@L\d+$/.test(x)), `menu-gated: ${gen.visibility.gates}`);
  assert.ok(!more.visibility.gates.some((x) => x.startsWith("ngTemplate:#dropdownMenu")), "the toggle itself is not gated");
  assert.match(String((more.hints as { opensTemplate?: string }).opensTemplate), /^dropdownMenu@L\d+$/);
});
