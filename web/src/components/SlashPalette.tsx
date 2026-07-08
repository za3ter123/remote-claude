type Props = {
  items: string[];
  activeIdx: number;
  onPick: (cmd: string) => void;
  /** Count of additional matches beyond the visible `items`, if the full list was truncated. */
  moreCount?: number;
};

export function SlashPalette({ items, activeIdx, onPick, moreCount = 0 }: Props) {
  if (items.length === 0) return null;
  return (
    <div className="slash-palette" role="listbox">
      <div className="slash-palette-label">Commands</div>
      {items.map((cmd, i) => (
        <button
          key={cmd}
          type="button"
          role="option"
          aria-selected={i === activeIdx}
          className={`slash-item ${i === activeIdx ? 'active' : ''}`}
          // mousedown (not click) so the pick fires before the textarea blurs
          onMouseDown={(e) => {
            e.preventDefault();
            onPick(cmd);
          }}
        >
          <span className="slash-slash">/</span>
          {cmd}
        </button>
      ))}
      {moreCount > 0 && <div className="slash-palette-more">+{moreCount} more</div>}
    </div>
  );
}
