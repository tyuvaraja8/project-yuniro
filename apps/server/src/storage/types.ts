import type {
  AnalysisInput,
  Explanation,
  InputChange,
  Finding,
  LinkResult,
  Override,
  PatchState,
  RankingEntry,
  StageName,
  StageState,
  StreamEvent,
  Verdict,
} from "@yuniro/engine";

/**
 * Everything the server remembers about one analysis. All state goes through `Storage`, never
 * through variables that outlive a request (CLAUDE.md rule 13).
 */
export interface Session {
  id: string;
  createdAt: string;
  input: AnalysisInput;
  stages: Record<StageName, StageState>;
  /** Link results gathered so far (never includes email content). */
  links: LinkResult[];
  overrides: Override[];
  /** Null until the static stage has produced the patch state. */
  state: PatchState | null;
  findings: Finding[];
  verdict: Verdict | null;
  ranking: RankingEntry[];
  /** The AI rundown of the findings (demo mode only). */
  rundown?: { text: string };
  /** AI explanations of AMPscript (demo mode only). */
  explanations?: Explanation[];
  /** Changes a person made to the subject line (not HTML), oldest first. */
  inputChanges?: InputChange[];
  /** Findings from the advisory stage (source llm); empty while no model is configured. */
  advisory?: Finding[];
  complete: boolean;
}

export interface LoggedEvent {
  /** 1-based and gapless; this is the SSE `id`. */
  seq: number;
  event: StreamEvent;
}

export interface Storage {
  readonly mode: "memory" | "file";
  create(session: Session): Promise<void>;
  get(id: string): Promise<Session | undefined>;
  save(session: Session): Promise<void>;
  /** Append to the analysis's event log; returns the new event's sequence number. */
  append(id: string, event: StreamEvent): Promise<number>;
  /** Events with `seq` greater than `afterSeq`, in order. */
  events(id: string, afterSeq: number): Promise<LoggedEvent[]>;
  /** Drop analyses older than the time-to-live; returns how many were dropped. */
  purgeExpired(): Promise<number>;
}

/** Analysis ids are unguessable random tokens (there are no accounts). */
export const ID_PATTERN = /^[0-9a-f]{32}$/;
