import { useState } from "react";
import { Check, Copy, ExternalLink, Unplug } from "lucide-react";
import type { Session, Proposal, Access, Connection } from "./api";
import { DateLabel, Dialog, label, reviewPending } from "./common";

export type Sheet =
  | { type: "connect" }
  | { type: "disconnect"; app: Connection }
  | { type: "access"; staff: Access }
  | { type: "proposal"; request: Proposal };
export type Action = (path: string, body: object, message: string) => void;

function toggle(set: string[], value: string) {
  return set.includes(value) ? set.filter((x) => x !== value) : [...set, value];
}
function EditAccess({
  session,
  staff,
  act,
  busy,
}: {
  session: Session;
  staff: Access;
  act: Action;
  busy: boolean;
}) {
  const [draft, update] = useState(staff);
  const approvalScope = (area: string) =>
    area === "themes" ? "themes.publish.request" : area + ".change.request";
  function grant(scope: string) {
    return [
      ...new Set([
        ...draft.scopes,
        scope.split(".")[0] + ".read",
        ...(scope === "themes.code.write" ? ["themes.draft"] : []),
        scope,
      ]),
    ];
  }
  function scopeChange(name: string) {
    const scopes = draft.scopes.includes(name)
      ? draft.scopes.filter(
          (s) =>
            s !== name &&
            !(
              name.endsWith(".read") && s.split(".")[0] === name.split(".")[0]
            ) &&
            !(name === "themes.draft" && s === "themes.code.write"),
        )
      : grant(name);
    update({
      ...draft,
      scopes,
      approvals: draft.approvals.filter((a) =>
        scopes.includes(approvalScope(a)),
      ),
      reviewer: draft.reviewer && scopes.includes("themes.code.write"),
    });
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const { id, enabled, approvals, reviewer, scopes } = draft;
        act(
          "staff",
          { id, enabled, approvals, reviewer, scopes },
          "Permissions saved for " + staff.name + ".",
        );
      }}
    >
      <div className="body">
        <p>
          Grant access to {session.store?.name} within this staff member’s
          existing permissions.
        </p>
        <label className="option emphasis">
          <input
            type="checkbox"
            checked={draft.enabled}
            onChange={(e) =>
              update({
                ...draft,
                enabled: e.target.checked,
                scopes: e.target.checked ? grant("store.read") : draft.scopes,
              })
            }
          />
          Enable AI access
        </label>
        <fieldset disabled={!draft.enabled}>
          <legend>App permissions</legend>
          <p>
            Store details are required to connect. Each action also grants read
            access to its area. Writing Liquid requires theme draft access.
            Removing access may disconnect apps.
          </p>
          {session.scopes.map((s) => (
            <label key={s} className="option">
              <input
                type="checkbox"
                disabled={s === "store.read"}
                checked={
                  s === "store.read" ? draft.enabled : draft.scopes.includes(s)
                }
                onChange={() => scopeChange(s)}
              />
              {label(s)}
            </label>
          ))}
        </fieldset>
        <fieldset disabled={!draft.enabled}>
          <legend>Approval authority</legend>
          <p>
            Choosing an area grants read, change request and live approval
            permissions.
          </p>
          {session.areas.map((a) => (
            <label key={a} className="option">
              <input
                type="checkbox"
                checked={draft.approvals.includes(a)}
                onChange={(e) =>
                  update({
                    ...draft,
                    scopes: e.target.checked
                      ? grant(approvalScope(a))
                      : draft.scopes,
                    approvals: toggle(draft.approvals, a),
                  })
                }
              />
              {label(a)}
            </label>
          ))}
        </fieldset>
        <fieldset disabled={!draft.enabled}>
          <legend>Theme code review</legend>
          <label className="option">
            <input
              type="checkbox"
              checked={draft.reviewer}
              onChange={(e) =>
                update({
                  ...draft,
                  scopes: e.target.checked
                    ? grant("themes.code.write")
                    : draft.scopes,
                  reviewer: !draft.reviewer,
                })
              }
            />
            Designate as a Liquid reviewer
          </label>
          <p>
            This grants theme read, draft and code access. A different person
            must approve publication.
          </p>
        </fieldset>
      </div>
      <footer>
        <button disabled={busy} type="submit" className="primary">
          Save permissions
        </button>
      </footer>
    </form>
  );
}

