import { useEffect } from 'react';
import { Platform, StyleSheet, View, type ViewStyle } from 'react-native';
import {
  act,
  fireEvent,
  render as renderComponent,
  type RenderResult,
} from '@testing-library/react-native/pure';
import type {
  ElementTransitionPair,
  Transition,
  RegisteredElement,
  TransitionSessionData,
} from '../types';
import {
  ChoreographyActionsContext,
  ChoreographyContext,
  ChoreographyControlsContext,
  type ChoreographyActionsType,
  type ChoreographyContextType,
} from '../core/ChoreographyContext';
import { ScreenIdContext } from '../core/screenIdContext';
import { IncomingGroups, IncomingGroupsContext } from '../core/incomingGroups';
import { defineTransition } from '../transitions/defineTransition';
import { makeTransition } from '../transitions/makeTransition';
import { SharedElement } from './SharedElement';
import { createNativePresentation } from '../core/nativePresentation';
import { getLiveDestinationHostName } from '../core/liveHostNames';
import { ChoreographyScreenBase } from './ChoreographyScreenBase';
import { useChoreographyProgress } from '../hooks/useChoreographyProgress';
import type { ScreenAnimationLifetime } from '../hooks/useScreenAnimationLifetime';
import {
  useSharedElementPresentation,
  type SharedElementPresentation,
} from '../core/SharedElementPresentation';

jest.mock('react-native-reanimated', () => {
  const { useRef } = jest.requireActual('react');
  return {
    ...jest.requireActual('../../__mocks__/react-native-reanimated'),
    __esModule: true,
    useAnimatedRef: () => useRef(() => {}).current,
  };
});
jest.mock('react-native-teleport', () => ({
  Portal: 'Portal',
  PortalHost: 'PortalHost',
}));
jest.mock('react-native-worklets', () => ({
  ...jest.requireActual('../../__mocks__/react-native-worklets'),
  scheduleOnRN: jest.fn((fn, ...args) => fn(...args)),
}));

const { Portal, PortalHost } = jest.requireMock('react-native-teleport') as {
  Portal: React.ElementType;
  PortalHost: React.ElementType;
};
const AnimatedView = 'Animated.View' as React.ElementType;

const noopTransition = makeTransition({ renderer: () => null });

function session(
  sourceScreenId: string,
  targetScreenId: string,
  direction: TransitionSessionData['direction'] = 'forward'
): TransitionSessionData {
  const endpoint = (screenId: string) =>
    ({ screenId, groupId: 'media' }) as RegisteredElement;
  return {
    id: `${sourceScreenId}->${targetScreenId}`,
    groupId: 'media',
    sourceScreenId,
    targetScreenId,
    state: 'active',
    direction,
    progress: {
      value: direction === 'forward' ? 0 : 1,
    } as TransitionSessionData['progress'],
    pairs: [
      {
        id: 'player',
        transition: noopTransition,
        source: endpoint(sourceScreenId),
        target: endpoint(targetScreenId),
        sourceMetrics: {
          pageX: 0,
          pageY: 0,
          width: direction === 'forward' ? 100 : 300,
          height: direction === 'forward' ? 50 : 200,
        },
        targetMetrics: {
          pageX: 0,
          pageY: 0,
          width: direction === 'forward' ? 300 : 100,
          height: direction === 'forward' ? 200 : 50,
        },
        sourcePresentation: { transition: noopTransition },
        targetPresentation: { transition: noopTransition },
      } as ElementTransitionPair,
    ],
  };
}

function makeContexts() {
  let settledScreenId: string | null = null;
  const registered: RegisteredElement[] = [];
  const actions = {
    registerElement: jest.fn((element: RegisteredElement) => {
      registered.push(element);
    }),
    unregisterElement: jest.fn(),
    isElementHidden: jest.fn(() => ({ value: 0 })),
    getSettledScreenId: jest.fn(() => settledScreenId),
    subscribeToScreenRemoval: jest.fn(() => () => {}),
  } as unknown as ChoreographyActionsType;
  return {
    actions,
    registered,
    settle(screenId: string) {
      settledScreenId = screenId;
    },
  };
}

function choreography(
  activeSession: TransitionSessionData | null
): ChoreographyContextType {
  return {
    activeSession,
    progress: activeSession?.progress ?? { value: 0 },
  } as ChoreographyContextType;
}

