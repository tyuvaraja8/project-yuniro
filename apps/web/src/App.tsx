import { useEffect, useState } from "preact/hooks";
import type { Api, BrandInfo, DemoSample, Health, ProfileInfo } from "./api.js";
import { Banner } from "./components/Banner.js";
import { Explanations } from "./components/Explanations.js";
import { Breakdown, Blockers, MarkedOk, Warnings } from "./components/Findings.js";
import { AppliedChanges, ReviewQueue } from "./components/Fixes.js";
import { HtmlView, Preview } from "./components/Html.js";
import { Progress } from "./components/Progress.js";
import { Summary } from "./components/Summary.js";
import { useSession } from "./session.js";

type Page = "analyze" | "queue" | "applied";

interface Route {
  page: Page;
  id?: string;
}

/** Routes live in the hash, so reloading a page keeps its analysis: `#/queue?id=...`. */
export function parseHash(hash: string): Route {
  const [path = "", query = ""] = hash.replace(/^#/, "").split("?");
  const id = new URLSearchParams(query).get("id") ?? undefined;
  const page: Page = path === "/queue" ? "queue" : path === "/applied" ? "applied" : "analyze";
  return { page, ...(id && /^[0-9a-f]{32}$/.test(id) ? { id } : {}) };
}

const hashFor = (page: Page, id?: string): string =>
  `#${page === "analyze" ? "/" : `/${page}`}${id ? `?id=${id}` : ""}`;

function InputPanel({
  api,
  busy,
  open,
  brands,
  profiles,
  demos,
  aiDemo,
  onAnalyze,
  onClear,
}: {
  api: Api;
  busy: boolean;
  open: boolean;
  brands: BrandInfo[];
  profiles: ProfileInfo[];
  demos: DemoSample[];
  aiDemo: boolean;
  onAnalyze(input: {
    html: string;
    brand?: string;
    profile?: string;
    subject?: string;
    preheader?: string;
  }): void;
  onClear(): void;
}) {
  const [html, setHtml] = useState("");
  const [subject, setSubject] = useState("");
  const [preheader, setPreheader] = useState("");
  const [brand, setBrand] = useState<string | undefined>();
  const [profile, setProfile] = useState<string | undefined>();
  const defaultProfile = profiles.find((p) => p.isDefault)?.id ?? "sfmc";
  const chosenProfile = profile ?? defaultProfile;
  const [problem, setProblem] = useState<string | undefined>();
  const chosenBrand = brand ?? brands.find((b) => b.isDefault)?.id ?? brands[0]?.id;

  const submit = (): void => {
    if (html.trim() === "") {
      setProblem("Paste the email HTML to check.");
      return;
    }
    setProblem(undefined);
    onAnalyze({
      html,
      ...(brands.length > 1 && chosenBrand ? { brand: chosenBrand } : {}),
      ...(chosenProfile !== defaultProfile ? { profile: chosenProfile } : {}),
      ...(subject.trim() !== "" ? { subject } : {}),
      ...(preheader.trim() !== "" ? { preheader } : {}),
    });
  };

  const loadSample = async (): Promise<void> => {
    try {
      const s = await api.sample();
      setHtml(s.html);
      setFileName(undefined);
      setSubject(s.subject ?? "");
      setPreheader(s.preheader ?? "");
      setProblem(undefined);
    } catch {
      setProblem("The sample email could not be loaded.");
    }
  };

  const MAX_FILE_BYTES = 2 * 1024 * 1024; // the most the server checks
  const [fileName, setFileName] = useState<string | undefined>();
  const loadFile = async (input: HTMLInputElement): Promise<void> => {
    const file = input.files?.[0];
    input.value = ""; // choosing the same file again must still fire
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      setProblem("That file is larger than 2 MB, which is the most this tool checks.");
      return;
    }
    try {
      const text = await file.text();
      if (!text.includes("<")) {
        setProblem("That file does not look like HTML. Choose an .html file.");
        return;
      }
      setHtml(text);
      setFileName(file.name);
      setProblem(undefined);
    } catch {
      setProblem("That file could not be read.");
    }
  };

  const loadDemo = (d: DemoSample): void => {
    setHtml(d.html);
    setFileName(undefined);
    setSubject(d.subject ?? "");
    setPreheader(d.preheader ?? "");
    setProblem(undefined);
  };

  return (
    <details class="input-panel" open={open}>
      <summary>
        <h2>Email input</h2>
      </summary>
      <form onSubmit={(e) => e.preventDefault()}>
        <label class="file-pick">
          Upload an HTML file
          <input
            type="file"
            id="html-file"
            accept=".html,.htm,.txt,text/html"
            onChange={(e) => void loadFile(e.target as HTMLInputElement)}
          />
        </label>
        {fileName && <p class="muted">Loaded {fileName}. You can still edit it below.</p>}
        <label>
          Email HTML
          <textarea
            id="html"
            rows={10}
            value={html}
            onInput={(e) => setHtml((e.target as HTMLTextAreaElement).value)}
            spellcheck={false}
          />
        </label>
        <label>
          Subject (optional)
          <input
            id="subject"
            value={subject}
            onInput={(e) => setSubject((e.target as HTMLInputElement).value)}
          />
        </label>
        <label>
          Preheader (optional)
          <input
            id="preheader"
            value={preheader}
            onInput={(e) => setPreheader((e.target as HTMLInputElement).value)}
          />
        </label>
        {brands.length > 1 && (
          <label>
            Brand ruleset
            <select
              id="brand"
              value={chosenBrand}
              onChange={(e) => setBrand((e.target as HTMLSelectElement).value)}
            >
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.id}
                  {b.isDefault ? " (default)" : ""}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Platform
          <select
            id="profile"
            aria-label="Platform profile"
            disabled={profiles.length < 2}
            value={chosenProfile}
            onChange={(e) => setProfile((e.target as HTMLSelectElement).value)}
          >
            {profiles.length < 2 ? (
              <option value="sfmc">Salesforce Marketing Cloud (SFMC)</option>
            ) : (
              profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id === "sfmc" ? "Salesforce Marketing Cloud (SFMC)" : p.id}
                </option>
              ))
            )}
          </select>
        </label>
        {problem && (
          <p role="alert" class="error">
            {problem}
          </p>
        )}
        <div class="row-actions">
          <button type="button" id="analyze" disabled={busy} onClick={submit}>
            Analyze
          </button>
          <button
            type="button"
            id="sample"
            class="secondary"
            disabled={busy}
            onClick={() => void loadSample()}
          >
            Load broken sample
          </button>
          <button
            type="button"
            class="secondary"
            onClick={() => {
              setHtml("");
              setFileName(undefined);
              setSubject("");
              setPreheader("");
              setProblem(undefined);
              onClear();
            }}
          >
            Clear
          </button>
        </div>
        {demos.length > 0 && (
          <div class="demo-samples">
            {aiDemo ? (
              <p class="muted">
                <span class="badge ai">AI demo</span> These synthetic samples are the only emails
                the AI features will read. Pasted or edited emails are never sent to a model.
              </p>
            ) : (
              <p class="muted">
                Demo samples: made-up emails with typical problems, to try the checks, Auto fixes
                and the typed fixes.
              </p>
            )}
            <div class="row-actions">
              {demos.map((d) => (
                <button
                  type="button"
                  key={d.id}
                  class="secondary"
                  data-demo-sample={d.id}
                  disabled={busy}
                  onClick={() => loadDemo(d)}
                >
                  Load {d.title}
                </button>
              ))}
            </div>
          </div>
        )}
      </form>
    </details>
  );
}