function Connect({
  session,
  act,
  busy,
}: {
  session: Session;
  act: Action;
  busy: boolean;
}) {
  const [message, copied] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(session.endpoint);
      copied("Copied");
    } catch {
      copied("Select the address and copy it manually.");
    }
  }
  return (
    <div className="body">
      {session.mode === "demo" && (
        <section className="inset">
          <h3>Try a local connection</h3>
          <p>
            Use the demo client to request sample price and theme changes. Only
            the local sample store is affected.
          </p>
          <button
            className="primary"
            disabled={busy}
            onClick={() =>
              act("demo", { action: "connect" }, "Demo app connected.")
            }
          >
            Connect demo app
          </button>
        </section>
      )}
      <h3>{session.mode === "demo" ? "Local MCP endpoint" : "MCP endpoint"}</h3>
      <div className="copy">
        <input
          aria-label="MCP endpoint"
          readOnly
          value={session.endpoint}
          onFocus={(e) => e.target.select()}
        />
        <button className="secondary" aria-label="Copy endpoint" onClick={copy}>
          {message === "Copied" ? <Check size={16} /> : <Copy size={16} />} Copy
        </button>
      </div>
      {message && <small role="status">{message}</small>}
      {session.mode === "demo" ? (
        <p>
          This address is available only on this computer. Hosted AI apps need a
          public HTTPS server.
        </p>
      ) : (
        <ol>
          <li>Add the endpoint in your AI app’s MCP settings.</li>
          <li>Choose OAuth and sign in with Soppiya.</li>
          <li>Choose your store and review the requested read permissions.</li>
        </ol>
      )}
    </div>
  );
}

type Fields = Record<string, unknown>;
function isObject(x: unknown): x is Fields {
  return x !== null && typeof x === "object" && !Array.isArray(x);
}
// Compute field-level differences from the immutable approval snapshot, never current store data.
function differences(
  a: unknown,
  b: unknown,
  path = "",
): { path: string; before: unknown; after: unknown }[] {
  if (Object.is(a, b)) return [];
  if (Array.isArray(a) && Array.isArray(b)) {
    return Array.from({ length: Math.max(a.length, b.length) }, (_, i) => {
      const item = a[i] ?? b[i];
      const key = isObject(item)
        ? String(item.sku ?? item.id ?? i + 1)
        : String(i + 1);
      return differences(a[i], b[i], path + " · " + key);
    }).flat();
  }
  if (isObject(a) && isObject(b)) {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])]
      .filter((key) => key !== "revision")
      .flatMap((key) =>
        differences(a[key], b[key], (path ? path + " · " : "") + label(key)),
      );
  }
  return [{ path, before: a, after: b }];
}
function value(v: unknown) {
  return v === undefined || v === null
    ? "—"
    : v === ""
      ? "(blank)"
      : typeof v === "object"
        ? JSON.stringify(v, null, 2)
        : String(v);
}
function showField(path: string, field: unknown, currency: unknown) {
  if (typeof field === "number" && currency === "BDT" && /price$/i.test(path)) {
    return "৳" + field.toLocaleString("en-US", { maximumFractionDigits: 2 });
  }
  return value(field);
}
function Changes({ record }: { record: Fields }) {
  const { before, after, changedFiles, ...metadata } = record;
  const base = isObject(before) ? before : {};
  const files = Array.isArray(changedFiles)
    ? changedFiles.filter(isObject)
    : [];
  const changes = differences(before, after);
  return (
    <>
      <dl className="summary">
        {Object.entries({
          ...metadata,
          title: metadata.title ?? base.title,
          order: base.serial,
          sku: base.sku,
          location: base.location,
        })
          .filter(([key, val]) => key !== "action" && val !== undefined)
          .map(([key, val]) => (
            <div key={key}>
              <dt>{label(key)}</dt>
              <dd>{value(val)}</dd>
            </div>
          ))}
      </dl>
      {changes.length > 0 && (
        <div className="changes">
          {changes.map((row, i) => (
            <section key={i}>
              <h3>{row.path}</h3>
              <div className="diff">
                <div>
                  <small>Current</small>
                  {showField(row.path, row.before, record.currency)}
                </div>
                <div>
                  <small>Proposed</small>
                  {showField(row.path, row.after, record.currency)}
                </div>
              </div>
            </section>
          ))}
        </div>
      )}
      {files.length > 0 && (
        <section>
          <h3>Changed files ({files.length})</h3>
          {files.map((file, i) => (
            <details key={i}>
              <summary>{value(file.path)}</summary>
              <small>Current</small>
              <pre>{value(file.before)}</pre>
              <small>Proposed</small>
              <pre>{value(file.after)}</pre>
            </details>
          ))}
        </section>
      )}
      {before !== undefined && (
        <details>
          <summary>Full change details</summary>
          <small>Current</small>
          <pre>{value(before)}</pre>
          <small>Proposed</small>
          <pre>{value(after)}</pre>
        </details>
      )}
    </>
  );
}

