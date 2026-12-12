# Scene discovery feed

The [catalog](catalog.md) shows one card per qualified scene. Scrolling loads
public metadata and Hub previews, not the original datasets.

## Selection and ranking

1. Missing photographs or zero native points do not disqualify a scene.
   Search and filters narrow the results without changing their relative order.
2. Rank model confidence in three tiers: complete checked scene/model export;
   native model checks with browser-readable delivery; native model checks with
   checked CORS headers. Model-only and photo exports receive the same model
   confidence. Preview availability is a small tie breaker within a tier.
3. Discover uses six ranked, three random and one newly catalogued selection in
   each ten positions. Camera counts, point
   counts, audit dates and external downloads are not quality scores.
4. Balance exposure across collections. Group public source records with the same
   published collection label. Prefer at most two scenes per collection in a
   rolling twenty-item window, and separate adjacent collections. Relax these
   preferences when collections are exhausted. A single-collection
   search must still reach every matching scene.
5. Random chooses among collections with the least exposure, using seeded random
   tie breaks, then an unselected scene in the chosen collection. This prevents
   ScannetPoseRefine's 3,026 scenes from overwhelming smaller collections.
6. New to Hub sorts recorded first-catalogued days newest first, with collection
   diversity within a day. Unknown dates follow known dates. This is not a claim
   about the dataset's creation or publication date.

Performance, popularity and personal browsing history do not affect ranking.
Each scene ID appears at most once. Mirrors on different providers can appear
separately unless there is evidence linking them.

## Publication history

`data/scene-discovery-history.json.gz` records the first-catalogued date of each
stable scene ID. Existing scenes share the October 19, 2026 tracking baseline.
Subsequent evidence refreshes, changed ordinals, removals and reappearances retain
their original dates. A normal build never writes publication-history inputs or
uses the current clock to manufacture new dates.

After building a changed, reviewed scene catalog, record newly qualified scenes:

```sh
npm run build:catalog
npm run catalog:discovery -- --date YYYY-MM-DD
npm run build:catalog
```

Commit the updated history with the release. The command rejects incomplete
catalogs, duplicate IDs and future dates. Its second run adds no entries. Scenes
without a recorded date remain eligible and receive neutral novelty.

## Order size and growth

The 4,559-scene snapshot had 768 complete orders, the largest **21,829 bytes**.
Above 9,216 scenes, the build splits orders automatically. Missing or mixed
ranges fail the request rather than serving an older order.

If the build reports a ninth range, a range over 64 KiB or a projected tree
over 20,000 static files (including 64 reserved places), stop publication and
review capacity. Do not delete retained manifests or raise the Worker reader
limit to make a build fit. See [order limits and integrity checks](../tests/discovery-orders.test.mjs)
and [production setup](operations.md).

## Stable ordering and scrolling

The API accepts `sort=discover|random|new` and an optional 8–32 lowercase hex `seed`.
The response returns `feed: {mode, seed}`. Pass that seed on subsequent page
requests to keep the order stable. Without one, a visit starts a fresh ordering.

**Shuffle** changes the order without changing the mode or filters. The seed
identifies an ordering, not a visitor. The browser accepts old seeded links,
then keeps the seed in history rather than the address bar. Visits and shuffles
have separate Back entries even when the visible URLs match. Refresh and sharing
the visible URL start a fresh order on page one with the same filters.

Near the bottom, the gallery adds 24 scenes at a time until it announces the
end. Use **Load more** if automatic loading is unavailable. A transient 502,
503 or 504 gets one automatic retry. If loading still fails, the existing cards
stay in place until you choose **Retry**. A catalog update restarts at page one
instead of mixing versions.

While scene information is open, new search results wait until you close it.
Opening catalog notes pauses automatic loading and holds any incoming cards so
the links stay still.

**Back** from the viewer returns to the same scene and scroll position.
After a long session, use **Previous** to reach earlier pages outside the
restored window. Scrolling yourself cancels automatic repositioning.
The tab saves up to three views, 240 scenes per view and one million characters
in total. Browsing still works with storage blocked. Saved views are not
uploaded, reused across sessions or restored from an obsolete catalog.
