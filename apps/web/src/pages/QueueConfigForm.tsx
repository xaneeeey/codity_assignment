import { useState } from "react";
import { updateQueueSchema } from "@scheduler/contracts";
import { useRetryPolicies } from "../api/orgs";
import { useUpdateQueue } from "../api/queues";
import { useToast } from "../state/toast";
import { errorMessage } from "../components/ui";
import type { Queue } from "../lib/types";

/** Queue configuration editor — Zod-validated against updateQueueSchema. */
export function QueueConfigForm({ queue, projectId }: { queue: Queue; projectId: string }) {
  const policies = useRetryPolicies(projectId);
  const update = useUpdateQueue(queue.id, projectId);
  const { toast } = useToast();

  const [defaultPriority, setDefaultPriority] = useState(String(queue.defaultPriority));
  const [concurrencyLimit, setConcurrencyLimit] = useState(
    queue.concurrencyLimit === null ? "" : String(queue.concurrencyLimit),
  );
  const [rateLimit, setRateLimit] = useState(
    queue.rateLimitPerMinute === null ? "" : String(queue.rateLimitPerMinute),
  );
  const [jobTimeoutMs, setJobTimeoutMs] = useState(String(queue.jobTimeoutMs));
  const [retryPolicyId, setRetryPolicyId] = useState(queue.retryPolicyId);
  const [error, setError] = useState<string | null>(null);

  const handleSave = () => {
    setError(null);
    const input = {
      defaultPriority: Number(defaultPriority) || 0,
      concurrencyLimit: concurrencyLimit.trim() === "" ? null : Number(concurrencyLimit),
      rateLimitPerMinute: rateLimit.trim() === "" ? null : Number(rateLimit),
      jobTimeoutMs: Number(jobTimeoutMs),
      retryPolicyId,
    };
    const parsed = updateQueueSchema.safeParse(input);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setError(issue ? `${issue.path.join(".")}: ${issue.message}` : "Check the form values");
      return;
    }
    update.mutate(input, {
      onSuccess: () => toast(`Saved configuration for ${queue.name}`, "success"),
      onError: (err) => setError(errorMessage(err)),
    });
  };

  return (
    <div className="card">
      {error && (
        <div className="auth-error" role="alert">
          {error}
        </div>
      )}
      <div className="field-row">
        <div className="field">
          <label htmlFor="qc-priority">Default priority</label>
          <input
            id="qc-priority"
            type="number"
            min={-100}
            max={100}
            value={defaultPriority}
            onChange={(e) => setDefaultPriority(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="qc-timeout">Job timeout (ms)</label>
          <input
            id="qc-timeout"
            type="number"
            min={1000}
            max={3_600_000}
            value={jobTimeoutMs}
            onChange={(e) => setJobTimeoutMs(e.target.value)}
          />
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor="qc-concurrency">Concurrency limit</label>
          <input
            id="qc-concurrency"
            type="number"
            min={1}
            max={1000}
            placeholder="unlimited"
            value={concurrencyLimit}
            onChange={(e) => setConcurrencyLimit(e.target.value)}
          />
          <span className="field__hint">Leave empty for unlimited.</span>
        </div>
        <div className="field">
          <label htmlFor="qc-rate">Rate limit (per minute)</label>
          <input
            id="qc-rate"
            type="number"
            min={1}
            max={100000}
            placeholder="unlimited"
            value={rateLimit}
            onChange={(e) => setRateLimit(e.target.value)}
          />
          <span className="field__hint">Leave empty for unlimited.</span>
        </div>
      </div>
      <div className="field">
        <label htmlFor="qc-policy">Retry policy</label>
        <select
          id="qc-policy"
          value={retryPolicyId}
          onChange={(e) => setRetryPolicyId(e.target.value)}
        >
          {(policies.data?.data ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {p.strategy} × {p.maxRetries}
            </option>
          ))}
        </select>
      </div>
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <button
          type="button"
          className="btn btn--primary"
          onClick={handleSave}
          disabled={update.isPending}
        >
          {update.isPending ? "Saving…" : "Save configuration"}
        </button>
      </div>
    </div>
  );
}