function ProposalReview({
  request: r,
  session,
  act,
  busy,
}: {
  request: Proposal;
  session: Session;
  act: Action;
  busy: boolean;
}) {
  const needs = reviewPending(r);
  const canAct = r.status === "pending" && session.mode === "demo";
  const [inspected, setInspected] = useState(false);
  const [confirm, setConfirm] = useState(false);
  function decide(decision: "review" | "approve" | "reject") {
    act(
      "decide",
      { id: r.id, decision },
      {
        review: "Code reviewed. Publication still requires approval.",
        approve: "Change approved.",
        reject: "Request rejected.",
      }[decision],
    );
  }
  return (
    <>
      <div className="body">
        <p>
          {session.store?.name} · {r.client} · {r.userName}
          <br />
          <DateLabel at={r.createdAt} time />
        </p>
        <Changes record={r.summary} />
        {r.themeId && (
          <a
            className="link"
            href={"/api/preview/" + encodeURIComponent(r.themeId)}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open current theme preview <ExternalLink size={15} />
          </a>
        )}
        {r.reviewedBy && <p>Code reviewed by {r.reviewedBy}.</p>}
        {canAct &&
          needs &&
          (r.canReview ? (
            <label className="option emphasis">
              <input
                type="checkbox"
                checked={inspected}
                onChange={() => setInspected(!inspected)}
              />
              I reviewed the changed files. Publishing will require a separate
              approval.
            </label>
          ) : (
            <p className="notice">
              A designated staff member must review the Liquid files first. The
              owner can assign a reviewer under Permissions. After review, a
              different authorized person must approve publication.
            </p>
          ))}
        {canAct && !needs && !r.canApprove && (
          <p>
            A store owner or an authorized approver must approve this change.
          </p>
        )}
        {!canAct && <p>Request status · {label(r.status)}</p>}
      </div>
      {canAct && (r.canReject || (needs ? r.canReview : r.canApprove)) && (
        <footer>
          {r.canReject && !confirm && (
            <button
              className="danger"
              disabled={busy}
              onClick={() => decide("reject")}
            >
              Reject
            </button>
          )}
          {needs && r.canReview && (
            <button
              className="primary"
              disabled={busy || !inspected}
              onClick={() => decide("review")}
            >
              Approve code
            </button>
          )}
          {!needs &&
            r.canApprove &&
            (confirm ? (
              <>
                <button className="secondary" onClick={() => setConfirm(false)}>
                  Back
                </button>
                <button
                  disabled={busy}
                  className="primary"
                  onClick={() => decide("approve")}
                >
                  Confirm and apply
                </button>
              </>
            ) : (
              <button
                className="primary"
                disabled={busy}
                onClick={() => setConfirm(true)}
              >
                Approve change
              </button>
            ))}
        </footer>
      )}
    </>
  );
}

export function Sheets({
  sheet,
  session,
  close,
  act,
  busy,
  error,
}: {
  sheet: Sheet;
  session: Session;
  close: () => void;
  act: Action;
  busy: boolean;
  error: string;
}) {
  const title =
    sheet.type === "connect"
      ? "Connect app"
      : sheet.type === "access"
        ? sheet.staff.name + " · Permissions"
        : sheet.type === "proposal"
          ? label(sheet.request.kind)
          : "Disconnect " + sheet.app.client + "?";
  return (
    <Dialog title={title} close={close} wide={sheet.type === "proposal"}>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {sheet.type === "connect" && <Connect {...{ session, act, busy }} />}
      {sheet.type === "access" && (
        <EditAccess {...{ session, act, busy }} staff={sheet.staff} />
      )}
      {sheet.type === "proposal" && (
        <ProposalReview {...{ session, act, busy }} request={sheet.request} />
      )}
      {sheet.type === "disconnect" && (
        <>
          <div className="body">
            <p>
              {sheet.app.userName}’s connection to {session.store?.name} will
              lose access. Its pending requests will be invalidated.
            </p>
          </div>
          <footer>
            <button className="secondary" onClick={close}>
              Cancel
            </button>
            <button
              className="danger"
              disabled={busy}
              onClick={() =>
                act("disconnect", { id: sheet.app.id }, "App disconnected.")
              }
            >
              <Unplug size={16} /> Disconnect
            </button>
          </footer>
        </>
      )}
    </Dialog>
  );
}
