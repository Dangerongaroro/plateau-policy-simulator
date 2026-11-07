// DADS の HTML 版の部品を React で組んだもの（マークアップは公式の例のとおり。CSS は src/vendor/dads/）。
import { forwardRef, type ReactNode } from "react";

type BannerType = "success" | "error" | "warning" | "info-1" | "info-2";
const ICON: Record<BannerType, ReactNode> = {
  success: <><circle cx="12" cy="12" r="10" fill="currentcolor" /><path d="m17.6 9.6-7 7-4.3-4.3L7.7 11l2.9 2.9 5.7-5.6 1.3 1.4Z" fill="Canvas" /></>,
  error: <><path d="M8.25 21 3 15.75v-7.5L8.25 3h7.5L21 8.25v7.5L15.75 21h-7.5Z" fill="currentcolor" /><path d="m12 13.4-2.85 2.85-1.4-1.4L10.6 12 7.75 9.15l1.4-1.4L12 10.6l2.85-2.85 1.4 1.4L13.4 12l2.85 2.85-1.4 1.4L12 13.4Z" fill="Canvas" /></>,
  warning: <><path d="M1 21 12 2l11 19H1Z" fill="currentcolor" /><path d="M13 15h-2v-5h2v5Z" fill="Canvas" /><circle cx="12" cy="17" r="1" fill="Canvas" /></>,
  "info-1": <><circle cx="12" cy="12" r="10" fill="currentcolor" /><circle cx="12" cy="8" r="1" fill="Canvas" /><path d="M11 11h2v6h-2z" fill="Canvas" /></>,
  "info-2": <><circle cx="12" cy="12" r="10" fill="currentcolor" /><circle cx="12" cy="8" r="1" fill="Canvas" /><path d="M11 11h2v6h-2z" fill="Canvas" /></>,
};
const ICON_LABEL: Record<BannerType, string> = { success: "成功", error: "エラー", warning: "警告", "info-1": "お知らせ", "info-2": "お知らせ" };

export const Banner = forwardRef<HTMLDivElement, {
  type: BannerType; title: string; children?: ReactNode; actions?: ReactNode; chip?: boolean; role?: string; headingLevel?: 2 | 3;
}>(function Banner({ type, title, children, actions, chip, role, headingLevel = 2 }, ref) {
  const H = headingLevel === 2 ? "h2" : "h3";
  return (
    <div ref={ref} tabIndex={-1} className="dads-notification-banner" data-style={chip ? "color-chip" : "standard"} data-type={type} role={role}>
      <H className="dads-notification-banner__heading">
        <svg className="dads-notification-banner__icon" width="24" height="24" viewBox="0 0 24 24" role="img" aria-label={ICON_LABEL[type]}>{ICON[type]}</svg>
        <span className="dads-notification-banner__heading-text">{title}</span>
      </H>
      {children && <div className="dads-notification-banner__body">{children}</div>}
      {actions && <div className="dads-notification-banner__actions">{actions}</div>}
    </div>
  );
});

export function Disclosure({ id, summary, children, open, onToggle }: { id?: string; summary: ReactNode; children: ReactNode; open?: boolean; onToggle?: (open: boolean) => void }) {
  return (
    <details className="dads-disclosure" open={open} onToggle={onToggle ? (e) => onToggle((e.target as HTMLDetailsElement).open) : undefined}>
      <summary id={id} className="dads-disclosure__summary">
        <svg className="dads-disclosure__icon" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="11" fill="currentcolor" />
          <circle className="dads-disclosure__icon-circle" cx="12" cy="12" r="8" fill="currentcolor" />
          <path className="dads-disclosure__icon-triangle" d="M17 10H7L12 15L17 10Z" fill="Canvas" />
        </svg>
        {summary}
      </summary>
      <div className="dads-disclosure__content">{children}</div>
    </details>
  );
}

export function Chip({ color = "gray", style = "outlined", children }: { color?: string; style?: "outlined" | "filled-1" | "filled-2" | "text"; children: ReactNode }) {
  return <span className="dads-chip-label" data-style={style} data-color={color}>{children}</span>;
}

export function Progress({ value, label }: { value: number | null; label: ReactNode }) {
  return (
    <div className="dads-progress-indicator pls-progress" data-type="stacked" role="progressbar" aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={value ?? undefined} aria-label="進み具合" style={value != null ? ({ "--value": String(value) } as React.CSSProperties) : undefined}>
      <svg className="dads-progress-indicator__linear" data-indeterminate={value == null ? "" : undefined} width="240" height="4" viewBox="0 0 240 4" stroke="currentcolor" fill="none" aria-hidden="true" preserveAspectRatio="none">
        <line className="dads-progress-indicator__track" x1="0" y1="2" x2="240" y2="2" strokeWidth="4" />
        <line className="dads-progress-indicator__bar" x1="0" y1="2" x2="240" y2="2" strokeWidth="4" pathLength={100} />
        <line className="dads-progress-indicator__border" x1="0" y1="3.5" x2="240" y2="3.5" strokeWidth="1" />
      </svg>
      <span className="dads-progress-indicator__label">{label}</span>
    </div>
  );
}

const CHECK = (
  <span className="dads-step-navigation__state-icon">
    <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#666" /><path d="M10 17.5 19.8 8l-1.5-1.5-8.1 8-4.1-4L4.5 12l5.6 5.5Z" fill="#fff" /></svg>
  </span>
);

export interface StepItem { title: string; state: "completed" | "reached" | "default"; current?: boolean; onClick?: () => void; description?: string; }

export function StepNav({ steps, label, orientation = "horizontal", nav = true }: { steps: StepItem[]; label: string; orientation?: "horizontal" | "vertical"; nav?: boolean }) {
  const cur = steps.findIndex((s) => s.current);
  const Tag = nav ? "nav" : "div";
  return (
    <Tag className="dads-step-navigation" data-orientation={orientation} data-size="small" aria-label={nav ? label : undefined}>
      <p className="dads-u-visually-hidden">{`全${steps.length}手順中、${cur + 1}手順目`}</p>
      <ul>
        {steps.map((s, i) => {
          const inner = (
            <>
              <span className="dads-u-visually-hidden">手順</span>
              <span className="dads-step-navigation__number">{i + 1}{s.state === "completed" && <>{CHECK}<span className="dads-u-visually-hidden">完了</span></>}</span>
              <span className="dads-step-navigation__title">{s.title}</span>
            </>
          );
          return (
            <li key={i} className="dads-step-navigation__step" data-state={s.state === "default" ? undefined : s.state}
              aria-current={s.current ? "step" : undefined} data-first={i === 0 ? "" : undefined} data-last={i === steps.length - 1 ? "" : undefined}>
              {s.onClick && !s.current
                ? <a className="dads-step-navigation__header" href="#" onClick={(e) => { e.preventDefault(); s.onClick!(); }}>{inner}</a>
                : <span className="dads-step-navigation__header">{inner}</span>}
              {s.description && <p className="dads-step-navigation__description">{s.description}</p>}
            </li>
          );
        })}
      </ul>
    </Tag>
  );
}

export function Button({ type = "outline", size = "md", children, ...rest }: { type?: "solid-fill" | "outline" | "text"; size?: "lg" | "md" | "sm" | "xs" } & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "type">) {
  return <button type="button" className="dads-button" data-type={type} data-size={size} {...rest}>{children}</button>;
}
