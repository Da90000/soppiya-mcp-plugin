import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Spinner } from "@soppiya/elementus";
import {
  ArrowRight,
  ChevronRight,
  Clock,
  Code2,
  Home,
  Link2,
  LogOut,
  Menu,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SquareCheck,
  Store,
  Tag,
  Layers,
  UserRound,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  api,
  RequestError,
  returnToAuthorization,
  type Session,
  type Dashboard,
  type Proposal,
  type Activity,
} from "./api";
import {
  Brand,
  DateLabel,
  Dialog,
  Empty,
  EventList,
  Glyph,
  initials,
  label,
  Panel,
  ProposalList,
  reviewPending,
  ViewAll,
} from "./common";
import { Sheets, type Sheet, type Action } from "./dialogs";
import "./styles.css";

type View =
  | "Overview"
  | "Connections"
  | "Permissions"
  | "Approvals"
  | "Code reviews"
  | "Activity";
const sections: Record<
  View,
  { icon: LucideIcon; title: string; description: string }
> = {
  Overview: {
    icon: Home,
    title: "AI connections",
    description: "Manage what AI apps can access and change in your store.",
  },
  Connections: {
    icon: Link2,
    title: "Connected apps",
    description:
      "Check what each app can access or disconnect it from this store.",
  },
  Permissions: {
    icon: UserRound,
    title: "Permissions",
    description:
      "Manage who can connect an AI app, review code and approve changes.",
  },
  Approvals: {
    icon: SquareCheck,
    title: "Approvals",
    description: "Review proposed changes before they reach your store.",
  },
  "Code reviews": {
    icon: Code2,
    title: "Code reviews",
    description:
      "Inspect new Liquid files before anyone can approve publication.",
  },
  Activity: {
    icon: Clock,
    title: "Activity",
    description: "Recent AI requests, permissions and approval decisions.",
  },
};
const views = Object.keys(sections) as View[];
function currentView() {
  return (
    views.find(
      (v) => v.toLowerCase().replace(" ", "-") === location.hash.slice(1),
    ) ?? "Overview"
  );
}
type State = { session: Session; data: Dashboard | null };
type Open = (sheet: Sheet) => void;

function SignIn({
  session,
  login,
  busy,
  error,
}: {
  session: Session;
  login: (id: string) => void;
  busy: boolean;
  error: string;
}) {
  const demo = session.mode === "demo";
  return (
    <main className="auth">
      <div className="authBox">
        <Brand />
        <h1>AI connections</h1>
        <p>
          {demo
            ? "Choose a demo account to manage a local sample store. Real stores are unaffected."
            : "Sign in with Soppiya to manage AI access to your store."}
        </p>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        {demo ? (
          Array.from(new Set(session.accounts.map((a) => a.storeName))).map(
            (store) => (
              <section key={store} className="accountGroup">
                <h2>
                  <Store size={17} />
                  {store}
                </h2>
                {session.accounts
                  .filter((a) => a.storeName === store)
                  .map((a) => (
                    <button
                      className="account"
                      key={a.id}
                      disabled={busy}
                      onClick={() => login(a.id)}
                    >
                      <span className="avatar">{initials(a.name)}</span>
                      <strong>{a.name}</strong>
                      <small>{label(a.role)}</small>
                      <ChevronRight size={18} />
                    </button>
                  ))}
              </section>
            ),
          )
        ) : (
          <a className="primary" href="/auth/login">
            Sign in with Soppiya <ArrowRight size={16} />
          </a>
        )}
        {demo && (
          <small className="private">
            <ShieldCheck size={16} />
            Local sandbox · Demo data only
          </small>
        )}
      </div>
    </main>
  );
}

