---
title: Google Tasks import
category: Plugin guides
---

# Google Tasks import

Brings tasks and reminders from Google Tasks into Koop. On by default.

1. Go to [Google Takeout](https://takeout.google.com), select only **Tasks**, and download the export.
2. In Koop, open the settings menu and choose **Import from Google Tasks**.
3. Pick the `.zip` file, or the `Tasks.json` inside it.

| In Google Tasks | In Koop |
| --- | --- |
| Task | A note, labelled with the name of its list |
| Due date | A reminder at your **Morning** time from Settings, or at the task's own time if it has one |
| Repeating task | One note with a repeating reminder |
| Subtasks | Checklist items on the parent's note |
| Completed task | An archived note without a reminder |
| Reminder on a Google Keep note | A reminder on the Koop note with the same title. Import your Keep notes first |

Importing the same export again skips what is already there. Turning the plugin off removes the import command and keeps everything you imported.
