# Agent Guidelines

## Mandatory Review Before Proceeding

Always ask the user for review and explicit approval before proceeding with changes or moving to the next step.

### Rules

1. **Inspect First (Read-Only Only):** Before proposing changes, you may read files and inspect the codebase using read-only operations to gather enough context for an accurate proposal.
2. **Ask Before Modifying Files:** Before creating, editing, or deleting any files, present a concise summary of:
   - Relevant findings
   - Files to be created, modified, or deleted
   - The proposed plan or changes
   Stop and ask the user for review and approval before applying any changes.
3. **Ask Before Side-Effect Commands:** Before running commands that mutate files, install/remove dependencies, alter git state, or run builds/deployments, state the command and its purpose and wait for user approval.
4. **Stop on Ambiguity or Surprises:** If requirements are unclear or you encounter unexpected issues, stop and ask the user for review rather than making assumptions.

## Website Guidelines

- **Prefer Tailwind CSS:** In `website/`, prefer Tailwind CSS utility classes for styling components and layouts instead of writing custom CSS or inline styles, using `website/src/index.css` only when Tailwind utilities are insufficient.
