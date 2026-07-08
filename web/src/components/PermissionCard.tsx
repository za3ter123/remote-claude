import { IconCheck, IconX } from './Icons';
import { toolSummary } from '../reducer';
import type { PermissionReq } from '../useRelay';

type Props = {
  req: PermissionReq;
  onRespond: (requestId: string, allow: boolean) => void;
};

export function PermissionCard({ req, onRespond }: Props) {
  const summary = toolSummary(req.toolName, req.input);
  let details = '';
  try {
    details = JSON.stringify(req.input, null, 2);
  } catch {
    details = String(req.input);
  }

  return (
    <div className="perm-card">
      <div className="perm-head">
        <span className="perm-badge">Permission</span>
        <span className="perm-tool mono">{req.toolName}</span>
      </div>
      {summary && <div className="perm-summary mono">{summary}</div>}
      <pre className="perm-input mono">{details}</pre>
      <div className="perm-actions">
        <button className="btn deny" onClick={() => onRespond(req.requestId, false)}>
          <IconX /> Deny
        </button>
        <button className="btn allow" onClick={() => onRespond(req.requestId, true)}>
          <IconCheck /> Allow
        </button>
      </div>
    </div>
  );
}
