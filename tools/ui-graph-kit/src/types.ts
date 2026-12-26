/**
 * UI Interaction Graph — schema.
 *
 * A graph of every *interactable* UI element in a React frontend, carrying
 * exactly the facts a Playwright test needs: how to locate it, how to reach it,
 * what it does, and what to assert afterwards.
 */

export type NodeType =
  | "app"
  | "route"
  | "component"
  | "element"
  | "api"
  | "guard"
  | "module";

export type EdgeType =
  | "ROUTE_RENDERS" // route      -> component
  | "RENDERS" // component -> component (child usage)
  | "CONTAINS" // component -> element
  | "OPENS" // element   -> component (overlay/dialog/sheet)
  | "TRIGGERS" // element   -> api
  | "FETCHES_ON_MOUNT" // component -> api
  | "NAVIGATES_TO" // element   -> route
  | "GUARDED_BY" // route     -> guard
  | "GATED_BY" // element   -> element (visibility depends on the other)
  | "SUBMITS" // element   -> element (control -> form)
  | "IMPORTS" // component|module -> module (meta.names = bound identifiers)
  | "BINDS_OUTPUTS"; // component -> component: one host tag's (output)="…" bindings, per usage (meta.outputs, meta.gates)

/** Playwright locator strategies, in the priority order the docs recommend. */
export type LocatorStrategy =
  | "getByTestId"
  | "getByRole"
  | "getByLabel"
  | "getByPlaceholder"
  | "getByText"
  | "getByTitle"
  | "getByAltText"
  | "css";

export interface LocatorCandidate {
  strategy: LocatorStrategy;
  /** Ready-to-paste Playwright expression, scoped where scoping is required. */
  expression: string;
  /** 0 (best) .. 7 (worst) — lower wins. */
  priority: number;
  /** False when the value comes from props/state and cannot be hardcoded. */
  stable: boolean;
  notes?: string;
}

export interface AccessibleName {
  value: string | null;
  /** Where the name came from — drives which getBy* can use it. */
  source:
    | "text"
    | "aria-label"
    | "aria-labelledby"
    | "label"
    | "placeholder"
    | "title"
    | "alt"
    | "value"
    | null;
  /** True when the name is interpolated (`{user.name}`) rather than literal. */
  dynamic: boolean;
  /**
   * The element also holds an icon-font child (`<i class="icon-…">`, `pi`,
   * `fa`, material-icons). Its glyph is CSS generated content, which browsers
   * INCLUDE in the accessible name (`" Projects"`), so an `exact: true`
   * name never matches at runtime. Locators allow a leading/trailing glyph.
   */
  iconDecorated?: boolean;
  /**
   * Child elements add more text after the own text (`My Projects <span>({{ n }})</span>`),
   * so the rendered name is "My Projects (8)". Locators match the fixed start only.
   */
  continues?: boolean;
  /**
   * The accessible name computed from EVERY descendant text node (accname
   * "name from content"), recorded when child elements contribute text to a
   * name-from-content role. `value`/`continues` stay the element's OWN text so
   * E2E locators keep matching its fixed start; a component row states the
   * whole name instead — `Review requests <span>{{ n }}</span>` renders
   * "Review requests 0", never the exact "Review requests".
   *
   * `dynamic` when any descendant interpolates something other than a
   * translate pipe on a literal key, or is rendered under a structural
   * condition; `expression` is the first such source.
   */
  content?: { value: string | null; dynamic: boolean; expression?: string; i18nKey?: string };
  /**
   * The translation key a `text` name was resolved from (`HOME.Save`), when it
   * was (C6). A TestBed without a loaded catalogue renders the KEY, not the
   * English — a component test must either load the real bundle or assert the
   * key, and it can do neither without being told which key it is.
   */
  i18nKey?: string;
  /** Raw expression when dynamic, or when the name is a closed literal set. */
  expression?: string;
  /**
   * The other literals a closed-set name can take — the in-flight label of a
   * `cond ? "Saving..." : "Save"` pair. `value` holds the resting branch, the
   * only one a test can address.
   */
  alternates?: string[];
  /**
   * Visible label text sitting next to the control. Present even when it is
   * NOT programmatically associated — in which case getByLabel cannot use it.
   */
  nearbyLabel?: string;
}

export interface ElementAttrs {
  testId?: string;
  id?: string;
  placeholder?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  explicitRole?: string;
  type?: string;
  name?: string;
  htmlFor?: string;
  title?: string;
  alt?: string;
  href?: string;
  to?: string;
  accept?: string;
  multiple?: boolean;
  className?: string;
}

