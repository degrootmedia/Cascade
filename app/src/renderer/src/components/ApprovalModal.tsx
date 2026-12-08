import type { ApprovalRequestIpc, ApprovalDecisionIpc } from "../../../shared/ipc.js";

export function ApprovalModal({
  request,
  onDecision,
}: {
  request: ApprovalRequestIpc;
  onDecision: (d: ApprovalDecisionIpc) => void;
}) {
  const server = request.tool.includes("__") ? request.tool.split("__")[0] : null;
  // A call that spends the user's money is asked every time: no "Always", and Deny has the focus (Enter does not spend).
  const paid = request.paid === true;
  return (
    <div className="modal-backdrop">
      <div className="modal" data-testid="approval-card">
        <h3>Cascade wants to: {request.summary}</h3>
        <pre className="approval-detail">{request.detail}</pre>
        {paid && <p className="approval-paid">This spends your credits, so Cascade asks every time.</p>}
        <div className="modal-actions">
          <button className="danger" autoFocus={paid} onClick={() => onDecision("deny")}>
            Deny
          </button>
          {server && !paid && (
            <button onClick={() => onDecision("allow-group-session")}>
              Allow all {server} tools this session
            </button>
          )}
          {!paid && <button onClick={() => onDecision("allow-session")}>Always allow {request.tool} this session</button>}
          <button className="primary" autoFocus={!paid} onClick={() => onDecision("allow")}>
            Allow once
          </button>
        </div>
      </div>
    </div>
  );
}