function RequestPage({
  requests,
  reviewOnly,
  open,
}: {
  requests: Proposal[];
  reviewOnly: boolean;
  open: Open;
}) {
  const [filter, setFilter] = useState<"pending" | "closed" | "all">("pending");
  const applicable = requests.filter(
    (r) => !reviewOnly || r.needsReview || r.reviewedBy,
  );
  const selected = applicable.filter((r) => {
    const pending = reviewOnly ? reviewPending(r) : r.status === "pending";
    return filter === "all" || (filter === "pending") === pending;
  });
  return (
    <Panel title={reviewOnly ? "Theme changes" : "Change requests"}>
      <div className="filters">
        {(["pending", "closed", "all"] as const).map((t) => (
          <button
            key={t}
            aria-pressed={filter === t}
            onClick={() => setFilter(t)}
          >
            {label(t)}
          </button>
        ))}
      </div>
      {selected.length ? (
        <ProposalList
          requests={selected}
          open={(request) => open({ type: "proposal", request })}
        />
      ) : (
        <Empty
          title="No matching requests"
          text={
            reviewOnly
              ? "New theme code will appear here for review."
              : "Requests from connected AI apps will appear here."
          }
        />
      )}
    </Panel>
  );
}
function ActivityPage({ events }: { events: Activity[] }) {
  const [search, setSearch] = useState("");
  const selected = events.filter((e) =>
    [e.actor, e.action, e.outcome, label(e.action), label(e.outcome)]
      .join(" ")
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  return (
    <Panel title="Activity history">
      <input
        className="search"
        type="search"
        aria-label="Search activity"
        value={search}
        placeholder="Search actions, users or results"
        onChange={(e) => setSearch(e.currentTarget.value)}
      />
      {search && selected.length === 0 ? (
        <Empty
          title="No matching events"
          text="Try a different name or action."
        />
      ) : (
        <EventList events={selected} />
      )}
    </Panel>
  );
}
function HomePage({
  data,
  session,
  go,
  open,
  act,
  busy,
}: {
  data: Dashboard;
  session: Session;
  go: (v: View) => void;
  open: Open;
  act: Action;
  busy: boolean;
}) {
  const pending = data.requests.filter((r) => r.status === "pending");
  const active = data.connections.filter((c) => !c.revokedAt);
  const demo = session.mode === "demo";
  const demoConnection = active.find(
    (c) => c.userId === session.user?.id && c.client === "Demo app",
  );
  const priceAllowed = demoConnection?.scopes.includes(
    "products.change.request",
  );
  const publishAllowed = demoConnection?.scopes.includes(
    "themes.publish.request",
  );
  const themeAllowed =
    publishAllowed && demoConnection?.scopes.includes("themes.code.write");
  const restoreAllowed =
    publishAllowed && data.themes.some((t) => t.kind === "history");
  const stats: [View, LucideIcon, string, number, string][] = [
    ["Connections", Link2, "Connected apps", active.length, ""],
    ["Approvals", Clock, "Pending approvals", pending.length, "amber"],
    [
      "Code reviews",
      Code2,
      "Code reviews",
      pending.filter(reviewPending).length,
      "violet",
    ],
  ];
  return (
    <>
      {demo && (
        <section className="stats" aria-label="Connection summary">
          {stats.map(([view, icon, name, count, tone]) => (
            <button key={view} onClick={() => go(view)}>
              <Glyph large icon={icon} tone={tone} />
              <span>
                <strong>{count}</strong>
                {name}
              </span>
            </button>
          ))}
        </section>
      )}
      {demo && (
        <Panel
          title="Needs attention"
          action={<ViewAll label="approvals" click={() => go("Approvals")} />}
        >
          {pending.length ? (
            <ProposalList
              requests={pending.slice(0, 4)}
              open={(request) => open({ type: "proposal", request })}
            />
          ) : active.length ? (
            <Empty
              title="You’re up to date"
              text="New change requests will appear here."
            />
          ) : !data.canConnect ? (
            <Empty
              title="AI access is disabled"
              text="Ask your store owner to enable your account in Permissions."
            />
          ) : (
            <Empty
              title="Connect your first app"
              text="Start with a demo app to review sample price changes and theme code."
              action={
                <button
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    act("demo", { action: "connect" }, "Demo app connected.")
                  }
                >
                  <Link2 size={17} /> Connect demo app
                </button>
              }
            />
          )}
        </Panel>
      )}
      {!demo && (
        <Panel
          title={"Connected apps (" + active.length + ")"}
          action={
            <ViewAll label="connections" click={() => go("Connections")} />
          }
        >
          <div className="row">
            <Glyph icon={ShieldCheck} />
            <div className="rowInfo">
              <strong>Read-only connection</strong>
              <small>
                Access follows your current Soppiya store permissions.
              </small>
            </div>
          </div>
        </Panel>
      )}
      {demo && (priceAllowed || themeAllowed || restoreAllowed) && (
        <section className="demoTools">
          <strong>Try a sample request</strong>
          <div className="controls">
            {priceAllowed && (
              <button
                className="secondary small"
                disabled={busy}
                onClick={() =>
                  act("demo", { action: "price" }, "Price change requested.")
                }
              >
                <Tag size={15} />
                Price change
              </button>
            )}
            {themeAllowed && (
              <button
                className="secondary small"
                disabled={busy}
                onClick={() =>
                  act("demo", { action: "theme" }, "Theme change requested.")
                }
              >
                <Layers size={15} />
                Theme change
              </button>
            )}
            {restoreAllowed && (
              <button
                className="secondary small"
                disabled={busy}
                onClick={() =>
                  act(
                    "demo",
                    { action: "restore" },
                    "Theme restoration requested.",
                  )
                }
              >
                <RotateCcw size={15} /> Restore previous theme
              </button>
            )}
          </div>
        </section>
      )}
      <Panel
        title="Recent activity"
        action={<ViewAll label="activity" click={() => go("Activity")} />}
      >
        <EventList events={data.events.slice(0, 4)} />
      </Panel>
    </>
  );
}
function ConnectionsPage({
  data,
  session,
  open,
}: {
  data: Dashboard;
  session: Session;
  open: Open;
}) {
  const active = data.connections.filter((c) => !c.revokedAt);
  return (
    <Panel title="Active connections">
      {active.length ? (
        active.map((app) => (
          <article className="connection" key={app.id}>
            <div className="row">
              <Glyph icon={Link2} />
              <div className="rowInfo">
                <strong>{app.client}</strong>
                <small>
                  {app.userName} · Connected <DateLabel at={app.createdAt} />
                </small>
              </div>
              {(session.user?.role === "owner" ||
                session.user?.id === app.userId) && (
                <button
                  className="secondary small"
                  onClick={() => open({ type: "disconnect", app })}
                >
                  Disconnect
                </button>
              )}
            </div>
            <details>
              <summary>{app.scopes.length} permissions</summary>
              {app.lastUsedAt && (
                <p>
                  Last used <DateLabel at={app.lastUsedAt} time />
                </p>
              )}
              <ul>
                {app.scopes.map((s) => (
                  <li key={s}>{label(s)}</li>
                ))}
              </ul>
            </details>
          </article>
        ))
      ) : !data.canConnect ? (
        <Empty
          title="AI access is disabled"
          text="Ask your store owner to enable your account in Permissions."
        />
      ) : (
        <Empty
          title="No connected apps"
          text="Connect an AI app to grant it access to this store."
          action={
            <button
              className="secondary"
              onClick={() => open({ type: "connect" })}
            >
              Connect app
            </button>
          }
        />
      )}
    </Panel>
  );
}
function PermissionsPage({
  data,
  session,
  open,
}: {
  data: Dashboard;
  session: Session;
  open: Open;
}) {
  const editable = session.mode === "demo" && session.user?.role === "owner";
  return (
    <Panel title="Staff access">
      {session.mode === "graph" ? (
        <Empty
          title="Managed by Soppiya"
          text="Only the current store permissions in Soppiya Admin apply to your connection."
        />
      ) : (
        <>
          <p className="helper">
            {editable
              ? "Owners can approve changes in every area. Staff need explicit access for each area."
              : "Only the store owner can change staff permissions."}
          </p>
          {data.staff.length ? (
            data.staff.map((person) => (
              <div key={person.id} className="row">
                <span className="avatar">{initials(person.name)}</span>
                <div className="rowInfo">
                  <strong>{person.name}</strong>
                  <small>
                    {person.enabled
                      ? "Enabled · " + person.scopes.length + " permissions"
                      : "AI access disabled"}
                  </small>
                  {person.enabled && (
                    <small>
                      {person.approvals.length
                        ? "Can approve " +
                          person.approvals.map(label).join(", ")
                        : "No approval authority"}
                      {person.reviewer ? " · Code reviewer" : ""}
                    </small>
                  )}
                </div>
                {editable && (
                  <button
                    className="secondary small"
                    onClick={() => open({ type: "access", staff: person })}
                  >
                    Edit access
                  </button>
                )}
              </div>
            ))
          ) : (
            <Empty
              title="No staff to display"
              text="Staff with visible permissions will appear here."
            />
          )}
        </>
      )}
    </Panel>
  );
}

