# Gemini Hydrogen handoff

Build the **Create a flow** authoring interface. Read [the milestone](README.md) and [the shared TypeScript contract](../../src/shared/custom-flows.ts) before editing.

## Own

Create `src/renderer/src/custom-flows/`. Keep App, preload and IPC, Saved Ideas, and existing flow files outside your patch. Codex will add the entry point and supply production callbacks.

## Deliver

- Export a React component for the authoring dialog with `authoring: CustomFlowAuthoring`, `close: () => void`, and `onApproved: (version: CustomFlowVersion) => void` props. Use the app’s existing dialog, typography, colors, and button treatments. Include accessible labels, keyboard operation, and an Escape behavior that is safe during submissions.
- Let the user describe the workflow and request a draft. Show the proposed stages in order with a title, role or question, inputs, output, and a clear indication of where the flow waits for the user. Refer to prior stages by title in the UI.
- Accept natural-language revisions. Pass the current draft and feedback to the injected callback, keep the last successful draft visible on errors, and allow retry. Prevent overlapping requests and double approval. Approval should notify the parent only on success and preserve the proposal if saving fails.
- Exercise the interface with a fake authoring implementation and the four-stage website-copy example. Show how a revision can add an audience question before drafting. Keep fake responses outside the production component and use the repository’s available test setup.

Report the component export, the props, what you exercised, and any remaining integration needs.
