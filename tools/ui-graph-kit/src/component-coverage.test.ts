/**
 * `rendersIn` — component coverage for BOTH stacks (C18).
 *
 * The axis was React-only: an Angular `.staged.ts` that ran 44/44 green under
 * Karma counted as zero coverage, because only JSX positions were read.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rendersIn } from "./component-coverage.js";

test("rendersIn", async (t) => {
  await t.test("React: imported and used in JSX", () => {
    const src = `import { FormField } from "@/components/FormField";\nrender(<FormField label="x" />);`;
    assert.deepEqual(rendersIn(src, ["FormField"]), ["FormField"]);
  });

  await t.test("Angular: imported and passed to TestBed.createComponent", () => {
    const src = [
      `import { DIAgHeaderEntitlementsComponent } from "../../../app/x.component";`,
      `await TestBed.configureTestingModule({ declarations: [DIAgHeaderEntitlementsComponent] }).compileComponents();`,
      `const fixture = TestBed.createComponent(DIAgHeaderEntitlementsComponent);`,
    ].join("\n");
    assert.deepEqual(rendersIn(src, ["DIAgHeaderEntitlementsComponent"]), ["DIAgHeaderEntitlementsComponent"]);
  });

  await t.test("Angular: Testing Library render(Component, …)", () => {
    const src = `import { LoginComponent } from "./login.component";\nawait render(LoginComponent, { imports: [] });`;
    assert.deepEqual(rendersIn(src, ["LoginComponent"]), ["LoginComponent"]);
  });

  await t.test("Angular: listed in declarations only is compiled, not rendered", () => {
    const src = [
      `import { ChildComponent } from "./child.component";`,
      `import { ParentComponent } from "./parent.component";`,
      `TestBed.configureTestingModule({ declarations: [ParentComponent, ChildComponent] });`,
      `TestBed.createComponent(ParentComponent);`,
    ].join("\n");
    assert.deepEqual(rendersIn(src, ["ChildComponent", "ParentComponent"]), ["ParentComponent"]);
  });

  await t.test("a type-only mention is not coverage", () => {
    const src = `import type { LoginComponent } from "./login.component";\nlet c: LoginComponent;`;
    assert.deepEqual(rendersIn(src, ["LoginComponent"]), []);
  });
});
