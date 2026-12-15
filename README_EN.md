# Build Your Own AI Computer Assistant from Scratch

<p align="center">
  <strong><a href="README.md">中文</a> · English</strong>
</p>

<p align="center">
  <a href="https://liukun2634.github.io/ai-computer-assistant/"><img src="https://img.shields.io/badge/Docs-Online%20Tutorial%20(ZH)-17665B?style=flat-square" alt="Online Docs"></a>
  <a href="https://github.com/liukun2634/ai-computer-assistant/actions/workflows/ci.yml"><img src="https://github.com/liukun2634/ai-computer-assistant/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/liukun2634/ai-computer-assistant/actions/workflows/pages.yml"><img src="https://github.com/liukun2634/ai-computer-assistant/actions/workflows/pages.yml/badge.svg" alt="Deploy Pages"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-075FB8?style=flat-square" alt="Apache-2.0 License"></a>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22.18-339933?style=flat-square" alt="Node.js >=22.18">
</p>

> **Skip black-box Agent frameworks and toy demos.**  
> Starting from a single read-only tool ("check my free RAM"), build a **permission-bounded, observable, offline-evaluable** TypeScript + Electron desktop AI assistant across 8 progressive chapters — with zero Agent framework magic and frozen code snapshots for every chapter.

<p align="center">
  <a href="https://liukun2634.github.io/ai-computer-assistant/"><strong>📖 Read the 8-Chapter Online Tutorial (ZH) →</strong></a>
</p>

<p align="center">
  <img src="docs/assets/08-retrieval-packaging.png" alt="Chapter 8 desktop app screenshot: grounded content retrieval and excerpt citation loop" width="880">
</p>
<p align="center"><sub>Chapter 8 Electron test screenshot (local mock model + synthetic fixture directory; evolved step by step from the <a href="docs/assets/01-desktop.png">Chapter 1 minimal memory window</a>)</sub></p>

---

## Why Star This Repo?

- **Zero black-box Agent frameworks**: Hand-written bounded agent loop, static tool catalog, protocol-agnostic internal message model (OpenAI Chat Completions + Responses API), safe SSE stream assembler, and a zero-dependency JSON-RPC 2.0 over stdio MCP client.
- **Runtime security & Human-in-the-Loop (HITL) by design**: One-time 5-minute directory grants, task-scoped path allowlists (`allowedPaths`), default-cancel native approval dialogs, minimal child-process env allowlists, and cross-turn session redaction — all enforced in code and tested with negative cases.
- **Run & regress locally with $0 API cost**: Try CPU/RAM sampling and local file search with no API key, and reproduce **75 unit tests, 31 Electron desktop checks, 6 preflight checks, and a 21-scenario deterministic offline Eval (0-leak redaction audit)**.
- **Frozen snapshots for all 8 chapters**: Chapters 01–07 (`472736a` through `730e56b`) stay read-only frozen and hash-verified; Chapter 08 matches `source/` live.

---

## Architecture Overview

```mermaid
flowchart LR
  UI["Renderer UI\n(Sandbox · textContent only)"]
  Bridge["Preload\n(contextBridge · Restricted IPC)"]
  Main["Main Process\nOne-Time Grant · HITL Dialogs\nSessionStore · TraceStore"]
  Agent["Agent Loop\nBudget · Error Stratification\nTool Pairing Guard"]
  Proto["Protocol Adapter\nChat / Responses API\nSafe Stream Buffering"]
  Tools["Built-in Read-Only Tools\nStatus · File Search\nContent Search · Excerpt"]
  MCP["Zero-Dep MCP Client\nJSON-RPC 2.0 over stdio\nMinimal Env · Namespace Isolation"]

  UI <--> Bridge <--> Main
  Main --> Agent
  Agent --> Proto
  Agent --> Tools
  Agent --> MCP
```

---

## 6 Reusable Zero-Dependency TypeScript Modules

Even if you only want clean reference implementations for your own Agent project, these self-contained modules can be read and reused directly:

| Module | What You Can Reuse |
| :--- | :--- |
| [`source/src/protocol.ts`](source/src/protocol.ts) | Protocol-agnostic internal message/tool model, Chat Completions ↔ Responses API bidirectional mapping, and `ToolCallStreamAssembler` (64 KiB cap, conflict/duplicate ID guards, safe draft buffering) |
| [`source/src/mcp-client.ts`](source/src/mcp-client.ts) | Zero-dependency JSON-RPC 2.0 over stdio MCP client (`2025-03-26`), `mcp__<server>__<tool>` namespace isolation, minimal child-process env allowlist, and fail-closed stdout sanitization |
| [`source/src/session.ts`](source/src/session.ts) | `validateToolPairing` + atomic group context pruning (`pruneProtocolMessages` vs naive `slice(-N)`), bounded in-memory `SessionStore`, and cross-turn privacy redaction |
| [`source/src/trace.ts`](source/src/trace.ts) | Field-level allowlist redaction (`TraceRecorder`), non-overlapping monotonic spans (`model` / `tool` / `approval` / `recovery`), and honest `TokenUsage` (`unavailable` instead of fake `0`) |
| [`source/src/content-search.ts`](source/src/content-search.ts) | Bounded on-demand UTF-8 keyword retrieval (`dev`/`ino` TOCTOU check, binary/oversize skipping, Unicode code-point centered snippets, 3,200-char valid-JSON approval preview) |
| [`source/scripts/eval-agent.ts`](source/scripts/eval-agent.ts) | 21-scenario deterministic offline Eval Harness + 6 controlled experiments + 8-category sensitive-probe redaction audit across 62 raw traces |

