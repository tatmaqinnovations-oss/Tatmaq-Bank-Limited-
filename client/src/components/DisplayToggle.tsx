import { cx } from './ui';
import { DISPLAYS, setDisplay, useDisplay } from '../state/display';

/** Switches between the Classic and Executive displays. `dark` is for the staff sidebar, which is a dark surface. */
export function DisplayToggle({ tone = 'light', className }: { tone?: 'light' | 'dark'; className?: string }) {
  const display = useDisplay();
  const dark = tone === 'dark';
  return (
    <div role="group" aria-label="Display style" className={cx('inline-flex items-center rounded-lg p-0.5 text-xs font-semibold', dark ? 'bg-ink-700' : 'bg-ink-100', className)}>
      {DISPLAYS.map((d) => {
        const on = display === d.id;
        return (
          <button
            key={d.id}
            type="button"
            aria-pressed={on}
            title={d.blurb}
            onClick={() => setDisplay(d.id)}
            className={cx(
              'rounded-md px-3 py-1.5 transition focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500',
              on ? (dark ? 'bg-gold-400 text-ink-900' : 'bg-white text-ink shadow-sm') : dark ? 'text-ink-300 hover:text-white' : 'text-ink-500 hover:text-ink',
            )}
          >
            {d.label}
          </button>
        );
      })}
    </div>
  );
}

/** The switch with its caption, for sidebars and footers. */
export function DisplayPicker({ tone = 'light' }: { tone?: 'light' | 'dark' }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className={cx('text-[10px] font-bold uppercase tracking-widest', tone === 'dark' ? 'text-ink-300' : 'text-ink-400')}>Display</span>
      <DisplayToggle tone={tone} />
    </div>
  );
}
