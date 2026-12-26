/**
 * `parseJUnitXml` — U6 of the Angular unit lane.
 *
 * The parser is the whole risk surface of `karma-run.ts`: everything else is
 * spawning a process and writing a file, but a parser that silently drops a
 * failure turns a red run green. It is pure, so it is tested without Karma, a
 * browser or a filesystem.
 *
 * The fixtures are `karma-junit-reporter`'s real output shape.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { collectionGapErrors, parseJUnitXml, testTitle } from "./karma-run.js";
import { fatalRunErrors } from "./vitest-run.js";

const ROOT = "D:/apps/websm_ui";
const SPEC = "src/__tests__/qalc/unit/staged/websm.orchestration.service.staged.ts";

const parse = (xml: string, requested: string[] = [SPEC]) =>
  parseJUnitXml(xml, { root: ROOT, requested });

test("parseJUnitXml", async (t) => {
  await t.test("the title does not repeat the describe chain or the file path", () => {
    // karma-junit-reporter writes the chain in BOTH `classname` and `name`,
    // and the staged entry adds a path-named wrapper, so the naive join
    // printed a 180-character path twice on every row.
    const cls =
      "./__tests__/qalc/unit/staged/websm.orchestration.service.staged.ts OrchestrationService";
    const name = cls + " issues GET to /api/Orchestration/GetFilterData";
    assert.equal(testTitle(cls, name), "OrchestrationService > issues GET to /api/Orchestration/GetFilterData");
  });

  await t.test("a title with no overlap is left alone", () => {
    assert.equal(testTitle("Svc", "does a thing"), "Svc > does a thing");
    assert.equal(testTitle("", "does a thing"), "does a thing");
  });

  await t.test("a raw '>' inside a quoted attribute does not drop the testcase", () => {
    // karma-junit-reporter escapes '<' but leaves '>' in attribute values. A describe titled
    // "copy inside <p-accordionTab> (P1)" became `&lt;p-accordionTab>`, the old `[^>]*` head
    // stopped at that '>', and the passing testcase vanished from results.json (live run 6).
    const { tests } = parse(`
<testsuites>
  <testsuite name="Chrome Headless" tests="2" errors="0" failures="1">
    <testcase name="X inside &lt;p-accordionTab> (P1) shows copy" time="0.01" classname="X inside &lt;p-accordionTab> (P1)"/>
    <testcase name="Y &lt;b> fails" time="0.01" classname="Y &lt;b>">
      <failure message="Expected &lt;a> to be 1" type="">stack</failure>
    </testcase>
  </testsuite>
</testsuites>`);
    assert.equal(tests.length, 2);
    assert.equal(tests[0].status, "passed");
    assert.equal(tests[1].status, "failed");
  });

  await t.test("reads a passing testcase", () => {
    const { tests } = parse(`
<testsuites>
  <testsuite name="Chrome Headless" tests="1" errors="0" failures="0">
    <testcase name="issues POST to smOrchestrationApi/api/Orchestration/AllLifeCycleLogs"
              time="0.012" classname="websm.orchestration.service OrchestrationService"/>
  </testsuite>
</testsuites>`);
    assert.equal(tests.length, 1);
    assert.equal(tests[0].status, "passed");
    assert.equal(tests[0].durationMs, 12);
    assert.equal(tests[0].retries, 0);
    assert.match(tests[0].title, / > issues POST to /);
  });

  await t.test("a self-closing testcase is a pass, not a skip", () => {
    // The reporter emits `<testcase … />` with no children for a pass. Reading
    // "no <failure> child" as anything but a pass would invert the run.
    const { tests } = parse(`<testsuite><testcase name="a" classname="c" time="0.1"/></testsuite>`);
    assert.equal(tests[0].status, "passed");
  });

  await t.test("captures a failure with its message AND stack", () => {
    const { tests } = parse(`
<testsuite>
  <testcase name="issues POST" classname="Svc" time="0.02">
    <failure type="">Expected &apos;GET&apos; to be &apos;POST&apos;.
    at &lt;Jasmine&gt;
    at UserContext.apply (src/x.staged.ts:14:31)</failure>
  </testcase>
</testsuite>`);
    assert.equal(tests[0].status, "failed");
    assert.equal(tests[0].errors.length, 1);
    assert.match(tests[0].errors[0].message, /Expected 'GET' to be 'POST'\./);
    assert.ok(tests[0].errors[0].stack, "a stack must be carried, not dropped");
    assert.match(String(tests[0].errors[0].stack), /x\.staged\.ts:14/);
  });

  await t.test("decodes XML entities, with `&amp;` resolved last", () => {
    // `&amp;lt;` must decode to the literal `&lt;`, not to `<`. Decoding
    // `&amp;` first would double-decode and corrupt any message containing an
    // escaped entity.
    const { tests } = parse(
      `<testsuite><testcase name="n" classname="c"><failure>a &amp;lt; b &amp;&amp; c &quot;q&quot;</failure></testcase></testsuite>`,
    );
    assert.equal(tests[0].errors[0].message, 'a &lt; b && c "q"');
  });

  await t.test("a skipped testcase is skipped, not failed", () => {
    const { tests } = parse(
      `<testsuite><testcase name="n" classname="c"><skipped/></testcase></testsuite>`,
    );
    assert.equal(tests[0].status, "skipped");
  });

  await t.test("multiple failures on one testcase are all captured", () => {
    const { tests } = parse(`
<testsuite>
  <testcase name="n" classname="c">
    <failure>first</failure>
    <failure>second</failure>
  </testcase>
</testsuite>`);
    assert.equal(tests[0].errors.length, 2);
  });

  await t.test("attributes a test to its requested file via the describe chain", () => {
    const { tests } = parse(
      `<testsuite><testcase name="n" classname="websm.orchestration.service OrchestrationService"/></testsuite>`,
    );
    assert.equal(tests[0].file, SPEC);
  });

  await t.test("the LONGEST matching basename wins when several could match", () => {
    const a = "src/__tests__/qalc/unit/staged/service.staged.ts";
    const b = "src/__tests__/qalc/unit/staged/reports-http.service.staged.ts";
    const { tests } = parse(
      `<testsuite><testcase name="n" classname="reports-http.service ReportHttpService"/></testsuite>`,
      [a, b],
    );
    assert.equal(tests[0].file, b, "a longer, more specific match must beat a shorter one");
  });

  await t.test("attributes a CLASS-named describe to a packet-id-named file", () => {
    // The real shape, and the one that broke on the first live run: the staged
    // file is named for its packet id, the `describe` for the exported symbol.
    // Neither string contains the other, so a one-way match attributes nothing
    // — and the zero-tests guard then fires a false alarm on a fully green run.
    const file =
      "src/__tests__/qalc/unit/staged/websm.src.ArconSMApp.modules.orchestration.orchestration.service.staged.ts";
    const { tests } = parse(
      `<testsuite><testcase name="issues POST" classname="OrchestrationService"/></testsuite>`,
      [file],
    );
    assert.equal(tests[0].file, file);
  });


  await t.test("the path-named describe wrapper makes attribution EXACT", () => {
    // `src/test-qalc.ts` loads each module inside `describe(<its path>)`, so
    // the staged basename appears verbatim in the chain. This must beat the
    // fuzzy pass outright -- it is a fact, not an inference.
    const orch = "src/__tests__/qalc/unit/staged/websm.src.ArconSMApp.modules.orchestration.orchestration.service.staged.ts";
    const rep = "src/__tests__/qalc/unit/staged/websm.src.ArconSMApp.modules.reports.services.reports-http.service.staged.ts";
    const { tests } = parse(
      `<testsuite>
         <testcase name="a" classname="./__tests__/qalc/unit/staged/websm.src.ArconSMApp.modules.orchestration.orchestration.service.staged.ts OrchestrationService"/>
         <testcase name="b" classname="./__tests__/qalc/unit/staged/websm.src.ArconSMApp.modules.reports.services.reports-http.service.staged.ts ReportHttpService"/>
       </testsuite>`,
      [orch, rep],
    );
    assert.equal(tests[0].file, orch);
    assert.equal(tests[1].file, rep, "the two files that COLLAPSED under inference must now separate");
  });
  await t.test("two packet ids sharing a generic tail may collide — a KNOWN limit", () => {
    const orch =
      "src/__tests__/qalc/unit/staged/websm.src.ArconSMApp.modules.orchestration.orchestration.service.staged.ts";
    const rep =
      "src/__tests__/qalc/unit/staged/websm.src.ArconSMApp.modules.reports.services.reports-http.service.staged.ts";
    const { tests } = parse(
      `<testsuite>
         <testcase name="a" classname="OrchestrationService"/>
         <testcase name="b" classname="ReportHttpService"/>
       </testsuite>`,
      [orch, rep],
    );
    // Both ids end `.service`, and `reports-http` vs `ReportHttp` differ by a
    // plural, so containment cannot separate them. The inference is allowed to
    // be wrong here; what must NOT happen is a wrong inference driving a hard
    // guard. karma-run.ts therefore suppresses its per-file claim whenever any
    // test is unattributed, and asserts only the unambiguous zero-tests case.
    assert.ok(
      [orch, rep, "unresolvedFile"].includes(tests[0].file),
      "must resolve to a requested file or be explicitly marked unresolved",
    );
    assert.ok([orch, rep, "unresolvedFile"].includes(tests[1].file));
  });

  await t.test("an unattributable test is marked, never guessed", () => {
    const { tests } = parse(
      `<testsuite><testcase name="n" classname="SomethingElse"/></testsuite>`,
    );
    assert.equal(tests[0].file, "unresolvedFile");
  });

  await t.test("a suite that failed to LOAD becomes a run error, not a silent zero", () => {
    // The N20 case in Karma's clothing: the bundle reported the file, the file
    // threw at import, and no testcase exists. Without this the run is "0
    // tests, exit 0" and reads as success.
    const { tests, suiteErrors } = parse(`
<testsuites>
  <testsuite name="websm.orchestration.service" tests="0" errors="1">
    <error message="Cannot read properties of undefined (reading &apos;injector&apos;)"/>
  </testsuite>
</testsuites>`);
    assert.equal(tests.length, 0);
    assert.equal(suiteErrors.length, 1);
    assert.match(suiteErrors[0].message, /failed to load/);
    assert.match(suiteErrors[0].message, /injector/);
  });

  await t.test("a suite WITH testcases produces no spurious load error", () => {
    const { suiteErrors } = parse(
      `<testsuite name="s"><testcase name="n" classname="c"/></testsuite>`,
    );
    assert.deepEqual(suiteErrors, []);
  });

  await t.test("tests the header counts but no testcase reports become a run error", () => {
    // The live run that motivated this: header tests="35", 31 testcases, an
    // afterAll error in system-out, and results.json said errors: [].
    const { tests, suiteErrors } = parse(`
<testsuite name="Chrome Headless 154" tests="4" errors="1" failures="0">
  <testcase name="row 1" classname="websm.orchestration.service S" time="0.004"/>
  <testcase name="row 2" classname="websm.orchestration.service S" time="0.003"/>
  <system-out><![CDATA[Chrome Headless 154 ERROR
  An error was thrown in afterAll
  TypeError: Failed to fetch
      at fetch (zone.js:1015:28)
]]></system-out>
</testsuite>`);
    assert.equal(tests.length, 2);
    assert.equal(suiteErrors.length, 2);
    assert.match(suiteErrors[0].message, /counted 4 test\(s\) but only 2/);
    assert.match(suiteErrors[0].message, /NOT EXECUTED/);
    assert.match(suiteErrors[1].message, /afterAll TypeError: Failed to fetch/);
  });

  await t.test("a browser error with every test reported is still a run error", () => {
    const { suiteErrors } = parse(
      `<testsuite name="s" tests="1" errors="1"><testcase name="n" classname="c"/></testsuite>`,
    );
    assert.equal(suiteErrors.length, 1);
    assert.match(suiteErrors[0].message, /browser-level error/);
  });

  await t.test("empty or junk input yields no tests rather than throwing", () => {
    assert.deepEqual(parse("").tests, []);
    assert.deepEqual(parse("not xml at all").tests, []);
  });

  await t.test("a realistic multi-test suite totals correctly", () => {
    const { tests } = parse(`
<testsuites>
  <testsuite name="Chrome Headless 120" tests="3" failures="1">
    <testcase name="row 1" classname="websm.orchestration.service S" time="0.004"/>
    <testcase name="row 2" classname="websm.orchestration.service S" time="0.003">
      <failure>Expected one matching request for criteria "Match by function", found none.</failure>
    </testcase>
    <testcase name="row 3" classname="websm.orchestration.service S" time="0.002"><skipped/></testcase>
  </testsuite>
</testsuites>`);
    assert.equal(tests.length, 3);
    assert.deepEqual(
      tests.map((x) => x.status),
      ["passed", "failed", "skipped"],
    );
    assert.ok(tests.every((x) => x.file === SPEC));
  });
});

/**
 * Run-error `kind` (decision 66, Prep). Prep reports a fatal run as
 * infrastructure and judges none of it, so the one Karma note the per-test
 * results survive — the attribution limit — must be `non-fatal`, and every
 * load / early-end / zero-collection error must stay `fatal`.
 */
