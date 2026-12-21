import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { PGlite } from "@electric-sql/pglite";
import { changeStaff, connect, demoPerson, load } from "../dist/access.js";
import { config } from "../dist/config.js";
import { openDb } from "../dist/db.js";
import { decide, invoke, sample } from "../dist/operations.js";
import {
  applyPublication,
  CanvasError,
  mediaIds,
  previewHtml,
  publication,
  seedCanvas,
  themeTools,
} from "../dist/themes.js";

const call = (canvas, name, args) =>
  themeTools.find((t) => t.name === name).run(canvas, args);
const edit = { themeId: "one-draft", expectedRevision: 1 };

test("Admin enforces separate code review and publishing, revalidates reviewers and rejects stale and reused approvals", async () => {
  const db = await openDb(config({ DEMO_DB_DIR: "memory://" }));
  const owner = demoPerson("maya"),
    reviewer = demoPerson("rakib");
  const scopes = [
    "store.read",
    "themes.read",
    "themes.draft",
    "themes.code.write",
    "themes.publish.request",
  ];
  const role = {
    id: reviewer.id,
    enabled: true,
    scopes,
    approvals: ["themes"],
    reviewer: true,
  };
  const decideAs = (store, person, id, decision) =>
    decide(store, person, { id, decision });
  try {
    const { id, original } = await db.run(async (tx) => {
      const store = await load(tx, owner);
      const original = previewHtml(store.canvas, "abc-live");
      const grant = connect(store, owner, "Canvas integration test", scopes);
      const { requestId: id, needsReview } = await sample(
        store,
        grant,
        "theme",
      );
      assert.equal(needsReview, true);
      assert.throws(() => decideAs(store, owner, id, "approve"));
      assert.throws(() => decideAs(store, reviewer, id, "review"));
      changeStaff(store, owner, role);
      decideAs(store, reviewer, id, "review");
      assert.throws(() => decideAs(store, reviewer, id, "approve"));
      await tx.save(store.id, store);
      return { id, original };
    });
    const replacement = await db.run(async (tx) => {
      const store = await load(tx, owner);
      const [grant] = store.connections;
      changeStaff(store, owner, { ...role, reviewer: false });
      assert.throws(() => decideAs(store, owner, id, "approve"));
      changeStaff(store, owner, role);
      decideAs(store, reviewer, id, "review");
      const themeId = "abc-draft";
      const { sections, revision } = await invoke(store, grant, "get_theme", {
        themeId,
      });
      const changed = structuredClone(sections);
      changed[0].settings.title = "Revised collection";
      await invoke(store, grant, "update_theme_layout", {
        themeId,
        expectedRevision: revision,
        sections: changed,
      });
      const status = await invoke(store, grant, "get_approval_status", {
        requestId: id,
      });
      assert.equal(status.status, "stale");
      assert.throws(() => decideAs(store, owner, id, "approve"));
      assert.equal(previewHtml(store.canvas, "abc-live"), original);
      const request = await invoke(store, grant, "request_approval", {
        themeId,
        action: "publish",
      });
      assert.notEqual(request.requestId, id);
      decideAs(store, reviewer, request.requestId, "review");
      await tx.save(store.id, store);
      return request.requestId;
    });
    await db.run(async (tx) => {
      const store = await load(tx, owner);
      const [grant] = store.connections;
      decideAs(store, owner, replacement, "approve");
      assert.throws(() => decideAs(store, owner, replacement, "approve"));
      assert.match(previewHtml(store.canvas, "abc-live"), /Revised collection/);
      const history = store.canvas.themes.filter((t) => t.kind === "history");
      assert.equal(history.length, 1);
      const restore = await invoke(store, grant, "request_approval", {
        themeId: history[0].id,
        action: "restore",
      });
      assert.equal(restore.summary.action, "restore");
      assert.throws(() => decideAs(store, owner, restore.requestId, "approve"));
      decideAs(store, reviewer, restore.requestId, "review");
      decideAs(store, owner, restore.requestId, "approve");
      assert.equal(previewHtml(store.canvas, "abc-live"), original);
    });
  } finally {
    await db.close();
  }
});
const feature = {
  ...edit,
  type: "feature-card",
  name: "Feature card",
  markup:
    '<h2 class="title">{{ section.settings.title | escape }}</h2>{% blocks %}',
  settings: [{ id: "title", label: "Title", default: "New arrivals" }],
  styles: [
    { padding: 24 },
    { className: "title", color: "#183830", fontSize: 52, desktop: true },
  ],
};
const caption = {
  ...edit,
  expectedRevision: 2,
  type: "caption",
  name: "Caption",
  markup: "<p>{{ block.settings.text | escape }}</p>",
  settings: [{ id: "text", label: "Text", default: "Details" }],
};
function design(canvas) {
  const section = call(canvas, "create_theme_section", feature);
  assert.equal(section.revision, 2);
  const block = call(canvas, "create_theme_block", caption);
  return call(canvas, "update_theme_layout", {
    themeId: edit.themeId,
    expectedRevision: block.revision,
    sections: [
      {
        id: "welcome",
        type: "hero",
        settings: { title: "A fresh start", text: "নতুন সংগ্রহ" },
      },
      {
        id: "featured",
        type: "feature-card",
        blocks: [
          {
            id: "caption-one",
            type: "caption",
            settings: { text: "<script>bad()</script>" },
          },
        ],
      },
      { id: "more", type: "feature-card", settings: { title: "More" } },
    ],
  });
}

