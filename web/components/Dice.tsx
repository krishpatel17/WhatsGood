/**
 * A pair of dice, drawn for the reroll control. Strokes are 1.75px at 24px so they sit with 600-weight 14px
 * labels; pips are filled so the dice still read at small sizes. Decorative: the button carries the name.
 */
export function Dice({ className = "dice" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
      <g fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round">
        {/* Back die, tilted */}
        <rect x="9.5" y="2.5" width="11" height="11" rx="2.6" transform="rotate(12 15 8)" />
        {/* Front die */}
        <rect x="3" y="9.5" width="12" height="12" rx="2.8" fill="var(--dice-face, #fff)" />
      </g>
      <g fill="currentColor">
        <circle cx="13.2" cy="5.6" r="1.05" transform="rotate(12 15 8)" />
        <circle cx="16.8" cy="10.4" r="1.05" transform="rotate(12 15 8)" />
        <circle cx="6.3" cy="12.8" r="1.15" />
        <circle cx="9" cy="15.5" r="1.15" />
        <circle cx="11.7" cy="18.2" r="1.15" />
      </g>
    </svg>
  );
}
