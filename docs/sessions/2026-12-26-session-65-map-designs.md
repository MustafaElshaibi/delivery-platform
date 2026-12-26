# Session 65 (2026-12-26): four map designs

Continues session 64 on `claude/trusting-cori-knyuni` (T-MAPS-003). Not merged. No migration.

## Owner decisions

- D-163: stores may not change their delivery area. Already so.
- D-164: the route check in Aden comes first, then the owner sets the limit for using road distances for money.
- D-165: customers see the estimated time from day one. Already so once routing and travel time are switched on.
- D-166: Streets is the default design.

## Built

- Four designs, each in light and dark, Arabic and English: `wassel`, `streets` (close to Google Maps in look), `delivery`, `mono` ([maps.md](../maps.md#6-design)).
- Policy field `tiles.design`; the server fills `{design}` in the map addresses, so the apps needed no change.
- A picker with pictures on the admin Maps page. It says when the addresses would ignore the choice.
- Tile pictures are stored with a palette, which halves them.

## Checks

- Lint, format, types, protected files, OpenAPI (unchanged), docs coverage: pass.
- API unit 932 passed, 3 skipped; integration of the map, live-map, policy and tracking suites 41 passed; admin unit 167.
- Playwright on the built console: both live-map journeys with the `streets` design, and the staff journey that chooses it.
- All four designs built for a part of Aden, `streets` for the whole box; `check-serving.sh` passes. All designs looked at in light and dark at three zooms.

## Not done

- No phone, and no server deployment, as in session 64.
- `delivery` was not compared with the map of a particular app.
