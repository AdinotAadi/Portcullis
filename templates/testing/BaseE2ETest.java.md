# Wiring the recorder into a Java + TestNG Playwright suite

The recorder is injected with `addInitScript`, so the suite needs no per-test
changes — only these additions to your `BaseE2ETest`.

## 1. Imports and constants

```java
import java.lang.reflect.Method;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;
```

```java
/** Walk up from the module dir to the app root that owns the recorder. */
private static Path findRepoRoot() {
  Path p = Paths.get("").toAbsolutePath();
  for (int i = 0; i < 6 && p != null; i++) {
    if (Files.exists(p.resolve("scripts/ui-graph/tracer/recorder.js"))) return p;
    p = p.getParent();
  }
  return Paths.get("").toAbsolutePath();
}

private static final Path REPO_ROOT = findRepoRoot();
private static final Path RECORDER  = REPO_ROOT.resolve("scripts/ui-graph/tracer/recorder.js");
private static final Path TRACE_DIR =
    REPO_ROOT.resolve(System.getenv().getOrDefault("UI_TRACE_DIR", "ui-trace"));

private String currentTestName = "unknown";
private final List<String> traceEntries = new ArrayList<>();
```

## 2. Inject on every context

Put this wherever `browser.newContext(...)` is called. If your base class can
recreate contexts mid-test, inject at that single choke point so recreations are
covered too.

```java
context = browser.newContext(options);
if (Files.exists(RECORDER)) {
  context.addInitScript(RECORDER);
}
```

## 3. Capture the test name

```java
@BeforeMethod(alwaysRun = true)
public void beforeMethod(Method method) {
  currentTestName = method.getName();
  // ... existing setup
}
```

## 4. Capture before anything closes

A browser context owns the buffer, so it must be drained **before** the page or
context closes — including before a mid-test context recreation, otherwise
everything recorded so far is lost.

```java
/** Drain the page's buffer into the Java-side accumulator. */
protected void captureUiTrace() {
  if (page == null || page.isClosed()) return;
  try {
    Object raw = page.evaluate("() => window.__uiTraceDump ? window.__uiTraceDump() : '[]'");
    if (raw == null) return;
    traceEntries.addAll(splitJsonArray(raw.toString()));
  } catch (RuntimeException ignored) {
    // Tracing must never fail a test.
  }
}
```

Call it at the top of your context-recreation helper and in `@AfterMethod`
before the close calls, then write the file:

```java
@AfterMethod(alwaysRun = true)
public void afterMethod() {
  captureUiTrace();
  writeUiTrace();
  if (page != null) page.close();
  if (context != null) context.close();
}

private void writeUiTrace() {
  if (traceEntries.isEmpty()) return;
  String testName = getClass().getSimpleName() + "." + currentTestName;
  try {
    Files.createDirectories(TRACE_DIR);
    StringBuilder out = new StringBuilder();
    for (String entry : traceEntries) {
      out.append(entry, 0, entry.length() - 1)
         .append(",\"test\":\"").append(testName).append("\"}")
         .append(System.lineSeparator());
    }
    Files.writeString(TRACE_DIR.resolve(testName.replaceAll("[^a-zA-Z0-9]+", "-") + ".jsonl"),
                      out.toString());
  } catch (Exception ignored) {
    // never fail a run over tracing
  } finally {
    traceEntries.clear();
  }
}

/** Splits a flat JSON array of objects into its top-level elements. */
private static List<String> splitJsonArray(String json) {
  List<String> out = new ArrayList<>();
  int depth = 0, start = -1;
  boolean inString = false, escaped = false;
  for (int i = 0; i < json.length(); i++) {
    char c = json.charAt(i);
    if (inString) {
      if (escaped) escaped = false;
      else if (c == '\\') escaped = true;
      else if (c == '"') inString = false;
      continue;
    }
    if (c == '"') inString = true;
    else if (c == '{') { if (depth++ == 0) start = i; }
    else if (c == '}') { if (--depth == 0 && start >= 0) out.add(json.substring(start, i + 1)); }
  }
  return out;
}
```

## 5. Run

```bash
E2E_BASE_URL=https://<host> mvn test
npm run ui:coverage      # merges ui-trace/ automatically
```