export interface ElementStates {
  /** Source text of `disabled={...}` — the disabled state machine to test. */
  disabledWhen?: string;
  readOnlyWhen?: string;
  checkedWhen?: string;
  requiredWhen?: string;
  /** Text shown while the element's data is loading (`Loading roles...`). */
  loadingText?: string;
}

export interface Visibility {
  /** `cond &&` / ternary expressions that must be true for this to render. */
  gates: string[];
  /** Rendered inside a `.map()` — many instances, dynamic names. */
  repeated: boolean;
  iterVar?: string;
  /** Element only exists after its overlay/menu is opened. */
  behindOverlay: boolean;
}

export interface Scope {
  /** Ancestor container roles, outermost first: ['dialog','form']. */
  chain: string[];
  /** Rendered through a React portal (Radix) — do NOT scope to the parent DOM. */
  portal: boolean;
  /** Suggested scoping prefix, e.g. `page.getByRole('dialog')`. */
  container: string | null;
}

export interface Effects {
  /** Component node ids this element opens. */
  opens: string[];
  navigatesTo: string[];
  api: string[];
  toasts: { level: string; message: string; dynamic: boolean }[];
  storage: string[];
  /** Handler closes its own overlay (`onOpenChange(false)`). */
  closesOverlay: boolean;
  /**
   * Angular only (ng-effects.ts): component state the handler assigns, as
   * `prop = value` text, e.g. `showManageWidgets = true`. Followed through
   * `this.method()` calls up to a fixed depth.
   */
  sets?: string[];
  /**
   * Angular only: `*ngIf` gates in the same component this handler makes true,
   * with the elements behind each. Inferred from the handler's assignments,
   * not observed at runtime.
   */
  reveals?: { gate: string; elements: string[] }[];
  /** Angular only: gates this handler makes false, with the elements behind each. */
  hides?: { gate: string; elements: string[] }[];
  /** Angular only: injected service methods the handler calls, `Class.method`. */
  calls?: string[];
  /**
   * Angular only: component properties an early-exit guard in the handler
   * checks (`if (!this.name) { toast.error(…); return; }`) — the handler does
   * nothing useful until these are set. Inferred, not observed.
   */
  requires?: string[];
}

export interface Fragility {
  /** 0 = rock solid, 100 = will break next refactor. */
  score: number;
  reasons: string[];
}

export interface TestHints {
  needsTestId: boolean;
  suggestedTestId: string | null;
  /** Debounce/throttle in ms that a test must wait out before asserting. */
  debounceMs: number | null;
  /** Routes this element is reachable from, e.g. `/admin/users`. */
  routes: string[];
  /** Element ids to interact with, in order, to make this one reachable. */
  preconditionPath: string[];
  /** Human-readable version of `preconditionPath` — source-free (safe to hand to agents). */
  preconditionSteps: string[];
  /** `file:line` for each preconditionPath entry, parallel to preconditionSteps. */
  preconditionRefs: string[];
  /** An ngbDropdownToggle: the `ngTemplate:#<key>` dropdown menu it opens (ng-template.ts). */
  opensTemplate?: string;
  /**
   * Angular output bridge: this node is a shared child's element (e.g. the
   * `<app-modal>` Confirm) seen from one host usage, with the host's handler
   * and gates. It carries reach and effects only; it is never counted as a
   * DOM element of its own in coverage or turned into a coverage target.
   */
  bridgedFrom?: string;
  /** Text to wait to disappear before asserting (loading/skeleton). */
  settleOn: string[];
  /** Observable outcome copy from the owning component — assertion targets. */
  assertOn: { empty: string[]; error: string[] };
}

export interface BaseNode {
  id: string;
  type: NodeType;
  label: string;
  app: string;
  file?: string;
  line?: number;
}

export interface AppNode extends BaseNode {
  type: "app";
  root: string;
  baseUrl: string | null;
  /** Router basename — `/admin` here. Prefixes every route path. */
  basename: string | null;
  framework: string;
  /**
   * tsconfig `paths` aliases as the scanner resolved them: alias → root-relative
   * dir (`{ "@": "client" }`). Carried on the graph so consumers stop
   * re-deriving the map from tsconfig (decision 52) — one parse, one answer.
   */
  aliases: Record<string, string>;
}

export interface RouteNode extends BaseNode {
  type: "route";
  path: string;
  /** Full URL path including basename. */
  urlPath: string;
  params: string[];
  guards: string[];
  componentName: string | null;
}

