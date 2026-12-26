/**
 * PrimeNG, Angular Material and ag-Grid — the widget vocabulary for Angular.
 *
 * WHY THIS IS NOT A POLISH ITEM
 * -----------------------------
 * Phase 2's producer counted the interactions it could not model and reported
 * them, which turned an assumption into a number:
 *
 *     NG_UNMODELLED_INTERACTION — 1212 handler(s) on tags this scanner does not
 *     model: <p-dropdown> 214, <p-multiSelect> 210, <div> 154, <p-calendar> 100,
 *     <p-inputSwitch> 75, <span> 52, <p-checkbox> 48, <ag-grid-angular> 35
 *
 * 1,212 against 2,237 modelled elements. The approach document had this as a
 * 1.5-day item on the strength of a string match that named the wrong library
 * (N45); the measurement re-estimated it to four days. Everything below exists
 * because that number was taken seriously.
 *
 * TWO FACTS DECIDE EVERY ENTRY
 * ----------------------------
 * **Overlays escape the component.** Both libraries render their popup — a
 * dropdown's option list, a datepicker's calendar — into a container attached to
 * `<body>`, outside the component's DOM subtree. A locator scoped to the
 * component finds the trigger and never the options. Every entry that opens a
 * popup is marked `portal`, which `postprocess` already reads to mean
 * "page-scoped locator, not container-scoped".
 *
 * **The trigger is not the input.** `<p-dropdown>` renders a `<div role="combobox">`,
 * not a `<select>`. A test clicks the trigger, then clicks an option in the
 * overlay. Modelling it as a select would produce `selectOption()` calls that
 * throw at runtime, so the actions say `click` and the conventions file says
 * what the second click is.
 *
 * WHAT IS DELIBERATELY ABSENT
 * ---------------------------
 * The *options* of a dropdown. They come from a bound array evaluated at
 * runtime (`[options]="statusList"`), so their text is not in the template and
 * this scanner does not know it. The trigger is emitted and the packet says the
 * option set is unknown, rather than a guessed option being handed to a
 * designer as fact.
 */

import type { Descriptor } from "./registry.js";

const D = (
  kind: string,
  role: string | null,
  actions: string[],
  extra: Partial<Descriptor> = {},
): Descriptor => ({ kind, role, actions, ...extra });

/**
 * The element ITSELF renders inside an overlay attached to `<body>`.
 *
 * Only true of overlay CONTENT — a `mat-option`, a dialog body. It was
 * originally put on the triggers too, on the reasoning that they "open an
 * overlay", and that reading cost the lane its scoping: a `<p-dropdown>` sits
 * in the component's own DOM, and marking it portalled told `postprocess` not
 * to scope it to any ancestor. 549 elements were excluded that way, and they
 * were precisely the ones colliding — twenty dropdowns on one form, each
 * `getByPlaceholder('Select Policy')`, each unscopeable.
 *
 * A trigger that opens a popup is `OPENS_OVERLAY`. What is portalled is what
 * the popup contains, and that is a different element.
 */
const PORTALLED = { portal: true } as const;

/**
 * This element opens a popup that renders on `<body>`.
 *
 * The element is scopeable; the OPTIONS it reveals are not, and a spec has to
 * reach those page-scoped. `behindOverlay` carries that to the packet.
 */
const OPENS_OVERLAY = {} as const;

