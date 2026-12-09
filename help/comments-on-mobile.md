---
title: Comments on mobile
summary: How comments behave on iOS and Android
tags: [comments, mobile]
order: 30
---

The full comment system is available on iOS and Android — threads, replies, resolving, and the side drawer all work the same as they do on the web. There are a few small differences in how you interact with the editor surface itself.

## To add a comment

1. Select the text you want to anchor the comment to. (Long-press to start the selection, then drag the handles.)
2. Tap the **New comment** button (a speech bubble with a plus sign) in the document toolbar.
3. The compose modal slides up. Type the comment body. Type **@** to insert a mention — the suggestion list filters as you keep typing.
4. Tap **Comment**.

The selected text now shows the standard comment underline, and a new thread appears in the comment drawer. Adding a comment does not change the document's text, so a commentor, who cannot edit, can add comments the same way.

## To open and reply to threads

Open the drawer with the comment icon in the document header. Threads are grouped by their anchor; tap a thread to expand it. Tap the reply field and type to add a reply.

Tapping any marked text in the editor scrolls the drawer to the matching thread.

## To resolve a thread

Open the thread in the drawer and tap **Resolve**. The drawer shows **Open** threads by default. Tap the **Resolved** filter at the top of the drawer to see resolved threads again. When a thread's anchor text was deleted, an **Orphaned** filter also shows.

## Differences from desktop

- **In-editor `@-mention autocomplete is web-only.** When typing in the editor surface itself on mobile, the **@** character is just a literal character — it does not pop a suggestion list inside the document. (Inside the comment compose modal, mention suggestions work as expected.)
- The desktop editor has a hover-highlight that fades the comment underline as your cursor approaches. On mobile, taps are discrete events, so the underline stays at full opacity at all times.

Aside from those, the marking model, anchor preservation across edits, and resolve semantics are identical across platforms.
