/**
 * Acceptance tests for the zod field walker (`extractZodFields`).
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `scan.ts` is a hand-rolled, bracket-balanced text walker with no type
 * information, and §5.4 of a module packet hands its output to a designer as
 * *the thing to assert*. When it under-reports, the packet prints a partial
 * table under the banner "every field", a designer builds a fixture from it in
 * good faith, and the failure surfaces only at execution as `…=Required` — with
 * nothing in the artifact chain able to say why.
 *
 * That is exactly what happened on the first real run: eleven required fields
 * across seven schemas were dropped, producing 26 red rows from six
 * independently truncated tables.
 *
 * So the contract these tests pin is not "the walker resolves everything" —
 * it cannot, being a text walker. It is:
 *
 *     every `key:` inside a `z.object({...})` lands in EXACTLY ONE of
 *     `fields` (read as a rule) or `unresolved` (recorded, not discarded)
 *
 * A field that is in neither is the defect. Run:
 *
 *     npx tsx --test src/scan.zod.test.ts
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { extractZodFields, resolveZodSchemas } from "./scan.js";

/** Every key the walker saw, in either bucket. */
const seen = (t: string): string[] => {
  const { fields, unresolved } = extractZodFields(t);
  return [...fields.keys(), ...unresolved.keys()].sort();
};

describe("inline z. chains — the case that already worked", () => {
  test("captures each field with its complete chain", () => {
    const { fields, unresolved } = extractZodFields(`
      const s = z.object({
        otp: z.string().length(6, "Enter the 6-digit OTP."),
        agreed: z.boolean(),
      });
    `);
    assert.equal(fields.get("otp"), 'z.string().length(6, "Enter the 6-digit OTP.")');
    assert.equal(fields.get("agreed"), "z.boolean()");
    assert.equal(unresolved.size, 0);
  });

  test("a chain spanning several lines collapses to one", () => {
    const { fields } = extractZodFields(`
      const s = z.object({
        tenantKey: z
          .string()
          .trim()
          .min(1, "Tenant key is required."),
      });
    `);
    assert.equal(
      fields.get("tenantKey"),
      'z .string() .trim() .min(1, "Tenant key is required.")',
    );
  });

  test("the trailing field before } is captured even with no comma", () => {
    const { fields } = extractZodFields(`z.object({ a: z.string(), b: z.number() })`);
    assert.deepEqual([...fields.keys()], ["a", "b"]);
  });

  test("a rule whose argument contains a brace or comma stays whole", () => {
    const { fields } = extractZodFields(
      `z.object({ role: z.enum(["admin", "user"], { message: "Pick one, please." }) })`,
    );
    assert.equal(
      fields.get("role"),
      'z.enum(["admin", "user"], { message: "Pick one, please." })',
    );
  });
});

describe("values the walker cannot read as a rule — recorded, never dropped", () => {
  test("a shared const reference is recorded with its expression", () => {
    const { fields, unresolved } = extractZodFields(`
      const s = z.object({
        email: emailField,
        password: z.string().min(12, "Too short."),
      });
    `);
    assert.equal(fields.has("email"), false, "not readable as a rule");
    assert.equal(unresolved.get("email"), "emailField", "but must still be reported");
    assert.equal(fields.get("password"), 'z.string().min(12, "Too short.")');
  });

  test("a reference to another schema is recorded", () => {
    const { unresolved } = extractZodFields(`
      z.object({ billing: tenantBillingSchema, branding: tenantBrandingSchema })
    `);
    assert.deepEqual([...unresolved.keys()].sort(), ["billing", "branding"]);
  });

  test("a helper call is recorded", () => {
    const { unresolved } = extractZodFields(
      `z.object({ email: requiredEmail("Enter an email."), n: trimmed(1) })`,
    );
    assert.equal(unresolved.get("email"), 'requiredEmail("Enter an email.")');
    assert.equal(unresolved.get("n"), "trimmed(1)");
  });

  test("a derived chain off a named schema is recorded", () => {
    const { unresolved } = extractZodFields(`z.object({ meta: draftMetaSchema.optional() })`);
    assert.equal(unresolved.get("meta"), "draftMetaSchema.optional()");
  });

  test("an aliased zod import is recorded rather than silently lost", () => {
    const { unresolved } = extractZodFields(`z.object({ email: zod.string().email() })`);
    assert.equal(unresolved.get("email"), "zod.string().email()");
  });

  test("z.array(otherSchema) IS a rule — it begins with z.", () => {
    const { fields } = extractZodFields(
      `z.object({ tenants: z.array(tenantDraftSchema).min(1, "At least one.") })`,
    );
    assert.equal(fields.get("tenants"), 'z.array(tenantDraftSchema).min(1, "At least one.")');
  });

  test("the union of both buckets accounts for every key present", () => {
    assert.deepEqual(
      seen(`z.object({ a: z.string(), b: sharedConst, c: helper(), d: other.optional() })`),
      ["a", "b", "c", "d"],
    );
  });
});

