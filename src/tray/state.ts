import { initialTrayState, trayReducer } from './stack';
import type { TrayAction, TrayStackState } from './stack';
import type { TrayTriggerRegistry } from './trigger';
import type { TrayParamList, TrayRoute, TrayState } from './types';

type TrayLifecycleEvent<P extends TrayParamList> =
  | {
      type: 'onWillPresent' | 'onPresent' | 'onNavigate' | 'onWillDismiss';
      route: TrayRoute<P, keyof P & string>;
    }
  | { type: 'onDismiss' };

const topRoute = <P extends TrayParamList>(state: TrayStackState) =>
  state.entries[state.entries.length - 1] as TrayRoute<P, keyof P & string>;

type TrayDispatchObserver = (
  action: TrayAction,
  previous: TrayStackState,
  next: TrayStackState
) => void;

type FinishPick = (result: unknown) => void;

export function createTrayStateStore<P extends TrayParamList>(
  observe?: TrayDispatchObserver,
  captureTrigger?: TrayTriggerRegistry['capture']
) {
  let stack = initialTrayState;
  let lifecycleEvents: TrayLifecycleEvent<P>[] = [];
  let snapshot: TrayState<P> = {
    route: undefined,
    depth: 0,
    isPresented: false,
  };
  const listeners = new Set<() => void>();
  // Keep promises and selections out of public routes, snapshots and diagnostics.
  // Push acceptance allows at most one waiting request before a route exists.
  let waiting: { command: TrayAction; finish: FinishPick } | undefined;
  const picks = new Map<string, { finish: FinishPick; value?: unknown }>();
  let mounted = true;
  function cancelPicks() {
    waiting?.finish(undefined);
    waiting = undefined;
    for (const pick of picks.values()) pick.finish(undefined);
    picks.clear();
  }
  function updatePicks(previous: TrayStackState, next: TrayStackState) {
    if (previous.dismissals !== next.dismissals) return cancelPicks();
    if (next.phase === 'closing') {
      // Dismissal drops queued/preparing commands. An interrupted drag may
      // restore the picker, but a cancelled selection must not follow it.
      waiting?.finish(undefined);
      waiting = undefined;
      for (const pick of picks.values()) pick.value = undefined;
    }
    if (
      waiting &&
      next.preparation?.command !== waiting.command &&
      next.queue[0] !== waiting.command
    ) {
      if (next.transition && next.transition !== previous.transition)
        picks.set(next.transition.to, { finish: waiting.finish });
      else waiting.finish(undefined);
      waiting = undefined;
    }
    // The outgoing route is retained until its matching transition settles.
    // This also releases cancelled requests on Back, replace and popToRoot.
    if (previous.transition && previous.transition !== next.transition) {
      for (const { key } of previous.transition.retained) {
        const pick = picks.get(key);
        if (!pick) continue;
        picks.delete(key);
        pick.finish(pick.value);
      }
    }
  }
  function notifyObserver(action: TrayAction, previous: TrayStackState) {
    try {
      observe?.(action, previous, stack);
    } catch {
      // Diagnostic failures must not interrupt navigation or its subscribers.
    }
  }
  const store = {
    mount() {
      mounted = true;
      return () => {
        mounted = false;
        cancelPicks();
      };
    },
    resolve(key: string, value: unknown): boolean {
      const pick = picks.get(key);
      if (
        !pick ||
        stack.phase !== 'open' ||
        topRoute(stack).key !== key ||
        stack.preparation ||
        stack.queue.length
      )
        return false;
      pick.value = value;
      return store.dispatch({ type: 'back' });
    },
    getSnapshot: () => snapshot,
    getStackSnapshot: () => stack,
    setObserver(observer?: TrayDispatchObserver) {
      observe = observer;
    },
    takeLifecycleEvents() {
      const events = lifecycleEvents;
      lifecycleEvents = [];
      return events;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispatch(action: TrayAction, finishPick?: FinishPick) {
      if (finishPick && !mounted) {
        finishPick(undefined);
        return false;
      }
      const previous = stack;
      let next = trayReducer(stack, action);
      if (next === stack) {
        finishPick?.(undefined);
        if (observe) notifyObserver(action, previous);
        return false;
      }
      if (next.session !== previous.session) {
        const triggerSnapshot = captureTrigger?.(next.trigger);
        if (triggerSnapshot) next = { ...next, triggerSnapshot };
      }
      // Preserve every accepted event across React batching. A native close
      // can also start a queued presentation in this same state update.
      if (next.dismissals !== stack.dismissals)
        lifecycleEvents.push({ type: 'onDismiss' });
      if (next.session !== stack.session)
        lifecycleEvents.push({ type: 'onWillPresent', route: topRoute(next) });
      // Report the screen the sheet settled on, before a queued command drains.
      if (next.presented && !stack.presented)
        lifecycleEvents.push({ type: 'onPresent', route: topRoute(stack) });
      if (
        next.session === stack.session &&
        next.phase !== 'closed' &&
        topRoute(next) !== topRoute(stack)
      )
        lifecycleEvents.push({ type: 'onNavigate', route: topRoute(next) });
      if (next.phase === 'closing' && stack.phase !== 'closing')
        lifecycleEvents.push({ type: 'onWillDismiss', route: topRoute(next) });
      // Commit before notifying subscribers so reentrant commands see the
      // accepted operation, even when the public route snapshot is unchanged.
      stack = next;
      const route = stack.entries[stack.entries.length - 1] as
        | TrayRoute<P>
        | undefined;
      const depth = stack.entries.length;
      const isPresented = stack.phase !== 'closed';
      if (
        route !== snapshot.route ||
        depth !== snapshot.depth ||
        isPresented !== snapshot.isPresented
      )
        snapshot = { route, depth, isPresented };
      if (finishPick) waiting = { command: action, finish: finishPick };
      if (waiting || picks.size) updatePicks(previous, next);
      if (observe) notifyObserver(action, previous);
      listeners.forEach((listener) => listener());
      return true;
    },
  };
  return store;
}