export interface ComponentNode extends BaseNode {
  type: "component";
  name: string;
  /**
   * The declared name. Set unconditionally, including for components that are
   * not exported at all — kept as-is for compatibility (decision 46). Read
   * `exportKind` to find out whether this component can actually be imported.
   */
  exportName: string | null;
  /**
   * Whether the component is reachable from outside its file, and how.
   * Covers the inline `export`/`export default` modifiers *and* the separate
   * `export default Foo` / `export { Foo }` statement forms.
   * `none` means file-local: a component packet cannot target it, because no
   * import specifier can name it (decision 33).
   */
  exportKind: "default" | "named" | "none";
  /**
   * The alias-form module specifier a test should import this component by —
   * `@/features/templates/components/TemplateCreateDialog`. Alias form, never
   * a filesystem path: decision 33 makes the specifier a sanctioned opaque
   * token the transcriber copies into an import statement, which is why it may
   * appear in a packet at all when source paths may not.
   *
   * `null` when the file lies outside every configured alias root — the packet
   * then carries a render-gap rather than an unusable import.
   */
  moduleSpecifier: string | null;
  /**
   * Constructor-injected dependency TYPES, for stacks that use constructor DI.
   *
   * This is what an Angular `TestBed` needs in `providers:` — and getting it
   * wrong is the loudest failure in the lane: 35 of the reference app's
   * services are bare `@Injectable()` rather than `providedIn: "root"`, so a
   * missing entry throws `NullInjectorError` before a single assertion runs.
   *
   * Undefined on stacks with no constructor DI, which is not the same as
   * empty — React components inject nothing by this mechanism, and saying
   * `[]` would claim the question was asked and answered.
   */
  injects?: string[];
  /**
   * Pipe names this component's template uses.
   *
   * A pipe is a TEMPLATE dependency and appears in no injection list, so a
   * TestBed that does not import the module declaring it fails at COMPILE
   * time with NG0302 -- before any assertion runs and with a message that
   * names the pipe rather than the fix.
   */
  templatePipes?: string[];
  /**
   * Hooks with where they came from (T1.2). `hooks: string[]` stays as the
   * projection, so existing consumers are unaffected. This is what turns
   * "which providers must wrap this render" from a guess into a lookup, and
   * what makes the catalogue's `hook~/re/` predicate trustworthy — a local
   * `useCamera` and a package `useCamera` mean different things.
   */
  hookOrigins: HookOrigin[];
  isDefaultExport: boolean;
  /** page | overlay | form | primitive | fragment */
  kind: string;
  props: string[];
  /**
   * `props` with types (C7/C8). Absent when nothing could be read; a present
   * entry with `type: null` means the SOURCE declares no type for it.
   */
  propSpecs?: PropSpec[];
  /** Angular `@Output()` names — the component's callback surface (C2/C8). */
  outputs?: string[];
  /**
   * Non-interactive content a test can assert (C3 / G4): headings, alerts and
   * status regions. Kept OFF the element list on purpose — they are oracles,
   * not targets, and must not inflate an automation denominator.
   */
  content?: ContentRow[];
  /** Overlay open/close prop pair, when this is a controlled overlay. */
  overlay: { openProp: string; changeProp: string } | null;
  portal: boolean;
  hooks: string[];
}

export interface ElementNode extends BaseNode {
  type: "element";
  component: string;
  tag: string;
  kind: string;
  role: string | null;
  actions: string[];
  name: AccessibleName;
  attrs: ElementAttrs;
  handlers: Record<string, string>;
  states: ElementStates;
  visibility: Visibility;
  scope: Scope;
  validation: string[];
  /**
   * A dropdown's option list, when the source STATES it (G12): an `[options]`
   * bound to a class-field array literal. Labels are i18n-resolved on
   * Angular. Absent when the options load at runtime — then they are the
   * backend contract's enum, or a declared gap, never guessed.
   */
  options?: { label: string | null; value: string | null }[];
  locators: LocatorCandidate[];
  ambiguity: { duplicates: string[]; strictModeRisk: boolean };
  fragility: Fragility;
  effects: Effects;
  hints: TestHints;
}

export interface ApiNode extends BaseNode {
  type: "api";
  method: string;
  /**
   * True when the verb is WRITTEN at the call site (`axios.post`, a `method:`
   * option, an Angular `http.get`). Absent when `GET` is only fetch's default —
   * the one case where "no method passed" and "GET" differ in a test (U12).
   */
  methodExplicit?: boolean;
  /**
   * The expression sent as the request body, as written (`payload`,
   * `JSON.stringify(form)`), when there is one. On Angular an implicit-`any`
   * `payload` has no declared shape; the backend contract supplies it (U14).
   */
  body?: string;
  /** Path template with `${}` collapsed to `:param`. */
  pathTemplate: string;
  query: string[];
  onMount: boolean;

