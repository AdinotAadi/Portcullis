/**
 * What counts as "interactable", what implicit ARIA role it exposes, and which
 * Playwright actions are legal on it.
 *
 * Covers raw HTML, shadcn/ui wrappers in client/components/ui, and Radix
 * primitives. Extend `INTERACTIVE` to teach the scanner a new design-system
 * component.
 */

export interface Descriptor {
  kind: string;
  /** Implicit ARIA role, or null when the element exposes none. */
  role: string | null;
  actions: string[];
  /** Renders through a React portal — locators must be page-scoped. */
  portal?: boolean;
  /** Children only exist in the DOM once an ancestor trigger is clicked. */
  behindOverlay?: boolean;
  /** Acts as a locator scope for its descendants. */
  container?: boolean;
}

const B = (kind: string, role: string | null, actions: string[]): Descriptor => ({
  kind,
  role,
  actions,
});

export const INTERACTIVE: Record<string, Descriptor> = {
  // ---- raw HTML -----------------------------------------------------------
  button: B("button", "button", ["click", "hover", "press"]),
  a: B("link", "link", ["click", "hover"]),
  input: B("input", "textbox", ["fill", "clear", "press"]), // refined by `type`
  textarea: B("textarea", "textbox", ["fill", "clear", "press"]),
  select: B("native-select", "combobox", ["selectOption"]),
  option: B("option", "option", ["click"]),
  form: { ...B("form", "form", ["submit"]), container: true },
  // Labels are a *name source*, not a test target — no actions, so never emitted.
  label: B("label", null, []),
  summary: B("summary", "button", ["click"]),
  tr: { ...B("row", "row", ["click"]), container: true },
  td: B("cell", "cell", ["click"]),
  th: B("columnheader", "columnheader", ["click"]),
  table: { ...B("table", "table", []), container: true },
  tbody: { ...B("rowgroup", "rowgroup", []), container: true },
  img: B("image", "img", []),
  iframe: { ...B("frame", null, []), container: true },
  video: B("video", null, []),
  canvas: B("canvas", null, ["click"]),

  // ---- shadcn / project primitives ---------------------------------------
  Button: B("button", "button", ["click", "hover", "press"]),
  LoadingButton: B("button", "button", ["click"]),
  IconButton: B("button", "button", ["click"]),
  Input: B("input", "textbox", ["fill", "clear", "press"]),
  Textarea: B("textarea", "textbox", ["fill", "clear"]),
  Checkbox: B("checkbox", "checkbox", ["check", "uncheck", "click"]),
  Switch: B("switch", "switch", ["click", "check", "uncheck"]),
  Slider: B("slider", "slider", ["fill", "press", "drag"]),
  Label: B("label", null, []),
  Link: B("link", "link", ["click"]),
  NavLink: B("link", "link", ["click"]),
  Badge: B("badge", null, []),
  Avatar: B("avatar", "img", []),
  Progress: B("progress", "progressbar", []),
  Calendar: { ...B("calendar", "grid", ["click"]), container: true },
  DatePicker: B("date-picker", "button", ["click", "fill"]),
  InputOTP: B("otp", "textbox", ["fill", "press"]),

  // ---- Radix Select -------------------------------------------------------
  Select: { ...B("select", null, []), container: true },
  SelectTrigger: B("select-trigger", "combobox", ["click"]),
  SelectValue: B("select-value", null, []),
  SelectContent: {
    ...B("select-content", "listbox", []),
    portal: true,
    container: true,
    behindOverlay: true,
  },
  SelectItem: {
    ...B("select-item", "option", ["click"]),
    portal: true,
    behindOverlay: true,
  },
  CustomSelect: B("select", "combobox", ["click"]),

  // ---- Radix Dialog / Sheet / Drawer / AlertDialog ------------------------
  Dialog: { ...B("dialog-root", null, []), container: true },
  DialogTrigger: B("dialog-trigger", "button", ["click"]),
  DialogContent: {
    ...B("dialog", "dialog", []),
    portal: true,
    container: true,
    behindOverlay: true,
  },
  DialogClose: B("dialog-close", "button", ["click"]),
  Sheet: { ...B("sheet-root", null, []), container: true },
  SheetTrigger: B("sheet-trigger", "button", ["click"]),
  SheetContent: {
    ...B("sheet", "dialog", []),
    portal: true,
    container: true,
    behindOverlay: true,
  },
  SheetClose: B("sheet-close", "button", ["click"]),
  Drawer: { ...B("drawer-root", null, []), container: true },
  DrawerContent: {
    ...B("drawer", "dialog", []),
    portal: true,
    container: true,
    behindOverlay: true,
  },
  AlertDialog: { ...B("alert-root", null, []), container: true },
  AlertDialogTrigger: B("alert-trigger", "button", ["click"]),
  AlertDialogContent: {
    ...B("alert-dialog", "alertdialog", []),
    portal: true,
    container: true,
    behindOverlay: true,
  },
  AlertDialogAction: {
    ...B("confirm", "button", ["click"]),
    portal: true,
    behindOverlay: true,
  },
  AlertDialogCancel: {
    ...B("cancel", "button", ["click"]),
    portal: true,
    behindOverlay: true,
  },

  // ---- Radix menus / popovers --------------------------------------------
  DropdownMenu: { ...B("menu-root", null, []), container: true },
  DropdownMenuTrigger: B("menu-trigger", "button", ["click"]),
  DropdownMenuContent: {
    ...B("menu", "menu", []),
    portal: true,
    container: true,
    behindOverlay: true,
  },
  DropdownMenuItem: {
    ...B("menu-item", "menuitem", ["click"]),
    portal: true,
    behindOverlay: true,
  },
  DropdownMenuCheckboxItem: {
    ...B("menu-checkbox", "menuitemcheckbox", ["click"]),
    portal: true,
    behindOverlay: true,
  },
  ContextMenuItem: {
    ...B("menu-item", "menuitem", ["click"]),
    portal: true,
    behindOverlay: true,
  },
  MenubarItem: { ...B("menu-item", "menuitem", ["click"]), portal: true },
  Popover: { ...B("popover-root", null, []), container: true },
  PopoverTrigger: B("popover-trigger", "button", ["click"]),
  PopoverContent: {
    ...B("popover", null, []),
    portal: true,
    container: true,
    behindOverlay: true,
  },
  HoverCardTrigger: B("hovercard-trigger", null, ["hover"]),
  TooltipTrigger: B("tooltip-trigger", null, ["hover"]),
  TooltipContent: { ...B("tooltip", "tooltip", []), portal: true },

  // ---- tabs / accordion / collapsible ------------------------------------
  Tabs: { ...B("tabs", null, []), container: true },
  TabsList: { ...B("tablist", "tablist", []), container: true },
  TabsTrigger: B("tab", "tab", ["click"]),
  TabsContent: { ...B("tabpanel", "tabpanel", []), container: true },
  Accordion: { ...B("accordion", null, []), container: true },
  AccordionTrigger: B("accordion-trigger", "button", ["click"]),
  AccordionContent: { ...B("accordion-panel", "region", []), container: true },
  CollapsibleTrigger: B("collapsible-trigger", "button", ["click"]),

  // ---- radio group --------------------------------------------------------
  RadioGroup: { ...B("radiogroup", "radiogroup", []), container: true },
  RadioGroupItem: B("radio", "radio", ["click", "check"]),
  ToggleGroupItem: B("toggle", "button", ["click"]),
  Toggle: B("toggle", "button", ["click"]),

  // ---- command palette ----------------------------------------------------
  CommandInput: B("input", "combobox", ["fill"]),
  CommandItem: { ...B("command-item", "option", ["click"]), behindOverlay: true },

  // ---- table --------------------------------------------------------------
  Table: { ...B("table", "table", []), container: true },
  TableBody: { ...B("rowgroup", "rowgroup", []), container: true },
  TableRow: { ...B("row", "row", ["click"]), container: true },
  TableCell: B("cell", "cell", ["click"]),
  TableHead: B("columnheader", "columnheader", ["click"]),
  DataTable: { ...B("table", "table", []), container: true },

  // ---- pagination ---------------------------------------------------------
  PaginationLink: B("link", "link", ["click"]),
  PaginationNext: B("link", "link", ["click"]),
  PaginationPrevious: B("link", "link", ["click"]),
};

