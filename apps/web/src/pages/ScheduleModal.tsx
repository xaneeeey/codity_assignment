import { useState } from "react";
import { createScheduleSchema } from "@scheduler/contracts";
import { useCreateSchedule, useUpdateSchedule } from "../api/schedules";
import { useToast } from "../state/toast";
import { Modal } from "../components/Modal";
import { errorMessage } from "../components/ui";
import { cronToEnglish, looksLikeCron } from "../lib/cron";
import type { Queue, Schedule } from "../lib/types";

interface Props {
  queues: readonly Queue[];
  existing?: Schedule;
  onClose: () => void;
}

/** Create/edit schedule with live cron feedback and job template editor. */
export function ScheduleModal({ queues, existing, onClose }: Props) {
  const create = useCreateSchedule();
  const update = useUpdateSchedule();
  const { toast } = useToast();

  const [queueId, setQueueId] = useState(existing?.queueId ?? queues[0]?.id ?? "");
  const [name, setName] = useState(existing?.name ?? "");
  const [cron, setCron] = useState(existing?.cronExpression ?? "*/5 * * * *");
  const [timezone, setTimezone] = useState(existing?.timezone ?? "UTC");
  const [templateType, setTemplateType] = useState(existing?.jobTemplate.type ?? "echo");
  const [templatePayload, setTemplatePayload] = useState(
    JSON.stringify(existing?.jobTemplate.payload ?? { message: "tick" }, null, 2),
  );
  const [isActive, setIsActive] = useState(existing?.isActive ?? true);
  const [error, setError] = useState<string | null>(null);

  const cronOk = looksLikeCron(cron);
  const english = cronOk ? cronToEnglish(cron) : null;
  const isPending = create.isPending || update.isPending;

  const handleSubmit = () => {
    setError(null);
    let payload: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(templatePayload || "{}");
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error("not an object");
      }
      payload = parsed as Record<string, unknown>;
    } catch {
      setError("Job template payload must be a valid JSON object.");
      return;
    }
    const input = {
      name: name.trim(),
      cronExpression: cron.trim(),
      timezone: timezone.trim() || "UTC",
      jobTemplate: { type: templateType.trim(), payload },
      isActive,
    };
    const parsed = createScheduleSchema.safeParse(input);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setError(issue ? `${issue.path.join(".")}: ${issue.message}` : "Check the form");
      return;
    }
    const opts = {
      onSuccess: () => {
        toast(existing ? "Schedule updated" : "Schedule created", "success");
        onClose();
      },
      onError: (err: unknown) => setError(errorMessage(err)),
    };
    if (existing) update.mutate({ scheduleId: existing.id, input }, opts);
    else create.mutate({ queueId, input }, opts);
  };

  return (
    <Modal
      title={existing ? `Edit ${existing.name}` : "New schedule"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={handleSubmit}
            disabled={isPending || !cronOk || name.trim() === "" || (!existing && queueId === "")}
          >
            {isPending ? "Saving…" : existing ? "Save changes" : "Create schedule"}
          </button>
        </>
      }
    >
      {error && <div className="auth-error" role="alert">{error}</div>}

      {!existing && (
        <div className="field">
          <label htmlFor="sch-queue">Queue</label>
          <select id="sch-queue" value={queueId} onChange={(e) => setQueueId(e.target.value)}>
            {queues.map((q) => (
              <option key={q.id} value={q.id}>{q.name}</option>
            ))}
          </select>
        </div>
      )}

      <div className="field">
        <label htmlFor="sch-name">Name</label>
        <input id="sch-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="nightly-report" />
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor="sch-cron">Cron expression</label>
          <input
            id="sch-cron"
            className="mono"
            value={cron}
            onChange={(e) => setCron(e.target.value)}
            aria-invalid={!cronOk}
            spellCheck={false}
          />
          {cronOk ? (
            <span className="field__hint" style={english ? { color: "var(--ok)" } : undefined}>
              {english ?? "Custom expression — server validates on save."}
            </span>
          ) : (
            <span className="field__error">Needs 5 fields: minute hour day-of-month month day-of-week.</span>
          )}
        </div>
        <div className="field">
          <label htmlFor="sch-tz">Timezone</label>
          <input id="sch-tz" value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder="UTC" />
        </div>
      </div>

      <div className="field">
        <label htmlFor="sch-type">Job template type</label>
        <input id="sch-type" className="mono" value={templateType} onChange={(e) => setTemplateType(e.target.value)} />
      </div>

      <div className="field">
        <label htmlFor="sch-payload">Job template payload (JSON)</label>
        <textarea
          id="sch-payload"
          className="code"
          value={templatePayload}
          onChange={(e) => setTemplatePayload(e.target.value)}
          spellCheck={false}
        />
      </div>

      <div className="row" style={{ gap: 10 }}>
        <input
          id="sch-active"
          type="checkbox"
          checked={isActive}
          onChange={(e) => setIsActive(e.target.checked)}
        />
        <label htmlFor="sch-active" style={{ fontSize: 13 }}>Active immediately</label>
      </div>
    </Modal>
  );
}