  /**
   * The enclosing function that issues this request, when the scanner could
   * name one.
   *
   * Without it an `api-client` packet states that the module issues
   * `GET /api/onboarding/draft/resume` and separately that it exports
   * `onboardingService` with ten members — and nothing joins the two. A
   * designer then cannot write a single call expression without guessing which
   * member to call, which is the exact guess the no-source rule exists to
   * prevent. On the first real run `onboardingService` had 10 members against
   * 8 oracle rows, and three members were equally plausible emitters of the
   * same path; the designer correctly refused to write a disjunctive assertion
   * and registered the row as non-coverage instead.
   *
   * The value was already computed for element-effect linking and discarded at
   * the node boundary. `null` when the call sits at module scope.
   *
   * Caveat, because a packet must not over-claim: api nodes are deduplicated
   * by `METHOD:path` across the whole app, so when two functions issue the same
   * request this names the first one scanned, not both.
   */
  ownerFn?: string | null;

  /**
   * The OTHER call sites that issue this same `METHOD:path`, so a module whose
   * request was deduplicated onto another file's node can still state the row
   * in its own packet.
   *
   * Declared here because it was not. The scanner wrote it and
   * `module-backlog.ts` read it, with no member on this interface — an
   * invisible contract that the compiler could not check and that any new
   * producer of api nodes would have inherited without knowing.
   */
  alsoIssuedBy?: ({ file: string; fn: string | null } & Partial<
    Pick<ApiNode, "pathTemplate" | "pathParams" | "queryParams" | "queryComplete" | "body" | "bodyShape">
  >)[];

  /**
   * Which base URL this path hangs off — `baseUrl`, `reportBaseUrl`,
   * `workflowBaseURL`… — or `null` for a path served from the page origin.
   *
   * `pathTemplate` deliberately holds the SUFFIX only. On stacks where the host
   * is assembled at runtime (Angular rewrites `environment` through an
   * `APP_INITIALIZER`, and in production every base is `window.location.origin`)
   * there is no host at build time to be right about. A test matches on the
   * suffix; this field says which base the suffix belongs to, which is a real
   * distinction when an app has four of them.
   */
  urlBase?: string | null;

  /**
   * Where each `:name` placeholder in `pathTemplate` gets its value.
   *
   * `/labels/:param/:param` told a designer that two values go in the path and
   * nothing about which argument supplies which — so an assertion on the URL
   * had to guess the order. Named from the argument when it is one, otherwise
   * from the expression, and the source is always stated.
   */
  pathParams?: UrlValueSource[];
  /**
   * Query parameters with their sources, including the ones appended only
   * when an optional argument is set (`conditional: true`). `query` still
   * carries the bare names, for consumers that only need those.
   */
  queryParams?: (UrlValueSource & { conditional: boolean })[];
  /**
   * Whether `query` is the complete list. `false` means part of the URL was
   * built from an expression the scanner could not follow, so a query string
   * may be sent that is not listed — "not recorded", which is different from
   * "none sent". Absent on stacks that do not set it.
   */
  queryComplete?: boolean;
  /**
   * What is sent as the request body, for methods that carry one.
   * `argument` names the caller's parameter and its declared shape; `none`
   * means the call passes no body; `expression` is anything else, verbatim.
   *
   * Named `bodyShape` because `body` is the expression as written (U14).
   */
  bodyShape?: {
    kind: "argument" | "expression" | "none";
    param?: string;
    type?: string | null;
    members?: { name: string; type: string | null; optional: boolean }[];
    /**
     * Named types used by those members, expanded one level further —
     * `destination: CustomReportDestination` is not a shape until
     * `CustomReportDestination` is.
     */
    nested?: { type: string; members: { name: string; type: string | null; optional: boolean }[] }[];
    expr?: string;
  };
}

/** One value that ends up in a URL, and where it comes from. */
export interface UrlValueSource {
  /** The placeholder / query key name. */
  name: string;
  /**
   * `argument` — a parameter of the issuing method; `member` — a property of
   * the class (`this.x`); `constant` — a static constant (`GlobalConstants.x`);
   * `literal` — a fixed value; `expression` — anything else, verbatim.
   */
  kind: "argument" | "member" | "constant" | "literal" | "expression";
  /** The source expression or argument name, as written. */
  from: string;
  /** True when the value is passed through `encodeURIComponent`. */
  encoded?: boolean;
  /**
   * The condition it is sent under, verbatim from source, when it is not
   * always sent: `pageNumber != null && pageSize != null` — both or neither —
   * is a different rule from `pageNumber` alone, and `if (id)` does not send
   * `0`. Absent when the value is always sent.
   */
  when?: string;
}

export interface GuardNode extends BaseNode {
  type: "guard";
  guard: string;
  permission: string | null;
}

export type GraphNode =
  | AppNode
  | RouteNode
  | ComponentNode
  | ElementNode
  | ApiNode
  | GuardNode
  | ModuleNode;

