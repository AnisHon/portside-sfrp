# Repository Guidelines

## Project Structure

Portside SFTP is a dual-pane file manager for local and remote files.

- Start in `src/App.tsx` for the React UI. Keep reusable views in `src/components/`, global styles in `src/index.css`, and translations in `src/i18n/locales/`.
- Follow API calls from `src/api/client.ts` to Express routes in `server.ts`. Keep session, transfer, and filesystem logic in `server/`. Define shared request and response types in `src/shared/types.ts`.
- Use `electron/main.ts` for desktop integration and `electron/preload.ts` for the renderer bridge. See `PACKAGING.md` for platform-specific packaging instructions.

## Development and Build Commands

Use Node.js 22 and pnpm 10 to match GitHub Actions.

- `pnpm install --frozen-lockfile` installs the versions in `pnpm-lock.yaml`.
- `pnpm run dev` starts Express with Vite middleware on port 3000 by default.
- `pnpm run lint` runs the TypeScript checker without emitting files.
- `pnpm run build` builds the frontend into `dist/`.
- `pnpm run build:desktop` bundles the backend and Electron entry points into `dist-electron/`.

## Coding Style and Naming

Use two-space indentation, single quotes, and semicolons in TypeScript. Use PascalCase for React components and their filenames (`FilePane.tsx`) and camelCase for functions and service modules (`transferManager.ts`). Use `import type` for type-only imports. Update both `en.ts` and `zh-CN.ts` when changing user-facing strings.

## Testing Guidelines

The repository has no configured test runner or coverage threshold. Run the type check and frontend build before submitting changes. Run the desktop build for backend or Electron changes.

For file operations, use disposable files and verify the affected workflow in both local and SFTP panes. For transfers, check the destination contents and confirm that cancellation or failure leaves the UI usable.

## Commits and Pull Requests

Follow the Git history with short, imperative subjects prefixed by `feat:`, `fix:`, `build:`, `ci:`, or `chore:`. For example, `fix: refresh the destination pane after transfer`.

Describe the behavior change, link related issues, and list commands and manual checks performed. Include screenshots for visible changes and identify the operating systems tested for desktop changes.
