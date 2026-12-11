import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
} from 'react';
import { I18nManager, StyleSheet, View, type ColorValue } from 'react-native';
import {
  BottomSheet,
  type BottomSheetProps,
} from '@swmansion/react-native-bottom-sheet';
import Animated, {
  cancelAnimation,
  interpolate,
  interpolateColor,
  useAnimatedReaction,
  useAnimatedStyle,
  useEvent,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { animateTrayValue, type ResolvedTrayAnimation } from './animation';
import type { TrayAction, TrayStackState } from './stack';
import {
  measureTriggerNode,
  type TrayTriggerRect,
  type TrayTriggerRegistry,
  type TrayTriggerSnapshot,
} from './trigger';

export function TrayTriggerViewport({
  width,
  height,
  children,
}: {
  width: number;
  height: number;
  children: (rect: TrayTriggerRect) => ReactNode;
}) {
  const ref = useRef<React.ComponentRef<typeof View>>(null);
  const [bounds, setBounds] = useState<TrayTriggerRect | null>(null);
  const measure = useCallback(() => {
    const rect = measureTriggerNode(ref);
    if (rect)
      setBounds((old) =>
        old &&
        old.x === rect.x &&
        old.y === rect.y &&
        old.width === rect.width &&
        old.height === rect.height
          ? old
          : rect
      );
  }, []);
  useLayoutEffect(measure, [measure, width, height]);
  return (
    <View
      ref={ref}
      collapsable={false}
      pointerEvents="box-none"
      style={StyleSheet.absoluteFill}
      onLayout={measure}
    >
      {children(bounds ?? { x: 0, y: 0, width, height })}
    </View>
  );
}

interface Props {
  trigger: TrayTriggerSnapshot;
  triggers: TrayTriggerRegistry;
  viewport: TrayTriggerRect;
  phase: TrayStackState['phase'];
  closeSource: TrayStackState['closeSource'];
  session: number;
  dispatch: Dispatch<TrayAction>;
  animation: ResolvedTrayAnimation;
  reducedMotion: boolean;
  hasMeasured: boolean;
  intrinsic: boolean;
  appearance: 'floating' | 'sheet';
  cardHeight: SharedValue<number>;
  expansion: SharedValue<number>;
  margin: number;
  floatingBottomInset: number;
  keyboardGap: number;
  keyboardProgress: SharedValue<number>;
  keyboardHeight: SharedValue<number>;
  backgroundColor: ColorValue;
  backdropColor: string;
  backdrop: ReactNode;
  sheetProps: Omit<BottomSheetProps, 'children' | 'index'>;
  children: ReactNode;
}

export function TrayTriggerSheet({
  trigger,
  triggers,
  viewport,
  phase,
  closeSource,
  session,
  dispatch,
  animation,
  reducedMotion,
  hasMeasured,
  intrinsic,
  appearance,
  cardHeight,
  expansion,
  margin,
  floatingBottomInset,
  keyboardGap,
  keyboardProgress,
  keyboardHeight,
  backgroundColor,
  backdropColor,
  backdrop,
  sheetProps,
  children,
}: Props) {
  const [motionDisabled, setMotionDisabled] = useState(reducedMotion);
  useLayoutEffect(() => {
    if (reducedMotion) setMotionDisabled(true);
  }, [reducedMotion]);
  const skipMorph = reducedMotion || motionDisabled;

  const progress = useSharedValue(0);
  const drag = useSharedValue(1);
  const placed = useSharedValue(false);
  const [nativeReady, setNativeReady] = useState(false);
  const onPosition = useEvent<{ position: number; index: number }>(
    (event) => {
      'worklet';
      drag.value = Math.max(0, Math.min(1, event.index));
      // animateIn=false places the sheet without emitting an opening onSettle.
      if (!placed.value && event.position > 0 && event.index >= 1 - 0.001) {
        placed.value = true;
        scheduleOnRN(setNativeReady, true);
      }
    },
    ['onPositionChange']
  );

  const [endpoint, setEndpoint] = useState(trigger);
  const [nativeClose, setNativeClose] = useState<'hidden' | 'visible' | null>(
    null
  );
  const [surfaceVisible, setSurfaceVisible] = useState(false);
  useAnimatedReaction(
    () => phase === 'opening' && progress.value > 0,
    (visible, previous) => {
      if (visible && !previous) scheduleOnRN(setSurfaceVisible, true);
    }
  );
  const opening = phase === 'opening';
  const programmaticClose =
    phase === 'closing' && closeSource === 'programmatic';
  const dragClose = phase === 'closing' && closeSource === 'drag';
  const ready = hasMeasured && nativeReady;
  const morphing =
    ready && !skipMorph && (opening || (programmaticClose && !nativeClose));

  const hideTrigger =
    !dragClose &&
    !nativeClose &&
    (surfaceVisible || phase === 'open' || (skipMorph && ready));
  useLayoutEffect(() => {
    if (hideTrigger) return triggers.hide(trigger.id, trigger.token);
    return undefined;
  }, [hideTrigger, triggers, trigger.id, trigger.token]);

  const morphOpId = useRef(0);
  const [lastReversal, setLastReversal] = useState(0);
  const cancel = useCallback(() => {
    ++morphOpId.current;
    cancelAnimation(progress);
  }, [progress]);
  const finish = useCallback(
    (owner: number, opId: number, to: number) => {
      if (owner !== session || opId !== morphOpId.current) return;
      if (to === 1) {
        setSurfaceVisible(true);
        dispatch({ type: 'settled', session: owner, index: 1 });
      } else {
        // Reveal the original at its endpoint. The invisible native sheet must
        // still reach zero before the store releases its routes or replays present.
        setNativeClose('hidden');
      }
    },
    [session, dispatch]
  );
  const config = useRef(animation);
  useLayoutEffect(() => {
    config.current = animation;
  }, [animation]);
  useLayoutEffect(() => {
    if (!nativeReady || (programmaticClose && nativeClose)) return;
    if (!opening && !programmaticClose) {
      progress.value = 1;
      return;
    }
    if (opening && !hasMeasured) return;
    const to = opening ? 1 : 0;
    const opId = ++morphOpId.current;
    if (programmaticClose) {
      const current =
        !skipMorph &&
        hasMeasured &&
        triggers.capture(trigger.id, trigger.token);
      if (!current) {
        setNativeClose('visible');
        return;
      }
      setEndpoint(current);
    } else if (skipMorph) {
      progress.value = 1;
      finish(session, opId, to);
      return;
    }
    progress.value = animateTrayValue(to, config.current, (finished) => {
      'worklet';
      if (finished) scheduleOnRN(finish, session, opId, to);
    });
    return cancel;
  }, [
    nativeReady,
    nativeClose,
    lastReversal,
    opening,
    programmaticClose,
    hasMeasured,
    skipMorph,
    session,
    triggers,
    trigger,
    progress,
    finish,
    cancel,
  ]);

  const index = dragClose || (programmaticClose && nativeClose) ? 0 : 1;
  const expectedIndex = useRef(index);
  useLayoutEffect(() => {
    expectedIndex.current = index;
  }, [index]);
  const { x, y, width, height } = viewport;
  const { rect, borderRadius, backgroundColor: fromColor } = endpoint;
  const rtl = I18nManager.isRTL;
  const backdropStyle = useAnimatedStyle(() => ({
    opacity:
      !ready || nativeClose === 'hidden'
        ? 0
        : morphing
          ? Math.max(0, Math.min(1, progress.value))
          : drag.value,
  }));
  const slot = useAnimatedStyle(() => {
    const gap =
      floatingBottomInset * (1 - keyboardProgress.value) +
      keyboardGap * keyboardProgress.value;
    return {
      width,
      minHeight: 1,
      height: morphing
        ? cardHeight.value +
          gap * (1 - Math.max(0, Math.min(1, expansion.value)))
        : 'auto',
    };
  });
  const card = useAnimatedStyle(() => {
    const expanded = Math.max(0, Math.min(1, expansion.value));
    const inset = margin * (1 - expanded);
    const gap =
      (floatingBottomInset * (1 - keyboardProgress.value) +
        keyboardGap * keyboardProgress.value) *
      (1 - expanded);
    const radius = 30 * (1 - expanded);
    const bottomRadius = appearance === 'sheet' ? 0 : radius;
    const settledWidth = width - 2 * inset;
    if (!morphing) {
      return {
        position: 'relative',
        start: 0,
        bottom: 0,
        opacity: !ready || nativeClose === 'hidden' ? 0 : 1,
        width: settledWidth,
        height: intrinsic || cardHeight.value < 0 ? 'auto' : cardHeight.value,
        marginHorizontal: inset,
        marginBottom: gap,
        borderRadius: radius,
        borderBottomLeftRadius: bottomRadius,
        borderBottomRightRadius: bottomRadius,
        backgroundColor,
      };
    }
    const p = progress.value;
    const start = rtl ? x + width - rect.x - rect.width : rect.x - x;
    const bottom = y + height - keyboardHeight.value - rect.y - rect.height;
    const color =
      typeof fromColor === 'string' &&
      typeof backgroundColor === 'string' &&
      fromColor !== backgroundColor
        ? interpolateColor(
            Math.max(0, Math.min(1, p)),
            [0, 1],
            [fromColor, backgroundColor]
          )
        : p < 0.5
          ? (fromColor ?? backgroundColor)
          : backgroundColor;
    return {
      position: 'absolute',
      start: start + (inset - start) * p,
      bottom: bottom + (gap - bottom) * p,
      width: Math.max(1, rect.width + (settledWidth - rect.width) * p),
      height: Math.max(1, rect.height + (cardHeight.value - rect.height) * p),
      marginHorizontal: 0,
      marginBottom: 0,
      opacity: 1,
      borderRadius: Math.max(0, borderRadius + (radius - borderRadius) * p),
      borderBottomLeftRadius: Math.max(
        0,
        borderRadius + (bottomRadius - borderRadius) * p
      ),
      borderBottomRightRadius: Math.max(
        0,
        borderRadius + (bottomRadius - borderRadius) * p
      ),
      backgroundColor: color,
    };
  });
  const content = useAnimatedStyle(() => ({
    width: morphing
      ? width - 2 * margin * (1 - Math.max(0, Math.min(1, expansion.value)))
      : '100%',
    height:
      !morphing && (intrinsic || cardHeight.value < 0)
        ? 'auto'
        : cardHeight.value,
    alignSelf: 'center',
    opacity: morphing
      ? interpolate(progress.value, [0.3, 0.85], [0, 1], 'clamp')
      : 1,
    transform: [
      {
        scale: morphing
          ? interpolate(progress.value, [0.25, 1], [0.96, 1], 'clamp')
          : 1,
      },
    ],
  }));

  return (
    <>
      <Animated.View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: backdropColor },
          backdropStyle,
        ]}
      />
      {backdrop}
      <View
        pointerEvents={
          morphing || opening || nativeClose === 'hidden' ? 'none' : 'box-none'
        }
        style={StyleSheet.absoluteFill}
      >
        <BottomSheet
          {...sheetProps}
          index={index}
          animateIn={false}
          onPositionChange={
            onPosition as unknown as BottomSheetProps['onPositionChange']
          }
          onIndexChange={(next) => {
            if (opening && next === 1) return;
            if (next === 1 && (programmaticClose || nativeClose)) {
              cancel();
              // A new dismiss may be batched with this snap before React commits open.
              setLastReversal(morphOpId.current);
              setNativeClose(null);
              progress.value = 1;
            }
            expectedIndex.current = next;
            sheetProps.onIndexChange?.(next);
          }}
          onSettle={(settled) => {
            if (opening && settled === 1) {
              setNativeReady(true);
              return;
            }
            if (settled === 1 || expectedIndex.current === settled)
              sheetProps.onSettle?.(settled);
          }}
        >
          <Animated.View pointerEvents="box-none" style={slot}>
            <Animated.View style={[styles.card, card]}>
              <Animated.View style={content}>{children}</Animated.View>
            </Animated.View>
          </Animated.View>
        </BottomSheet>
      </View>
    </>
  );
}

const styles = StyleSheet.create({ card: { overflow: 'hidden' } });