function App() {
  const [state, setState] = useState<State | null>(null);
  const [view, setView] = useState<View>(currentView);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [menu, setMenu] = useState(false);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [fatal, setFatal] = useState(false);
  const focus = useRef<HTMLHeadingElement>(null);
  function close() {
    if (!working.current) {
      setSheet(null);
      setError("");
      setMenu(false);
    }
  }
  function show(s: Sheet) {
    setSheet(s);
    setError("");
  }
  function go(v: View) {
    setView(v);
    location.hash = v.toLowerCase().replace(" ", "-");
    setMenu(false);
    setSheet(null);
    setError("");
    window.scrollTo(0, 0);
    requestAnimationFrame(() => focus.current?.focus({ preventScroll: true }));
  }
  async function load() {
    const session = await api<Session>("session");
    const data = session.user ? await api<Dashboard>("dashboard") : null;
    setState({ session, data });
    setFatal(false);
  }
  async function refresh() {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    try {
      await load();
    } catch {
      setFatal(true);
      setError(
        "Could not load your store. Check the connection and try again.",
      );
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  const act: Action = async (path, body, message) => {
    if (working.current || !state) return;
    working.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    let complete = false;
    try {
      await api(path, { csrf: state.session.csrf, body });
      complete = true;
      if (path === "login" && returnToAuthorization()) return;
      setSheet(null);
      setMenu(false);
      if (path === "login" || path === "logout") go("Overview");
      await load();
      setNotice(message);
    } catch (e) {
      setSheet(null);
      setMenu(false);
      if (complete) {
        setFatal(true);
        setError(
          "Saved, but the view could not refresh. Reload to see the latest state.",
        );
      } else {
        setError(
          e instanceof RequestError
            ? e.message
            : "The result is unknown. Check the latest state before retrying.",
        );
        try {
          await load();
        } catch {
          setFatal(true);
        }
      }
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  useEffect(() => {
    void refresh();
    const onHash = () => {
      setView(currentView());
      setMenu(false);
      setSheet(null);
    };
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) location.reload();
    };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("pageshow", onShow);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("pageshow", onShow);
    };
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 3600);
    return () => clearTimeout(timer);
  }, [notice]);
  if (fatal)
    return (
      <main className="auth">
        <div className="authBox">
          <Brand />
          <h1>AI connections</h1>
          <p className="error" role="alert">
            {error}
          </p>
          <button className="primary" onClick={refresh} disabled={busy}>
            Reload
          </button>
        </div>
      </main>
    );
  if (!state)
    return (
      <main role="status" className="loading">
        <Spinner size="md" spinnerColor="#11602c" /> Loading store…
      </main>
    );
  const { session, data } = state;
  const user = session.user;
  if (!user || !data)
    return (
      <SignIn
        session={session}
        busy={busy}
        error={error}
        login={(accountId) => act("login", { accountId }, "")}
      />
    );
  const isDemo = session.mode === "demo";
  const pending = data.requests.filter((r) => r.status === "pending");
  const current =
    !isDemo && ["Approvals", "Code reviews"].includes(view) ? "Overview" : view;
  const navigation = (
    <>
      <div className="store">
        <Glyph icon={Store} />
        <div className="rowInfo">
          <strong>{session.store?.name}</strong>
          <small>{isDemo ? "Sandbox" : "Read only"}</small>
        </div>
      </div>
      <nav aria-label="AI connections">
        {views
          .filter((v) => isDemo || !["Approvals", "Code reviews"].includes(v))
          .map((v) => {
            const Icon = sections[v].icon;
            const count =
              v === "Approvals"
                ? pending.length
                : v === "Code reviews"
                  ? pending.filter(reviewPending).length
                  : 0;
            return (
              <button
                key={v}
                aria-current={current === v ? "page" : undefined}
                onClick={() => go(v)}
              >
                <Icon size={21} />
                {v}
                {count > 0 && <span>{count}</span>}
              </button>
            );
          })}
      </nav>
      <div className="profile">
        <span className="avatar">{initials(user.name)}</span>
        <div className="rowInfo">
          <strong>{user.name}</strong>
          <small>{label(user.role)}</small>
        </div>
        <button
          className="iconButton"
          title="Sign out"
          aria-label="Sign out"
          disabled={busy}
          onClick={() => act("logout", {}, "")}
        >
          <LogOut size={21} />
        </button>
      </div>
    </>
  );
  return (
    <div className="layout">
      <aside>
        <Brand />
        {navigation}
      </aside>
      <div className="mobileBar">
        <Brand />
        <span>
          {session.store?.name} · {isDemo ? "Sandbox" : "Read only"}
        </span>
        <button
          type="button"
          className="iconButton"
          aria-label="Open navigation"
          onClick={() => setMenu(true)}
        >
          <Menu size={22} />
        </button>
      </div>
      {menu && (
        <Dialog title="Menu" close={close}>
          <div className="mobileNav">{navigation}</div>
        </Dialog>
      )}
      <main className="content">
        <header className="pageHead">
          <div>
            <h1 ref={focus} tabIndex={-1}>
              {sections[current].title}
            </h1>
            <p>
              {!isDemo && current === "Overview"
                ? "Manage which AI apps can read data from your store."
                : sections[current].description}
            </p>
          </div>
          <div className="controls">
            <button
              className="secondary iconButton"
              disabled={busy}
              onClick={refresh}
              aria-label="Refresh"
              title="Refresh"
            >
              {busy ? (
                <Spinner size="sm" spinnerColor="#11602c" />
              ) : (
                <RefreshCw size={19} />
              )}
            </button>
            {data.canConnect &&
              (current === "Overview" || current === "Connections") && (
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => show({ type: "connect" })}
                >
                  <Plus size={18} />
                  Connect app
                </button>
              )}
          </div>
        </header>
        {error && !sheet && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        {current === "Overview" && (
          <HomePage {...{ data, session, go, act, busy }} open={show} />
        )}
        {current === "Connections" && (
          <ConnectionsPage data={data} session={session} open={show} />
        )}
        {current === "Permissions" && (
          <PermissionsPage data={data} session={session} open={show} />
        )}
        {(current === "Approvals" || current === "Code reviews") && (
          <RequestPage
            key={current}
            requests={data.requests}
            reviewOnly={current === "Code reviews"}
            open={show}
          />
        )}
        {current === "Activity" && <ActivityPage events={data.events} />}
      </main>
      {notice && (
        <div role="status" className="toast">
          <span>{notice}</span>
          <button
            className="iconButton"
            aria-label="Dismiss"
            onClick={() => setNotice("")}
          >
            <X size={17} />
          </button>
        </div>
      )}
      {sheet && <Sheets {...{ sheet, session, close, act, busy, error }} />}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
