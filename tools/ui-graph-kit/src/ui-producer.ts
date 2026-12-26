/**
 * The seam between the shared scanner and the stack-specific UI extractor.
 *
 * WHY THIS EXISTS
 * ---------------
 * `Scanner` does two different jobs. One is reading TypeScript — the module
 * graph, imports, aliases, HTTP calls, zod schemas, module kinds — and is the
 * same for every stack. The other is reading the **UI**: which elements a
 * screen has and which routes reach them. That second job is entirely
 * stack-specific, because React puts its DOM in JSX inside `.ts(x)` and Angular
 * puts its DOM in 195 separate `.html` templates that the TypeScript compiler
 * never sees.
 *
 * The unit lane got away with `if (this.stack === "angular")` branches inside
 * `Scanner` — five of them — because its divergence is small: a decorator here,
 * a URL shape there. The automation lane's divergence is a different parser over
 * different files, and an `if` at every JSX call site would leave both stacks
 * tangled through 3,300 lines where neither can be read or tested alone.
 *
 * So the split is here and only here. Everything downstream of the graph —
 * `postprocess.ts`'s ranked locators, strict-mode collisions, fragility and
 * reachability, then `keys.ts`, `coverage.ts`, `backlog.ts`, `run.ts`, the
 * tracer and every agent contract — already works on `ElementNode` and
 * `RouteNode` without knowing what produced them. That is the whole reason
 * adding a stack is a producer job rather than a lane job.
 */

import type ts from "typescript";
import type { Stack } from "./scan.js";
export interface FileExports {
  defaultName: string | null;
  named: Set<string>;
}

import type {
  ComponentNode,
  Diagnostic,
  Edge,
  ElementAttrs,
  ElementNode,
  GraphNode,
} from "./types.js";
import type { AccessibleName, PropSpec } from "./types.js";

/**
 * The walk context threaded through a component's tree.
 *
 * Shared rather than per-producer: it describes what is true *about a position
 * in a screen* — what gates reach it, whether it repeats, which overlay it sits
 * behind — and those questions have the same answers whatever the template
 * language. A producer fills the fields its stack can know and leaves the rest
 * at their defaults.
 */
export interface Ctx {
  componentId: string;
  gates: string[];
  scopeChain: string[];
  portal: boolean;
  behindOverlay: boolean;
  repeated: boolean;
  iterVar?: string;
  inEffect: boolean;
  ownerFn: string | null;
  labelBox: { value: string | null };
  /**
   * Ids of enclosing elements, outermost first.
   *
   * Optional because React does not populate it: its boundaries are
   * component roles, resolved through `SCOPE_EXPR`, not DOM ids.
   */
  ancestorIds?: string[];
  /** react-hook-form field name inherited from an enclosing <FormField name="…">. */
  formFieldName?: string;
}

/**
 * What a producer is allowed to reach for on the shared scanner.
 *
 * Deliberately narrow, and deliberately explicit. A producer that could touch
 * anything on `Scanner` would re-tangle what this file exists to separate, and
 * the next stack would be written against whatever happened to be reachable
 * rather than against a contract. Sixteen members — measured, not guessed: this
 * is exactly what the React extractor was using before it moved.
 */
export interface ScanServices {
  // --- accumulating output
  readonly nodes: GraphNode[];
  readonly edges: Edge[];
  readonly diagnostics: Diagnostic[];
  readonly uiTexts: Map<string, { loading: string[]; empty: string[]; error: string[] }>;
  readonly elementsByComponent: Map<string, ElementNode[]>;
  readonly componentByKey: Map<string, ComponentNode>;

  // --- scan configuration
  readonly opts: { appName: string; root: string; [k: string]: unknown };

  // --- shared helpers
  rel(file: string): string;
  clean(s: string): string;
  lineOf(sf: ts.SourceFile, node: ts.Node): number;
  parse(file: string): ts.SourceFile | null;
  /**
   * Resolve an import specifier to an absolute file, honouring tsconfig
   * aliases and `baseUrl`. Shared because module resolution is a property of
   * the project, not of the template language — Angular needs it to follow a
   * lazy route's `loadChildren` to the module that declares the child routes.
   */
  resolveImport(from: string, spec: string): string | null;

