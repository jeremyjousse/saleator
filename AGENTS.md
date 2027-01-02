# Saleator

Chrome Manifest V3 extension built with WXT, Svelte 5, Tailwind CSS v4, TypeScript, and Zod.

## Quality Commands

Run all verification checks with `mise`:

```bash
mise run verify
```

Individual tasks:

- `mise run check`: Run `pnpm svelte-check --tsconfig ./tsconfig.json`.
- `mise run lint`: Run `pnpm oxlint src entrypoints tests`.
- `mise run format:check`: Run `pnpm prettier --check .`.
- `mise run test`: Run `pnpm vitest run`.

## Adopted Frontend Patterns

- **$state.raw for Catalog Collections** (`svelte-reactivity.md`): Store read-mostly catalog arrays replaced wholesale via `$state.raw` and unwrap reactive state with `$state.snapshot()` before extension IPC or storage writes.