test("run-error kind", async (t) => {
  const OTHER = "src/__tests__/qalc/unit/staged/websm.report-http.service.staged.ts";
  const passed = (file: string) => ({
    file,
    title: "t",
    status: "passed" as const,
    durationMs: 1,
    errors: [],
    retries: 0,
    projectName: null,
  });

  await t.test("every suite-level error parseJUnitXml emits is fatal", () => {
    const { suiteErrors } = parse(`
<testsuites>
  <testsuite name="websm.orchestration.service" tests="0" errors="1">
    <error message="Cannot read properties of undefined"/>
  </testsuite>
  <testsuite name="Chrome Headless 154" tests="4" errors="1" failures="0">
    <testcase name="row 1" classname="websm.orchestration.service S" time="0.004"/>
    <system-out>An error was thrown in afterAll</system-out>
  </testsuite>
</testsuites>`);
    assert.equal(suiteErrors.length, 3);
    assert.ok(suiteErrors.every((e) => e.kind === "fatal"));
  });

  await t.test("per-test failures carry no kind", () => {
    const { tests } = parse(
      `<testsuite name="s" tests="1"><testcase name="n" classname="websm.orchestration.service S"><failure>boom</failure></testcase></testsuite>`,
    );
    assert.equal(tests[0].errors.length, 1);
    assert.equal(tests[0].errors[0].kind, undefined);
  });

  await t.test("zero tests collected is fatal", () => {
    const errors = collectionGapErrors({
      root: ROOT, present: [SPEC], tests: [], specsExecuted: [], reporterParsed: true, exitCode: 0,
    });
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /ZERO tests/);
    assert.equal(errors[0].kind, "fatal");
  });

  await t.test("a confidently-attributed run with nothing missing has no run error", () => {
    const complete = collectionGapErrors({
      root: ROOT, present: [SPEC], tests: [passed(SPEC)], specsExecuted: [SPEC], reporterParsed: true, exitCode: 0,
    });
    assert.deepEqual(complete, []);
  });

  await t.test("the per-file gap branch is fatal", () => {
    // Driven with inputs the runner cannot itself produce today (`fileFor`
    // only ever returns a requested file, so equal counts imply no gap) — the
    // point is the kind the branch writes, should attribution ever change.
    const X = "src/__tests__/qalc/unit/staged/websm.x.staged.ts";
    const gap = collectionGapErrors({
      root: ROOT,
      present: [SPEC, OTHER],
      tests: [passed(SPEC), passed(X)],
      specsExecuted: [SPEC, X],
      reporterParsed: true,
      exitCode: 0,
    });
    assert.equal(gap.length, 1);
    assert.match(gap[0].message, /produced NO tests/);
    assert.equal(gap[0].kind, "fatal");
  });

  await t.test("the partial-attribution warning is non-fatal — counts are exact", () => {
    const unresolved = collectionGapErrors({
      root: ROOT,
      present: [SPEC, OTHER],
      tests: [passed(SPEC), passed("unresolvedFile")],
      specsExecuted: [SPEC],
      reporterParsed: true,
      exitCode: 0,
    });
    assert.equal(unresolved.length, 1);
    assert.match(unresolved[0].message, /could not be attributed/);
    assert.match(unresolved[0].message, /pass\/fail counts above are unaffected and are exact/);
    assert.equal(unresolved[0].kind, "non-fatal");
    assert.deepEqual(fatalRunErrors(unresolved), []);

    // The collapse case (two files onto one) is the same warning, same kind.
    const collapsed = collectionGapErrors({
      root: ROOT,
      present: [SPEC, OTHER],
      tests: [passed(SPEC), passed(SPEC)],
      specsExecuted: [SPEC],
      reporterParsed: true,
      exitCode: 0,
    });
    assert.match(collapsed[0].message, /collapsed two files onto one/);
    assert.equal(collapsed[0].kind, "non-fatal");
  });

  await t.test("no parsed report: nothing claimed here (the no-XML error covers it)", () => {
    assert.deepEqual(
      collectionGapErrors({ root: ROOT, present: [SPEC], tests: [], specsExecuted: [], reporterParsed: false, exitCode: 1 }),
      [],
    );
  });
});
