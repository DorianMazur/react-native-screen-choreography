import React, { type ReactNode } from 'react';
import {
  StyleSheet,
  type ColorValue,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

export const DEFAULT_TRIGGER_ID = 'default';

export interface TrayTriggerRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TrayTriggerSnapshot {
  id: string;
  rect: TrayTriggerRect;
  borderRadius: number;
  backgroundColor?: ColorValue;
  content: ReactNode;
}

export interface RegisteredTrayTrigger {
  capture: () => TrayTriggerSnapshot | null;
}

export interface TrayTriggerRegistry {
  register: (id: string, entry: RegisteredTrayTrigger) => () => void;
  capture: (option?: string | false) => TrayTriggerSnapshot | null;
  setHiddenId: (id: string | undefined) => void;
  getHiddenId: () => string | undefined;
  subscribeHidden: (listener: () => void) => () => void;
}

export function createTrayTriggerRegistry(): TrayTriggerRegistry {
  const entries = new Map<string, RegisteredTrayTrigger>();
  const hiddenListeners = new Set<() => void>();
  let hiddenId: string | undefined;

  return {
    register(id, entry) {
      entries.set(id, entry);
      return () => {
        if (entries.get(id) === entry) {
          entries.delete(id);
        }
      };
    },
    capture(option) {
      if (option === false) return null;
      const id = option ?? DEFAULT_TRIGGER_ID;
      return entries.get(id)?.capture() ?? null;
    },
    setHiddenId(next) {
      if (next === hiddenId) return;
      hiddenId = next;
      hiddenListeners.forEach((listener) => listener());
    },
    getHiddenId() {
      return hiddenId;
    },
    subscribeHidden(listener) {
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
  node: { getBoundingClientRect?: () => DOMRect } | null
): TrayTriggerRect | null {
  if (!node || typeof node.getBoundingClientRect !== 'function') return null;
  try {
    const rect = node.getBoundingClientRect();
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