test("Canvas duplicate, authorship, ordered layout, scoped CSS and revision-bound publication", async () => {
  const canvas = seedCanvas("one");
  const other = seedCanvas("two");
  const original = previewHtml(canvas, "one-live");
  const originalApproval = publication(canvas, "publish", "one-draft");
  assert.equal(originalApproval.needsReview, false);
  assert.equal(design(canvas).revision, 4);
  const approval = publication(canvas, "publish", "one-draft");
  assert.notEqual(approval.revision, originalApproval.revision);
  assert.equal(approval.needsReview, true);
  assert.deepEqual(
    approval.summary.changedFiles.map((f) => f.path),
    [
      "blocks/caption.liquid",
      "sections/feature-card.liquid",
      "templates/index.json",
    ],
  );
  const layout = JSON.parse(approval.summary.changedFiles[2].after);
  assert.deepEqual(layout.order, ["welcome", "featured", "more"]);
  assert.deepEqual(layout.sections.featured.blocks_order, ["caption-one"]);
  assert.match(approval.summary.changedFiles[0].after, /"blocks": \[\]/);
  assert.match(approval.summary.changedFiles[1].after, /{% blocks %}/);
  assert.equal(previewHtml(canvas, "one-live"), original);
  const html = previewHtml(canvas, "one-draft");
  assert.match(html, /নতুন সংগ্রহ/);
  assert.match(html, /\.canvas-section-featured \.title\{/);
  assert.match(html, /\.canvas-section-more \.title\{/);
  assert.match(html, /New arrivals/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.throws(
    () => call(other, "get_theme", { themeId: "one-draft" }),
    CanvasError,
  );
  assert.throws(
    () =>
      call(other, "read_theme_file", {
        themeId: "one-draft",
        path: "templates/index.json",
      }),
    CanvasError,
  );
  assert.throws(() => publication(other, "publish", "one-draft"), CanvasError);
  assert.throws(() => publication(canvas, "restore", "one-draft"), CanvasError);
  assert.throws(() => call(canvas, "create_theme_block", caption), /Stale/);
  assert.throws(
    () =>
      call(canvas, "update_theme_layout", {
        themeId: "one-live",
        expectedRevision: 1,
        sections: [{ id: "banner", type: "hero" }],
      }),
    /drafts/,
  );
  const duplicate = call(canvas, "create_theme_draft", {
    themeId: "one-draft",
    expectedRevision: 4,
    title: "New draft",
  });
  assert.equal(duplicate.revision, 1);
  const parallelApproval = publication(canvas, "publish", duplicate.id);
  applyPublication(canvas, "publish", "one-draft");
  assert.equal(previewHtml(canvas, "one-live"), html);
  assert.notEqual(
    publication(canvas, "publish", duplicate.id).revision,
    parallelApproval.revision,
  );
  const previous = call(canvas, "list_themes", {}).find(
    (t) => t.kind === "history",
  );
  assert.equal(previewHtml(canvas, previous.id), original);
  assert.equal(publication(canvas, "restore", previous.id).needsReview, true);
  applyPublication(canvas, "restore", previous.id);
  assert.equal(previewHtml(canvas, "one-live"), original);
  assert.equal(previewHtml(canvas, "one-draft"), html);
  assert.notEqual(
    publication(canvas, "publish", "one-draft").revision,
    approval.revision,
  );
});

test("Canvas approval digest and file contents survive PostgreSQL JSONB key reordering", async () => {
  const canvas = seedCanvas("one");
  design(canvas);
  const pg = await PGlite.create();
  try {
    const {
      rows: [{ stored }],
    } = await pg.query("select $1::jsonb as stored", [JSON.stringify(canvas)]);
    assert.deepEqual(
      publication(stored, "publish", "one-draft"),
      publication(canvas, "publish", "one-draft"),
    );
    assert.equal(
      previewHtml(stored, "one-draft"),
      previewHtml(canvas, "one-draft"),
    );
  } finally {
    await pg.close();
  }
});

test("Custom code revisions preserve saved setting IDs and active block slots", () => {
  const canvas = seedCanvas("one");
  design(canvas);
  const before = publication(canvas, "publish", "one-draft");
  const replace = { ...feature, expectedRevision: 4, replaceExisting: true };
  assert.throws(
    () => call(canvas, "create_theme_section", { ...replace, type: "hero" }),
    CanvasError,
  );
  assert.throws(
    () =>
      call(canvas, "create_theme_section", {
        ...replace,
        markup: "<p>Title</p>{% blocks %}",
        settings: [],
      }),
    /setting IDs/,
  );
  assert.throws(
    () =>
      call(canvas, "create_theme_section", {
        ...replace,
        markup: "<p>Title</p>",
      }),
    /block slot/,
  );
  assert.deepEqual(publication(canvas, "publish", "one-draft"), before);
  call(canvas, "create_theme_section", {
    ...replace,
    markup:
      "<header>{{ section.settings.title | escape }}</header>{% blocks %}",
  });
  assert.match(
    previewHtml(canvas, "one-draft"),
    /<header>New arrivals<\/header>/,
  );
  assert.notEqual(
    publication(canvas, "publish", "one-draft").revision,
    before.revision,
  );
});

test("Canvas rejects disallowed Liquid, HTML, CSS, unknown paths and invalid layouts without saving", () => {
  const canvas = seedCanvas("one");
  const original = structuredClone(canvas);
  for (const markup of [
    "<script>alert(1)</script>",
    '<div onclick="alert(1)">x</div>',
    "<style>body{}</style>",
    "{{ section.settings.title }}",
    "{{ customer.email | escape }}",
    "{{ section.settings.unknown | escape }}",
    "<div>unclosed",
    "<p></div>",
    "{% include 'snippet' %}",
    "{% blocks %}{% blocks %}",
    '<img src="https://example.org/image.png">',
    "<svg></svg>",
    '<div class="x"><iframe></iframe></div>',
  ]) {
    assert.throws(
      () => call(canvas, "create_theme_section", { ...feature, markup }),
      CanvasError,
    );
  }
  for (const field of [
    { settings: [...feature.settings, ...feature.settings] },
    { styles: [{ background: "url(https://example.org/)" }] },
    { type: "../bad" },
    { type: "hero" },
    { type: "constructor" },
    { type: "section\n" },
    { styles: [{ className: "x, body", padding: 30 }] },
  ])
    assert.throws(
      () => call(canvas, "create_theme_section", { ...feature, ...field }),
      CanvasError,
    );
  for (const sections of [
    [],
    [{ id: "a", type: "missing" }],
    [{ id: "a", type: "hero", settings: { missing: "x" } }],
    [
      { id: "a", type: "hero" },
      { id: "a", type: "hero" },
    ],
    [
      {
        id: "a",
        type: "hero",
        blocks: [{ id: "b", type: "image", settings: { image: "unknown" } }],
      },
    ],
  ])
    assert.throws(
      () => call(canvas, "update_theme_layout", { ...edit, sections }),
      CanvasError,
    );
  assert.throws(
    () =>
      call(canvas, "read_theme_file", {
        themeId: "one-draft",
        path: "../../.env",
      }),
    CanvasError,
  );
  assert.throws(
    () =>
      call(canvas, "create_theme_block", {
        ...caption,
        expectedRevision: 1,
        markup: "{% blocks %}",
      }),
    CanvasError,
  );
  assert.deepEqual(canvas, original);
});

test("Draft media accepts validated raster images only and stays within its store", async () => {
  const canvas = seedCanvas("one");
  const bytes = await sharp({
    create: { width: 60, height: 30, channels: 3, background: "#0a9000" },
  })
    .png()
    .toBuffer();
  const alt = 'Green <sample> "studio"';
  const image = await call(canvas, "upload_draft_media", {
    base64: bytes.toString("base64"),
    alt,
  });
  assert.equal(image.width, 60);
  assert.deepEqual(mediaIds(canvas), [image.id]);
  assert.deepEqual(call(canvas, "list_media", {}), [image]);
  assert.equal(image.data, undefined);
  await assert.rejects(
    call(canvas, "upload_draft_media", {
      base64: Buffer.from("<svg/>").toString("base64"),
      alt,
    }),
    CanvasError,
  );
  const sections = [
    {
      id: "hero",
      type: "hero",
      blocks: [{ id: "photo", type: "image", settings: { image: image.id } }],
    },
  ];
  call(canvas, "update_theme_layout", { ...edit, sections });
  const html = previewHtml(canvas, "one-draft");
  assert.match(html, /data:image\/webp;base64,/);
  assert.match(html, /Green &lt;sample&gt; &#34;studio&#34;/);
  assert.doesNotMatch(
    previewHtml(canvas, "one-live"),
    /data:image\/webp;base64,/,
  );
  assert.throws(
    () =>
      call(seedCanvas("two"), "update_theme_layout", {
        ...edit,
        themeId: "two-draft",
        sections,
      }),
    CanvasError,
  );
});

test("Offline Chromium renders draft screenshots and checks Canvas viewport boundaries", async () => {
  const canvas = seedCanvas("one");
  design(canvas);
  const preview = await call(canvas, "preview_theme", {
    themeId: "one-draft",
    width: 375,
  });
  const shot = Buffer.from(preview.screenshot.data, "base64");
  const meta = await sharp(shot).metadata();
  assert.equal(meta.width, 375);
  assert.equal(meta.format, "jpeg");
  const audit = await call(canvas, "audit_theme", { themeId: "one-draft" });
  assert.deepEqual(
    audit.checks.map((x) => x.width),
    [320, 375, 767, 768, 769, 1023, 1024, 1025, 1440],
  );
  assert(
    audit.checks.every(
      (x) => !x.overflowPixels && !x.missingImages && x.h1Count === 1,
    ),
  );
  assert.deepEqual(
    audit.checks.filter((x) => x.accessibility).map((x) => x.accessibility),
    [[], []],
  );
});
