export const UI_EASE_OUT = "cubic-bezier(.23, 1, .32, 1)";
export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

export const MOTION_PRESETS = {
  off: { label: "关闭", description: "立即显示", button: 0, opacity: 1, page: 0, pageDistance: 0, dialogEnter: 0, dialogExit: 0, dialogDistance: 0, dialogScale: 1 },
  low: { label: "低", description: "轻微淡入", button: 120, opacity: .88, page: 140, pageDistance: 0, dialogEnter: 210, dialogExit: 160, dialogDistance: 0, dialogScale: 1 },
  medium: { label: "中", description: "短距离滑入", button: 140, opacity: .78, page: 200, pageDistance: 8, dialogEnter: 300, dialogExit: 220, dialogDistance: 8, dialogScale: 1 },
  high: { label: "高", description: "位移更明显，弹层带缩放", button: 160, opacity: .63, page: 250, pageDistance: 18, dialogEnter: 380, dialogExit: 280, dialogDistance: 20, dialogScale: .97 },
} as const;

export type MotionLevel = keyof typeof MOTION_PRESETS;
export type MotionEffect = "page" | "dialog";
type MotionPreset = (typeof MOTION_PRESETS)[MotionLevel];

export function isMotionLevel(value: unknown): value is MotionLevel {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(MOTION_PRESETS, value);
}

export function pointerMotion(element: Element) {
  const level = element.closest<HTMLElement>('.win-root[data-input="pointer"]')?.dataset.motionLevel;
  if (!isMotionLevel(level) || level === "off" || matchMedia(REDUCED_MOTION_QUERY).matches) return;
  return MOTION_PRESETS[level];
}

export function dialogTransform(preset: MotionPreset) {
  if (!preset.dialogDistance) return "none";
  const offset = `translateY(${preset.dialogDistance}px)`;
  return preset.dialogScale === 1 ? offset : `${offset} scale(${preset.dialogScale})`;
}

export function animateEntrance(element: Element, { preset, effect, direction = 1 }: {
  preset: (typeof MOTION_PRESETS)[Exclude<MotionLevel, "off">];
  effect: MotionEffect;
  direction?: number;
}) {
  const transform = effect === "dialog" ? dialogTransform(preset)
    : preset.pageDistance ? `translateX(${direction * preset.pageDistance}px)` : "none";
  const from: Keyframe = { opacity: preset.opacity };
  const to: Keyframe = { opacity: 1 };
  if (transform !== "none") {
    from.transform = transform;
    to.transform = "none";
  }
  const animation = element.animate([from, to], {
    duration: effect === "dialog" ? preset.dialogEnter : preset.page,
    easing: UI_EASE_OUT,
  });
  const media = matchMedia(REDUCED_MOTION_QUERY);
  const stop = () => { if (media.matches) animation.cancel(); };
  const cleanup = () => media.removeListener(stop);
  media.addListener(stop);
  animation.onfinish = cleanup;
  animation.oncancel = cleanup;
  stop();
  return animation;
}