// ---------------------------------------------------------------------------
// Modules — the unit suite's targets (T1.2)
// ---------------------------------------------------------------------------

export type ModuleExportKind =
  | "hook"
  | "function"
  | "schema"
  | "store"
  | "component"
  | "const"
  | "type"
  | "unknown";

export interface ModuleExport {
  /** `default` for a default export. */
  name: string;
  kind: ModuleExportKind;
  /** Functions and hooks: declared parameter count. Otherwise null. */
  arity: number | null;
  /**
   * Members of an exported object literal — `export const authService = { login, logout }`.
   *
   * Without these an `api-client` packet is undesignable: it states that the
   * module issues `POST /api/auth/login`, and that the export is called
   * `authService`, but never that `authService.login` is what issues it. The
   * designer then cannot write a single call expression without guessing —
   * which is the exact guess the no-source rule exists to prevent. Three
   * designers independently stalled on this.
   *
   * Absent for exports that are not object literals.
   */
  members?: {
    name: string;
    arity: number | null;
    params?: ParamSpec[];
    static?: boolean;
    /**
     * What a call returns: the declared annotation when there is one,
     * otherwise `Observable` / `Promise` / `void` where the body makes it
     * syntactically certain, otherwise absent (not recorded).
     */
    returns?: string;
  }[];
  /**
   * Declared parameters of a function / hook export. Written by the scanner
   * and read by the module emitter since T1.2, but never declared here — so
   * the contract between them was invisible to the compiler.
   */
  params?: ParamSpec[];
  /**
   * Exported classes: the constructor's declared parameters.
   *
   * For an Angular service these are its injected dependencies — what a test
   * must provide to `TestBed` before the class can be constructed at all. The
   * import list is the wrong axis for that: a service can inject `MatSnackBar`
   * while its imports suggest only `environment.ts`, and following the imports
   * yields `NullInjectorError` on every row.
   *
   * Present for every exported class; absent otherwise. `null` means the class
   * inherits its constructor from a parent this scanner could not resolve, so
   * its parameters are NOT stated — which is different from `[]`, a
   * constructor that genuinely takes none.
   */
  constructorParams?: ParamSpec[] | null;
  /** When the constructor is inherited: the class it comes from. */
  constructorFrom?: string;
}

/**
 * Whether a unit test for this module can derive its oracle from source
 * (decision 54). This is the field the whole unit suite's scope rests on, and
 * it is on the graph rather than computed downstream so the boundary is
 * auditable in `ui-graph.json` instead of being re-argued by each consumer.
 *
 * `derivable` — the rules ARE the oracle: a zod schema enumerates its own
 * valid/invalid cases, a reducer's `switch` arms enumerate its transitions, an
 * api client's method + path template + response shape are declared.
 *
 * `none` — nothing in source says what the function *should* return. Asserting
 * what it currently does is a characterization test, which locks in bugs and
 * is the same move as "weaken the assertion until it passes". These are NOT
 * dropped: `ui:module-backlog` emits them as declared non-coverage entries, so
 * the suite's headline number is a fraction of derivable modules, never of all
 * modules.
 */
export type ModuleOracle = "derivable" | "none";

/** Where a module's assertions can be derived from. A module may have several. */
export type OracleKind =
  | "zod-schema"
  | "api-client"
  | "reducer"
  | "state-machine"
  /**
   * An Angular HTTP interceptor that rewrites the request —
   * `req.clone({ setHeaders: … })`. What it adds is stated in source (U5).
   */
  | "request-mutation"
  /** Angular `Validators.*` on a reactive form, outside a component (U6). */
  | "ng-validators"
  /**
   * The module refuses something. A guard that throws on a condition states its
   * own rule — `if (session.role !== "OnboardingUser") throw …` is as complete
   * an oracle as a zod chain, and it is usually the riskiest line in the file.
   */
  | "policy";

export interface OracleSource {
  kind: OracleKind;
  /** Why this source applies. Printed in the packet. */
  reason: string;
}

/**
 * A rule the module enforces by refusing. Extracted verbatim so a packet can
 * state it without the designer reading source.
 */
/**
 * A browser global a module performs I/O through — the seam a unit test has to
 * stub when the module's I/O does not travel over an import.
 */
export interface GlobalIO {
  /** As written in source: `fetch`, `localStorage`, `navigator.clipboard`. */
  name: string;
  kind: "network" | "storage" | "device" | "navigation";
}

/**
 * Non-determinism and module-scope state a test must control (U16 / C14).
 * Recorded facts, each naming what was seen — never a kind-based guess.
 * Only non-empty keys are present.
 */
