export type TransitionPhase = "starting" | "stopping" | "restarting" | null;

export interface TransitionState {
  phase: TransitionPhase;
  startedAt: number;
  reconnectTriggered: boolean;
}

export interface TransitionSnapshot {
  running: boolean;
  connected: boolean;
}

export interface TransitionCheckOptions {
  onReconnect?: () => void | Promise<void>;
  timeoutMs?: number;
  now?: () => number;
}

export const TRANSITION_TIMEOUT = 10_000;
export const TRANSITION_POLL_INTERVAL = 500;

export function resetTransition(): TransitionState {
  return {
    phase: null,
    startedAt: 0,
    reconnectTriggered: false,
  };
}

export function enterTransition(
  phase: Exclude<TransitionPhase, null>,
  now: () => number = Date.now,
): TransitionState {
  return {
    phase,
    startedAt: now(),
    reconnectTriggered: false,
  };
}

export function getTransitionPollInterval(phase: TransitionPhase, normalPollInterval: number): number {
  return phase ? TRANSITION_POLL_INTERVAL : normalPollInterval;
}

export function checkTransitionDone(
  state: TransitionState,
  snapshot: TransitionSnapshot,
  options: TransitionCheckOptions = {},
): TransitionState {
  if (!state.phase) return state;

  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? TRANSITION_TIMEOUT;
  const elapsed = now() - state.startedAt;

  if (state.phase === "stopping") {
    return !snapshot.running || elapsed >= timeoutMs ? resetTransition() : state;
  }

  let reconnectTriggered = state.reconnectTriggered;
  if (snapshot.running && !reconnectTriggered) {
    reconnectTriggered = true;
    try {
      const reconnectResult = options.onReconnect?.();
      if (reconnectResult && typeof (reconnectResult as PromiseLike<void>).then === "function") {
        void Promise.resolve(reconnectResult).catch(() => {
          // Reconnect errors are handled by the caller's connection flow.
        });
      }
    } catch {
      // Reconnect errors are handled by the caller's connection flow.
    }
  }

  if ((snapshot.running && snapshot.connected) || elapsed >= timeoutMs) {
    return resetTransition();
  }

  return {
    ...state,
    reconnectTriggered,
  };
}
