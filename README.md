# cars-data-core

The optional browser presentation API shares the order and scope of pinned filters (including `exclude_non_plug` across markets), grouped desktop and mobile controls with a compact inline desktop common-filter layout, and a responsive visual layer. Use `filterLayout` with the local brand exclusion and field mapping, `energyControls` to fold mild hybrids (48V/MHEV) into the hybrid choice without a catch-all "other" option and link `exclude_non_plug` with the common energy choices, then `renderFilterGroups` with local labels and inputs. `mountCatalogue(document)` applies the offline layout once to the host's catalogue shell. Conditions, units, translations, availability rules and evidence remain with each consumer.

Market-neutral processing for vehicle catalogues. The Python module validates batches, orders recovery, checks asset integrity, reconciles partial updates and verifies observation coverage. The browser module groups comparable evidence and handles range filters and stable multi-level sorts.

Change the modules here, increment VERSION and run the Python and Node tests in the release workflow. A passing main revision publishes a versioned GitHub Release. Consumers check for new releases independently and keep an offline copy bound to the version and all SHA-256 digests in cars-core.lock.json. An upgrade replaces only the shared Python module, the marked browser block, the shared stylesheet prefix from 1.15 onward and the lock. Local CSS follows the generated prefix and keeps precedence. Version 1.14 distributes the updater and scanner before the first three-file release. Each consumer owns its adapters, tests and publication policy.

Run `python tools/sync_cars_core.py check` in a consumer to check the installed bytes. Run `python tools/sync_cars_core.py update` in a clean checkout to test the latest release. Use `--source` with a local core checkout for development. The updater itself is reviewed separately when its contract changes.

## Shared site components

Use verifiedParts for ordered JSON parts and verifiedRanges for a single immutable JSON asset served in byte ranges. Both verify the exact byte length and SHA-256 before decoding. The adapter supplies the trusted manifest, allowed paths, request callback and market checks. Missing data, overlapping ranges and integrity errors fail the load.

Use columnHeaders and renderGrid to share table rows, paging, responsive sizes and incremental rendering. Keep custom labels, typed filter widgets, sticky layout measurements and evidence cells in the adapter. The active callback invalidates old work if blur handlers synchronously start a new draw.

Provide the optional catalogueConditions, catalogueSelected, cataloguePaging and catalogueSidebar template slots to share the filter sections, selected tags, page size controls and side panels. Use nested templates with a data-part attribute for site-specific field inputs, history providers and additional actions. The application moves these nodes into the shared layout before resolving catalogueElements. Pages work without a CDN or a template compiler.

Use buildInventory for the common listing window and eligibility checks. Adapters supply powertrain classification, normalized range readings, dated evidence and final indexes. choiceCounts counts each value once per variant. It returns an empty map if an option list would exceed its bound.

The default evidence export still covers the 15 portable keys. A localFields callback can expose all additional market fields to search and inspect independently. Pass a key from definitions() to coverage or snapshot for a single field. Local keys use a separate namespace. Unknown units stay null. The panel never materializes a full cross-product of local fields and variants for a download.

For release reconciliation, retained_observations reserves exact identities before any legacy fallback. reciprocal_matches accepts only unique mutual best scores. source_coverage preserves the distinction between a source contributing to a row and a row matching a selection. Record-level thresholds and alias eligibility are market policy.

The application entry points are `catalogueShell`, `bindCatalogue` and `catalogueApp`. The shell replaces the catalogueTools, catalogueCards and catalogueTable template slots before hosts resolve controls. Sites provide localized labels, filters, storage and optional panels. Each render computes a single result set before grouping, counting and drawing. A full redraw also restores layout and editors.

`evidenceCatalogue` maps a site's filter readings to versioned snapshots with local field names, units, variant identities and individual reports. Unknown, pending, conflicting and inapplicable cells retain their own status. Evidence does not change eligibility. The optional panel computes coverage on opening and only gathers detailed reports on explicit download. Confirmed negative equipment counts as observed. Compare snapshots within a market on the same batch and listing window. Local feature definitions can differ.

For batch processing use `merge_with_origins` to verify the partition produced by an actual merger and `match_rounds` for ordered unique-match passes. The adapter retains compatibility and attachment policy. `field_readings` and `resolve_readings` separate normalized agreement from the preferred representation or preserved disagreement. Never combine unrelated measurement scopes.