---

## 8-Chapter Roadmap (Complete · Tutorials in Chinese)

| Ch. | Topic | Core Agent Engineering Concepts | Baseline |
| :---: | :--- | :--- | :---: |
| 01 | [Query Memory First](https://liukun2634.github.io/ai-computer-assistant/01-computer-status.html) | Tool Calling loop, minimal bounded Agent harness, Electron sandbox & preload isolation | `472736a` |
| 02 | [File Search & Permission Boundaries](https://liukun2634.github.io/ai-computer-assistant/02-file-search.html) | Static `toolCatalog`, 5-min one-time directory grant, local zero-LLM search, 2-step HITL approvals | `511b72d` |
| 03 | [Bounded File Excerpt & Self-Correction](https://liukun2634.github.io/ai-computer-assistant/03-file-excerpt.html) | Task-scoped `allowedPaths`, 80-line / 8 KiB UTF-8 excerpt, recoverable vs fatal error stratification | `a7381b8` |
| 04 | [Sanitized Trace & Offline Eval](https://liukun2634.github.io/ai-computer-assistant/04-trace-eval.html) | Allowlist-redacted `TraceRecorder`, non-overlapping spans, `StopReason` enum, deterministic Eval | `a6727d1` |
| 05 | [Multi-Turn Context & Memory](https://liukun2634.github.io/ai-computer-assistant/05-context-memory.html) | In-memory `SessionStore`, tool-pairing atomic pruning, cross-turn redaction, timestamped status | `a5a7bb4` |
| 06 | [Protocol Adapter & Safe Streaming](https://liukun2634.github.io/ai-computer-assistant/06-protocol-streaming.html) | Protocol-agnostic messages, Chat/Responses mapping, safe stream buffering, explicit truncation fail | `e508eb6` |
| 07 | [MCP External Tools & Ops Preflight](https://liukun2634.github.io/ai-computer-assistant/07-mcp-and-ops.html) | Zero-dep MCP stdio client, namespace/admission guards, 3-step approval, 6 preflight checks | `730e56b` |
| 08 | [Grounded Retrieval & Release Bundle](https://liukun2634.github.io/ai-computer-assistant/08-retrieval-packaging.html) | On-demand `search_file_content`, citation permission loop, whitelisted bundle & license notices | Latest |

---

## 30-Second Quick Start (No API Key Needed)

Requires **Node.js >= 22.18**:

```bash
git clone https://github.com/liukun2634/ai-computer-assistant.git
cd ai-computer-assistant
npm --prefix source ci
npm --prefix source start
```

Out of the box (without configuring any API key), you can test:
1. **System Status Sampling** — real local CPU & memory metrics.
2. **Local File Search** — pick a practice folder and search filenames locally without sending data to any LLM.

To connect OpenAI or compatible endpoints (`ASSISTANT_API_MODE=chat|responses`, `ASSISTANT_STREAM=false|true`, `ASSISTANT_MCP_DEMO=false|true`), see [`source/README.md`](source/README.md).

<details>
<summary>Run the full verification & offline regression suite</summary>

```bash
npm --prefix source run typecheck
npm --prefix source run build
npm --prefix source test
npm --prefix source run test:desktop
npm --prefix source run check:preflight
npm --prefix source run package:bundle
node source/scripts/package-bundle.mjs --verify
node source/scripts/eval-agent.ts
node source/scripts/eval-agent.ts --check
node source/scripts/replay-chapter.ts
node source/scripts/snapshot-chapter-02.mjs --check
node source/scripts/snapshot-chapter-03.mjs --check
node source/scripts/snapshot-chapter-04.mjs --check
node source/scripts/snapshot-chapter-05.mjs --check
node source/scripts/snapshot-chapter-06.mjs --check
node source/scripts/snapshot-chapter-07.mjs --check
node source/scripts/snapshot-chapter-08.mjs --check
node source/tests/site.mjs
```

> Note: `snapshot-chapter-08.mjs --check` also compares the synthetic Electron PNG byte-for-byte against a 100% DPI baseline; on HiDPI displays (e.g. 125%/150% scaling) or non-Windows font renderers, PNG byte counts will naturally differ while all 43 source snapshots match byte-for-byte.

</details>

---

## Honest Scope & Boundaries

- **Strictly read-only**: No file writes/deletions, no process killing, no arbitrary shell execution.
- **Offline verification**: Automated tests and the 21-scenario Eval run against a local HTTP mock server, synthetic fixture folders, and a default-off read-only demo MCP subprocess — no paid external API calls are made in CI.
- **Packaging**: `package:bundle` produces an unsigned, reproducible, SHA-256-verified distribution layout with aggregated third-party licenses (`THIRD_PARTY_NOTICES.txt`), not a code-signed `.exe` / `.dmg` installer.

## License

[Apache-2.0](LICENSE)

---

If this framework-free, reproducible Agent engineering guide helps your work, please consider giving it a **Star**!