export function App({ api }: { api: Api }) {
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash));
  const [health, setHealth] = useState<Health | undefined>();
  const [brands, setBrands] = useState<BrandInfo[]>([]);
  const [profiles, setProfiles] = useState<ProfileInfo[]>([]);
  const [demos, setDemos] = useState<DemoSample[]>([]);
  const session = useSession(api, route.id);
  const { state } = session;

  useEffect(() => {
    const onHash = (): void => setRoute(parseHash(window.location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    api.health().then(setHealth, () => undefined);
    api.brands().then(setBrands, () => undefined);
    api.profiles().then(setProfiles, () => undefined);
    api.demoSamples().then(setDemos, () => undefined);
  }, [api]);

  // the address names the analysis: follow it when it changes (Back button, a pasted link)
  useEffect(() => {
    if (route.id && route.id !== state.id) session.open(route.id);
  }, [route.id]);

  // an address that names an analysis the server no longer has: drop the id, keep the message
  useEffect(() => {
    if (state.missing && route.id) window.location.hash = hashFor("analyze");
  }, [state.missing, route.id]);

  const go = (page: Page): void => {
    window.location.hash = hashFor(page, state.id);
  };

  const analyze = async (input: { html: string; subject?: string; preheader?: string }) => {
    const id = await session.start(input);
    if (id) window.location.hash = hashFor("analyze", id);
  };

  const analysis = state.analysis;
  const proposed = state.patches.filter((p) => p.state === "proposed").length;
  const actions = {
    busy: state.busy,
    markOk: session.markOk,
    clearOk: session.clearOk,
    apply: session.apply,
    offers: analysis?.guided ?? [],
    guidedFix: session.guidedFix,
    subject: analysis?.input.subject ?? "",
    changeSubject: session.changeSubject,
    preheader: analysis?.input.preheader ?? "",
    changePreheader: session.changePreheader,
  };
  const suggestable = (analysis?.guided ?? []).some(
    (g) => g.kind !== "subject" && g.kind !== "preheader" && g.kind !== "text",
  );

  const needAnalysis = (
    <p class="empty">
      {state.starting ? "Loading the analysis…" : "Run a check first; its fixes will show up here."}
    </p>
  );

  return (
    <div class="app">
      <header class="top">
        <h1 class="brand">Email Pre-Flight QA</h1>
        <nav aria-label="Pages">
          <button
            type="button"
            aria-current={route.page === "analyze"}
            onClick={() => go("analyze")}
          >
            Analyze
          </button>
          <button type="button" aria-current={route.page === "queue"} onClick={() => go("queue")}>
            Review queue{proposed > 0 ? ` (${proposed})` : ""}
          </button>
          <button
            type="button"
            aria-current={route.page === "applied"}
            onClick={() => go("applied")}
          >
            Applied changes
          </button>
          {state.id && (
            <a class="export" href={api.exportUrl(state.id)} target="_blank" rel="noopener">
              Export report
            </a>
          )}
        </nav>
      </header>

      <main>
        {state.error && (
          <p role="alert" class="error">
            {state.error}
          </p>
        )}
        {state.notice && (
          <p role="status" class="notice">
            {state.notice}
          </p>
        )}
        {state.streamLost && !state.finished && (
          <p role="status" class="notice">
            The live connection was interrupted. Showing the latest saved results.
          </p>
        )}

        {route.page === "analyze" && (
          <>
            <InputPanel
              api={api}
              busy={state.starting || state.busy}
              open={!analysis}
              brands={brands}
              profiles={profiles}
              demos={demos}
              aiDemo={health?.aiDemo === true}
              onAnalyze={(i) => void analyze(i)}
              onClear={() => {
                session.reset();
                window.location.hash = hashFor(route.page);
              }}
            />
            {state.starting && !analysis && <p class="loading">Starting the check…</p>}
            {!state.starting && !analysis && !state.error && (
              <p class="empty">
                Paste a finished email, or load the broken sample, and press Analyze. You get GO or
                NO-GO, the blockers that matter most, and fixes you can apply.
              </p>
            )}
            {analysis && (
              <>
                <Banner analysis={analysis} finished={state.finished} />
                {analysis.input.brand && (
                  <p class="muted brand-line">Brand ruleset: {analysis.input.brand}</p>
                )}
                {analysis.input.profile !== "sfmc" && (
                  <p class="muted brand-line">Platform: {analysis.input.profile}</p>
                )}
                <Summary analysis={analysis} />
                <Progress analysis={analysis} {...(health ? { health } : {})} />
                {suggestable && state.finished && (
                  <div class="auto-fixes">
                    <button
                      type="button"
                      disabled={state.busy}
                      onClick={() => void session.autoFixes()}
                    >
                      Auto fixes
                    </button>
                    <span class="muted">
                      Fills in a suggested value wherever one can be worked out. Nothing is applied
                      until you accept it.
                    </span>
                    {state.patches.some((p) => p.state === "proposed") && (
                      <button type="button" onClick={() => go("queue")}>
                        Review all fixes
                      </button>
                    )}
                  </div>
                )}
                {state.record && state.record.length > 0 && (
                  <details class="sample-record">
                    <summary>Sample record used for default values ({state.record.length})</summary>
                    <p class="muted">
                      A simulated subscriber record. When a personalization has no fallback, Auto
                      fixes shows the value for that field when the real one is empty. Your brand
                      file can change any of them.
                    </p>
                    <table>
                      <tbody>
                        {state.record.map((e) => (
                          <tr key={e.name}>
                            <th scope="row">{e.name}</th>
                            <td>{e.value}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                )}
                <Blockers analysis={analysis} patches={state.patches} actions={actions} />
                <MarkedOk analysis={analysis} actions={actions} />
                <Breakdown analysis={analysis} />
                <Warnings analysis={analysis} patches={state.patches} actions={actions} />
                <Explanations analysis={analysis} />
                <div class="two-up">
                  <HtmlView analysis={analysis} />
                  <Preview analysis={analysis} />
                </div>
              </>
            )}
          </>
        )}

        {route.page === "queue" &&
          (analysis ? (
            <ReviewQueue
              analysis={analysis}
              patches={state.patches}
              busy={state.busy}
              onApply={session.apply}
              onDismiss={session.dismiss}
            />
          ) : (
            needAnalysis
          ))}

        {route.page === "applied" &&
          (analysis ? (
            <AppliedChanges analysis={analysis} patches={state.patches} />
          ) : (
            needAnalysis
          ))}
      </main>

      <footer class="foot">
        {health
          ? `Link checking: ${health.linkCheckMode} · Storage: ${health.storageMode} · v${health.version}`
          : "Connecting to the local server…"}
        {" · "}
        <a href="/raw">Raw data page</a>
      </footer>
    </div>
  );
}
