import { useLayoutEffect, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import type { SharedValue } from 'react-native-reanimated';
import type {
  ElementMetrics,
  ElementTransitionPair,
  SharedElementTransitionSide,
  TransitionAnchor,
  TransitionSessionData,
} from '../types';

// Android keeps these inputs while the portals move home. Never retain endpoint
// registrations or native validation refs in the renderer tree.
export type OverlayPresentation = Pick<
  TransitionSessionData,
  'id' | 'groupId' | 'targetScreenId' | 'direction'
> & {
  anchors: Partial<Record<string, TransitionAnchor>>;
  pairs: Array<
    Pick<ElementTransitionPair, 'id' | 'transition'> & {
      source: SharedElementTransitionSide;
      target: SharedElementTransitionSide;
    }
  >;
};

export function createOverlayPresentation(
  session: TransitionSessionData
): OverlayPresentation | null {
  if (
    !session.pairs.length ||
    session.reducedMotion ||
    (session.state !== 'preparing' && session.state !== 'active')
  )
    return null;
  const anchors: Partial<Record<string, TransitionAnchor>> =
    Object.create(null);
  const backward = session.direction === 'backward';
  const pairs = session.pairs.map((pair) => {
    const { sourceMetrics, targetMetrics } = pair;
    anchors[pair.id] = {
      collapsed: anchorMetrics(backward ? targetMetrics : sourceMetrics),
      expanded: anchorMetrics(backward ? sourceMetrics : targetMetrics),
    };
    return {
      id: pair.id,
      transition: pair.transition,
      source: {
        screenId: pair.source.screenId,
        metrics: sourceMetrics,
        style: pair.sourcePresentation.style,
        metadata: pair.sourcePresentation.metadata,
      },
      target: {
        screenId: pair.target.screenId,
        metrics: targetMetrics,
        style: pair.targetPresentation.style,
        metadata: pair.targetPresentation.metadata,
      },
    };
  });
  return {
    id: session.id,
    groupId: session.groupId,
    targetScreenId: session.targetScreenId,
    direction: session.direction,
    anchors,
    pairs: pairs.sort(
      (a, b) => (a.transition.zIndex ?? 0) - (b.transition.zIndex ?? 0)
    ),
  };
}

interface TransitionOverlayProps {
  presentation: OverlayPresentation | null;
  progress: SharedValue<number>;
  readySessionId?: string;
  timing?: TransitionSessionData['presentationTiming'];
  onReady?: (sessionId: string) => void;
}

export function TransitionOverlay({
  presentation,
  progress,
  readySessionId,
  timing,
  onReady,
}: TransitionOverlayProps) {
  const hasHosts = presentation !== null;
  // Attachment and content transfer have separate commits, even when the
  // receiving hosts and all renderer inputs stay the same.
  useLayoutEffect(() => {
    if (timing && hasHosts) {
      timing.hostsCommitAtMs ??= globalThis.performance.now();
      if (readySessionId)
        timing.contentCommitAtMs ??= globalThis.performance.now();
    }
    if (readySessionId) onReady?.(readySessionId);
  }, [readySessionId, hasHosts, onReady, timing]);

  return useMemo(() => {
    if (!presentation) return null;
    return (
      <View pointerEvents="none" style={styles.overlay}>
        {presentation.pairs.map((pair) => {
          const Renderer = pair.transition.renderer;
          return (
            <Renderer
              key={`${presentation.id}:${pair.id}`}
              id={pair.id}
              groupId={presentation.groupId}
              progress={progress}
              anchors={presentation.anchors}
              direction={presentation.direction}
              zIndex={pair.transition.zIndex ?? 0}
              source={pair.source}
              target={pair.target}
            />
          );
        })}
      </View>
    );
  }, [presentation, progress]);
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFill, zIndex: 9999 },
});

function anchorMetrics({
  pageX,
  pageY,
  width,
  height,
}: ElementMetrics): ElementMetrics {
  return { pageX, pageY, width, height };
}
