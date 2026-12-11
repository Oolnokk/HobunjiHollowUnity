# Tothal Shift schedule

The calendar owns wilderness regeneration dates, the blizzard forecast and visible Calendar markers. The default is every 24 game days, starting on raw day 24. Shift dates rotate through all weekdays; there is no Anan or month boundary requirement. Wilderness regeneration is at 06:00. The storm begins the previous civil midnight, peaks at shift midnight, ends at 06:00, and snow melts by noon.

Author configuration: set `game.tothalShiftIntervalDays` in `docs/config/scratchbones-config.js` (the separate built-in fallback remains 24). Reload after editing. The interval must permit a repeating phase that avoids the entire festival and the preceding storm day. The planner checks the complete modular orbit through the 336-day year; individual occurrences are never postponed. An incompatible interval logs a warning and uses the 24-day fallback (or, if future festival edits make that impossible, a festival-safe annual cadence). No festival dates are changed. Time Debug reports requested/effective cadence and the next shift; Dev Companion also displays the effective cadence.

Existing worlds retain their current seed through cadence migration; the calendar stores its seed offset with the world clock. Subsequent scheduled shifts increment the seed by one. Developer-forced shifts remain an explicit exception to ordinary scheduling.