export interface ModuleHazards {
  /** `Date.now()`, argument-less `new Date()`, `performance.now()`. */
  clock?: string[];
  /** `Math.random()`, `crypto.randomUUID()`, `crypto.getRandomValues()`. */
  random?: string[];
  /** Environment reads, naming the variable: `import.meta.env.VITE_API`, `environment.baseUrl`. */
  env?: string[];
  /** Top-level calls, and module-scope `let`s that are reassigned — state that survives between tests. */
  moduleState?: string[];
  /** `setTimeout` / `setInterval` / rxjs `timer` / `interval`. */
  timers?: string[];
  /** Server-push channels (G19): WebSocket, EventSource, rxjs `webSocket`, SignalR. */
  streams?: string[];
}

/**
 * One declared parameter of an exported function or member.
 *
 * **Arity alone is not a call shape.** On the first real run §5.2 stated
 * `apiRequest — function, arity 2` and nothing more, and the only other
 * evidence available to a designer was a hand-written example in the app's
 * conventions file showing a ONE-argument object call. Three designers took the
 * conventions at its word, and every api-client assertion in the run was shaped
 * wrong: the real signature is `apiRequest(path: string, init: {...})`. The app
 * had issued the correct method and path on all twelve observed calls; only the
 * test's argument arrangement was wrong.
 *
 * The scanner has had this in the AST the whole time. Recording it is what stops
 * a conventions file being authoritative about a fact the graph already holds.
 */
export interface ParamSpec {
  /** Declared name, or `a1`-style placeholder when destructured. */
  name: string;
  /** The annotation as written — `string`, `OnboardingDraft`, `{ method: string }`. */
  type: string | null;
  optional: boolean;
  /** Property names, when the parameter is a destructured object pattern. */
  properties?: string[];
  /**
   * Members of the parameter's named object type, when that type is declared
   * in the same file and can be expanded.
   *
   * A type NAME is not a shape. `init?: ApiRequestOptions` told a designer that
   * a second argument exists and nothing about what may go in it — while §5.4's
   * policy conditions were written over `auth` and `retryOnUnauthorized`, bare
   * identifiers appearing nowhere else in the packet. Three reachable refusal
   * rules were undesignable for want of two field names the AST already had.
   */
  members?: TypeMember[];
}

/**
 * One member of an expanded object type. `members` recurses (U13): a field
 * typed `account: AccountFormValues` carries that type's own members, to a
 * bounded depth, so nested fields can be fixtured and asserted rather than
 * reduced to a type NAME.
 */
export interface TypeMember {
  name: string;
  type: string | null;
  optional: boolean;
  members?: TypeMember[];
}

/**
 * One piece of asserted-on content (C3 / G4). `name` is the text as a user
 * sees it — i18n-resolved on Angular — or null when it is computed at runtime
 * (`dynamic: true`, with the source `expression` kept for a reader).
 */
export interface ContentRow {
  role: "heading" | "alert" | "status";
  /**
   * Where the role came from: an authored `role=` (`attribute`), the tag
   * itself (`tag` — `<h2>`, `mat-error`, `ngb-alert`), or a class-name
   * heuristic (`class` — `.text-danger`). A `class` role is INFERRED: the DOM
   * carries no such role, so it is never an oracle. Absent on older graphs.
   */
  roleFrom?: "attribute" | "tag" | "class";
  name: string | null;
  /** h1..h6 */
  level?: number;
  /** The tag as written — `h2`, `CardTitle`, `mat-error`. */
  tag: string;
  line: number;
  /** Render conditions (`*ngIf` / `&&` gates) this row sits behind. */
  gates: string[];
  dynamic: boolean;
  expression?: string;
  /** The translation key it came from, when it did (C6). */
  i18nKey?: string;
}

/**
 * A component input with its declared type (C7 / C8). React: a member of the
 * props parameter's type. Angular: an `@Input()` property's annotation.
 * `type: null` means the source declares none — a real source gap, stated.
 */
export interface PropSpec extends TypeMember {
  /** Where the fact came from, so a reader can check it. */
  source: "annotation" | "destructuring" | "input-decorator";
}

export interface PolicyRule {
  /** The condition, as written. */
  condition: string;
  /** What happens when it holds — the throw and its message. */
  effect: string;
  /** Enclosing function, when determinable. */
  fn: string | null;
  /**
   * How the rule acts (U7). `throw` — the original and default; `return` — a
   * leading guard that returns early (`if (!session) return false`, an Angular
   * guard's `UrlTree`); `catchError` — an rxjs `.pipe(catchError(…))` on a
   * request. Absent means `throw`, so older graphs read unchanged.
   */
  mode?: "throw" | "return" | "catchError";
  /**
   * Enclosing conditions this rule only applies under (U8), outermost first;
   * an else-branch is recorded negated. Without it two nested rules printed
   * with the same outer condition and read as duplicates, and the refresh
   * path they guarded was unprovable (N5).
   */
  within?: string[];
  /**
   * Where each identifier the condition tests comes from (U9): a parameter, a
   * local, a module binding, an import, or `this.<member>`'s declared type.
   * Written by the scanner and read by the emitter since N6 — declared here
   * so that contract is visible to the compiler.
   */
  reads?: { name: string; from: string }[];

