import React, { useEffect, useState } from "react";
import { clsx } from "clsx";
import "./ui.css";

type ButtonProps = React.ComponentPropsWithRef<"button"> & {
  variant?: "primary" | "secondary";
};

export function Button({ type = "button", variant = "secondary", className, ...props }: ButtonProps) {
  return <button {...props} type={type} data-variant={variant} className={clsx("hg-button", className)} />;
}

type IconButtonProps = Omit<ButtonProps, "variant" | "aria-label"> & { "aria-label": string };

export function IconButton({ className, ...props }: IconButtonProps) {
  return <Button {...props} className={clsx("hg-icon-button", className)} />;
}

export function Panel({ as: Element = "div", className, ...props }: React.HTMLAttributes<HTMLElement> & {
  as?: "div" | "section";
}) {
  return <Element {...props} className={clsx("hg-panel", className)} />;
}

type SegmentedControlProps<Value extends string> = {
  as?: "div" | "nav";
  className?: string;
  label: string;
  options: readonly { value: Value; label: React.ReactNode }[];
  value: NoInfer<Value>;
  onChange: (value: NoInfer<Value>) => void;
};

export function SegmentedControl<Value extends string>({
  as: Element = "div", className, label, options, value, onChange,
}: SegmentedControlProps<Value>) {
  return (
    <Element className={clsx("hg-segmented", className)} role={Element === "div" ? "group" : undefined} aria-label={label}>
      {options.map(option => (
        <button key={option.value} type="button" className="hg-segment" aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </Element>
  );
}

/* ——— 头像 ——— */
export function Avatar({ hue = 250, icon, name, size = 40, ring = false, className = "" }: {
  hue?: number; icon?: React.ReactNode; name?: string; size?: number; ring?: boolean; className?: string;
}) {
  const inner = (
    <div className="w-full h-full rounded-full flex items-center justify-center overflow-hidden font-semibold"
      style={{ background: `hsl(${hue} 22% 30%)`, color: `hsl(${hue} 70% 88%)` }}>
      {icon ?? <span style={{ fontSize: size * 0.42 }} className="leading-none">{(name || "H").replace(/^@/, "")[0].toUpperCase()}</span>}
    </div>
  );
  return (
    <div className={`shrink-0 ${className}`} style={{ width: size, height: size }}>
      {ring ? <div className="w-full h-full rounded-full p-[2px] bg-primary"><div className="w-full h-full rounded-full bg-bg p-[2px]">{inner}</div></div> : inner}
    </div>
  );
}

/* ——— 底部弹层 ——— */
export function Sheet({ open, onClose, children, z = "z-40" }: { open: boolean; onClose: () => void; children: React.ReactNode; z?: string }) {
  const [render, setRender] = useState(open);
  useEffect(() => {
    if (open) setRender(true);
    else { const t = window.setTimeout(() => setRender(false), 230); return () => window.clearTimeout(t); }
  }, [open]);
  if (!render) return null;
  return (
    <div className={`absolute inset-0 ${z}`}>
      <div className={`absolute inset-0 ${open ? "a-fade" : "opacity-0 transition-opacity duration-200"}`}
        style={{ background: "rgba(0,0,0,.55)" }} onClick={onClose} />
      <div className={`absolute bottom-0 inset-x-0 bg-s2 elev-3 overflow-hidden ${open ? "a-sheet" : "a-sheet-out"}`}
        style={{ paddingBottom: "var(--sab, 0px)", borderTopLeftRadius: "var(--r-lg)", borderTopRightRadius: "var(--r-lg)" }}>
        <div className="pt-3 pb-1 flex justify-center"><div className="w-8 h-1 rounded-full bg-dim/70" /></div>
        {children}
      </div>
    </div>
  );
}

/* ——— 居中弹窗 ——— */
export function Modal({ open, onClose, children, width = 340 }: { open: boolean; onClose: () => void; children: React.ReactNode; width?: number }) {
  const [render, setRender] = useState(open);
  useEffect(() => {
    if (open) setRender(true);
    else { const t = window.setTimeout(() => setRender(false), 200); return () => window.clearTimeout(t); }
  }, [open]);
  if (!render) return null;
  return (
    <div className="absolute inset-0 z-[55] flex items-center justify-center p-6">
      <div className={`absolute inset-0 bg-black/65 backdrop-blur-sm ${open ? "a-fade" : "opacity-0 transition-opacity"}`} onClick={onClose} />
      <div className={`relative bg-s3 rounded-(--r-lg) elev-3 ${open ? "a-scale-in" : "opacity-0 scale-90 transition-all"}`} style={{ width, maxWidth: "100%" }}>
        {children}
      </div>
    </div>
  );
}

/* ——— 开关 ——— */
export function Toggle({ on, onChange, label, disabled = false }: { on: boolean; onChange: (b: boolean) => void; label?: string; disabled?: boolean }) {
  return (
    <button disabled={disabled} onClick={() => onChange(!on)} aria-pressed={on} aria-label={label}
      className="hg-toggle relative w-[46px] h-[26px] rounded-full transition-colors duration-200 disabled:opacity-50 disabled:cursor-wait">
      <span className={`absolute top-[3px] w-5 h-5 rounded-full elev-1 transition-all duration-200 ${on ? "left-[23px] bg-on" : "left-[3px] bg-mut"}`} />
    </button>
  );
}

