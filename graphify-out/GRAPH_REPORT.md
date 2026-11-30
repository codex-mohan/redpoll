# Graph Report - redpoll  (2026-11-30)

## Corpus Check
- 63 files · ~743,050 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 269 nodes · 424 edges · 15 communities detected
- Extraction: 93% EXTRACTED · 7% INFERRED · 0% AMBIGUOUS · INFERRED: 28 edges (avg confidence: 0.8)
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- [[_COMMUNITY_Community 0|Community 0]]
- [[_COMMUNITY_Community 1|Community 1]]
- [[_COMMUNITY_Community 2|Community 2]]
- [[_COMMUNITY_Community 3|Community 3]]
- [[_COMMUNITY_Community 4|Community 4]]
- [[_COMMUNITY_Community 5|Community 5]]
- [[_COMMUNITY_Community 6|Community 6]]
- [[_COMMUNITY_Community 7|Community 7]]
- [[_COMMUNITY_Community 8|Community 8]]
- [[_COMMUNITY_Community 10|Community 10]]
- [[_COMMUNITY_Community 11|Community 11]]
- [[_COMMUNITY_Community 12|Community 12]]
- [[_COMMUNITY_Community 13|Community 13]]
- [[_COMMUNITY_Community 14|Community 14]]
- [[_COMMUNITY_Community 16|Community 16]]

## God Nodes (most connected - your core abstractions)
1. `byId()` - 16 edges
2. `paint()` - 14 edges
3. `text()` - 12 edges
4. `main()` - 11 edges
5. `connect()` - 11 edges
6. `handle()` - 8 edges
7. `paintPlanner()` - 8 edges
8. `paintEvidence()` - 7 edges
9. `paintSettings()` - 6 edges
10. `update()` - 6 edges

## Surprising Connections (you probably didn't know these)
- `main()` --calls--> `createProvider()`  [INFERRED]
  apps\cli\redpoll.ts → fixtures\provider.ts
- `handle()` --calls--> `parsePullUrl()`  [INFERRED]
  apps\runtime\server.ts → packages\github\review.ts
- `elapsed()` --calls--> `paintEvidence()`  [INFERRED]
  apps\web\metrics.ts → apps\web\runtime.tsx
- `mount()` --calls--> `paint()`  [INFERRED]
  apps\web\mount.ts → apps\web\runtime.tsx
- `main()` --calls--> `isScenario()`  [INFERRED]
  apps\cli\redpoll.ts → fixtures\scenarios.ts

## Communities

### Community 0 - "Community 0"
Cohesion: 0.07
Nodes (11): duration(), Headline(), elapsed(), median(), metrics(), percentile(), mount(), apply() (+3 more)

### Community 1 - "Community 1"
Cohesion: 0.1
Nodes (7): createProvider(), createReplay(), record(), replayCase(), routes(), serve(), spec()

### Community 2 - "Community 2"
Cohesion: 0.12
Nodes (13): isScenario(), reviewConfig(), body(), handle(), json(), spendChat(), createWatch(), parseRepository() (+5 more)

### Community 3 - "Community 3"
Cohesion: 0.26
Nodes (24): tone(), act(), byId(), connect(), follow(), link(), list(), locked() (+16 more)

### Community 4 - "Community 4"
Cohesion: 0.14
Nodes (9): compatibleSettings(), configuredModels(), createRankers(), languageModels(), modelRoutes(), resolveModels(), ModelResponseError, createPlannerTools() (+1 more)

### Community 5 - "Community 5"
Cohesion: 0.21
Nodes (17): exitFor(), main(), printJson(), runtime(), showCheck(), showRun(), fieldDelta(), object() (+9 more)

### Community 6 - "Community 6"
Cohesion: 0.15
Nodes (8): createPullReviewer(), marker(), parsePullUrl(), renderReview(), affectedFiles(), consumersTouched(), normalise(), reviewer()

### Community 7 - "Community 7"
Cohesion: 0.24
Nodes (3): shallowEqual(), useChartDataOverride(), useRegisteredChartData()

### Community 8 - "Community 8"
Cohesion: 0.33
Nodes (7): click(), glide(), hold(), lineMs(), pickScenario(), runScenario(), settled()

### Community 10 - "Community 10"
Cohesion: 0.43
Nodes (4): enhance(), enhanceSelects(), refreshSelects(), sync()

### Community 11 - "Community 11"
Cohesion: 0.4
Nodes (2): load(), storageKey()

### Community 12 - "Community 12"
Cohesion: 0.53
Nodes (4): isFullArc(), outsideArcLabelPoint(), polarToCartesian(), radialArcPath()

### Community 13 - "Community 13"
Cohesion: 0.47
Nodes (3): useRing(), useRingHover(), useRingStable()

### Community 14 - "Community 14"
Cohesion: 0.47
Nodes (4): finish(), post(), read(), start()

### Community 16 - "Community 16"
Cohesion: 0.6
Nodes (3): GridColumns(), gridLinePositions(), gridTickValues()

## Knowledge Gaps
- **1 isolated node(s):** `ModelResponseError`
  These have ≤1 connection - possible missing edges or undocumented components.
- **Thin community `Community 11`** (6 nodes): `chat.tsx`, `ask()`, `load()`, `newId()`, `storageKey()`, `suggestions()`
  Too small to be a meaningful cluster - may be noise or needs more connections extracted.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `handle()` connect `Community 2` to `Community 6`?**
  _High betweenness centrality (0.011) - this node is a cross-community bridge._
- **Why does `main()` connect `Community 5` to `Community 1`, `Community 2`?**
  _High betweenness centrality (0.009) - this node is a cross-community bridge._
- **Are the 5 inferred relationships involving `main()` (e.g. with `createProvider()` and `isScenario()`) actually correct?**
  _`main()` has 5 INFERRED edges - model-reasoned connections that need verification._
- **Are the 2 inferred relationships involving `connect()` (e.g. with `loadPreferences()` and `refreshSelects()`) actually correct?**
  _`connect()` has 2 INFERRED edges - model-reasoned connections that need verification._
- **What connects `ModelResponseError` to the rest of the system?**
  _1 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Community 0` be split into smaller, more focused modules?**
  _Cohesion score 0.07 - nodes in this community are weakly interconnected._
- **Should `Community 1` be split into smaller, more focused modules?**
  _Cohesion score 0.1 - nodes in this community are weakly interconnected._