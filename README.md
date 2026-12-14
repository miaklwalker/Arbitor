# Arbitor

**A team of agents, not a chat window. And it learns your taste.**

Arbitor is a desktop app that turns a request into a workflow of agents. Several models design competing options, you pick the one you like, then separate agents write the code and the tests, verify the result and hand it to you for review. Every pick, rejection and correction teaches Arbitor what you prefer, so the next run starts closer to what you want.

It runs on the agent subscriptions you already have. One is enough.

![Arbitor taking a request from idea to review](docs/media/demo.gif)

<sub>Recorded from the real interface with simulated agent responses. [Watch the higher-quality MP4](docs/media/demo.mp4).</sub>

## How a run works

| Stage | What happens | Your part |
| --- | --- | --- |
| **Idea** | You describe the feature. | Write it |
| **Design** | Several models each build prototypes, shown side by side in the Design Arena. The model names stay hidden while you choose. | Pick one, or send them back with notes |
| **Behavior** | The chosen design becomes a behavior spec. | Answer questions when a choice matters |
| **Build & Test** | The spec is split into tasks. Builders and test writers work in separate git worktrees and can't see each other's work. | Approve permission prompts |
| **Verify** | A verifier checks the tests against the spec and runs them against the code. Failures go back to whichever side got it wrong. | Nothing, unless it gets stuck |
| **Review** | You get the diff, a summary and a live preview where the project supports one. | **Pass** merges into your base branch, or send it back |

Testing and verification can't be edited out of this workflow. Nothing is pushed to a remote.

## What else it does

- **Learns your taste.** Picks, rejections and verify loops shape which models get which work, how they're prompted and what they're told you like.
- **Taste Test.** Runs the whole workflow with Arbitor making your decisions from what it has learned, then has you grade each one. Permission prompts still come to you. See [how it works](docs/taste-test.md).
- **Custom flows.** Describe a job in plain words and get an editable workflow of agent and user stages, for code or for things like website copy.
- **Stage suggestions.** After a completed run, Arbitor may propose one change to the flow. You accept it, edit it or dismiss it.
- **Model and effort control.** Choose which models work on each stage and how much effort they spend.
- **History and quota.** See past runs, how well choices have fit and how much of each subscription you've used.

## Getting started

Arbitor runs from source. It is developed on macOS and has not been tested elsewhere.

### You need

- [Node.js](https://nodejs.org) 22.12 or newer
- git
- At least one of these command-line agents, installed and signed in:

| Subscription | Command Arbitor looks for | Sign in |
| --- | --- | --- |
| Claude Code | `claude` | `claude login` |
| Antigravity | `agy` | Sign in through `agy` |
| OpenAI (Codex) | `codex` | `codex login` |
| Muse Code | `muse` | `muse login` |

### Install and run

```sh
git clone https://github.com/miaklwalker/Arbitor.git
cd Arbitor
npm install
npm run dev
```

`npm install` also rebuilds the SQLite module for Electron.

On first launch Arbitor detects which agents are signed in, asks for a project folder and asks a few short questions about your preferences. The project must be a git repository with at least one commit, because agents work in git worktrees.

## Before you run it

- Agents run on your machine and use your subscription quota. A full run calls several models.
- Your code and prompts go to whichever providers you've connected, under their terms.
- Arbitor's own data, including what it has learned about your preferences, stays in a local SQLite database under `~/Library/Application Support/`.

## Development

```sh
npm run dev         # app with hot reload
npm run typecheck
npm test
npm run build
```

In development, **TanStack Devtools → Arbiter Simulator** drives the real interface with local, simulated responses, so you can work on the UI without spending quota.

The app is Electron with a React renderer, TanStack AI over the Agent Client Protocol for the agent sessions, and SQLite through Drizzle.

| Path | Contents |
| --- | --- |
| `src/main/` | Orchestrator, agent runtime, routing, taste and storage |
| `src/renderer/` | The interface |
| `src/shared/` | Types and the contract between the two |
| `docs/` | Design notes, including [stage handoffs](docs/stage-handoffs.md) |

## License

[MIT No Attribution](LICENSE).
