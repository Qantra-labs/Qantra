# Qantra

Qantra is a local-first Electron application that turns a QA goal into a Playwright run, captures browser evidence, decides PASS/FAIL, and writes the result into an existing Office template.

## Documentation

Detailed Korean documentation is available in [`docs/README.md`](./docs/README.md), including the product overview, user guide, architecture, QA Agent and Playwright implementation, report engine, development setup, project conventions, security notes, and roadmap.

## MVP capabilities

- Generate an executable QA plan from a natural-language goal or an explicit JSON action list
- Run Chromium with Playwright and capture step/failure screenshots
- Collect browser console errors, failed requests, and HTTP 4xx/5xx responses
- Produce a structured result with severity, actual result, and reproduction steps
- Accept an optional service account and authenticate without persisting credentials
- After login, discover browser-visible same-origin functionality and execute safe black-box checks within bounded budgets
- Record skipped unsafe controls such as destructive actions, external navigation, logout, account/security changes, uploads, and downloads
- Preserve uploaded `.pptx`, `.docx`, or `.xlsx` templates while replacing Qantra placeholders
- Recognize the EEM evidence-deck layout and generate finding slides with aspect-correct screenshots, page paths, target highlights, and matching accents
- Use a secure Electron preload bridge instead of exposing Node.js to the renderer

## Run locally

Requires Node.js 22 or newer.

```bash
npm install
npx playwright install chromium
npm run dev
```

To enable LLM-generated plans, configure any OpenAI-compatible chat-completions endpoint before starting Qantra. Without these values, Qantra uses its safe deterministic planner.

```bash
export QANTRA_AI_BASE_URL=http://localhost:11434/v1
export QANTRA_AI_MODEL=your-qa-model
# Optional for authenticated providers:
export QANTRA_AI_API_KEY=your-api-key
```

Validation:

```bash
npm run check
```

Production build output is written to `dist/`. Test artifacts are written to `Documents/Qantra/runs` when launched through Electron.

## Office template placeholders

Add any of these tokens to text cells, text boxes, or paragraphs in an Office Open XML template:

| Token | Value |
| --- | --- |
| `{{TITLE}}` | Test title |
| `{{STATUS}}` | PASS, FAIL, or ERROR |
| `{{SEVERITY}}` | LOW, MEDIUM, HIGH, or CRITICAL |
| `{{URL}}` | Target URL |
| `{{PURPOSE}}` | User-provided goal |
| `{{EXPECTED}}` | Expected outcome |
| `{{ACTUAL}}` | Observed outcome |
| `{{STEPS}}` | Executed steps and statuses |
| `{{REPRODUCTION_STEPS}}` | Failure reproduction steps |
| `{{CONSOLE_ERRORS}}` | Browser console errors |
| `{{NETWORK_ERRORS}}` | Failed and error HTTP requests |
| `{{SCREENSHOTS}}` | Screenshot paths |
| `{{STARTED_AT}}`, `{{FINISHED_AT}}`, `{{DURATION_MS}}` | Timing data |

The original template structure and styling remain intact. For the recognized EEM evidence-deck layout, Qantra updates the cover, embeds aspect-correct PNG screenshots, writes the captured page path, positions a highlight around the acted-on element, writes one evidence slide per finding, applies result-specific accents, and removes unused example slides. Other Office templates continue to use the placeholder contract above.

## Explicit scenario format

For deterministic runs, enter JSON as the test purpose. The planner accepts a plan like:

```json
{
  "title": "Login smoke test",
  "purpose": "Verify a user can log in",
  "expected": "The dashboard is visible",
  "actions": [
    { "type": "goto", "description": "Open login page" },
    { "type": "assertVisible", "selector": "[data-testid=dashboard]", "description": "Verify dashboard" }
  ]
}
```

Do not put credentials in scenario text. Enter the optional service-account ID and password in the desktop form; Qantra injects a credential-free `authenticate` action, keeps the values out of results, and clears the password field after the run. Use dedicated non-production QA accounts.

## Architecture

```text
Renderer UI
   │ typed IPC (preload)
Electron main
   └─ Qantra orchestration
      ├─ planner      natural language / explicit action plan
      ├─ automation   Playwright + evidence capture
      ├─ explorer     safe same-origin black-box traversal
      ├─ analyzer     result, severity, reproduction
      └─ report       Office Open XML template renderer
```

The planner, browser launcher, and report writer are independent boundaries so an LLM planner, remote browser provider, persistent run store, or richer Office renderer can be added without coupling them to the Electron UI.
