/**
 * QALC test-support: extract the text of a PDF so a spec can assert on what it
 * SAYS, not merely that a file arrived (G30).
 *
 * Written into the app's QALC spec dir when the `pdf-assertion` setup is
 * approved. Uses the app's own `pdfjs-dist` — add it only if it is not already
 * a dependency (`npm i -D pdfjs-dist`).
 *
 *   import { pdfText } from "../support/pdf";
 *   const download = await page.waitForEvent("download");
 *   const file = path.join(process.env.E2E_DOWNLOAD_DIR!, download.suggestedFilename());
 *   await download.saveAs(file);
 *   expect(await pdfText(file)).toContain("Certificate of Verification");
 *
 * Never assert on a rendered canvas or a screenshot of a PDF: that is
 * resolution- and font-dependent and flakes across machines. Text only.
 */

import { readFile } from "node:fs/promises";

/** One page's text, whitespace-normalised. */
export interface PdfPage {
  page: number;
  text: string;
}

async function loadPdfjs(): Promise<{
  getDocument: (src: { data: Uint8Array; isEvalSupported?: boolean }) => { promise: Promise<PdfDoc> };
}> {
  // The legacy build runs under plain Node (no DOM, no worker); the modern
  // build assumes a browser. Try the Node-safe entry first.
  for (const spec of ["pdfjs-dist/legacy/build/pdf.mjs", "pdfjs-dist/legacy/build/pdf.js", "pdfjs-dist"]) {
    try {
      return (await import(spec)) as never;
    } catch {
      /* try the next entry point */
    }
  }
  throw new Error(
    "pdfjs-dist is not installed in this app. The pdf-assertion setup uses the app's own copy — add it with `npm i -D pdfjs-dist`.",
  );
}

interface PdfDoc {
  numPages: number;
  getPage(n: number): Promise<{ getTextContent(): Promise<{ items: { str?: string }[] }> }>;
}

/** Text of every page, in order. */
export async function pdfPages(file: string): Promise<PdfPage[]> {
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(await readFile(file));
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  const out: PdfPage[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const content = await (await doc.getPage(n)).getTextContent();
    const text = content.items
      .map((i) => i.str ?? "")
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    out.push({ page: n, text });
  }
  return out;
}

/** The whole document's text, pages joined by a newline. */
export async function pdfText(file: string): Promise<string> {
  return (await pdfPages(file)).map((p) => p.text).join("\n");
}