  /**
   * Whether `fn` is reachable through the module's declared exports — either an
   * export itself, or a member of an exported object.
   *
   * The extractor walks every `if`/`throw` in the file regardless of whether
   * the enclosing function is exported, which is correct: an internal guard is
   * still a real rule. But the packet scopes a designer to §5.3's export list,
   * so an unmarked internal rule reads as a contradiction — §5.4 states a rule
   * for a symbol §5.9 forbids testing. On the first real run `lib/api`'s first
   * policy row named `refreshAccessToken`, which appears nowhere in that
   * packet's export list, and the designer's own question-queue triggers do not
   * cover the case. Marking it is what lets the packet present the row as
   * context rather than as a target.
   */
  exported?: boolean;

  /**
   * True when `condition` or `effect` was cut to fit its length cap.
   *
   * Set because a silently truncated rule reads as complete and is wrong — the
   * same failure shape as a truncated schema field table, one layer down. The
   * designer is told to raise a question when a §5.4 rule is truncated, which
   * it can only do if it can tell.
   */
  truncated?: boolean;

  /**
   * Public members of this module that call `fn`, when `fn` itself is not on
   * the declared surface. A private guard reached through a public method is
   * testable through that method — this names which.
   */
  calledBy?: string[];

  /**
   * True when the throw sits inside a `try` in the same function, whose
   * `catch` absorbs it. The refusal is then not observable to any caller, and
   * the rule cannot be asserted from outside.
   */
  caught?: boolean;
}

/**
 * How much it matters that this module is tested — derived from the graph
 * alone, never from reading source.
 *
 * This exists because `oracle: none` was doing two incompatible jobs: "no
 * assertions can be derived automatically" AND "this module does not need a
 * test". They are different questions, and conflating them silently buried
 * modules that carry real risk behind a classification about their *shape*.
 * Risk is now scored separately, so a module with no derivable oracle but high
 * risk becomes an **oracle gap** a human is asked to close, instead of a line
 * in the non-coverage register nobody reads.
 */
export interface ModuleRisk {
  /** 0-100. Deterministic: same graph in, same score out. */
  score: number;
  tier: "high" | "medium" | "low";
  /** The signals that produced the score, so a human can argue with it. */
  signals: string[];
}

export interface ModuleNode extends BaseNode {
  type: "module";
  /** Always set — a module IS a file, so this narrows BaseNode's optional. */
  file: string;
  exports: ModuleExport[];
  /** Coarse classification from its exports and contents, for ranking. */
  /**
   * `guard | resolver | interceptor | pipe | model` are Angular kinds (U5) —
   * read from decorators and `implements` clauses, never from file names.
   */
  kind:
    | "hooks"
    | "api-client"
    | "schema"
    | "store"
    | "util"
    | "barrel"
    | "mixed"
    | "guard"
    | "resolver"
    | "interceptor"
    | "pipe"
    | "model";
  /** Alias-form specifier a test imports this module by — see ComponentNode. */
  moduleSpecifier: string | null;
  /** Package specifiers this module imports, deduped and sorted: the external
   *  surface a unit test may have to mock. */
  packages: string[];
  /** Decision 54's boundary. Derived: `derivable` iff `oracles` is non-empty. */
  oracle: ModuleOracle;
  /** Why — kept as the first oracle's reason, or the no-oracle explanation. */
  oracleReason: string;
  /**
   * Every oracle source this module has, not just the one its `kind` implies.
   *
   * A service module is `kind: api-client`, and the api-client oracle is
   * path-shaped — method, path template, response shape. That rule structurally
   * excludes a role check that throws, which is the riskiest thing such a
   * module does. One kind → one oracle was the defect; a module can now carry
   * both.
   */
  oracles: OracleSource[];
  /** Rules the module enforces by refusing — the `policy` oracle's content. */
  policyRules?: PolicyRule[];