/** `<input type=X>` refinements — role and legal actions both change. */
export const INPUT_TYPES: Record<string, Partial<Descriptor>> = {
  text: { role: "textbox", actions: ["fill", "clear", "press"] },
  email: { role: "textbox", actions: ["fill", "clear"] },
  search: { role: "searchbox", actions: ["fill", "clear"] },
  tel: { role: "textbox", actions: ["fill", "clear"] },
  url: { role: "textbox", actions: ["fill", "clear"] },
  number: { role: "spinbutton", actions: ["fill", "press"] },
  // password exposes NO implicit role — getByRole('textbox') will not match it.
  password: { kind: "password", role: null, actions: ["fill", "clear"] },
  checkbox: { kind: "checkbox", role: "checkbox", actions: ["check", "uncheck"] },
  radio: { kind: "radio", role: "radio", actions: ["check"] },
  file: { kind: "file", role: null, actions: ["setInputFiles"] },
  range: { kind: "slider", role: "slider", actions: ["fill", "press"] },
  submit: { kind: "submit", role: "button", actions: ["click"] },
  button: { kind: "button", role: "button", actions: ["click"] },
  date: { kind: "date", role: null, actions: ["fill"] },
  hidden: { kind: "hidden", role: null, actions: [] },
};

/**
 * Containers that scope a locator, mapped to the Playwright scoping call and a
 * strength rank. The strongest boundary in an element's ancestor chain wins —
 * an overlay is a far better scope than the `<form>` nested inside it.
 */
