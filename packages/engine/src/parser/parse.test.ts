import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { sfmcProfile } from "../profiles/sfmc.js";
import { getAttr, parse } from "./parse.js";

const p = (html: string) => parse(html, sfmcProfile);

describe("parse: tags and attributes", () => {
  it("gives exact offsets for open tags and close tags", () => {
    const html = '<p class="x">Hi <a href="https://www.example.com/a">there</a></p>';
    const doc = p(html);
    const a = doc.tags.find((t) => t.name === "a")!;
    expect(html.slice(a.start, a.end)).toBe('<a href="https://www.example.com/a">');
    expect(html.slice(a.closeStart!, a.closeEnd!)).toBe("</a>");
  });

  it("reads quoted, single-quoted, unquoted and valueless attributes", () => {
    const html = `<img src="a.png" alt='A b' width=40 hidden DATA-X = "1">`;
    const img = p(html).tags.find((t) => t.name === "img")!;
    const by = Object.fromEntries(img.attrs.map((a) => [a.name, a]));
    expect(by.src).toMatchObject({ value: "a.png", quote: '"' });
    expect(by.alt).toMatchObject({ value: "A b", quote: "'" });
    expect(by.width).toMatchObject({ value: "40", quote: "" });
    expect(by.hidden).toMatchObject({ value: null, quote: null });
    expect(by["data-x"]).toMatchObject({ value: "1" });
    for (const a of img.attrs) {
      if (a.value !== null) expect(html.slice(a.valueStart, a.valueEnd)).toBe(a.value);
    }
  });

  it("keeps tokens inside attribute values exactly as written", () => {
    const html = '<a href="%%=RedirectTo(@url)=%%" title="Hi %%FirstName%%">x</a>';
    const a = getAttr(p(html).tags[0]!, "href")!;
    expect(a.value).toBe("%%=RedirectTo(@url)=%%");
    expect(html.slice(a.valueStart, a.valueEnd)).toBe("%%=RedirectTo(@url)=%%");
  });

  it("preserves whitespace inside href values", () => {
    const html = '<a href="https://www.example.com/x ">y</a>';
    expect(p(html).links[0]!.href.value).toBe("https://www.example.com/x ");
  });

  it("does not let AMPscript confuse the HTML parser", () => {
    const html =
      '%%[ IF @a < 3 AND @b > 1 THEN SET @c = "<a href=\'x\'>" ENDIF ]%%<a href="https://www.example.com">y</a>';
    const doc = p(html);
    expect(doc.links).toHaveLength(1);
    expect(doc.regions[0]!.kind).toBe("ampBlock");
  });

  it("does not look inside mso conditional blocks", () => {
    const html =
      '<!--[if mso]><a href="https://hidden.example.com">x</a><![endif]--><a href="https://www.example.com">y</a>';
    expect(p(html).links.map((l) => l.href.value)).toEqual(["https://www.example.com"]);
  });
});

