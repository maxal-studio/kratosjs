# Changelog fragments (5.0.0 work)

Each theme branch writes its CHANGELOG lines to `changes/<theme>.md` (for example
`changes/B-resources.md`) instead of editing `CHANGELOG.md`, so parallel branches never conflict.
Use the CHANGELOG's headings: `### Action needed` (breaking), `### Added`, `### Fixed`. Name the
Gamnoid issue number on each line (`(Gamnoid #40)`). The fragments are composed into
`CHANGELOG.md` and this folder is deleted before the 5.0.0 release.
