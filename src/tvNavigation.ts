import { useEffect, type RefObject } from "react";
import { registerBackHandler } from "./back";
import { isTv } from "./environment";

const controls = "button, a[href], summary, input:not([type=hidden]), select, textarea, [tabindex='0']";
const modals = "dialog[open], [role=dialog][aria-modal=true], [data-tv-modal]";
const textInputs = "textarea, input:not([type]), input:is([type=text], [type=search], [type=url], [type=email], [type=password], [type=number], [type=tel])";
const directions: Readonly<Record<string, readonly [boolean, number]>> = {
  ArrowLeft: [true, -1], ArrowRight: [true, 1],
  ArrowUp: [false, -1], ArrowDown: [false, 1],
};

function visible(element: HTMLElement) {
  return !element.closest("[hidden], [inert], [aria-hidden=true]") &&
    element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible";
}

function focusable(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && element.matches(controls) &&
    !element.matches(":disabled, [aria-disabled=true]") && visible(element);
}

function nextControl(scope: HTMLElement, from: HTMLElement, [horizontal, sign]: readonly [boolean, number]) {
  const origin = from.getBoundingClientRect();
  const primary = horizontal ? "left" : "top", end = horizontal ? "right" : "bottom";
  const cross = horizontal ? "top" : "left", crossEnd = horizontal ? "bottom" : "right";
  let best: HTMLElement | undefined, bestScore = Infinity;
  for (const candidate of scope.querySelectorAll(controls)) {
    if (candidate === from || !focusable(candidate)) continue;
    const box = candidate.getBoundingClientRect();
    if ((box[primary] + box[end] - origin[primary] - origin[end]) * sign <= 1) continue;
    const gap = Math.max(0, sign > 0 ? box[primary] - origin[end] : origin[primary] - box[end]);
    const crossGap = Math.max(0, origin[cross] - box[crossEnd], box[cross] - origin[crossEnd]);
    const offset = Math.abs(box[cross] + box[crossEnd] - origin[cross] - origin[crossEnd]) / 2;
    const score = gap + 3 * crossGap + offset * .25;
    if (score < bestScore) { best = candidate; bestScore = score; }
  }
  return best;
}

export function useTvNavigation(root: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const app = root.current;
    if (!isTv || !app) return;
    let scope: HTMLElement = app;
    const focusHistory = new WeakMap<HTMLElement, HTMLElement>();
    let adjusting: HTMLInputElement | undefined;
    let stopAdjusting: (() => void) | undefined;
    let pendingText: { target: HTMLElement; inputMode: string | null } | undefined;
    const restoreInputMode = () => {
      if (!pendingText) return;
      const { target, inputMode } = pendingText;
      if (inputMode === null) target.removeAttribute("inputmode");
      else target.setAttribute("inputmode", inputMode);
      pendingText = undefined;
    };
    const focusControl = (target: HTMLElement) => {
      restoreInputMode();
      if (target.matches(textInputs)) {
        pendingText = { target, inputMode: target.getAttribute("inputmode") };
        target.setAttribute("inputmode", "none");
      }
      target.focus({ preventScroll: true });
    };
    const endAdjustment = () => {
      adjusting?.removeAttribute("data-tv-adjusting");
      adjusting = undefined;
      stopAdjusting?.();
      stopAdjusting = undefined;
    };
    const modal = () => [...app.querySelectorAll<HTMLElement>(modals)].reverse().find(visible);
    const syncFocus = () => {
      scope = modal() ?? app.querySelector<HTMLElement>("[data-tv-scope]") ?? app;
      const current = document.activeElement;
      if (scope.contains(current) && focusable(current)) return current;
      const previous = focusHistory.get(scope);
      const preferred = [...scope.querySelectorAll("[data-tv-initial], [aria-current=page]")].find(focusable);
      const target = focusable(previous ?? null) ? previous : preferred ??
        [...scope.querySelectorAll(controls)].find(focusable);
      if (target) focusControl(target);
      return target;
    };
    const remember = (event: FocusEvent) => {
      if (event.target !== adjusting) endAdjustment();
      if (event.target !== pendingText?.target) restoreInputMode();
      const target = event.target instanceof Element ? event.target : null;
      if (focusable(target)) {
        const layer = target.closest<HTMLElement>(modals) ?? target.closest<HTMLElement>("[data-tv-scope]") ?? app;
        focusHistory.set(layer, target);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      const direction = directions[event.key];
      if (!direction && event.key !== "Enter") return;
      const target = syncFocus();
      if (!target) return;
      if (event.key === "Enter" && pendingText?.target === target) {
        event.preventDefault();
        if (event.repeat) return;
        restoreInputMode();
        // A new focus after confirmation opens the Android keyboard.
        target.blur();
        target.focus({ preventScroll: true });
        return;
      }
      if (target instanceof HTMLInputElement && target.type === "range") {
        if (event.key === "Enter") {
          event.preventDefault();
          if (event.repeat) return;
          if (adjusting) endAdjustment();
          else {
            adjusting = target;
            target.setAttribute("data-tv-adjusting", "");
            stopAdjusting = registerBackHandler(() => { endAdjustment(); return true; }, 100);
          }
          return;
        }
        if (adjusting === target && direction) {
          event.preventDefault();
          const value = target.valueAsNumber + direction[1] * Number(target.dataset.tvStep ?? (target.step || "1"));
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(target, String(value));
          target.dispatchEvent(new Event("input", { bubbles: true }));
          return;
        }
      }
      if (event.key === "Enter" && target.matches("input[type=checkbox], input[type=radio]")) {
        event.preventDefault();
        if (!event.repeat) target.click();
        return;
      }
      if (!direction) return;
      event.preventDefault();
      const next = nextControl(scope, target, direction);
      if (!next) return;
      focusControl(next);
      next.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    const observer = new MutationObserver(syncFocus);
    observer.observe(app, { subtree: true, childList: true, attributes: true,
      attributeFilter: ["hidden", "inert", "open", "disabled", "aria-hidden", "data-tv-scope"] });
    app.addEventListener("focusin", remember);
    window.addEventListener("keydown", onKey);
    syncFocus();
    return () => {
      observer.disconnect();
      app.removeEventListener("focusin", remember);
      window.removeEventListener("keydown", onKey);
      endAdjustment();
      restoreInputMode();
    };
  }, [root]);
}
