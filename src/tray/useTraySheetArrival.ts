import { useCallback, useLayoutEffect, useRef } from 'react';
import { Platform } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import type { TrayStackState } from './stack';

// The native spring only gets this close after its settlement is due.
const ARRIVED = 0.0005;
const ARRIVED_FRAMES = 3;

/**
 * iOS cancels the sheet's animation when a covering screen detaches it, and the
 * sheet then never reports settlement. It does keep reporting its position on
 * every frame, so repeated frames at the target mean the event was lost.
 */
export function useTraySheetArrival(
  { phase, nativeSettled, session }: TrayStackState,
  onArrive: (session: number, index: 0 | 1) => void
) {
  const pending =
    Platform.OS !== 'ios' || (phase === 'open' && nativeSettled)
      ? -1
      : phase === 'closing'
        ? 0
        : 1;
  const target = useSharedValue(pending);
  const frames = useSharedValue(0);
  const latest = useRef({ pending, session, onArrive });
  useLayoutEffect(() => {
    latest.current = { pending, session, onArrive };
    target.value = pending;
    frames.value = 0;
  }, [pending, session, onArrive, target, frames]);
  const arrive = useCallback((index: number) => {
    const current = latest.current;
    // Native settlement or a reversal may have won while this was queued.
    if (current.pending !== index) return;
    current.onArrive(current.session, index as 0 | 1);
  }, []);
  return useCallback(
    (index: number) => {
      'worklet';
      if (target.value < 0) return;
      if (Math.abs(index - target.value) > ARRIVED) {
        frames.value = 0;
        return;
      }
      frames.value += 1;
      if (frames.value === ARRIVED_FRAMES) scheduleOnRN(arrive, target.value);
    },
    [target, frames, arrive]
  );
}