  // --- shared `.ts` analysis
  //
  // These read handler FUNCTION BODIES, which live in `.ts` on every stack, so
  // they stay on the scanner rather than moving into a producer. An Angular
  // `(click)="save()"` needs the same answer about `save()` as an `onClick`.
  validationFor(attrs: ElementAttrs, name: AccessibleName, file: string, ctx: Ctx): string[];
  handlerEffects(
    handlers: Record<string, string>,
    file: string,
    sf: ts.SourceFile,
    node: ts.Node,
  ): ElementNode["effects"];
  handlerBodies(handlers: Record<string, string>, file: string, sf: ts.SourceFile): string;
  /**
   * Link overlay openers to the overlays they open, after every file has
   * been walked — an opener and its overlay are routinely in different
   * components. Shared because `noteChildComponent` above, which feeds it,
   * is shared. Whether Angular's CDK overlays want this same pass is a
   * later question; guessing now would be designing for a stack that has no
   * elements yet.
   */
  linkOverlays(): void;

  noteChildComponent(
    tag: string,
    file: string,
    ctx: Ctx,
    opening: ts.Node,
    sf: ts.SourceFile,
  ): void;
}

/**
 * A component declaration a producer recognised in a source file.
 *
 * The same shape both stacks already used — React detected a function or
 * `const` whose body contains JSX; Angular detects a class carrying
 * `@Component`. `props` is optional so each stack can answer it its own way:
 * React reads a destructuring pattern, Angular reads `@Input()`. A stack that
 * cannot answer leaves it undefined rather than returning `[]`, because an
 * empty list and an unanswered question are not the same claim.
 */
export interface ComponentDecl {
  name: string;
  node: ts.Node;
  isDefault: boolean;
  exportKind: ComponentNode["exportKind"];
  props?: string[];
  /** `props` with declared types, when the stack's producer can read them (C7/C8). */
  propSpecs?: PropSpec[];
  /** Callback outputs (Angular `@Output()`), when the stack has them. */
  outputs?: string[];
  /** Constructor-injected types, for a stack that uses constructor DI. */
  injects?: string[];
}
/**
 * One implementation per stack.
 *
 * `handleJsx` is optional because it is a React concept: the shared walker
 * reaches a JSX node and hands it over. An Angular producer never sees one —
 * its elements come from a template file, not from the TypeScript walk — so it
 * simply does not implement the hook. Making it optional is honest about that
 * rather than forcing an empty method that pretends the call could happen.
 */
export interface UiProducer {
  readonly stack: Stack;

  /** Elements. React: called from the TS walk. Angular: driven by templates. */
  handleJsx?(
    node: ts.JsxElement | ts.JsxSelfClosingElement,
    sf: ts.SourceFile,
    file: string,
    ctx: Ctx,
  ): Ctx;

  /**
   * Component declarations in one source file.
   *
   * React looks for a function or `const` whose body contains JSX. Angular
   * looks for a class carrying `@Component`. Nothing else in the scanner
   * needs to know which question was asked.
   */
  componentsIn(stmt: ts.Statement, sf: ts.SourceFile, fileExports: FileExports): ComponentDecl[];

  /**
   * Called once a component node exists, before its TypeScript is walked.
   *
   * This is where a stack that renders from a separate file gets its chance.
   * React does nothing here — its elements arrive through `handleJsx` during
   * the walk that follows. Angular parses the component's template, which the
   * TypeScript walk will never reach.
   */
  onComponent?(
    componentId: string,
    decl: ComponentDecl,
    sf: ts.SourceFile,
    file: string,
    ctx: Ctx,
  ): void;

  /** Routes, once per source file. */
  scanRoutes(file: string): void;

  /** Cross-element link passes, after every file has been walked. */
  finalize(): void;
}
