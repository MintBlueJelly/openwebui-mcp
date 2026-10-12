import { errorMessage, ToolError } from './errors.ts';
import { type Change, diff, equal, stateHash } from './merge.ts';

/**
 * One pending write, built from a fresh read. preview_change and the write tools share planners,
 * so the diff the agent approves is computed exactly as the write that follows.
 */
export interface Plan {
  target: string;
  /** Redacted live state. */
  before: unknown;
  /** Redacted state the write will store. */
  after: unknown;
  notes?: string[];
  /** Performs the write and returns the redacted state as re-read afterwards. */
  apply: () => Promise<unknown>;
}

export interface Preview {
  target: string;
  base_hash: string;
  changes: unknown[];
  notes?: string[];
}

export interface Outcome {
  target: string;
  changed: boolean;
  changes?: unknown[];
  stored_differently?: unknown[];
  notes?: string[];
}

/** A labelled request of a multi-request write, for `runSteps`. */
export type Step = [label: string, run: () => Promise<unknown>];

// Binds the change as well as the state it starts from: a preview of one change must not
// authorize another, and every create starts from the same empty state.
function planHash(plan: Plan): string {
  return stateHash({ before: plan.before, after: plan.after });
}

export function preview(plan: Plan): Preview {
  return {
    target: plan.target,
    base_hash: planHash(plan),
    changes: summarize(diff(plan.before, plan.after)),
    ...(plan.notes?.length ? { notes: plan.notes } : {})
  };
}

/**
 * Applies a plan previewed with this `baseHash`. The hash is required: it forces a preview of
 * this exact change first, so the diff is in the transcript before the approval prompt for the
 * write, and the write refuses if anything changed in between.
 */
export async function execute(plan: Plan, baseHash: string): Promise<Outcome> {
  const current = planHash(plan);
  if (baseHash !== current) {
    throw new ToolError(
      `${plan.target} changed since it was previewed, or these arguments differ from the preview's (base_hash ${baseHash}, now ${current}) — preview again with the arguments you will send`
    );
  }
  const changes = diff(plan.before, plan.after);
  if (changes.length === 0) return { target: plan.target, changed: false };
  const stored = await plan.apply();
  // Open WebUI normalizes some values and silently overrides others (a failed reranker reload
  // turns hybrid search off), so report whatever the re-read disagrees with.
  const unrequested =
    stored === undefined || equal(stored, plan.after) ? [] : diff(plan.after, stored);
  return {
    target: plan.target,
    changed: true,
    changes: summarize(changes),
    ...(unrequested.length ? { stored_differently: summarize(unrequested) } : {}),
    ...(plan.notes?.length ? { notes: plan.notes } : {})
  };
}

/**
 * Several Open WebUI requests make up some writes (an update plus toggles, a group plus its
 * members). A failure after the first must say what already landed, not read as "nothing
 * happened".
 */
export async function runSteps(steps: Step[]): Promise<void> {
  const applied: string[] = [];
  for (const [label, step] of steps) {
    try {
      await step();
    } catch (error) {
      if (applied.length === 0) throw error;
      throw new ToolError(
        `partially applied — done: ${applied.join(', ')}; failed: ${label}: ${errorMessage(error)}. Read the current state again before retrying.`
      );
    }
    applied.push(label);
  }
}

// Long text (prompt templates, tool source) is reported as the changed region, not twice whole.
const LONG_TEXT = 400;

export function summarize(changes: Change[]): unknown[] {
  return changes.map(change => {
    const { before, after } = change;
    if (
      typeof before !== 'string' ||
      typeof after !== 'string' ||
      (before.length < LONG_TEXT && after.length < LONG_TEXT)
    ) {
      return change;
    }
    const a = before.split('\n');
    const b = after.split('\n');
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
      endA--;
      endB--;
    }
    return {
      path: change.path,
      text_change: {
        from_line: start + 1,
        removed: a.slice(start, endA),
        added: b.slice(start, endB)
      },
      lines: { before: a.length, after: b.length }
    };
  });
}
