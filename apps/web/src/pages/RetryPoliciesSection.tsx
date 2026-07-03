import { useState } from "react";
import { RETRY_STRATEGIES, createRetryPolicySchema } from "@scheduler/contracts";
import type { RetryStrategy } from "@scheduler/contracts";
import {
  useCreateRetryPolicy,
  useDeleteRetryPolicy,
  useRetryPolicies,
  useUpdateRetryPolicy,
} from "../api/orgs";
import { useToast } from "../state/toast";
import { ConfirmDialog, Modal } from "../components/Modal";
import { BackoffCurve } from "../components/charts";
import { Skeleton, errorMessage } from "../components/ui";
import { backoffSchedule } from "../lib/backoff";
import { formatDuration } from "../lib/format";
import type { RetryPolicy } from "../lib/types";

function PolicyModal({
  projectId,
  existing,
  onClose,
}: {
  projectId: string;
  existing?: RetryPolicy;
  onClose: () => void;
}) {
  const create = useCreateRetryPolicy(projectId);
  const update = useUpdateRetryPolicy(projectId);
  const { toast } = useToast();

  const [name, setName] = useState(existing?.name ?? "");
  const [strategy, setStrategy] = useState<RetryStrategy>(existing?.strategy ?? "exponential");
  const [maxRetries, setMaxRetries] = useState(String(existing?.maxRetries ?? 3));
  const [baseDelayMs, setBaseDelayMs] = useState(String(existing?.baseDelayMs ?? 1000));
  const [maxDelayMs, setMaxDelayMs] = useState(String(existing?.maxDelayMs ?? 60000));
  const [jitter, setJitter] = useState(existing?.jitter ?? true);
  const [error, setError] = useState<string | null>(null);

  const preview = backoffSchedule({
    strategy,
    maxRetries: Math.max(0, Math.min(50, Number(maxRetries) || 0)),
    baseDelayMs: Number(baseDelayMs) || 0,
    maxDelayMs: Number(maxDelayMs) || 0,
  });

  const handleSave = () => {
    setError(null);
    const input = {
      name: name.trim(),
      strategy,
      maxRetries: Number(maxRetries),
      baseDelayMs: Number(baseDelayMs),
      maxDelayMs: Number(maxDelayMs),
      jitter,
    };
    const parsed = createRetryPolicySchema.safeParse(input);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setError(issue ? `${issue.path.join(".")}: ${issue.message}` : "Check the form");
      return;
    }
    const opts = {
      onSuccess: () => {
        toast(existing ? "Policy updated" : "Policy created", "success");
        onClose();
      },
      onError: (err: unknown) => setError(errorMessage(err)),
    };
    if (existing) update.mutate({ policyId: existing.id, input }, opts);
    else create.mutate(input, opts);
  };

  return (
    <Modal
      title={existing ? `Edit ${existing.name}` : "New retry policy"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={handleSave}
            disabled={create.isPending || update.isPending || name.trim() === ""}
          >
            {create.isPending || update.isPending ? "Saving…" : "Save policy"}
          </button>
        </>
      }
    >
      {error && <div className="auth-error" role="alert">{error}</div>}

      <div className="field">
        <label htmlFor="rp-name">Name</label>
        <input id="rp-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="aggressive-exponential" />
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor="rp-strategy">Strategy</label>
          <select id="rp-strategy" value={strategy} onChange={(e) => setStrategy(e.target.value as RetryStrategy)}>
            {RETRY_STRATEGIES.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="rp-retries">Max retries</label>
          <input id="rp-retries" type="number" min={0} max={50} value={maxRetries} onChange={(e) => setMaxRetries(e.target.value)} />
        </div>
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor="rp-base">Base delay (ms)</label>
          <input id="rp-base" type="number" min={0} value={baseDelayMs} onChange={(e) => setBaseDelayMs(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="rp-max">Max delay (ms)</label>
          <input id="rp-max" type="number" min={0} value={maxDelayMs} onChange={(e) => setMaxDelayMs(e.target.value)} />
        </div>
      </div>

      <div className="row" style={{ gap: 10, marginBottom: 16 }}>
        <input id="rp-jitter" type="checkbox" checked={jitter} onChange={(e) => setJitter(e.target.checked)} />
        <label htmlFor="rp-jitter" style={{ fontSize: 13 }}>Add jitter (recommended — avoids thundering herds)</label>
      </div>

      <div className="field">
        <label>Backoff preview — delay before each retry</label>
        <BackoffCurve delays={preview} />
      </div>
    </Modal>
  );
}

export function RetryPoliciesSection({ projectId }: { projectId: string }) {
  const policies = useRetryPolicies(projectId);
  const remove = useDeleteRetryPolicy(projectId);
  const { toast } = useToast();
  const [editing, setEditing] = useState<RetryPolicy | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [deleting, setDeleting] = useState<RetryPolicy | null>(null);

  return (
    <section className="section">
      <div className="row row--between" style={{ marginBottom: 12 }}>
        <h2 style={{ margin: 0 }}>Retry policies</h2>
        <button type="button" className="btn btn--sm" onClick={() => setIsCreating(true)}>
          New policy
        </button>
      </div>

      {policies.isLoading ? (
        <Skeleton height={40} count={3} />
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Name</th>
                <th>Strategy</th>
                <th className="num">Retries</th>
                <th className="num">Base delay</th>
                <th className="num">Max delay</th>
                <th>Jitter</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {(policies.data?.data ?? []).map((policy) => (
                <tr key={policy.id}>
                  <td style={{ fontWeight: 600 }}>
                    {policy.name}
                    {policy.projectId === null && <span className="chip" style={{ marginLeft: 8, fontSize: 10 }}>global</span>}
                  </td>
                  <td className="mono">{policy.strategy}</td>
                  <td className="num">{policy.maxRetries}</td>
                  <td className="num">{formatDuration(policy.baseDelayMs)}</td>
                  <td className="num">{formatDuration(policy.maxDelayMs)}</td>
                  <td>{policy.jitter ? "yes" : "no"}</td>
                  <td>
                    <div className="row" style={{ gap: 6, justifyContent: "flex-end" }}>
                      <button type="button" className="btn btn--ghost btn--sm" onClick={() => setEditing(policy)} disabled={policy.projectId === null}>
                        Edit
                      </button>
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        aria-label={`Delete policy ${policy.name}`}
                        onClick={() => setDeleting(policy)}
                        disabled={policy.projectId === null}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(isCreating || editing) && (
        <PolicyModal
          projectId={projectId}
          {...(editing ? { existing: editing } : {})}
          onClose={() => {
            setIsCreating(false);
            setEditing(null);
          }}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title={`Delete ${deleting.name}`}
          body="Queues using this policy keep their reference until reconfigured; deletion fails if the API forbids it."
          confirmLabel="Delete policy"
          isDanger
          isPending={remove.isPending}
          onConfirm={() =>
            remove.mutate(deleting.id, {
              onSuccess: () => {
                toast("Policy deleted", "success");
                setDeleting(null);
              },
              onError: (err) => toast(errorMessage(err), "error"),
            })
          }
          onCancel={() => setDeleting(null)}
        />
      )}
    </section>
  );
}