describe('SharedElement live endpoints', () => {
  test.each(
    (
      [
        { direction: 'forward', retained: false },
        { direction: 'backward', retained: false },
        { direction: 'backward', retained: true },
      ] as const
    ).flatMap((scenario) =>
      (['present', 'cancel', 'fail'] as const).map((outcome) => ({
        ...scenario,
        outcome,
      }))
    )
  )(
    'moves $direction content only in the activating commit (retained: $retained, $outcome)',
    async ({ direction, retained, outcome }) => {
      const state = makeContexts();
      let tree!: RenderResult;
      let presentation!: SharedElementPresentation;
      const mounted = jest.fn();
      function Content() {
        useEffect(mounted, []);
        presentation = useSharedElementPresentation();
        return null;
      }
      const render = (activeSession: TransitionSessionData | null) => (
        <ChoreographyActionsContext.Provider value={state.actions}>
          <ChoreographyContext.Provider value={choreography(activeSession)}>
            <ScreenIdContext.Provider value="list">
              <SharedElement id="player" groupId="media">
                <Content />
              </SharedElement>
            </ScreenIdContext.Provider>
          </ChoreographyContext.Provider>
        </ChoreographyActionsContext.Provider>
      );
      const update = async (active: TransitionSessionData | null) => {
        await act(async () => tree.rerender(render(active)));
      };
      const host = () => tree.UNSAFE_root.findByType(Portal).props.hostName;
      const ownerInput = () =>
        tree.UNSAFE_root.findByType(Portal).parent!.props.pointerEvents;
      const detailHost = getLiveDestinationHostName(
        'detail',
        'player',
        'media'
      );
      try {
        tree = renderComponent(render(null));

        if (retained) {
          await update(session('list', 'detail'));
          state.settle('detail');
          await update(null);
        }
        const resting = host();
        expect(resting).toBe(retained ? detailHost : undefined);
        expect(ownerInput()).toBe(retained ? 'box-only' : 'auto');
        const active =
          direction === 'backward'
            ? session('detail', 'list', direction)
            : session('list', 'detail');
        active.presentation = createNativePresentation(['overlay'], () => true);
        await update({ ...active, state: 'preparing' });
        // Native is still attaching the overlay: nothing moves or restyles.
        expect(host()).toBe(resting);
        expect(ownerInput()).toBe(retained ? 'box-only' : 'auto');
        expect(presentation.transitioning).toBe(false);
        expect(presentation.presentationProgress.value).toBe(retained ? 1 : 0);
        expect(presentation.frame.value).toEqual(
          direction === 'forward'
            ? { width: 100, height: 50 }
            : { width: 300, height: 200 }
        );

        if (outcome === 'present') {
          await update(active);
          expect(host()).toContain('overlay');
          // The empty owner must not proxy a neighboring tile's tap into the
          // remote, expanded payload while it moves above the list.
          expect(ownerInput()).toBe('box-only');
          expect(presentation.transitioning).toBe(true);
          active.progress.value = 0.5;
          expect(presentation.frame.value).toEqual({ width: 200, height: 125 });
          state.settle(active.targetScreenId);
        } else {
          // Cancel settles at the source; a failed opening completes at its target.
          state.settle(
            outcome === 'cancel' ? active.sourceScreenId : active.targetScreenId
          );
        }
        await update(null);
        const settledAt =
          outcome === 'cancel' ? active.sourceScreenId : active.targetScreenId;
        expect(ownerInput()).toBe(settledAt === 'list' ? 'auto' : 'box-only');
        expect(host()).toBe(settledAt === 'list' ? undefined : detailHost);
        expect(presentation.transitioning).toBe(false);
        expect(presentation.frame.value).toBeNull();
        expect(mounted).toHaveBeenCalledTimes(1);
        expect(state.actions.registerElement).toHaveBeenCalledTimes(1);
        expect(state.actions.unregisterElement).not.toHaveBeenCalled();
      } finally {
        await act(async () => tree?.unmount());
      }
    }
  );

  test('reduced motion transfers the same content directly to each endpoint, including rejected Back', async () => {
    const state = makeContexts();
    let presentation!: SharedElementPresentation;
    let tree!: RenderResult;
    const mounted = jest.fn();
    function Content() {
      useEffect(mounted, []);
      presentation = useSharedElementPresentation();
      return null;
    }
    const render = (activeSession: TransitionSessionData | null) => (
      <ChoreographyActionsContext.Provider value={state.actions}>
        <ChoreographyContext.Provider value={choreography(activeSession)}>
          <ScreenIdContext.Provider value="list">
            <SharedElement id="player" groupId="media">
              <Content />
            </SharedElement>
          </ScreenIdContext.Provider>
        </ChoreographyContext.Provider>
      </ChoreographyActionsContext.Provider>
    );
    const update = async (active: TransitionSessionData | null) => {
      await act(async () => tree.rerender(render(active)));
    };
    try {
      tree = renderComponent(render(null));

      await update({ ...session('list', 'detail'), reducedMotion: true });
      const destination = tree.UNSAFE_root.findByType(Portal).props.hostName;
      expect(destination).toContain('destination');
      expect(presentation.presentationProgress.value).toBe(1);
      expect(presentation.transitioning).toBe(false);
      expect(presentation.expanded.metrics?.width).toBe(300);
      expect(presentation.frame.value).toBeNull();
      state.settle('detail');
      await update(null);
      expect(tree.UNSAFE_root.findByType(Portal).props.hostName).toBe(
        destination
      );

      await update({
        ...session('detail', 'list', 'backward'),
        reducedMotion: true,
      });
      expect(
        tree.UNSAFE_root.findByType(Portal).props.hostName
      ).toBeUndefined();
      expect(presentation.presentationProgress.value).toBe(0);
      state.settle('detail');
      await update(null);
      expect(tree.UNSAFE_root.findByType(Portal).props.hostName).toBe(
        destination
      );
      expect(presentation.presentationProgress.value).toBe(1);

      await update({
        ...session('detail', 'list', 'backward'),
        reducedMotion: true,
      });
      state.settle('list');
      await update(null);
      expect(
        tree.UNSAFE_root.findByType(Portal).props.hostName
      ).toBeUndefined();
      expect(presentation.presentationProgress.value).toBe(0);
      expect(mounted).toHaveBeenCalledTimes(1);
      expect(state.actions.registerElement).toHaveBeenCalledTimes(1);
      expect(state.actions.unregisterElement).not.toHaveBeenCalled();
    } finally {
      await act(async () => tree?.unmount());
    }
  });

  test.each([false, true])(
    'carries one owner through three screens and repeated Back (reduced motion: %s)',
    async (reducedMotion) => {
      const state = makeContexts();
      let tree!: RenderResult;
      let presentation!: SharedElementPresentation;
      const mounted = jest.fn();
      function Content() {
        useEffect(mounted, []);
        presentation = useSharedElementPresentation();
        return null;
      }
      const render = (activeSession: TransitionSessionData | null) => (
        <ChoreographyActionsContext.Provider value={state.actions}>
          <ChoreographyContext.Provider value={choreography(activeSession)}>
            <ScreenIdContext.Provider value="list">
              <SharedElement id="player" groupId="media">
                <Content />
              </SharedElement>
            </ScreenIdContext.Provider>
          </ChoreographyContext.Provider>
        </ChoreographyActionsContext.Provider>
      );
      const host = () => tree.UNSAFE_root.findByType(Portal).props.hostName;
      const update = async (active: TransitionSessionData | null) => {
        await act(async () => tree.rerender(render(active)));
      };
      const sizes = { list: 100, detail: 200, preview: 300 };
      type Screen = keyof typeof sizes;
      const move = async (
        source: Screen,
        target: Screen,
        direction: 'forward' | 'backward',
        outcome: 'complete' | 'cancel' | 'cancel-preparing' = 'complete'
      ) => {
        const active = { ...session(source, target, direction), reducedMotion };
        const pair = active.pairs[0]!;
        pair.sourceMetrics = { ...pair.sourceMetrics, width: sizes[source] };
        pair.targetMetrics = { ...pair.targetMetrics, width: sizes[target] };
        pair.sourcePresentation = {
          transition: noopTransition,
          metadata: source,
        };
        pair.targetPresentation = {
          transition: noopTransition,
          metadata: target,
        };
        const restingHost = host();
        const restingEndpoint = presentation[presentation.settled].metadata;
        await update({ ...active, state: 'preparing' });
        expect(host()).toBe(restingHost);
        expect(presentation[presentation.settled].metadata).toBe(
          restingEndpoint
        );
        if (outcome !== 'cancel-preparing') {
          await update(active);
          expect(host()).toBe(
            reducedMotion
              ? target === 'list'
                ? undefined
                : getLiveDestinationHostName(target, 'player', 'media')
              : `screen-choreography:live:overlay:["${source}","${target}","media","player"]`
          );
          expect(presentation.collapsed.metadata).toBe(
            direction === 'forward' ? source : target
          );
          expect(presentation.expanded.metadata).toBe(
            direction === 'forward' ? target : source
          );
          if (!reducedMotion) {
            active.progress.value = 0.5;
            expect(presentation.frame.value?.width).toBe(
              (sizes[source] + sizes[target]) / 2
            );
          }
        }
        const destination = outcome === 'complete' ? target : source;
        state.settle(destination);
        await update(null);
        expect(host()).toBe(
          destination === 'list'
            ? undefined
            : getLiveDestinationHostName(destination, 'player', 'media')
        );
        expect(presentation[presentation.settled].metadata).toBe(destination);
        expect(presentation.presentationProgress.value).toBe(
          presentation.settled === 'expanded' ? 1 : 0
        );
        if (destination !== 'list') {
          // A later pair must not resize the reserved original owner to screen 2.
          expect(
            StyleSheet.flatten(
              tree.UNSAFE_root.findByType(Portal).parent!.props.style
            ).width
          ).toBe(100);
        }
      };
      try {
        tree = renderComponent(render(null));

        await move('list', 'detail', 'forward');
        for (let index = 0; index < 3; index++) {
          await move('detail', 'preview', 'forward', 'cancel-preparing');
          await move('detail', 'preview', 'forward', 'cancel');
          await move('detail', 'preview', 'forward');
          await move('preview', 'detail', 'backward', 'cancel');
          await move('preview', 'detail', 'backward');
        }
        await move('detail', 'list', 'backward');
        expect(mounted).toHaveBeenCalledTimes(1);
        expect(state.actions.registerElement).toHaveBeenCalledTimes(1);
        expect(state.actions.unregisterElement).not.toHaveBeenCalled();
      } finally {
        await act(async () => tree?.unmount());
      }
    }
  );

  test.each([false, true])(
    'returns through surviving hosts and ignores stale removal callbacks (middle removed: %s)',
    async (removeMiddle) => {
      const state = makeContexts();
      const listeners = new Map<string, () => void>();
      jest
        .mocked(state.actions.subscribeToScreenRemoval)
        .mockImplementation((screen, listener) => {
          listeners.set(screen, listener);
          return () => {
            if (listeners.get(screen) === listener) listeners.delete(screen);
          };
        });
      let tree!: RenderResult;
      let presentation!: SharedElementPresentation;
      function Content() {
        presentation = useSharedElementPresentation();
        return null;
      }
      const render = (activeSession: TransitionSessionData | null) => (
        <ChoreographyActionsContext.Provider value={state.actions}>
          <ChoreographyContext.Provider value={choreography(activeSession)}>
            <ScreenIdContext.Provider value="list">
              <SharedElement id="player" groupId="media">
                <Content />
              </SharedElement>
            </ScreenIdContext.Provider>
          </ChoreographyContext.Provider>
        </ChoreographyActionsContext.Provider>
      );
      const host = () => tree.UNSAFE_root.findByType(Portal).props.hostName;
      const move = async (source: string, target: string) => {
        const active = session(source, target);
        active.pairs[0]!.targetPresentation = {
          transition: noopTransition,
          metadata: target,
        };
        await act(async () => tree.rerender(render(active)));
        state.settle(target);
        await act(async () => tree.rerender(render(null)));
      };
      try {
        tree = renderComponent(render(null));

        await move('list', 'detail');
        const staleDetail = listeners.get('detail')!;
        await move('detail', 'preview');
        await act(async () => staleDetail());
        expect(host()).toBe(
          getLiveDestinationHostName('preview', 'player', 'media')
        );
        if (removeMiddle) await act(async () => listeners.get('detail')!());
        const stalePreview = listeners.get('preview')!;
        await act(async () => stalePreview());
        expect(host()).toBe(
          removeMiddle
            ? undefined
            : getLiveDestinationHostName('detail', 'player', 'media')
        );
        if (!removeMiddle)
          expect(presentation[presentation.settled].metadata).toBe('detail');
        // Reusing a removed screen ID must not revive its old listener.
        await move(removeMiddle ? 'list' : 'detail', 'preview');
        await act(async () => stalePreview());
        expect(host()).toBe(
          getLiveDestinationHostName('preview', 'player', 'media')
        );
        // Removing the previous host during motion must not detach this owner
        // from its already selected session on the next context update.
        const active = session('preview', 'final');
        await act(async () => tree.rerender(render(active)));
        await act(async () => listeners.get('preview')!());
        await act(async () => tree.rerender(render({ ...active })));
        expect(host()).toContain('overlay');
        expect(presentation.transitioning).toBe(true);
        state.settle('final');
        await act(async () => tree.rerender(render(null)));
        expect(host()).toBe(
          getLiveDestinationHostName('final', 'player', 'media')
        );
        await act(async () => listeners.get('final')!());
        expect(host()).toBe(
          removeMiddle
            ? undefined
            : getLiveDestinationHostName('detail', 'player', 'media')
        );
      } finally {
        await act(async () => tree?.unmount());
      }
    }
  );

  test('retained presentation keeps animating after its departing screen companions suspend', async () => {
    const originalOS = Platform.OS;
    Platform.OS = 'android';
    const state = makeContexts();
    const active = session('detail', 'list', 'backward');
    const context = choreography(active);
    context.progress.value = 0.25;
    let lifetime!: ScreenAnimationLifetime;
    state.actions.registerScreenPresentation = (_id, _ref, registered) => {
      lifetime = registered!;
      return () => {};
    };
    let presentation!: SharedElementPresentation;
    let companion!: ReturnType<typeof useChoreographyProgress>;
    function Content() {
      presentation = useSharedElementPresentation();
      return null;
    }
    function Companion() {
      companion = useChoreographyProgress();
      return null;
    }
    const frames: ((time: number) => void)[] = [];
    const frameMock = jest
      .spyOn(global, 'requestAnimationFrame')
      .mockImplementation((callback) => {
        frames.push(callback);
        return frames.length;
      });
    let tree!: RenderResult;
    try {
      tree = renderComponent(
        <ChoreographyActionsContext.Provider value={state.actions}>
          <ChoreographyContext.Provider value={context}>
            <ChoreographyControlsContext.Provider
              value={{
                progress: context.progress,
                settleTransition: jest.fn(),
              }}
            >
              <ChoreographyScreenBase screenId="detail">
                <Companion />
                <SharedElement id="player" groupId="media">
                  <Content />
                </SharedElement>
              </ChoreographyScreenBase>
            </ChoreographyControlsContext.Provider>
          </ChoreographyContext.Provider>
        </ChoreographyActionsContext.Provider>
      );

      expect(presentation.progress).toBe(context.progress);
      expect(presentation.presentationProgress.value).toBe(0.25);
      const barrier = lifetime.suspend(1);
      while (frames.length) frames.shift()!(0);
      await barrier;
      context.progress.value = 0.1;
      expect(companion.progress.value).toBe(0.25);
      expect(presentation.progress.value).toBe(0.1);
      expect(presentation.presentationProgress.value).toBe(0.1);
      context.progress.value = 0;
      expect(companion.progress.value).toBe(0.25);
      expect(presentation.presentationProgress.value).toBe(0);
    } finally {
      frameMock.mockRestore();
      await act(async () => tree?.unmount());
      Platform.OS = originalOS;
    }
  });

  test('only propagates presentation updates to the participating owner among 300 owners', async () => {
    const count = 300;
    const state = makeContexts();
    const progress = { value: 0 } as ChoreographyContextType['progress'];
    const renders = Array.from({ length: count }, () => jest.fn());
    const presentations: SharedElementPresentation[] = [];
    function Content({ index }: { index: number }) {
      presentations[index] = useSharedElementPresentation();
      renders[index]!();
      return null;
    }
    const owners = Array.from({ length: count }, (_, index) => (
      <SharedElement key={index} id="player" groupId={`group-${index}`}>
        <Content index={index} />
      </SharedElement>
    ));
    let tree!: RenderResult;
    const render = (
      activeSession: TransitionSessionData | null,
      pendingTargetScreenId: string | null = null
    ) => (
      <ChoreographyActionsContext.Provider value={state.actions}>
        <ChoreographyContext.Provider
          value={{
            ...choreography(activeSession),
            progress,
            pendingTargetScreenId,
          }}
        >
          <ScreenIdContext.Provider value="list">
            {owners}
          </ScreenIdContext.Provider>
        </ChoreographyContext.Provider>
      </ChoreographyActionsContext.Provider>
    );
    const active = { ...session('list', 'detail'), groupId: 'group-0' };
    try {
      tree = renderComponent(render(null));

      const initial = presentations.slice();
      await act(async () => tree.rerender(render(null, 'detail')));
      await act(async () =>
        tree.rerender(render({ ...active, state: 'measuring' }, 'detail'))
      );
      await act(async () =>
        tree.rerender(render({ ...active, state: 'preparing' }, 'detail'))
      );
      // Preparing pairs the owner without changing what it presents.
      expect(presentations).toEqual(initial);
      renders.forEach((renderCount, index) =>
        expect(renderCount).toHaveBeenCalledTimes(index === 0 ? 2 : 1)
      );

      await act(async () => tree.rerender(render(active, 'detail')));
      expect(renders[0]).toHaveBeenCalledTimes(3);
      progress.value = 0.4;
      expect(presentations[0]!.frame.value).toEqual({
        width: 180,
        height: 110,
      });
      expect(presentations.slice(1).every((p) => p.frame.value === null)).toBe(
        true
      );
      const participating = presentations[0];
      // Pending cleanup and cloned session envelopes do not change the pair.
      await act(async () => tree.rerender(render({ ...active })));
      expect(presentations[0]).toBe(participating);
      expect(renders[0]).toHaveBeenCalledTimes(3);

      const updated = {
        ...active,
        pairs: active.pairs.map((pair) => ({
          ...pair,
          targetMetrics: { ...pair.targetMetrics, width: 350 },
        })),
      };
      await act(async () => tree.rerender(render(updated)));
      expect(presentations[0]!.expanded.metrics!.width).toBe(350);
      expect(presentations[0]!.frame.value).toEqual({
        width: 200,
        height: 110,
      });
      expect(renders[0]).toHaveBeenCalledTimes(4);
      state.settle('detail');
      await act(async () => tree.rerender(render(null)));
      expect(presentations[0]!.settled).toBe('expanded');
      expect(presentations[0]!.frame.value).toBeNull();
      expect(renders[0]).toHaveBeenCalledTimes(5);
      expect(
        tree.UNSAFE_root.findAllByType(Portal)[0]!.props.hostName
      ).toContain('destination:');

      // Matching element/group identifiers on other screens stay isolated.
      await act(async () =>
        tree.rerender(
          render({
            ...session('other-list', 'other-detail'),
            groupId: 'group-1',
          })
        )
      );
      // Another element in the owner's group does not activate it either.
      await act(async () =>
        tree.rerender(
          render({
            ...active,
            pairs: active.pairs.map((pair) => ({ ...pair, id: 'other' })),
          })
        )
      );
      expect(renders[0]).toHaveBeenCalledTimes(5);
      for (let index = 1; index < count; index++) {
        expect(renders[index]).toHaveBeenCalledTimes(1);
        expect(presentations[index]).toBe(initial[index]);
      }
      expect(state.actions.registerElement).toHaveBeenCalledTimes(count);
      expect(state.actions.unregisterElement).not.toHaveBeenCalled();
    } finally {
      await act(async () => tree?.unmount());
    }
  });

  test('retains owner progress across settlement, cancellation, and unrelated sessions', async () => {
    const state = makeContexts();
    const progress = { value: 0 } as ChoreographyContextType['progress'];
    let presentation!: SharedElementPresentation;
    let tree!: RenderResult;
    function Content() {
      presentation = useSharedElementPresentation();
      return null;
    }
    const render = (activeSession: TransitionSessionData | null) => (
      <ChoreographyActionsContext.Provider value={state.actions}>
        <ChoreographyContext.Provider
          value={{ ...choreography(activeSession), progress }}
        >
          <ScreenIdContext.Provider value="list">
            <SharedElement id="player" groupId="media">
              <Content />
            </SharedElement>
          </ScreenIdContext.Provider>
        </ChoreographyContext.Provider>
      </ChoreographyActionsContext.Provider>
    );
    const update = async (active: TransitionSessionData | null) => {
      await act(async () => tree.rerender(render(active)));
      // Compatibility: consumers still receive the exact provider clock.
      expect(presentation.progress).toBe(progress);
    };
    const expectProgress = (value: number) =>
      expect(presentation.presentationProgress.value).toBe(value);
    const unrelated = {
      ...session('list', 'other-detail'),
      groupId: 'other',
    };

    try {
      tree = renderComponent(render(null));

      expectProgress(0);
      expect(presentation.direction).toBeNull();
      await update(unrelated);
      expect(presentation.direction).toBeNull();
      progress.value = 0.6;
      expectProgress(0);

      await update(session('list', 'detail'));
      expect(presentation.direction).toBe('forward');
      for (const value of [0, 0.4, 1]) {
        progress.value = value;
        expectProgress(value);
      }
      state.settle('detail');
      await update(null);
      expectProgress(1);
      expect(presentation.direction).toBeNull();
      await update(unrelated);
      progress.value = 0.2;
      expectProgress(1);
      state.settle('other-detail');
      await update(null);
      expectProgress(1);

      // A different element in the same group must not drive this owner.
      await update({
        ...session('list', 'detail'),
        pairs: session('list', 'detail').pairs.map((pair) => ({
          ...pair,
          id: 'other-player',
        })),
      });
      progress.value = 0.7;
      expectProgress(1);

      await update(session('detail', 'list', 'backward'));
      expect(presentation.direction).toBe('backward');
      progress.value = 0.3;
      expectProgress(0.3);
      // Cancel back: retained content stays expanded.
      state.settle('detail');
      await update(null);
      expectProgress(1);

      await update(session('detail', 'list', 'backward'));
      progress.value = 0;
      state.settle('list');
      await update(null);
      expectProgress(0);

      await update(session('list', 'detail'));
      progress.value = 0.6;
      // Rapid reversal continues to follow the same expansion clock.
      await update(session('detail', 'list', 'backward'));
      expectProgress(0.6);
      expect(presentation.frame.value).toEqual({ width: 220, height: 140 });
      state.settle('list');
      await update(null);
      expectProgress(0);

      await update(session('list', 'detail'));
      progress.value = 0.4;
      // Cancel forward: retained content returns to collapsed.
      state.settle('list');
      await update(null);
      expectProgress(0);
      expect(state.actions.registerElement).toHaveBeenCalledTimes(1);
      expect(state.actions.unregisterElement).not.toHaveBeenCalled();
    } finally {
      await act(async () => tree?.unmount());
    }
  });

  test('uses the default transition and applies endpoint portal and host styles', async () => {
    const state = makeContexts();
    let tree!: RenderResult;

    try {
      tree = renderComponent(
        <ChoreographyActionsContext.Provider value={state.actions}>
          <ChoreographyContext.Provider value={choreography(null)}>
            <ScreenIdContext.Provider value="list-instance">
              <SharedElement
                id="player"
                groupId="media"
                style={{ width: 240, height: 160 }}
                portalStyle={{
                  flex: 0,
                  width: 320,
                  height: 200,
                  backgroundColor: 'red',
                }}
              >
                <View testID="player-content" />
              </SharedElement>
            </ScreenIdContext.Provider>
            <ScreenIdContext.Provider value="detail-instance">
              <SharedElement.Target
                id="player"
                groupId="media"
                style={{ width: 1, height: 1 }}
                hostStyle={{
                  width: 280,
                  height: 180,
                  backgroundColor: 'blue',
                }}
              />
            </ScreenIdContext.Provider>
          </ChoreographyContext.Provider>
        </ChoreographyActionsContext.Provider>
      );

      expect(state.registered).toHaveLength(2);
      for (const element of state.registered) {
        expect(element.getPresentation().transition).toMatchObject({
          zIndex: 100,
        });
      }
      expect(
        StyleSheet.flatten(tree.UNSAFE_root.findByType(Portal).props.style)
      ).toMatchObject({
        flex: 0,
        width: 320,
        height: 200,
        backgroundColor: 'red',
      });
      const host = tree.UNSAFE_root.findByType(PortalHost);
      expect(host.props.name).toBe(
        'screen-choreography:live:destination:["detail-instance","media","player"]'
      );
      expect(StyleSheet.flatten(host.props.style)).toMatchObject({
        position: 'absolute',
        top: 0,
        width: 280,
        height: 180,
        backgroundColor: 'blue',
      });
      const wrappers = tree.UNSAFE_root.findAllByType(AnimatedView);
      expect(StyleSheet.flatten(wrappers[0]!.props.style)).toMatchObject({
        width: 240,
        height: 160,
      });
      expect(StyleSheet.flatten(wrappers[1]!.props.style)).toMatchObject({
        width: 1,
        height: 1,
      });
    } finally {
      await act(async () => tree?.unmount());
    }
  });

  test.each([
    [{ backgroundColor: 'red' }, { width: 100, height: 50 }],
    [
      { width: '100%', height: 80 },
      { width: '100%', height: 80 },
    ],
    [{ flex: 1 }, { width: 100, flex: 1 }],
  ] as [ViewStyle, ViewStyle][])(
    'reserves intrinsic owner space without changing presentation %j',
    async (style, reserved) => {
      const state = makeContexts();
      let tree!: RenderResult;
      const render = (active: TransitionSessionData | null) => (
        <ChoreographyActionsContext.Provider value={state.actions}>
          <ChoreographyContext.Provider value={choreography(active)}>
            <ScreenIdContext.Provider value="list">
              <SharedElement id="player" groupId="media" style={style}>
                <View />
              </SharedElement>
            </ScreenIdContext.Provider>
          </ChoreographyContext.Provider>
        </ChoreographyActionsContext.Provider>
      );
      const layout = () =>
        StyleSheet.flatten(
          tree.UNSAFE_root.findByType(AnimatedView).props.style
        );
      try {
        tree = renderComponent(render(null));

        expect(layout()).toEqual(style);
        await act(async () => tree.rerender(render(session('list', 'detail'))));
        expect(layout()).toEqual({ ...style, ...reserved });
        expect(state.registered[0]!.getPresentation().style).toEqual(style);
        state.settle('detail');
        await act(async () => tree.rerender(render(null)));
        expect(layout()).toEqual({ ...style, ...reserved });
        await act(async () =>
          tree.rerender(render(session('detail', 'list', 'backward')))
        );
        state.settle('list');
        await act(async () => tree.rerender(render(null)));
        expect(layout()).toEqual(style);
        expect(state.actions.registerElement).toHaveBeenCalledTimes(1);
        expect(state.actions.unregisterElement).not.toHaveBeenCalled();
      } finally {
        await act(async () => tree?.unmount());
      }
    }
  );

  test('the source pressable sends its own group and recipe motion and stays outside the portal', async () => {
    const { actions } = makeContexts();
    const artwork = defineTransition({
      motion: { duration: 350 },
      shared: { hero: { kind: 'bounds' } },
    });
    const onPress = jest.fn();
    const render = (groupId: string) => (
      <ChoreographyActionsContext.Provider value={actions}>
        <ChoreographyContext.Provider value={choreography(null)}>
          <artwork.Element.Pressable
            name="hero"
            groupId={groupId}
            onPress={onPress}
            testID="open"
            accessibilityRole="button"
          >
            <View testID="payload" />
          </artwork.Element.Pressable>
        </ChoreographyContext.Provider>
      </ChoreographyActionsContext.Provider>
    );
    const tree = renderComponent(render('sunrise'));
    try {
      fireEvent.press(tree.getByRole('button'));
      await act(async () => tree.rerender(render('sunset')));
      fireEvent.press(tree.getByRole('button'));
      expect(onPress.mock.calls.map(([options]) => options)).toEqual([
        { transitionConfig: { group: 'sunrise' }, duration: 350 },
        { transitionConfig: { group: 'sunset' }, duration: 350 },
      ]);
      const payload = tree.UNSAFE_root.findByType(Portal);
      expect(
        payload.findAllByProps({ testID: 'payload' }).length
      ).toBeGreaterThan(0);
      expect(payload.findAllByProps({ testID: 'open' })).toHaveLength(0);
    } finally {
      await act(async () => tree.unmount());
    }
  });

  test('a direct-entry fallback never mounts while resolving or displaying a shared route', async () => {
    const groups = new IncomingGroups();
    const { actions } = makeContexts();
    const { Element } = defineTransition({
      shared: { hero: { kind: 'bounds' } },
    });
    const mounted = jest.fn();
    function Standalone() {
      useEffect(mounted, []);
      return <View testID="standalone" />;
    }
    const render = (
      instanceId: string,
      pendingTargetScreenId: string | null,
      groupId?: string
    ) => (
      <IncomingGroupsContext.Provider value={groups}>
        <ChoreographyActionsContext.Provider value={actions}>
          <ChoreographyContext.Provider
            value={{ ...choreography(null), pendingTargetScreenId }}
          >
            <ChoreographyScreenBase screenId="Detail" instanceId={instanceId}>
              <Element.Target
                name="hero"
                fromSource
                groupId={groupId}
                fallback={<Standalone />}
              />
            </ChoreographyScreenBase>
          </ChoreographyContext.Provider>
        </ChoreographyActionsContext.Provider>
      </IncomingGroupsContext.Provider>
    );
    const tree = renderComponent(render('detail-first', 'Detail'));
    try {
      await act(async () =>
        tree.rerender(render('detail-first', 'detail-first'))
      );
      expect(actions.registerElement).not.toHaveBeenCalled();
      await act(async () => {
        groups.bind('detail-first', 'sunrise');
      });
      await act(async () => tree.rerender(render('detail-first', null)));
      expect(mounted).not.toHaveBeenCalled();
      expect(tree.UNSAFE_root.findByType(PortalHost).props.name).toBe(
        getLiveDestinationHostName('detail-first', 'hero', 'sunrise')
      );

      // Another visit to the same route name can arrive through a deep link.
      await act(async () => tree.rerender(render('detail-second', null)));
      expect(tree.getByTestId('standalone')).toBeTruthy();
      expect(tree.UNSAFE_root.findAllByType(PortalHost)).toHaveLength(0);
      expect(actions.registerElement).toHaveBeenCalledTimes(1);

      await act(async () =>
        tree.rerender(render('detail-second', null, 'explicit'))
      );
      expect(tree.queryByTestId('standalone')).toBeNull();
      expect(tree.UNSAFE_root.findByType(PortalHost).props.name).toBe(
        getLiveDestinationHostName('detail-second', 'hero', 'explicit')
      );
    } finally {
      await act(async () => tree.unmount());
    }
  });

  test('fromSource registers only the resolved route and preserves its registration across prop updates', async () => {
    const groups = new IncomingGroups();
    const { actions } = makeContexts();
    const render = (explicitGroup?: string) => (
      <IncomingGroupsContext.Provider value={groups}>
        <ChoreographyActionsContext.Provider value={actions}>
          <ScreenIdContext.Provider value="detail-first">
            <SharedElement.Target
              id="hero"
              fromSource
              groupId={explicitGroup}
              metadata={{ explicitGroup }}
            />
          </ScreenIdContext.Provider>
          <ScreenIdContext.Provider value="detail-second">
            <SharedElement.Target id="hero" fromSource />
          </ScreenIdContext.Provider>
        </ChoreographyActionsContext.Provider>
      </IncomingGroupsContext.Provider>
    );
    const tree = renderComponent(render());
    try {
      expect(actions.registerElement).not.toHaveBeenCalled();
      await act(async () => {
        groups.bind('detail-first', 'sunrise');
      });
      expect(actions.registerElement).toHaveBeenCalledWith(
        expect.objectContaining({
          screenId: 'detail-first',
          id: 'hero',
          groupId: 'sunrise',
        })
      );
      await act(async () => tree.rerender(render('sunrise')));
      await act(async () => tree.rerender(render()));
      await act(async () => {
        groups.bind('detail-second', 'sunset');
      });
      expect(actions.registerElement).toHaveBeenCalledTimes(2);
      expect(actions.unregisterElement).not.toHaveBeenCalled();
      expect(
        tree.UNSAFE_root.findAllByType(PortalHost).map(
          (host) => host.props.name
        )
      ).toEqual([
        getLiveDestinationHostName('detail-first', 'hero', 'sunrise'),
        getLiveDestinationHostName('detail-second', 'hero', 'sunset'),
      ]);
      await act(async () => groups.remove('detail-first'));
      expect(actions.unregisterElement).toHaveBeenCalledWith(
        'hero',
        'detail-first',
        'sunrise'
      );
      expect(tree.UNSAFE_root.findByType(PortalHost).props.name).toBe(
        getLiveDestinationHostName('detail-second', 'hero', 'sunset')
      );
    } finally {
      await act(async () => tree.unmount());
    }
  });

  test('keeps registration stable while renderer and metadata snapshots advance', async () => {
    const state = makeContexts();
    const firstTransition = makeTransition({ renderer: () => null });
    const secondRenderer = () => null;
    const secondTransition = makeTransition({
      renderer: secondRenderer,
      zIndex: 222,
    });
    let tree!: RenderResult;
    const render = (transition: Transition, version: number) => (
      <ChoreographyActionsContext.Provider value={state.actions}>
        <ChoreographyContext.Provider value={choreography(null)}>
          <ScreenIdContext.Provider value="list">
            <SharedElement
              id="player"
              groupId="media"
              transition={transition}
              metadata={{ version }}
            >
              <View testID={`content-${version}`} />
            </SharedElement>
          </ScreenIdContext.Provider>
        </ChoreographyContext.Provider>
      </ChoreographyActionsContext.Provider>
    );

    try {
      tree = renderComponent(render(firstTransition, 1));

      const registration = state.registered[0]!;
      expect(registration.getPresentation()).toMatchObject({
        transition: firstTransition,
        metadata: { version: 1 },
      });

      await act(async () => {
        tree.rerender(render(secondTransition, 2));
      });

      expect(state.actions.registerElement).toHaveBeenCalledTimes(1);
      expect(state.actions.unregisterElement).not.toHaveBeenCalled();
      expect(registration.getPresentation()).toMatchObject({
        transition: secondTransition,
        metadata: { version: 2 },
      });
      expect(
        tree.UNSAFE_root.findByProps({ testID: 'content-2' })
      ).toBeDefined();
    } finally {
      await act(async () => tree?.unmount());
    }
  });

  test('routes forward, backward, cancelled, rapid, and repeated sessions without stale hosts', async () => {
    const state = makeContexts();
    let tree!: RenderResult;
    const render = (activeSession: TransitionSessionData | null) => (
      <ChoreographyActionsContext.Provider value={state.actions}>
        <ChoreographyContext.Provider value={choreography(activeSession)}>
          <ScreenIdContext.Provider value="list">
            <SharedElement
              id="player"
              groupId="media"
              transition={noopTransition}
            >
              <View />
            </SharedElement>
          </ScreenIdContext.Provider>
        </ChoreographyContext.Provider>
      </ChoreographyActionsContext.Provider>
    );
    const hostName = () => tree.UNSAFE_root.findByType(Portal).props.hostName;

    try {
      tree = renderComponent(render(null));

      expect(hostName()).toBeUndefined();

      await act(async () => tree.rerender(render(session('list', 'detail'))));
      expect(hostName()).toBe(
        'screen-choreography:live:overlay:["list","detail","media","player"]'
      );

      // A rapid reversal must immediately use its own pair host.
      await act(async () =>
        tree.rerender(render(session('detail', 'list', 'backward')))
      );
      expect(hostName()).toBe(
        'screen-choreography:live:overlay:["detail","list","media","player"]'
      );
      state.settle('list');
      await act(async () => tree.rerender(render(null)));
      expect(hostName()).toBeUndefined();

      // Repeated forward settlement reparents to the named target host.
      await act(async () => tree.rerender(render(session('list', 'detail'))));
      state.settle('detail');
      await act(async () => tree.rerender(render(null)));
      expect(hostName()).toBe(
        'screen-choreography:live:destination:["detail","media","player"]'
      );

      // Backward cancellation stays on detail, its source screen.
      await act(async () =>
        tree.rerender(render(session('detail', 'list', 'backward')))
      );
      state.settle('detail');
      await act(async () => tree.rerender(render(null)));
      expect(hostName()).toBe(
        'screen-choreography:live:destination:["detail","media","player"]'
      );

      // Backward completion returns ownership to the original portal.
      await act(async () =>
        tree.rerender(render(session('detail', 'list', 'backward')))
      );
      state.settle('list');
      await act(async () => tree.rerender(render(null)));
      expect(hostName()).toBeUndefined();

      // Forward cancellation settles on the source and also restores it.
      await act(async () => tree.rerender(render(session('list', 'detail'))));
      state.settle('list');
      await act(async () => tree.rerender(render(null)));
      expect(hostName()).toBeUndefined();
      expect(state.actions.registerElement).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => tree?.unmount());
    }
  });

  test('marks retained content with its receiving host, including empty content', async () => {
    const state = makeContexts();
    let tree!: RenderResult;
    const render = (activeSession: TransitionSessionData | null) => (
      <ChoreographyActionsContext.Provider value={state.actions}>
        <ChoreographyContext.Provider value={choreography(activeSession)}>
          <ScreenIdContext.Provider value="list">
            <SharedElement
              id="player"
              groupId="media"
              transition={noopTransition}
            >
              {null}
            </SharedElement>
          </ScreenIdContext.Provider>
        </ChoreographyContext.Provider>
      </ChoreographyActionsContext.Provider>
    );
    const portal = () => tree.UNSAFE_root.findByType(Portal);
    const contentMarker = () =>
      portal().findAll(
        (node) =>
          node.type === View &&
          StyleSheet.flatten(node.props.style)?.width === 0 &&
          node.props.collapsable === false
      );

    try {
      tree = renderComponent(render(null));

      expect(contentMarker()).toHaveLength(1);
      expect(contentMarker()[0]!.props.nativeID).toBeUndefined();

      await act(async () => tree.rerender(render(session('list', 'detail'))));
      expect(contentMarker()[0]!.props.nativeID).toBe(
        `${portal().props.hostName}:content`
      );

      state.settle('detail');
      await act(async () => tree.rerender(render(null)));
      expect(contentMarker()[0]!.props.nativeID).toBe(
        'screen-choreography:live:destination:["detail","media","player"]:content'
      );
    } finally {
      await act(async () => tree?.unmount());
    }
  });
});
