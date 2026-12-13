# Spiderweb presentation chain — 2026-12-13

Base: 148246359e34ef11b5f333f9ef1ce51a8f2213ce. Prior candidate 6a786dce391328ea2bdebbd8bd16f1ccfd1087d6 presentation changes carried forward after checking exact blob equality with its original base on every affected path; no conflicts. New candidate keeps the current integration branch's other work.

| Root symptom | Shared dependency | Adjacent consumers | Secondary effect | Candidate action |
|---|---|---|---|---|
| Short/high-DPI update window | viewport overflow and vertical centering | offline, loading, license prompt | hidden retry/close/feedback | scroll whole surface where needed; wrap details and buttons |
| Dialog long text | label/value row width and text scale | Android About, logout, settings | clipped descriptions and controls | adaptive info rows; carry logout scroll fix; settings already use scrollable content |
| Narrow selection controls | intrinsic text width | Apple purchase selector, file-panel action layout, iPad | truncation or inaccessible hit area | accessible plan rows, menu picker in accessibility size, carry prior action-layout fix |
| Repeated feedback | timers and notification state | all web pages using toast | stale fade removes new feedback | carry previous lifecycle fix; executable regression tests with manual clock |
| Blank/error state text | shared statebox, form links and action groups | login, empty/loading/failure states | inconsistent left edges and horizontal overflow | shared CSS constraints and wrap guards |
| Overlay focus | drawer rerender, modal stack | nested overlays and navigation | focus escapes or wrong dialog closes | carry previous instance and focus fixes; browser validation required |

Validation: source checks and new test source only unless execution is independently reported. Run web unit and browser suites, Flutter adaptive tests, Apple build and simulator Dynamic Type/split-screen, Windows high-DPI/short-window tests. Do not infer successful runtime or release from this change. No backend, membership, payment logic, brand assets, deployment or release policy modified.
