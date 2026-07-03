import { useState } from "react";
import type { FormEvent } from "react";
import { ORG_ROLES } from "@scheduler/contracts";
import type { OrgRole } from "@scheduler/contracts";
import { addMemberSchema } from "@scheduler/contracts";
import { useAddMember, useMembers, useRemoveMember, useUpdateMemberRole } from "../api/orgs";
import { useToast } from "../state/toast";
import { ConfirmDialog } from "../components/Modal";
import { Skeleton, errorMessage } from "../components/ui";
import { formatDateTime } from "../lib/format";
import type { OrgMember } from "../lib/types";

/** Org member management — role editing and removal are owner-only per RBAC. */
export function MembersSection({ orgId, isOwner }: { orgId: string; isOwner: boolean }) {
  const members = useMembers(orgId);
  const addMember = useAddMember(orgId);
  const updateRole = useUpdateMemberRole(orgId);
  const removeMember = useRemoveMember(orgId);
  const { toast } = useToast();

  const [email, setEmail] = useState("");
  const [role, setRole] = useState<OrgRole>("member");
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<OrgMember | null>(null);

  const handleInvite = (e: FormEvent) => {
    e.preventDefault();
    setInviteError(null);
    const parsed = addMemberSchema.safeParse({ email, role });
    if (!parsed.success) {
      setInviteError(parsed.error.issues[0]?.message ?? "Check the email address");
      return;
    }
    addMember.mutate(parsed.data, {
      onSuccess: () => {
        toast(`Added ${email}`, "success");
        setEmail("");
      },
      onError: (err) => setInviteError(errorMessage(err)),
    });
  };

  return (
    <section className="section">
      <h2>Members</h2>

      {isOwner && (
        <form className="card row row--wrap" style={{ gap: 10, marginBottom: 12 }} onSubmit={handleInvite}>
          <input
            type="email"
            aria-label="Member email"
            placeholder="teammate@company.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            style={{ flex: "1 1 220px" }}
            required
          />
          <select aria-label="Role" value={role} onChange={(e) => setRole(e.target.value as OrgRole)}>
            {ORG_ROLES.map((r) => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
          <button type="submit" className="btn btn--primary" disabled={addMember.isPending}>
            {addMember.isPending ? "Adding…" : "Add member"}
          </button>
          {inviteError && <span className="field__error" role="alert">{inviteError}</span>}
        </form>
      )}

      {members.isLoading ? (
        <Skeleton height={40} count={3} />
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Email</th>
                <th>Name</th>
                <th>Role</th>
                <th>Joined</th>
                {isOwner && <th aria-label="Actions" />}
              </tr>
            </thead>
            <tbody>
              {(members.data?.data ?? []).map((member) => (
                <tr key={member.userId}>
                  <td className="mono">{member.email}</td>
                  <td>{member.name}</td>
                  <td>
                    {isOwner ? (
                      <select
                        aria-label={`Role for ${member.email}`}
                        value={member.role}
                        disabled={updateRole.isPending}
                        onChange={(e) =>
                          updateRole.mutate(
                            { userId: member.userId, role: e.target.value as OrgRole },
                            {
                              onSuccess: () => toast(`Updated ${member.email}`, "success"),
                              onError: (err) => toast(errorMessage(err), "error"),
                            },
                          )
                        }
                      >
                        {ORG_ROLES.map((r) => (
                          <option key={r} value={r}>{r}</option>
                        ))}
                      </select>
                    ) : (
                      <span className="chip">{member.role}</span>
                    )}
                  </td>
                  <td className="muted mono" style={{ fontSize: 12 }}>{formatDateTime(member.joinedAt)}</td>
                  {isOwner && (
                    <td>
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        aria-label={`Remove ${member.email}`}
                        onClick={() => setRemoving(member)}
                      >
                        Remove
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.email}`}
          body="They lose access to every project in this organization immediately."
          confirmLabel="Remove member"
          isDanger
          isPending={removeMember.isPending}
          onConfirm={() =>
            removeMember.mutate(removing.userId, {
              onSuccess: () => {
                toast(`Removed ${removing.email}`, "success");
                setRemoving(null);
              },
              onError: (err) => toast(errorMessage(err), "error"),
            })
          }
          onCancel={() => setRemoving(null)}
        />
      )}
    </section>
  );
}
