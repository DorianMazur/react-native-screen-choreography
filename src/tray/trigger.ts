import React, { type ReactNode } from 'react';
import {
  StyleSheet,
  type ColorValue,
  type StyleProp,
  type View,
  type ViewStyle,
} from 'react-native';

import {
  captureFabricLayout,
  hasFabricLayoutCapture,
} from '../core/fabricLayout';

export const DEFAULT_TRIGGER_ID = 'default';

export interface TrayTriggerRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TrayTriggerSnapshot {
  id: string;
  token: symbol;
  rect: TrayTriggerRect;
  borderRadius: number;
  backgroundColor?: ColorValue;
}

interface RegisteredTrayTrigger {
  token: symbol;
  capture: () => TrayTriggerSnapshot | null;
}

export type TrayTriggerRegistry = ReturnType<typeof createTrayTriggerRegistry>;

export function createTrayTriggerRegistry() {
  const entries = new Map<string, RegisteredTrayTrigger[]>();
  const hiddenListeners = new Set<() => void>();
  let hidden: symbol | undefined;
  function setHidden(next?: symbol) {
    if (hidden === next) return;
    hidden = next;
    hiddenListeners.forEach((listener) => listener());
  }
  return {
    register(id: string, entry: RegisteredTrayTrigger) {
      const group = entries.get(id) ?? [];
      entries.set(id, [...group, entry]);
      return () => {
        const remaining = entries.get(id)?.filter((item) => item !== entry);
        if (remaining?.length) entries.set(id, remaining);
        else entries.delete(id);
        if (hidden === entry.token) setHidden();
      };
    },
    capture(option?: string | false, token?: symbol) {
      if (option === false) return null;
      const group = entries.get(option ?? DEFAULT_TRIGGER_ID);
      const entry = token
        ? group?.find((item) => item.token === token)
        : group?.at(-1);
      return entry?.capture() ?? null;
    },
    hide(id: string, token: symbol) {
      if (!entries.get(id)?.some((entry) => entry.token === token))
        return undefined;
      setHidden(token);
      return () => {
        if (hidden === token) setHidden();
      };
    },
    isHidden: (token: symbol) => hidden === token,
    subscribeHidden(listener: () => void) {
      hiddenListeners.add(listener);
      return () => {
        hiddenListeners.delete(listener);
      };
    },
  };
}

function readRadius(style: ViewStyle | null | undefined): number | undefined {
  if (!style) return undefined;
  if (typeof style.borderRadius === 'number') return style.borderRadius;
  if (typeof style.borderTopLeftRadius === 'number') {
    return style.borderTopLeftRadius;
  }
  return undefined;
}

export function resolveTriggerAppearance(
  style: StyleProp<ViewStyle> | undefined,
  children: ReactNode,
  borderRadius?: number,
  backgroundColor?: ColorValue
): { borderRadius: number; backgroundColor?: ColorValue } {
  const own = StyleSheet.flatten(style);
  let resolvedRadius = borderRadius ?? readRadius(own);
  let resolvedBg = backgroundColor ?? own?.backgroundColor;

  if (
    (resolvedRadius === undefined || resolvedBg === undefined) &&
    React.isValidElement<{ style?: unknown }>(children)
  ) {
    const childStyle = children.props?.style;
    if (childStyle && typeof childStyle !== 'function') {
      const flatChild = StyleSheet.flatten(childStyle as StyleProp<ViewStyle>);
      resolvedRadius ??= readRadius(flatChild);
      resolvedBg ??= flatChild?.backgroundColor;
    }
  }

  return {
    borderRadius: resolvedRadius ?? 0,
    backgroundColor: resolvedBg,
  };
}

export function measureTriggerNode(
  ref: React.RefObject<React.ComponentRef<typeof View> | null>
): TrayTriggerRect | null {
  // Read the same completed Fabric coordinate space for the source and host.
  // A rejected mount must not be rescued by sampling a different revision.
  if (hasFabricLayoutCapture()) {
    const capture = captureFabricLayout([{ id: 'rect', ref, screenRef: ref }]);
    const frame = capture?.metrics.get('rect');
    return frame
      ? {
          x: frame.pageX,
          y: frame.pageY,
          width: frame.width,
          height: frame.height,
        }
      : null;
  }
  const node = ref.current as
    | (React.ComponentRef<typeof View> & {
        unstable_getBoundingClientRect?: () => DOMRect;
      })
    | null;
  if (!node) return null;
  try {
    const rect =
      node.getBoundingClientRect?.() ?? node.unstable_getBoundingClientRect?.();
    if (ref.current !== node) return null;
    if (
      !rect ||
      ![rect.x, rect.y, rect.width, rect.height].every(
        (value) => typeof value === 'number' && Number.isFinite(value)
      ) ||
      rect.width <= 0 ||
      rect.height <= 0
    ) {
      return null;
    }
    return {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    };
  } catch {
    return null;
  }
}
