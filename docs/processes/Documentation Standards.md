# Documentation standards

> Write pages that help readers use the app, change the code, or look up a contract.

## Choose the right location

Public documentation lives in `docs/`. Start with [HOME](../HOME.md) to find related pages before adding one.

| Directory | Content |
|---|---|
| `product/` | Product behavior and instructions for app users |
| `onboarding/` | Installation and developer setup |
| `processes/` | Development and documentation workflows |
| `technical/architecture/` | System design and shared patterns |
| `technical/backend/` | Backend architecture and service documentation |
| `technical/frontend/` | Frontend architecture, components, viewers, and features |
| `technical/infrastructure/` | Command execution, storage, logging, and integration contracts |
| `technical/guides/` | Development tasks and worked examples |
| `technical/reference/` | Events, constants, environment variables, and stored data |
| `technical/testing/` | Manual test procedures and acceptance criteria |

Keep working plans, internal reviews, incident reports, release operations, and machine-specific setup outside this public repository. Preserve superseded internal material privately.

## Write for the reader's task

Product pages should explain what users can do, what they need first, and how to recover from a failure. Use the app's labels from [user-facing terminology](../product/User-Facing%20Terminology.md). Explain technical terms only when readers need them to make a decision.

Technical pages should name the relevant files and contracts. Explain why a constraint exists and show the commands or code needed to follow it. Check claims against the implementation, dependency pins, and build tasks. Distinguish implemented behavior, planned work, and recorded test results.

## Organize each page

Start with a sentence case title and a short description of the page's purpose. A blockquote summary is useful for a guide or reference page; an index can open with a paragraph.

Put prerequisites before steps and recovery advice beside the step that can fail. Use headings to help readers find a task or topic. Use a table for comparisons, parameters, or reference values, and a list for steps or parallel items.

Link to related pages where they help the reader continue. Add a short related-links line at the end when the body does not already provide those links. Avoid repeating the same explanation across pages.

## Use plain language

- Name the actor and the action. Write "The helper validates the result" rather than "Validation is performed."
- Keep one main idea per sentence. Split sentences that require readers to backtrack.
- Use concrete behavior, commands, and limits. Remove claims such as "seamless" or "powerful" that do not explain anything.
- Prefer familiar words such as "use" and "check." Cut filler and unnecessary adverbs.
- Use the same term for the same concept across linked pages.
- Use sentence case headings, straight quotes, and periods or commas to separate thoughts.
- Reserve bold text for labels that readers must find in the app. Remove decorative emojis and repeated bold lead-ins.
- Preserve exact identifiers, protocol fields, UI labels, paths, and code syntax when editing prose.

## Link to existing files and sections

Use relative Markdown links so pages work on GitHub and in local editors. Encode spaces in link targets as `%20`.

```markdown
[Development setup](../onboarding/Development%20Setup.md)
```

Check that each target exists. When a heading changes, update links to its section anchor. Prefer a page link if the section has no stable anchor. Keep existing file paths when a writing change does not require moving a page.

Existing filenames use title case with spaces, such as `Adding a New Service.md`. Follow that convention for new pages and use sentence case for their displayed headings.

## Keep examples usable

Specify a language on every fenced code block. Use `text` for directory trees and plain output.

````markdown
```bash
task dev
```
````

Use current import paths, methods, and task names. Do not include credentials, customer project files, or personal workspace paths. Examples must follow the same error handling and command execution rules as application code.

## Update related documentation

| Change | Pages to check |
|---|---|
| New Go service or method | [Services index](../technical/backend/Services%20Index.md) and the relevant page in `technical/backend/services/` |
| New frontend view | [Layout system](../technical/frontend/Layout%20System.md) and feature documentation |
| New viewer | [Viewer system](../technical/frontend/Viewer%20System.md) and [adding a new viewer](../technical/guides/Adding%20a%20New%20Viewer.md) |
| New event | [Event reference](../technical/reference/Event%20Reference.md) and [event system](../technical/architecture/Event%20System.md) |
| New constant | [Constants reference](../technical/reference/Constants%20Reference.md) |
| Changed environment variable | [Environment variables](../technical/reference/Environment%20Variables.md) |
| Changed build step | [Build and release](../technical/guides/Build%20and%20Release.md) and [development setup](../onboarding/Development%20Setup.md) |
| Architecture decision | The affected architecture pages and their examples |
| New or moved documentation page | [HOME](../HOME.md) and pages that link to it |

## Review before publishing

Read each affected page in full. Check relative links and section anchors, run `git diff --check`, and run `python3 scripts/check-publication.py` from the repository root. Run any additional checks required by changed code, commands, or build instructions.

Review documentation quarterly and after major refactors. Keep current public guides here rather than retaining conflicting instructions.
