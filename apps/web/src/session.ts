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

  const load = useCallback(
    async (id: string): Promise<void> => {
      try {
        const [analysis, patches] = await Promise.all([api.get(id), api.patches(id)]);
        if (!mounted.current || current.current !== id) return;
        const stages = Object.values(analysis.stages);
        const ended =
          analysis.stages.verdict.state === "done" || stages.some((s) => s.state === "failed");
        setState((p) => {
          const { error: _drop, ...rest } = p;
          void _drop;
          return { ...rest, analysis, patches, starting: false, finished: p.finished || ended };
        });
      } catch (e) {
        if (!mounted.current || current.current !== id) return;
        setState((p) => ({ ...p, starting: false, error: messageOf(e) }));
      }
    },
    [api],
  );

  const follow = useCallback(
    (id: string): void => {
      closeStream.current?.();
      const soon = (): void => {
        clearTimeout(timer.current);
        timer.current = setTimeout(() => void load(id), REFRESH_DELAY_MS);
      };
      const stop = api.stream(
        api.streamUrl(id),
        (m) => {
          if (current.current !== id) return;
          if (m.type === "complete") {
            // the run is over: close the stream (the browser would otherwise reconnect forever)
            closeStream.current?.();
            closeStream.current = null;
            setState((p) => ({ ...p, finished: true, streamLost: false }));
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

  const start = useCallback(
    async (input: CreateInput): Promise<string | undefined> => {
      closeStream.current?.();
      current.current = undefined;
      setState({ patches: [], starting: true, finished: false, streamLost: false, busy: false });
      try {
        const { id } = await api.create(input);
        current.current = id;
        setState((p) => ({ ...p, id }));
        follow(id);
        return id;
      } catch (e) {
        setState((p) => ({ ...p, starting: false, error: messageOf(e) }));
        return undefined;
      }
    },
    [api, follow],
  );

  const act = useCallback(
    async (work: (id: string) => Promise<string | void>): Promise<void> => {
      const id = current.current;
      if (!id) return;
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
    dismiss: (patchId: string) => act(async (id) => void (await api.dismiss(id, patchId))),
    reset: () => {
      closeStream.current?.();
      current.current = undefined;
      setState({ patches: [], starting: false, finished: false, streamLost: false, busy: false });
    },
  };
}
