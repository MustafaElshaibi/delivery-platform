# Session 67: the stylesheet link of the consoles (2026-12-27)

The staging session reported that the HTML of both consoles links a stylesheet that answers 404.

**Cause:** Tailwind scans the app folder for class names and skips what `.gitignore` lists. The Dockerfile does not copy `.gitignore`, so the server build, which runs second, also scanned the client's `dist/`, found other class names and gave its stylesheet another hash. A normal checkout does not show it, which is why the browser tests in CI passed.

**Fix:** `@source not '../dist'` in both `styles.css`, and `check-assets.mjs` in the image build.

**Checked:** the fault was reproduced with the hashes staging reported for the merchant portal, and the new check fails on that build. With the fix both images build, and every file the sign-in pages link answers 200. In a browser the fault showed as unstyled only until JavaScript ran. Unit tests: admin and merchant web pass. The browser suites and the API suites were not run: no code they cover changed.