export const NG_INTERACTIVE: Record<string, Descriptor> = {
  // ---- PrimeNG · 953 tags in the reference app ---------------------------
  "p-dropdown": D("select-trigger", "combobox", ["click"], OPENS_OVERLAY),
  "p-multiSelect": D("multiselect-trigger", "combobox", ["click"], OPENS_OVERLAY),
  "p-calendar": D("date-trigger", "combobox", ["click", "fill"], OPENS_OVERLAY),
  "p-autoComplete": D("combobox", "combobox", ["click", "fill"], OPENS_OVERLAY),
  "p-inputSwitch": D("switch", "switch", ["click"]),
  "p-checkbox": D("checkbox", "checkbox", ["click"]),
  "p-radioButton": D("radio", "radio", ["click"]),
  "p-selectButton": D("select-button", "group", ["click"]),
  "p-inputNumber": D("input", "spinbutton", ["fill", "clear"]),
  "p-password": D("password", "textbox", ["fill", "clear"]),
  "p-chips": D("chips", "textbox", ["fill", "press"]),
  "p-fileUpload": D("file-upload", "button", ["click", "upload"]),
  "p-slider": D("slider", "slider", ["click", "drag"]),
  "p-rating": D("rating", "radiogroup", ["click"]),
  "p-editor": D("richtext", "textbox", ["fill"]),
  "p-toggleButton": D("toggle", "button", ["click"]),
  "p-button": D("button", "button", ["click", "hover", "press"]),
  "p-splitButton": D("split-button", "button", ["click"], OPENS_OVERLAY),
  "p-tabView": D("tabs", "tablist", [], { container: true }),
  "p-tabPanel": D("tab-panel", "tabpanel", ["click"], { container: true }),
  "p-accordion": D("accordion", null, [], { container: true }),
  "p-accordionTab": D("accordion-trigger", "button", ["click"], { container: true }),
  "p-dialog": D("dialog", "dialog", [], { ...PORTALLED, container: true, behindOverlay: true }),
  "p-confirmDialog": D("dialog", "alertdialog", [], {
    ...PORTALLED,
    container: true,
    behindOverlay: true,
  }),
  "p-overlayPanel": D("popover", "dialog", [], { ...PORTALLED, container: true, behindOverlay: true }),
  "p-sidebar": D("drawer", "complementary", [], { ...PORTALLED, container: true, behindOverlay: true }),
  "p-menu": D("menu", "menu", ["click"], OPENS_OVERLAY),
  "p-table": D("table", "table", [], { container: true }),
  "p-paginator": D("pagination", "navigation", ["click"], { container: true }),

  // ---- Angular Material · 584 tags ---------------------------------------
  "mat-select": D("select-trigger", "combobox", ["click"], OPENS_OVERLAY),
  "mat-option": D("option", "option", ["click"], { behindOverlay: true }),
  "mat-checkbox": D("checkbox", "checkbox", ["click"]),
  "mat-radio-button": D("radio", "radio", ["click"]),
  "mat-slide-toggle": D("switch", "switch", ["click"]),
  "mat-datepicker-toggle": D("date-trigger", "button", ["click"], OPENS_OVERLAY),
  "mat-form-field": D("form-field", null, [], { container: true }),
  "mat-tab-group": D("tabs", "tablist", [], { container: true }),
  "mat-tab": D("tab", "tab", ["click"]),
  "mat-expansion-panel": D("accordion", null, [], { container: true }),
  "mat-expansion-panel-header": D("accordion-trigger", "button", ["click"]),
  "mat-menu": D("menu", "menu", ["click"], OPENS_OVERLAY),
  "mat-dialog-content": D("dialog", "dialog", [], {
    ...PORTALLED,
    container: true,
    behindOverlay: true,
  }),
  "mat-table": D("table", "table", [], { container: true }),
  "mat-paginator": D("pagination", "navigation", ["click"], { container: true }),
  "mat-chip": D("chip", "button", ["click"]),
  "mat-slider": D("slider", "slider", ["click", "drag"]),
  "mat-icon-button": D("button", "button", ["click"]),

  // ---- ag-Grid · 35 instances --------------------------------------------
  //
  // A container, never a control. Rows are VIRTUALISED: only the ones in view
  // exist in the DOM, so a locator derived statically from a cell renderer
  // passes on row 1 and fails on row 400 for a reason unrelated to the
  // application. `gridHost` marks it; the packet warns, and the conventions
  // file says to filter or scroll before asserting.
  "ag-grid-angular": D("grid", "treegrid", [], { container: true }),
};

/** Tags whose descendants are inside a virtualised grid. */
export const GRID_HOSTS = new Set(["ag-grid-angular", "p-table", "mat-table"]);

/**
 * True when this tag's popup renders outside the component subtree.
 *
 * Read from the table rather than hardcoded so a single entry stays the one
 * place a widget's behaviour is stated.
 */
/** True when this tag's popup renders outside the component subtree. */
export const OVERLAY_OPENERS = new Set<string>([
  "p-dropdown",
  "p-multiSelect",
  "p-calendar",
  "p-autoComplete",
  "p-splitButton",
  "p-menu",
  "mat-select",
  "mat-datepicker-toggle",
  "mat-menu",
]);
export const opensOverlay = (tag: string): boolean => OVERLAY_OPENERS.has(tag);
