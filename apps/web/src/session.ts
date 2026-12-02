import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { Analysis } from "@yuniro/engine";
import { ApiError, type Api, type CreateInput, type PatchView } from "./api.js";

/**
 * One analysis, as the screens see it: the server's analysis and fix queue, refreshed whenever the
 * event stream says something changed. The stream is only a trigger; every number on screen comes
 * from `GET /api/analyses/:id`, so the screens can never disagree with the raw data page.
 */

export interface SessionState {
  id?: string;
  analysis?: Analysis;
  patches: PatchView[];
  /** True from "Analyze" until the first answer arrives. */
  starting: boolean;
  /** True once the run finished (the stream said complete, or the verdict stage is done or failed). */
  finished: boolean;
  streamLost: boolean;
  busy: boolean;
  error?: string;
  notice?: string;
  /** The address named an analysis the server does not have (it restarted, or it expired). */
  missing?: boolean;
  /** The sample record the last Auto fixes run drew its default values from. */
  record?: Array<{ name: string; value: string }>;
}

const messageOf = (e: unknown): string =>
  e instanceof ApiError || e instanceof Error ? e.message : "Something went wrong.";

const REFRESH_DELAY_MS = 40;

export function useSession(api: Api, initialId?: string) {
  const [state, setState] = useState<SessionState>({
    ...(initialId ? { id: initialId } : {}),
    patches: [],
    starting: initialId !== undefined,
    finished: false,
    streamLost: false,
    busy: false,
  });
  const current = useRef<string | undefined>(initialId);
  const closeStream = useRef<(() => void) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);
  // Guards against answers that arrive late or out of order:
  const loadSeq = useRef(0); // only the newest refresh may update the screen
  const startSeq = useRef(0); // only the newest "Analyze" may take over the screen
  const completeFor = useRef<string | undefined>(undefined); // the stream said "complete" for this id
  const inFlight = useRef(false); // one change at a time (a double click must not apply twice)

  const load = useCallback(
    async (id: string): Promise<void> => {
      const seq = ++loadSeq.current;
      try {
        const [analysis, patches] = await Promise.all([api.get(id), api.patches(id)]);
        if (!mounted.current || current.current !== id || seq !== loadSeq.current) return;
        const stages = Object.values(analysis.stages);
        const ended =
          analysis.stages.verdict.state === "done" || stages.some((s) => s.state === "failed");
        setState((p) => {
          const { error: _drop, ...rest } = p;
          void _drop;
          return {
            ...rest,
            analysis,
            patches,
            starting: false,
            // "finished" only ever comes together with data read AFTER the run ended, so the
            // banner can never show a final verdict from a snapshot taken mid-run
            finished: p.finished || ended || completeFor.current === id,
          };
        });
      } catch (e) {
        if (!mounted.current || current.current !== id || seq !== loadSeq.current) return;
        const gone = e instanceof ApiError && e.status === 404;
        if (gone) {
          // an old link: stop listening for events that will never come
          closeStream.current?.();
          closeStream.current = null;
          clearTimeout(timer.current);
        }
        setState((p) => ({
          ...p,
          starting: false,
          error: messageOf(e),
          ...(gone && !p.analysis ? { missing: true } : {}),
        }));
      }
    },
    [api],
  );

  const follow = useCallback(
    (id: string): void => {
      closeStream.current?.();
      completeFor.current = undefined;
      const soon = (): void => {
        clearTimeout(timer.current);
        timer.current = setTimeout(() => void load(id), REFRESH_DELAY_MS);
      };
      const stop = api.stream(
        api.streamUrl(id),
        (m) => {
          if (current.current !== id) return;
          setState((p) => (p.streamLost ? { ...p, streamLost: false } : p));
          if (m.type === "complete") {
            // the run is over: close the stream (the browser would otherwise reconnect forever)
            // and read the final data now; the banner turns final when that data arrives
            closeStream.current?.();
            closeStream.current = null;
            completeFor.current = id;
            clearTimeout(timer.current);
            void load(id);
            return;
          }
          soon();
        },
        () => {
          if (current.current === id) setState((p) => ({ ...p, streamLost: true }));
        },
      );
      closeStream.current = stop;
      void load(id);
    },
    [api, load],
  );

  useEffect(() => {
    mounted.current = true;
    if (initialId) follow(initialId);
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
      closeStream.current?.();
    };
  }, []);

  const blank = (starting: boolean): SessionState => ({
    patches: [],
    starting,
    finished: false,
    streamLost: false,
    busy: false,
  });

  const start = useCallback(
    async (input: CreateInput): Promise<string | undefined> => {
      const token = ++startSeq.current;
      closeStream.current?.();
      current.current = undefined;
      setState(blank(true));
      try {
        const { id } = await api.create(input);
        if (token !== startSeq.current) return undefined; // a newer Analyze took over
        current.current = id;
        setState((p) => ({ ...p, id }));
        follow(id);
        return id;
      } catch (e) {
        if (token !== startSeq.current) return undefined;
        setState((p) => ({ ...p, starting: false, error: messageOf(e) }));
        return undefined;
      }
    },
    [api, follow],
  );

  /** Show the analysis the address names (Back button, a pasted link). */
  const open = useCallback(
    (id: string): void => {
      startSeq.current += 1;
      current.current = id;
      setState({ ...blank(true), id });
      follow(id);
    },
    [follow],
  );

  const act = useCallback(
    async (work: (id: string) => Promise<string | void>): Promise<void> => {
      const id = current.current;
      if (!id || inFlight.current) return;
      inFlight.current = true;
      setState((p) => {
        const { error: _e, notice: _n, ...rest } = p;
        void _e;
        void _n;
        return { ...rest, busy: true };
      });
      let notice: string | undefined;
      let error: string | undefined;
      try {
        notice = (await work(id)) || undefined;
      } catch (e) {
        error = messageOf(e);
      }
      await load(id);
      inFlight.current = false;
      if (!mounted.current) return;
      setState((p) => ({
        ...p,
        busy: false,
        ...(error ? { error } : {}),
        ...(notice ? { notice } : {}),
      }));
    },
    [load],
  );

  return {
    state,
    start,
    open,
    markOk: (findingId: string, note: string) =>
      act(async (id) => void (await api.setOverride(id, findingId, note))),
    clearOk: (findingId: string) =>
      act(async (id) => void (await api.clearOverride(id, findingId))),
    apply: (patchIds: string[]) =>
      act(async (id) => {
        const out = await api.apply(id, patchIds);
        return out.rejected.length > 0
          ? `${out.rejected.length} fix${out.rejected.length === 1 ? " was" : "es were"} not applied because the email changed or another fix overlaps.`
          : undefined;
      }),
    autoFixes: () =>
      act(async (id) => {
        const out = await api.autoFixes(id);
        if (out.record) setState((p) => ({ ...p, record: out.record }));
        const n = out.proposed.length;
        const left = out.skipped.length;
        if (n === 0) {
          return left > 0
            ? `No safe suggestions were found. ${left} left for you to fix by hand.`
            : "Nothing here has a suggested fix.";
        }
        return `${n} suggested ${n === 1 ? "fix is" : "fixes are"} ready to review below or in the Review queue.${left > 0 ? ` ${left} left for you to fix by hand.` : ""}`;
      }),
    changePreheader: (value: string) =>
      act(async (id) => void (await api.changePreheader(id, value))),
    changeSubject: (value: string) => act(async (id) => void (await api.changeSubject(id, value))),
    guidedFix: async (
      findingId: string,
      value: string,
    ): Promise<{ patch?: PatchView; error?: string }> => {
      const id = current.current;
      if (!id) return { error: "Run a check first." };
      try {
        const patch = await api.guidedFix(id, findingId, value);
        void load(id); // the review queue now has this proposal too
        return { patch };
      } catch (e) {
        return { error: messageOf(e) };
      }
    },
    dismiss: (patchId: string) => act(async (id) => void (await api.dismiss(id, patchId))),
    reset: () => {
      startSeq.current += 1;
      closeStream.current?.();
      current.current = undefined;
      completeFor.current = undefined;
      setState(blank(false));
    },
  };
}