Use `resolveEvidence` (JavaScript) and `resolve_evidence` (Python) for shared OEM and media-source precedence across markets: OEM corroborated by at least one media site takes top priority (overriding dissenting media sites), followed by OEM alone and OEM overriding a single conflicting media site; without OEM, a single media site retains its `singleSource` / `single_source` identifier and two or more agreeing media sites report multi-source agreement, while conflicting media without OEM or two or more media sites conflicting with OEM remain `conflict`. Pass an optional `isOem` callback to `evidenceVerdict` and `detailReadings` to apply the same rule in detail disclosures.

Use `seriesCard` and `variantRow` for a lazy series list. Use `variantDetails` for the same source disclosure in cards and table cells. Pass local headings, safe source nodes, and a mapping of the local review status. `reviewIssues` limits the count and displayed records to conflicts and unresolved differences. Ordinary specifications still belong in the main view. `detailReadings` groups repeated values within a single comparison scope while retaining each original report. It distinguishes a missing comparison scope from a disagreement.

Edit the static base in catalogue.css. Market overrides follow the generated block in each site and never enter the public release. Page navigation, incremental rendering, sticky column groups, drag selection, clipboard and export handling, search composition, history and column lists, view controls, popup placement and sort editing use the same browser module. Consumers provide localized labels, record readers, option policies and persistence. The processing module verifies published files against optional manifest digests and sizes.

## Catalogue members

Both sites use `rangeControls({rows, read, messages, floor})` for numeric filters. Supply a dataset getter and a callback returning finite numeric observations per row and field. The arrow step is ten times the last decimal unit for the finest precision present in at least two percent of observations. The controls keep manually entered precision. Replacing the dataset invalidates the cache automatically. Call `clear()` for in-place data changes. The host supplies units, labels, limits and persistence.

Use `renderFilterGroups` on both screen sizes, `bindFilterTabs` once on the persistent parent, and `activateFilterTab` and `updateFilterBadges` for updates. The core also handles month indexing, earliest listing dates, the rolling listing window and table selection geometry. Review changes to these behaviors here and publish a single version for both consumers.

An adapter supplies independent reports to `CarsCore.enumMembers(reports, split, normalize)`. For each part from `split(report)`, `normalize(part, report)` sees the original report and can return a string, an array of facets or an empty result. Members retain first-seen order and exact spelling. Empty and whitespace-only values are ignored.

`CarsCore.splitEnumList(report, extraBoundary)` handles common list punctuation, spaced slashes and nested groups. The adapter can protect special spellings before splitting and add delimiters with `extraBoundary(character, text, start, index)`. Offsets refer to the decoded text. Group contents never reach the callback. Use `CarsCore.matchesEnum(choices, members, originalReports)` for exact matches, including saved compound choices.

## Changes originating in a market

Run the trusted copy of `review_changes.py --repo CHECKOUT --market cn` or `--market au` with full commit IDs for `--base` and `--head`. Defaults compare HEAD to its first parent. The scanner reads Git objects without executing inspected code. Its JSON includes paths, inferred functions, call identifiers and signals for local rules. Keep reports private and treat all source data as untrusted. Review candidate, mixed and unknown changes in context. A pure refresh requires matching locks and both digests before and after a version increase, with no changes outside the generated areas.

Use `review_queue.py --repo CHECKOUT --market MARKET --state PRIVATE_DB` with an up-to-date local `origin/main` and first-parent history back to the cursor. Keep the SQLite file in a private directory outside tracked files.

1. Run `init BASE` once per market with the last reviewed commit. Run `next` to inspect the next first-parent change.
2. Use `record HEAD ACTION --reason REASON` with the exact reported head. Choose `local`, `refresh`, `deferred` or `shared --release SHA`. Defer uncertain decisions to advance without losing them.
3. List open decisions with `deferred`. Use `resolve HEAD shared --release SHA --reason REASON` after publication, or resolve as `local` or `refresh`. This retains the previous evidence and leaves the current cursor in place.

Only `shared` and `refresh` acknowledgments use the GitHub API. They check the published version, release target and tag commit, including for older releases. A refresh also checks the installed digests against the published files. Failed checks leave the decision open.

To move the inbox to a dedicated server, stop the old writer and transfer a private SQLite backup made with `.backup` or `Connection.backup()`. Check `PRAGMA quick_check`, compare both markets' cursors and deferred entries, and run `next` against each new checkout before resuming there. Reuse the database without reinitializing. Only one host should advance it.