export const SCOPE_EXPR: Record<string, { expr: string; rank: number }> = {
  alertdialog: { expr: "page.getByRole('alertdialog')", rank: 10 },
  dialog: { expr: "page.getByRole('dialog')", rank: 10 },
  menu: { expr: "page.getByRole('menu')", rank: 9 },
  listbox: { expr: "page.getByRole('listbox')", rank: 9 },
  row: { expr: "page.getByRole('row')", rank: 8 },
  tabpanel: { expr: "page.getByRole('tabpanel')", rank: 7 },
  radiogroup: { expr: "page.getByRole('radiogroup')", rank: 7 },
  table: { expr: "page.getByRole('table')", rank: 6 },
  tablist: { expr: "page.getByRole('tablist')", rank: 6 },
  form: { expr: "page.locator('form')", rank: 2 },
};

/**
 * Roles whose accessible name is computed from descendant text. Everything else
 * (form, table, dialog, listbox…) must be named by aria-label, never by the
 * text that happens to sit inside it.
 */
export const NAME_FROM_CONTENT = new Set([
  "button",
  "link",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "option",
  "checkbox",
  "radio",
  "switch",
  "cell",
  "columnheader",
  "row",
  "heading",
  "treeitem",
  "gridcell",
  "tooltip",
  "status",
]);

/** Elements that never need a test of their own. */
export const NON_INTERACTIVE_KINDS = new Set([
  "badge",
  "avatar",
  "image",
  "select-value",
  "progress",
  "hidden",
]);

/**
 * What role a tag contributes as CONTENT — an oracle a test asserts on, never
 * a target (C3 / G4). Shared by both producers so a heading is a heading on
 * React and Angular alike. `explicitRole` (an authored `role=`) wins.
 */
export function contentRoleOf(
  tag: string,
  explicitRole: string | undefined,
  className = "",
): { role: "heading" | "alert" | "status"; level?: number; roleFrom: "attribute" | "tag" | "class" } | null {
  if (explicitRole === "heading" || explicitRole === "alert" || explicitRole === "status")
    return { role: explicitRole, roleFrom: "attribute" };
  const h = /^h([1-6])$/.exec(tag);
  if (h) return { role: "heading", level: Number(h[1]), roleFrom: "tag" };
  // React (shadcn / Radix) and common component-library title slots.
  if (/^(CardTitle|DialogTitle|AlertDialogTitle|SheetTitle|DrawerTitle|AlertTitle)$/.test(tag)) return { role: "heading", roleFrom: "tag" };
  if (/^(Alert|AlertDescription|FormMessage)$/.test(tag)) return { role: "alert", roleFrom: "tag" };
  // Angular Material / PrimeNG / Bootstrap validation and message hosts.
  if (/^(mat-error|p-message|p-inlinemessage|ngb-alert)$/.test(tag)) return { role: "alert", roleFrom: "tag" };
  // A class name is a styling hint, not a role: the rendered DOM has no
  // `role="alert"` (a `<span class="text-danger">*</span>` required marker is
  // the common case). Still recorded — it is error copy a test may query by
  // text — but marked INFERRED so no packet offers the role as an oracle.
  if (/\b(invalid-feedback|alert-danger|error-message|text-danger)\b/.test(className)) return { role: "alert", roleFrom: "class" };
  return null;
}

/** Attribute names carrying a usable accessible name, best first. */
export const NAME_ATTRS = [
  "aria-label",
  "title",
  "alt",
  "placeholder",
] as const;

