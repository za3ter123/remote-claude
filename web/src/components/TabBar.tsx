import { getPanels } from '../panels/registry';

export type TabId = string;

export function TabBar({ active, onChange }: { active: TabId; onChange: (t: TabId) => void }) {
  const panels = getPanels();
  return (
    <nav className="tabbar">
      {panels.map((p) => (
        <button
          key={p.id}
          type="button"
          className={`tabbar-btn ${active === p.id ? 'active' : ''}`}
          onClick={() => onChange(p.id)}
        >
          {p.label}
        </button>
      ))}
    </nav>
  );
}
