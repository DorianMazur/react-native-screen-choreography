import React, { useCallback, useEffect, useRef } from 'react';
import { Platform, StyleSheet, useWindowDimensions } from 'react-native';
import Animated, {
  useAnimatedProps,
  useEvent,
  useFrameCallback,
  useSharedValue,
  useAnimatedRef,
  useAnimatedReaction,
  dispatchCommand,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import NativeScreenChoreographyView, {
  type PresentationReadyEvent,
} from './ScreenChoreographyViewNativeComponent';
import {
  PRESENTATION_TIMEOUT_MS,
  type NativePresentation,
  type PresentationFailureReason,
} from '../core/nativePresentation';
import {
  startOwnedProgressOnUI,
  type ProgressOwnership,
} from '../core/ProgressOwnership';
import type { ReverseHandoffState } from '../core/ReverseTransitionHandoff';

const AnimatedHost = Animated.createAnimatedComponent(
  NativeScreenChoreographyView
);

interface NativeTransitionHostProps {
  active: boolean;
  inlinePresentation?: boolean;
  returnTargetScreenId?: string;
  reverseHandoff?: SharedValue<ReverseHandoffState | null>;
  gestureEngaged?: boolean;
  ownership: ProgressOwnership;
  progress: SharedValue<number>;
  sessionId?: string;
  presentation?: NativePresentation;
  children?: React.ReactNode;
  onPresentationReady?: (sessionId: string) => void;
  /** Overlay hosts are attached; the session may now move content into them. */
  onAttached?: (sessionId: string) => void;
  settlementSessionId?: string;
  onSettled?: (sessionId: string) => void;
  onPresentationFailed: (
    sessionId: string,
    reason: PresentationFailureReason
  ) => void;
}

export function NativeTransitionHost({
  active,
  inlinePresentation = false,
  returnTargetScreenId,
  reverseHandoff,
  gestureEngaged = false,
  ownership,
  progress,
  sessionId = '',
  presentation,
  children,
  onPresentationReady,
  onAttached,
  settlementSessionId,
  onSettled,
  onPresentationFailed,
}: NativeTransitionHostProps) {
  const { width, height } = useWindowDimensions();
  const { owner, handoff } = ownership;
  const hostRef =
    useAnimatedRef<React.ComponentRef<typeof NativeScreenChoreographyView>>();
  const deadline = useSharedValue<{ id: string; at: number } | null>(null);
  const settledSession = useSharedValue('');
  const activeFrameKey = active
    ? settlementSessionId
      ? `settlement:${settlementSessionId}`
      : presentation
        ? `presentation:${sessionId}`
        : null
    : null;
  const activeFrameKeyRef = useRef<string | null>(null);
  const stoppedFrameKeyRef = useRef<string | null>(null);
  const stopFrameRef = useRef<(completedKey: string) => void>(() => {});
  const stopFrame = useCallback((completedKey: string) => {
    stopFrameRef.current(completedKey);
  }, []);
  const frame = useFrameCallback(({ timestamp }) => {
    if (settlementSessionId) {
      // Replay an acknowledgment that preceded installation of the UI handler.
      // Native checks emptiness only at pre-draw, after the retargeting commit.
      if (active && settledSession.value !== settlementSessionId) {
        dispatchCommand(hostRef, 'prepare', [settlementSessionId]);
      } else {
        scheduleOnRN(stopFrame, `settlement:${settlementSessionId}`);
      }
      return;
    }
    if (
      !active ||
      !presentation ||
      !presentation.valid.value ||
      presentation.phase.value === 2
    ) {
      if (presentation) scheduleOnRN(stopFrame, `presentation:${sessionId}`);
      return;
    }
    if (deadline.value?.id !== sessionId)
      deadline.value = {
        id: sessionId,
        at: timestamp + PRESENTATION_TIMEOUT_MS,
      };
    if (timestamp >= deadline.value!.at) {
      presentation.valid.value = false;
      scheduleOnRN(stopFrame, `presentation:${sessionId}`);
      scheduleOnRN(onPresentationFailed, sessionId, 'timeout');
      return;
    }
    if (presentation.phase.value <= 0) {
      presentation.phase.value = -1;
      dispatchCommand(hostRef, 'prepare', [sessionId]);
    }
  }, false);
  stopFrameRef.current = (completedKey: string) => {
    stoppedFrameKeyRef.current = completedKey;
    if (activeFrameKeyRef.current === completedKey) {
      frame.setActive(false);
    }
  };
  const isIOS = Platform.OS === 'ios';
  const animatedProps = useAnimatedProps(() => {
    const returning = reverseHandoff?.value;
    // A previous session's handoff can outlive its React cleanup. While a new
    // backward session prepares, its own target must already accept taps.
    const target =
      returning?.sessionId === sessionId
        ? returning.token === owner.value && !returning.completed
          ? returning.targetScreenId
          : undefined
        : returnTargetScreenId;
    return {
      inputTarget:
        isIOS &&
        active &&
        presentation?.valid.value &&
        !gestureEngaged &&
        target
          ? `choreography-input:${target}`
          : '',
      presentationRequested: Boolean(
        presentation &&
        presentation.valid.value &&
        presentation.phase.value >= 1
      ),
    };
  });
  const onReady = useEvent<PresentationReadyEvent>(
    (event) => {
      'worklet';
      // Settlement outlives presentation validity and can arrive before this
      // worklet refreshes. The provider validates the pending handoff identity.
      if (event.stage === 'settled') {
        settledSession.value = event.sessionId;
        if (settlementSessionId && event.sessionId === settlementSessionId) {
          scheduleOnRN(stopFrame, `settlement:${settlementSessionId}`);
        }
        if (onSettled) scheduleOnRN(onSettled, event.sessionId);
        return;
      }
      if (
        settlementSessionId ||
        !active ||
        event.sessionId !== sessionId ||
        !presentation?.valid.value
      )
        return;
      if (event.stage === 'attached' && presentation.phase.value <= 0) {
        presentation.phase.value = 1;
        if (onAttached) scheduleOnRN(onAttached, sessionId);
        return;
      }
      // Native presentation proves attachment and content as well. Its earlier
      // attachment event can arrive before the UI event handler is installed.
      if (event.stage !== 'presented' || presentation.phase.value === 2) return;
      const receivedAtMs = presentation.timing
        ? globalThis.performance.now()
        : 0;
      if (!presentation.validate()) {
        presentation.valid.value = false;
        scheduleOnRN(stopFrame, `presentation:${sessionId}`);
        scheduleOnRN(onPresentationFailed, sessionId, 'invalidated');
        return;
      }
      if (presentation.timing) {
        presentation.timing.value = {
          ...presentation.timing.value,
          presentedAtMs: receivedAtMs,
          native: {
            preparedAtMs: event.preparedAtMs,
            attachedAtMs: event.attachedAtMs,
            contentReadyAtMs: event.contentReadyAtMs,
            presentedAtMs: event.presentedAtMs,
          },
        };
      }
      presentation.phase.value = 2;
      scheduleOnRN(stopFrame, `presentation:${sessionId}`);
      if (onPresentationReady) scheduleOnRN(onPresentationReady, sessionId);
    },
    ['onPresentationReady'],
    true
  );
  useAnimatedReaction(
    () =>
      presentation?.valid.value && presentation.phase.value === 2
        ? presentation.animation.value
        : null,
    (animation) => {
      if (!animation || !presentation || animation.token !== owner.value)
        return;
      presentation.animation.value = null;
      if (
        presentation.timing &&
        presentation.timing.value.animationStartedAtMs === null
      ) {
        presentation.timing.value = {
          ...presentation.timing.value,
          animationStartedAtMs: globalThis.performance.now(),
        };
      }
      startOwnedProgressOnUI({
        ...animation,
        owner,
        handoff,
        progress,
        sessionId,
      });
    }
  );
  useEffect(() => {
    activeFrameKeyRef.current = activeFrameKey;
    if (!activeFrameKey) {
      stoppedFrameKeyRef.current = null;
      frame.setActive(false);
      return;
    }
    frame.setActive(stoppedFrameKeyRef.current !== activeFrameKey);
    return () => {
      activeFrameKeyRef.current = null;
      frame.setActive(false);
    };
  }, [frame, activeFrameKey]);
  return (
    <AnimatedHost
      ref={hostRef}
      inlinePresentation={inlinePresentation}
      active={active && Boolean(presentation || settlementSessionId)}
      sessionId={sessionId}
      expectedHostNames={presentation?.hostNames}
      settlementSessionId={settlementSessionId}
      animatedProps={animatedProps}
      collapsable={false}
      pointerEvents="none"
      style={
        Platform.OS === 'ios' && !inlinePresentation
          ? [styles.windowHost, { width, height }]
          : styles.host
      }
      onPresentationReady={
        onReady as unknown as React.ComponentProps<
          typeof NativeScreenChoreographyView
        >['onPresentationReady']
      }
    >
      {children}
    </AnimatedHost>
  );
}
const styles = StyleSheet.create({
  windowHost: { position: 'absolute', top: 0, left: 0 },
  host: { ...StyleSheet.absoluteFill },
});
