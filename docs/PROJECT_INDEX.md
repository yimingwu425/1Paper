# Rust continuation project index

This private repository contains the Rust/React continuation only. The separate
Swift repository and user data are not part of this change.

- `next-rust/core/src/providers.rs`: FrankCIE catalogue, URL validation, and offline listing cache.
- `next-rust/core/src/{local_library,paper_preview,merge_print}.rs`: imported PDFs, reader companions, and offline MergePrint and the 1Question import-folder export.
- `next-rust/core/src/download_jobs.rs`: persisted queue, concurrency, request pacing, cancellation, and 429 cooldown.
- `next-rust/core/src/{preferences,batch_preview,storage}.rs`: settings, frozen previews, download records and source verification.
- `next-rust/web/src/SourceSettings.tsx`: download concurrency and request-rate settings.
- `next-rust/web/src/settings.ts`: serialized settings updates.
- `next-rust/scripts/verify-cloud.sh`: offline Linux core/frontend verification, after dependencies are installed.
- `docs/CLOUD_VERIFICATION.md`: verified results and remaining acceptance boundaries.
- `PRESERVATION_MANIFEST.json`: SHA256 inventory of the preserved 29 changed source files.

Native macOS/Tauri validation remains a separate step. A Linux pass is not a native release certification.