describe("parse: derived elements", () => {
  it("extracts links with href attr, content span and visible text", () => {
    const html =
      '<a name="top"></a><a href="">Empty</a><a href="https://www.example.com/s">  Shop <b>now</b>  </a>';
    const { links } = p(html);
    expect(links.map((l) => l.href.value)).toEqual(["", "https://www.example.com/s"]);
    expect(links[1]!.text).toBe("Shop now");
    expect(html.slice(links[1]!.content!.start, links[1]!.content!.end)).toBe(
      "  Shop <b>now</b>  ",
    );
  });

  it("distinguishes missing alt, empty alt and filled alt on images", () => {
    const html =
      '<img src="a.png"><img src="b.png" alt=""><img src="c.png" alt="Shoes" width="1" height="1">';
    const imgs = p(html).images;
    expect(imgs.map((i) => i.alt?.value ?? "MISSING")).toEqual(["MISSING", "", "Shoes"]);
    expect(imgs[2]!.width).toBe("1");
    expect(imgs[2]!.height).toBe("1");
    expect(imgs[0]!.src?.value).toBe("a.png");
  });

  it("extracts headings with level and text", () => {
    const html = "<h1>Big</h1><h3 style='x'>Small <i>one</i></h3>";
    expect(p(html).headings.map((h) => [h.level, h.text])).toEqual([
      [1, "Big"],
      [3, "Small one"],
    ]);
  });

  it("finds tables and the html lang attribute", () => {
    const html = '<html lang="en"><table role="presentation"></table><table></table></html>';
    const doc = p(html);
    expect(doc.tables).toHaveLength(2);
    expect(getAttr(doc.tables[0]!, "role")?.value).toBe("presentation");
    expect(doc.htmlLang?.value).toBe("en");
  });

  it("reports no html lang when missing", () => {
    expect(p("<html><body>x</body></html>").htmlLang).toBeUndefined();
  });

  it("builds text blocks that skip script, style and comments", () => {
    const html =
      "<style>p{color:red}</style><p>Hello world</p><!-- note --><script>var a=1</script><p>  </p><p>Bye</p>";
    expect(p(html).textBlocks.map((t) => t.text)).toEqual(["Hello world", "Bye"]);
  });

  it("keeps tokens in visible text but drops AMPscript blocks and mso content", () => {
    const html =
      "<p>Hi %%FirstName%%</p>%%[ SET @x = 1 ]%%<!--[if mso]><p>Outlook only</p><![endif]--><p>%%=v(@x)=%% ok</p>";
    expect(p(html).textBlocks.map((t) => t.text)).toEqual(["Hi %%FirstName%%", "%%=v(@x)=%% ok"]);
  });

  it("text block spans contain what the text claims", () => {
    const html = "<p>One</p><p>Two  three</p>";
    for (const b of p(html).textBlocks) {
      expect(html.slice(b.start, b.end)).toContain(b.text.split(" ")[0]!);
    }
  });
});

describe("parse: tolerance", () => {
  it("never throws and reports an unparsed tail for an unterminated tag", () => {
    const html = '<p>ok</p><a href="oops\n<table><tr><td>cell';
    const doc = p(html);
    expect(doc.issues.some((i) => i.kind === "unparsed-tail")).toBe(true);
    expect(doc.issues[0]!.start).toBeGreaterThan(0);
  });

  it("reports no issues for a clean document", () => {
    expect(p("<p>fine</p>\n").issues).toEqual([]);
  });

  it("handles unclosed elements and implied closes without crashing", () => {
    const doc = p("<table><tr><td>cell<p>one<p>two");
    expect(doc.tags.length).toBeGreaterThan(3);
  });

  it("parses empty and whitespace-only input", () => {
    expect(p("").tags).toEqual([]);
    expect(p("  \n ").textBlocks).toEqual([]);
  });

  it("never throws on arbitrary strings and keeps offsets in range (property)", () => {
    const alphabet = fc.constantFrom(
      "<",
      ">",
      "/",
      "a",
      "p",
      " ",
      '"',
      "'",
      "=",
      "%%",
      "%%[",
      "]%%",
      "%%=",
      "=%%",
      "<!--",
      "-->",
      "<!--[if mso]>",
      "<![endif]-->",
      "href",
      "\n",
      "😀",
      "&amp;",
      "<script>",
      "</script>",
    );
    fc.assert(
      fc.property(
        fc.array(alphabet, { maxLength: 40 }).map((a) => a.join("")),
        (html) => {
          const doc = p(html);
          expect(doc.masked.length).toBe(html.length);
          for (const t of doc.tags) {
            expect(t.start).toBeGreaterThanOrEqual(0);
            expect(t.end).toBeLessThanOrEqual(html.length);
            expect(html[t.start]).toBe("<");
            for (const a of t.attrs) {
              expect(a.start).toBeGreaterThanOrEqual(t.start);
              expect(a.end).toBeLessThanOrEqual(t.end);
              if (a.value !== null) expect(html.slice(a.valueStart, a.valueEnd)).toBe(a.value);
            }
          }
          for (const b of doc.textBlocks) expect(b.end).toBeLessThanOrEqual(html.length);
        },
      ),
      { numRuns: 300 },
    );
  });
});
