---
id: accessibility
title: Accessibility
sidebar_label: Accessibility
---

The goal of the Stratos console is
[WCAG 2.2](https://www.w3.org/TR/WCAG22/) level AA. This page describes what
helps you to use the console with a keyboard, a screen reader, a zoomed page or
a small window.

## Keyboard

| Keys | What they do |
|------|--------------|
| Tab, Shift+Tab | Go to the next or previous control. The first stop on a page is "Skip to main content". |
| F6, Shift+F6 | Go to the next or previous region of the page, such as the side menu, the page header, the tabs or the filters of a list. On a Mac keyboard, press fn+F6. |
| Escape | Close the open menu, panel or dialog. |
| Shift+Enter on a column header | Add the column to the sort order, in lists that sort by more than one column. |
| Ctrl+Shift+M in a code editor or a terminal | Change what Tab does: write a tab in the text or go to the next control. A line of text by the editor or terminal says which one is on. |

In a terminal, all other keys go to the shell, F6 and Escape too. To leave the
terminal, press Ctrl+Shift+M and then Tab or Shift+Tab.

The "Back to navigation" link comes after the side menu. It returns to the
current page's link in the menu.

The columns of a list can be moved and resized by dragging or with the buttons
in the Columns panel.

## Screen reader

- Regions, headings, tables and form fields have names. The errors of a form
  are read with their field.
- Messages and changes of state are announced without moving the focus.
- The output of the application SSH and Kubernetes terminals is available to
  the screen reader, and new lines are announced. After many lines at once the
  announcements stop until you press a key.

## Display

- The theme button in the page header changes between light, dark and the theme
  of your system.
- In a high contrast mode, such as the contrast themes of Windows, the console
  takes your colors. The focus, the current page, tab and step, switches and
  the edges of buttons and dialogs are drawn with them.
- Pages fit a window 320 pixels wide, or a desktop window at 400 % zoom.
- When your system asks for less motion, the console's waiting indicators
  move slowly or not at all.

## Text without a key press

The terminals accept pasted text, and text from dictation or an input method.

## Known limits

- There is no search for pages. Most tabs of an application, organization or
  space are linked only from the menu of that application, organization or space.
- A dialog can be moved only by dragging it.

## Report a problem

Open an issue on
[GitHub](https://github.com/cloudfoundry/stratos/issues). Say which page and
which control it is about, and which browser and assistive technology you use.