  /**
   * **Globals this module performs I/O through** — the seam §5.5 cannot see.
   *
   * The packet's mock surface is derived from `IMPORTS` edges, so it can only
   * ever name another local module or a package. A module whose I/O goes
   * through a global therefore declares no seam at all, and the highest-risk
   * case is the worst affected: an `api-client` that *is* the transport imports
   * no api-client, so its MOCK set is empty by construction.
   *
   * That is not a cosmetic gap. On the first real run `@/lib/api` ranked #1 on
   * risk 77, and five of its six oracle rows were unobservable — every one of
   * them conditioned on a `response` that only exists once a request has been
   * made. The designer was right to refuse: any seam it picked would have been
   * an assumption about source it had no evidence for, and the one recipe the
   * conventions offered resolved to mocking the module under test, which is
   * barred. Recording the global here is what turns that refusal into a
   * declared, assertable boundary.
   */
  globalIO?: GlobalIO[];
  /** Recorded clock / random / env / module-state / timer facts (U16 / C14). */
  hazards?: ModuleHazards;
  /** Reducer action arms the source declares (U2) — the reducer oracle. */
  reducerArms?: string[];
  /**
   * Angular (U15): constructor-injected types of the module's exported
   * non-component classes — what a TestBed must provide for a service test.
   * The IMPORTS list says which files are mentioned; this says what the
   * injector is asked for, which is the question a test must answer.
   */
  injects?: string[];
  /**
   * Request sites whose URL the scanner could not fold (U18): stated in the
   * packet as declared gaps, never dropped. `expr` is the unfoldable part.
   */
  apiGaps?: { fn: string | null; method: string; expr: string }[];
  /**
   * Angular reactive-form rules (U6): per form group, each field's validators
   * as the error KEY a test asserts with `hasError(key)`.
   */
  formRules?: { group: string; fields: { name: string; validators: string[] }[] }[];
  /** How much it matters that this is tested, scored from the graph. */
  risk: ModuleRisk;
  /**
   * **The oracle itself, for `kind: schema`.** Exported schema name → field →
   * the zod rule chain that validates it, verbatim from source.
   *
   * This is what makes a schema packet usable rather than a HALT. The designer
   * has no access to application source (gate-policy §5.4), so if the rules do
   * not travel in the packet there is nothing to derive assertions from — and
   * "go and read the schema" is exactly the characterization test decision 54
   * forbids. The scanner already extracted these for form validation; carrying
   * them on the node is what lets the unit suite reuse them.
   */
  schemaRules?: Record<string, Record<string, string>>;

  /**
   * **What `schemaRules` could NOT state, per schema.** The other half of the
   * oracle, and the reason this field exists at all.
   *
   * `schemaRules` is produced by a text walker, and a text walker cannot read a
   * field whose value is an identifier — `email: emailField`, or
   * `billing: tenantBillingSchema`. Those were previously dropped in silence,
   * so §5.4 printed a partial table under the banner "every field". A designer
   * built a minimal-but-complete fixture from it in good faith, and every
   * positive row failed at execution on `…=Required`, with nothing anywhere in
   * the artifact chain able to say why. Eleven fields across seven schemas,
   * 26 red rows, one silent `if`.
   *
   * So the invariant is not that the walker resolves everything — it cannot.
   * It is that **what it cannot resolve is declared**. A packet that admits a
   * gap costs one question at Gate B; a packet that hides one costs a full
   * design → transcribe → execute → triage cycle.
   *
   * `fields` holds unreadable field values (field name → the raw expression).
   * `derivedFrom` is set when the schema is built from another rather than
   * written inline, which is what lets §5.4 name the base and the operation
   * instead of asserting, as it used to, that the fields "are recorded under
   * the BASE schema above" — a claim the scanner never checked.
   */
  schemaGaps?: Record<
    string,
    { fields?: Record<string, string>; derivedFrom?: { base: string; op: string } }
  >;
}

/** Where a hook came from — what decides which provider must wrap a render. */
export interface HookOrigin {
  name: string;
  /**
   * `package` = node_modules; `local` = a source file in this app (an IMPORTS
   * edge exists); `unknown` = no import found (a global, or re-declared).
   */
  origin: "package" | "local" | "unknown";
  /** Package name (`react-router-dom`) or the local module node id. */
  module: string | null;
  /** Provider the registry maps this hook to; null when none is required or
   *  none is known (the latter carries a diagnostic). */
  wrapper: string | null;
}

export interface Edge {
  id: string;
  type: EdgeType;
  from: string;
  to: string;
  label?: string;
  meta?: Record<string, unknown>;
}

export interface Diagnostic {
  level: "info" | "warn";
  code: string;
  message: string;
  file?: string;
  line?: number;
  nodeId?: string;
}

export interface UiGraph {
  version: string;
  generatedAt: string;
  nodes: GraphNode[];
  edges: Edge[];
  diagnostics: Diagnostic[];
  stats: Record<string, number>;
}