/** Route guards recognised as auth/permission gates. */
export const GUARD_COMPONENTS = new Set([
  "Protected",
  "PermissionGuard",
  "Auth",
  "RequireAuth",
  "RoleGuard",
  "PrivateRoute",
]);

/** Toast libraries whose calls become assertion targets. */
export const TOAST_CALLERS = new Set(["toast", "sonner", "notify"]);

// ===========================================================================
// Hook providers — which wrapper a render must supply (T1.2)
// ===========================================================================

/**
 * Which React context provider a hook needs around a component before it can
 * render at all. Kit-owned and deliberately explicit: the packet cites this
 * mapping, so a wrong wrapper is a registry bug the lead fixes with a row, not
 * a designer's guess that silently produces a broken test.
 *
 * A package hook absent from this table gets `wrapper: null` plus the
 * `UNIT_HOOK_WRAPPER_UNKNOWN` diagnostic, and the packet lists it as
 * "unknown requirement — registry gap". That is a question for the lead, never
 * an assumption.
 */
export interface HookWrapperRule {
  /** Hook names this package contributes. `*` means every `use*` from it. */
  hooks: string[];
  /** Provider component a render must be wrapped in, or null when none. */
  wrapper: string | null;
  /** Hooks from the same package that need a DIFFERENT wrapper. */
  overrides?: Record<string, string | null>;
}

export const HOOK_WRAPPERS: Record<string, HookWrapperRule> = {
  "react-router-dom": {
    hooks: [
      "useNavigate",
      "useParams",
      "useLocation",
      "useSearchParams",
      "useOutletContext",
      "useNavigation",
      "useLoaderData",
    ],
    wrapper: "MemoryRouter",
  },
  "react-router": {
    hooks: [
      "useNavigate",
      "useParams",
      "useLocation",
      "useSearchParams",
      "useOutletContext",
      "useNavigation",
      "useLoaderData",
    ],
    wrapper: "MemoryRouter",
  },
  "@tanstack/react-query": {
    hooks: [
      "useQuery",
      "useMutation",
      "useQueryClient",
      "useInfiniteQuery",
      "useSuspenseQuery",
    ],
    wrapper: "QueryClientProvider",
  },
  "react-hook-form": {
    // `useForm` creates its own context; the consumers of that context need a
    // parent form, which is a different requirement.
    hooks: ["useForm", "useFormContext", "useFieldArray", "useWatch", "useController"],
    wrapper: null,
    overrides: {
      useFormContext: "FormProvider",
      useFieldArray: "FormProvider",
      useWatch: "FormProvider",
      useController: "FormProvider",
    },
  },
  "react-i18next": { hooks: ["useTranslation"], wrapper: "I18nextProvider" },
  // Added after T1.2's first run surfaced these as UNIT_HOOK_WRAPPER_UNKNOWN
  // in admin and user — real third-party hooks, now stated rather than guessed.
  "react-dnd": { hooks: ["useDrag", "useDrop", "useDragLayer"], wrapper: "DndProvider" },
  // Embla returns a ref + api pair and reads no context — genuinely no wrapper.
  "embla-carousel-react": { hooks: ["useEmblaCarousel"], wrapper: null },
  "opencv-react-ts": { hooks: ["useOpenCv"], wrapper: "OpenCvProvider" },
  "react-redux": { hooks: ["useSelector", "useDispatch", "useStore"], wrapper: "Provider (redux)" },
  "next-themes": { hooks: ["useTheme"], wrapper: "ThemeProvider" },
  // React's own hooks never need a provider.
  react: { hooks: ["*"], wrapper: null },
};

/**
 * The wrapper a package hook requires, or `undefined` when the registry has no
 * opinion — which the caller must report rather than read as "none needed".
 */
export function hookWrapper(pkg: string, hook: string): string | null | undefined {
  const rule = HOOK_WRAPPERS[pkg];
  if (!rule) return undefined;
  if (rule.overrides && hook in rule.overrides) return rule.overrides[hook];
  if (rule.hooks.includes("*") || rule.hooks.includes(hook)) return rule.wrapper;
  return undefined;
}

/**
 * Local modules whose hooks are a MOCK SURFACE rather than a provider — a
 * toast is asserted by spying on it, not by wrapping the render in something.
 */
export const LOCAL_MOCK_SURFACE_HOOKS = new Set(["usetoast", "usetoaster"]);
