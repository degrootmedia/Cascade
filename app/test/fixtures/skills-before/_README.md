# Cascade skills

Drop markdown files in this folder to teach Cascade repeatable workflows.

- The FILENAME (without .md) is the skill name.
- The first non-heading line is shown to the model as the description, so
  make it a clear one-sentence summary of when to use the skill.
- The rest of the file is the full instructions, loaded only when needed.
- Files starting with _ are ignored.

Example — save as "weekly-report.md":

    Formats my weekly status report from raw notes.

    # Weekly report format
    1. Read the notes file the user points at.
    2. Group items under: Done / In progress / Blocked.
    3. Write the result to report-<date>.md, max one page.
