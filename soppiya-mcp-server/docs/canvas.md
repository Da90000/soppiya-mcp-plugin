# Canvas drafts and review

The demo uses a small per-store Canvas fixture. It exercises local publishing and restoration. Graph mode exposes a separate read-only tool set. No generated file is sent to Soppiya. LiquidJS renders a restricted subset of the language offline. Preview every proposed change in the actual Soppiya editor before any real deployment.

## Walkthrough

1. Call `list_themes`, then `get_theme` with the selected ID. It returns the available components, ordered section instances, revision and readable paths. Call `read_theme_file` with that ID and an exact listed path, such as `templates/index.json`.
2. Select an unpublished draft or call `create_theme_draft` with the source `themeId`, its current `expectedRevision`, and a new `title`. Only drafts accept edits. Use the ID and revision returned by each operation in the next one.
3. On a fresh local ABC Store fixture, pass the following to `create_theme_section`. Change the ID and revision for any other draft.

```json
{
  "themeId": "abc-draft",
  "expectedRevision": 1,
  "type": "editorial-band",
  "name": "Editorial band",
  "settings": [
    { "id": "title", "label": "Heading", "default": "The new arrivals" }
  ],
  "markup": "<h2>{{ section.settings.title | escape }}</h2>{% blocks %}",
  "styles": [
    { "color": "#173D37", "background": "#F5F1E8", "padding": 24, "columns": 1, "gap": 14 },
    { "desktop": true, "padding": 56 }
  ]
}
```

4. Call `create_theme_block` to define an editable child block.

```json
{
  "themeId": "abc-draft",
  "expectedRevision": 2,
  "type": "caption",
  "name": "Caption",
  "settings": [
    { "id": "text", "label": "Caption", "default": "Explore the collection." }
  ],
  "markup": "<p>{{ block.settings.text | escape }}</p>"
}
```

5. Call `update_theme_layout` to replace the **complete ordered homepage**. The example intentionally replaces the existing second section. Preserve all existing instances and settings you want to keep.

```json
{
  "themeId": "abc-draft",
  "expectedRevision": 3,
  "sections": [
    {
      "id": "welcome",
      "type": "hero",
      "settings": { "title": "New season", "text": "A small selection of our favourites." }
    },
    {
      "id": "latest",
      "type": "editorial-band",
      "blocks": [
        { "id": "caption-one", "type": "caption", "settings": { "text": "Discover the latest styles." } }
      ]
    }
  ]
}
```

6. Use `preview_theme` with the draft ID for HTML. Include `width` between 320 and 1920 for a JPEG of the first 900 pixels. Run `audit_theme` to check horizontal overflow, images, alternative text and heading counts at nine viewport widths. Automated axe checks run at 375px and 1440px. Both screenshot and audit require Playwright Chromium. The browser runs offline with network requests blocked.
7. Read the generated section, block and template files. Call `request_approval` with `{"themeId":"abc-draft","action":"publish"}`. The designated reviewer checks the Liquid source diff in Admin. A different authorized person approves publication. A layout-only change needs publishing approval. New, removed and changed Liquid files require both steps.
8. Check `get_approval_status` with the returned `requestId`. To restore, find a history ID in `list_themes`, then request approval with that ID and action `restore`. Restoration takes a fresh snapshot of the current live theme and follows the same review policy. Every live revision change invalidates outstanding approvals for the previous live revision.

## Authoring limits

- Identifiers start with a lowercase letter, followed by lowercase letters, numbers, underscores or hyphens. Use unique instance IDs on the page. The compiler generates `sections/<type>.liquid`, `blocks/<type>.liquid` and `templates/index.json` in memory. No tool accepts a filesystem path to write.
- Both authoring tools accept `replaceExisting: true` to revise a custom type. Preserve existing setting IDs and block slots used by saved instances. The fixture protects its built-in hero, feature, text and image definitions. Change their instance settings through the ordered layout.
- Allowed HTML consists of balanced `article`, `header`, `div`, `h1`–`h4`, `p`, `span`, `strong`, `em`, `ul`, `ol` and `li` tags. A tag may have one double-quoted class identifier. Liquid output must reference an existing text setting on its own section or block and use the escape filter. A section may have one `{% blocks %}` slot.
- Use structured styles for colors, spacing, radius, font size, alignment and grid columns. An optional `className` selects a descendant inside the instance. Set `desktop` to apply a rule from 768px. Raw CSS, arbitrary Liquid control flow, includes, scripts and remote embeds are unavailable.
- `upload_draft_media` accepts bare base64 and descriptive `alt` text. Static PNG, JPEG and WebP inputs up to 2 MB and 12 megapixels are decoded, resized to fit 1400px and encoded as lossy WebP at quality 82. The original stays with the caller. Use `list_media` to find an immutable media ID, then pass it in an image block's `settings.image`. The preview resolves the ID within that store.
- Fixture limits include 20 drafts per store, 100 KB per design, 60 component instances per page and a 6 MB normalized image library. Read and edit access are scoped by the server. The assets and themes are stored in the store's demo state.

## Verification and production boundary

Run `npm run build:server` followed by `node --test tests/themes.test.mjs`. The tests exercise PostgreSQL JSONB ordering, draft and cross-store protections, code changes, local restore, rejected markup, media validation, browser screenshots and accessibility samples.

The Graph adapter must gain a developer-confirmed atomic draft write contract, immutable source and media references, version-specific previews, conditional activation and rollback, and idempotent mutation handling before remote writes are enabled. Test those contracts with two authorized sandbox stores. Local checks do not verify the actual editor schema, asset URLs, Liquid compilation, storefront interactions or production authorization.