describe("nested object literals must not leak into the parent", () => {
  test("a nested z.object is one field, not several", () => {
    const { fields, unresolved } = extractZodFields(`
      const s = z.object({
        name: z.string(),
        address: z.object({ city: z.string(), zip: z.string() }),
      });
    `);
    assert.deepEqual(
      [...fields.keys()].sort(),
      ["address", "name"],
      "city/zip belong to address, not to the parent schema",
    );
    assert.equal(unresolved.size, 0);
    assert.match(fields.get("address") ?? "", /^z\.object\(/);
  });

  test("a plain nested object literal does not contribute keys either", () => {
    const { fields } = extractZodFields(
      `z.object({ role: z.enum(["a"], { message: "no", description: "x" }) })`,
    );
    assert.deepEqual([...fields.keys()], ["role"]);
  });

  test("sibling schemas after a nested one are still found", () => {
    const { fields } = extractZodFields(`
      const a = z.object({ inner: z.object({ deep: z.string() }) });
      const b = z.object({ top: z.number() });
    `);
    assert.equal(fields.has("top"), true, "the second schema must still be walked");
    assert.equal(fields.has("deep"), false, "but the nested key must not leak");
  });
});

describe("things that are not fields", () => {
  test("ctx.addIssue inside superRefine does not register a field", () => {
    const { fields, unresolved } = extractZodFields(`
      const s = z.object({ a: z.string() }).superRefine((v, ctx) => {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "nope" });
      });
    `);
    assert.equal(fields.has("code"), false);
    assert.equal(unresolved.has("code"), false);
  });

  test("text with no z.object yields nothing", () => {
    const { fields, unresolved } = extractZodFields(`const x = { a: 1, b: 2 };`);
    assert.equal(fields.size, 0);
    assert.equal(unresolved.size, 0);
  });
});

describe("derived schemas — resolveZodSchemas", () => {
  const raw = (o: Record<string, string>) => new Map(Object.entries(o));

  test("an inline schema resolves to its own fields", () => {
    const r = resolveZodSchemas(raw({ base: `z.object({ a: z.string(), b: z.number() })` }));
    assert.deepEqual([...r.get("base")!.fields.keys()].sort(), ["a", "b"]);
    assert.equal(r.get("base")!.derivedFrom, undefined);
  });

  test(".extend() is base fields plus the added literal", () => {
    const r = resolveZodSchemas(
      raw({
        base: `z.object({ a: z.string() })`,
        derived: `base.extend({ b: z.number(), c: sharedConst })`,
      }),
    );
    const d = r.get("derived")!;
    assert.deepEqual([...d.fields.keys()].sort(), ["a", "b"]);
    assert.equal(d.unresolved.get("c"), "sharedConst", "an unreadable added field is declared");
    assert.deepEqual(d.derivedFrom, { base: "base", op: "extend" });
  });

  test(".pick() narrows to the mask", () => {
    const r = resolveZodSchemas(
      raw({
        base: `z.object({ a: z.string(), b: z.number(), c: z.boolean() })`,
        picked: `base.pick({ a: true, c: true })`,
      }),
    );
    assert.deepEqual([...r.get("picked")!.fields.keys()].sort(), ["a", "c"]);
  });

  test(".omit() removes the mask", () => {
    const r = resolveZodSchemas(
      raw({
        base: `z.object({ a: z.string(), b: z.number() })`,
        rest: `base.omit({ b: true })`,
      }),
    );
    assert.deepEqual([...r.get("rest")!.fields.keys()], ["a"]);
  });

  test(".merge() unions both field sets", () => {
    const r = resolveZodSchemas(
      raw({
        one: `z.object({ a: z.string() })`,
        two: `z.object({ b: z.number() })`,
        both: `one.merge(two)`,
      }),
    );
    assert.deepEqual([...r.get("both")!.fields.keys()].sort(), ["a", "b"]);
  });

  test(".refine() changes validation, not the field set", () => {
    const r = resolveZodSchemas(
      raw({
        base: `z.object({ pw: z.string(), confirm: z.string() })`,
        checked: `base.refine((v) => v.pw === v.confirm, { message: "Must match." })`,
      }),
    );
    assert.deepEqual([...r.get("checked")!.fields.keys()].sort(), ["confirm", "pw"]);
    assert.deepEqual(r.get("checked")!.derivedFrom, { base: "base", op: "refine" });
  });

  test("a base declared LATER still resolves — order must not matter", () => {
    const r = resolveZodSchemas(
      raw({
        derived: `base.extend({ b: z.number() })`,
        base: `z.object({ a: z.string() })`,
      }),
    );
    assert.deepEqual([...r.get("derived")!.fields.keys()].sort(), ["a", "b"]);
  });

  test("a base outside this file is DECLARED, never guessed at", () => {
    const r = resolveZodSchemas(raw({ derived: `importedSchema.pick({ email: true })` }));
    const d = r.get("derived")!;
    assert.equal(d.fields.size, 0, "no fields may be invented");
    assert.deepEqual(d.derivedFrom, { base: "importedSchema", op: "pick" });
    assert.equal(d.unresolved.has("<derived>"), true, "the gap is reported");
  });

  test("an operator the walker does not model keeps the base and declares itself", () => {
    const r = resolveZodSchemas(
      raw({ base: `z.object({ a: z.string() })`, odd: `base.transmogrify({ x: 1 })` }),
    );
    const d = r.get("odd")!;
    assert.deepEqual([...d.fields.keys()], ["a"], "base fields are real, keep them");
    assert.equal(d.unresolved.has("<transmogrify>"), true, "but say what was not modelled");
  });
});

describe("shared consts — resolved from the same file, not guessed", () => {
  const raw = (o: Record<string, string>) => new Map(Object.entries(o));

  test("a field naming a local const gets that const's rule", () => {
    const r = resolveZodSchemas(
      raw({ s: `z.object({ email: emailField, name: z.string() })` }),
      raw({ emailField: `z.string().email("Enter a valid email address.")` }),
    );
    const t = r.get("s")!;
    assert.equal(t.fields.get("email"), 'z.string().email("Enter a valid email address.")');
    assert.equal(t.unresolved.has("email"), false, "no longer a gap once recovered");
  });

  test("a reference to another SCHEMA stays declared, not flattened", () => {
    const r = resolveZodSchemas(
      raw({
        inner: `z.object({ a: z.string() })`,
        outer: `z.object({ billing: inner })`,
      }),
      raw({ inner: `z.object({ a: z.string() })` }),
    );
    const t = r.get("outer")!;
    assert.equal(t.unresolved.get("billing"), "inner", "named as a reference");
    assert.equal(t.fields.has("a"), false, "inner's fields belong to inner's own table");
  });

  test("a const that is not a rule is left declared", () => {
    const r = resolveZodSchemas(
      raw({ s: `z.object({ x: someHelper })` }),
      raw({ someHelper: `makeThing({ a: 1 })` }),
    );
    assert.equal(r.get("s")!.unresolved.get("x"), "someHelper");
  });

  test("with no consts supplied nothing is invented", () => {
    const r = resolveZodSchemas(raw({ s: `z.object({ email: emailField })` }));
    assert.equal(r.get("s")!.unresolved.get("email"), "emailField");
    assert.equal(r.get("s")!.fields.size, 0);
  });
});
