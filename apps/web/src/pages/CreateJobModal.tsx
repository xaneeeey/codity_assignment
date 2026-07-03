import { useState } from "react";
import { createJobSchema } from "@scheduler/contracts";
import { useCreateJob } from "../api/jobs";
import { useToast } from "../state/toast";
import { Modal } from "../components/Modal";
import { errorMessage } from "../components/ui";

const JOB_TYPES = ["sleep", "echo", "fail-n-times", "http.webhook"] as const;

const DEFAULT_PAYLOADS: Record<string, string> = {
  sleep: '{\n  "ms": 2000\n}',
  echo: '{\n  "message": "hello"\n}',
  "fail-n-times": '{\n  "failures": 2\n}',
  "http.webhook": '{\n  "url": "https://example.com/hook",\n  "method": "POST"\n}',
};

interface Props {
  queueId: string;
  queueName: string;
  projectId: string;
  onClose: () => void;
}

export function CreateJobModal({ queueId, queueName, projectId, onClose }: Props) {
  const createJob = useCreateJob(queueId, projectId);
  const { toast } = useToast();

  const [type, setType] = useState<string>("sleep");
  const [customType, setCustomType] = useState("");
  const [payloadText, setPayloadText] = useState(DEFAULT_PAYLOADS.sleep ?? "{}");
  const [priority, setPriority] = useState("0");
  const [delayMs, setDelayMs] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [error, setError] = useState<string | null>(null);

  const isCustom = !JOB_TYPES.includes(type as (typeof JOB_TYPES)[number]);
  const effectiveType = isCustom ? customType : type;

  const parsePayload = (): Record<string, unknown> | null => {
    try {
      const parsed: unknown = JSON.parse(payloadText || "{}");
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
      return parsed as Record<string, unknown>;
    } catch {
      return null;
    }
  };

  const payloadValid = parsePayload() !== null;

  const handleSubmit = () => {
    setError(null);
    const payload = parsePayload();
    if (payload === null) {
      setError("Payload must be a valid JSON object.");
      return;
    }
    const delay = delayMs.trim() === "" ? undefined : Number(delayMs);
    const input = {
      type: effectiveType.trim(),
      payload,
      priority: Number(priority) || 0,
      ...(delay !== undefined ? { delayMs: delay } : {}),
      ...(idempotencyKey.trim() ? { idempotencyKey: idempotencyKey.trim() } : {}),
    };
    const parsed = createJobSchema.safeParse(input);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check the form values");
      return;
    }
    createJob.mutate(input, {
      onSuccess: (job) => {
        toast(`Job ${job.type} created in ${queueName}`, "success");
        onClose();
      },
      onError: (err) => setError(errorMessage(err)),
    });
  };

  return (
    <Modal
      title={`Create job in ${queueName}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={handleSubmit}
            disabled={createJob.isPending || effectiveType.trim() === ""}
          >
            {createJob.isPending ? "Creating…" : "Create job"}
          </button>
        </>
      }
    >
      {error && (
        <div className="auth-error" role="alert">
          {error}
        </div>
      )}

      <div className="field">
        <label htmlFor="job-type">Type</label>
        <select
          id="job-type"
          value={isCustom ? "__custom" : type}
          onChange={(e) => {
            const next = e.target.value;
            setType(next === "__custom" ? "__custom_marker" : next);
            if (next !== "__custom") {
              const preset = DEFAULT_PAYLOADS[next];
              if (preset) setPayloadText(preset);
            }
          }}
        >
          {JOB_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
          <option value="__custom">custom…</option>
        </select>
        {isCustom && (
          <input
            aria-label="Custom job type"
            placeholder="my.job.type"
            value={customType}
            onChange={(e) => setCustomType(e.target.value)}
          />
        )}
      </div>

      <div className="field">
        <label htmlFor="job-payload">Payload (JSON)</label>
        <textarea
          id="job-payload"
          className="code"
          value={payloadText}
          onChange={(e) => setPayloadText(e.target.value)}
          aria-invalid={!payloadValid}
          spellCheck={false}
        />
        {!payloadValid && <span className="field__error">Not valid JSON yet.</span>}
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor="job-priority">Priority</label>
          <input
            id="job-priority"
            type="number"
            min={-100}
            max={100}
            value={priority}
            onChange={(e) => setPriority(e.target.value)}
          />
          <span className="field__hint">-100 … 100, higher runs first.</span>
        </div>
        <div className="field">
          <label htmlFor="job-delay">Delay (ms)</label>
          <input
            id="job-delay"
            type="number"
            min={1}
            placeholder="run immediately"
            value={delayMs}
            onChange={(e) => setDelayMs(e.target.value)}
          />
          <span className="field__hint">Optional — schedules the job for later.</span>
        </div>
      </div>

      <div className="field">
        <label htmlFor="job-idem">Idempotency key</label>
        <input
          id="job-idem"
          placeholder="optional"
          value={idempotencyKey}
          onChange={(e) => setIdempotencyKey(e.target.value)}
        />
        <span className="field__hint">Reusing a key returns the existing job instead of a duplicate.</span>
      </div>
    </Modal>
  );
}
