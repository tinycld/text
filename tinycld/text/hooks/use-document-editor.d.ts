import type { EditorResult } from '@tinycld/core/lib/editor/types'
import type { Editor as TiptapEditor } from '@tiptap/react'
import type { Awareness } from 'y-protocols/awareness'
import type * as Y from 'yjs'
import type { CommentAnchor, CommentSelection } from '../lib/editor/comment-anchors'
import type { FindReplaceController } from '../lib/find-replace-controller'
import type { EditorModeStore } from '../stores/editor-mode-store'
import type { CommentPresenceSnapshot } from './comment-presence-store'

export interface UseDocumentEditorOptions {
    yDoc: Y.Doc
    awareness: Awareness
    user?: { id?: string; name: string; color: string }
    editable?: boolean
    placeholder?: string
    // Forwarded to the native variant which uses it to open the in-
    // WebView realtime connection. Web variant ignores.
    driveItemId?: string
    // Invoked by the slash menu's "Image" entry. The host owns the
    // file/URL picker + drive upload pipeline and routes the resulting
    // src back through `commands.insertImage`. Web-only; native
    // ignores.
    onRequestInsertImage?: () => void
    // The per-document mode store. The suggestion command layer reads
    // mode + identity off this to decide whether to intercept user
    // transactions in suggesting mode. The screen instantiates the
    // store and threads it through useTextDocument; until that wiring
    // lands (Task 7), useTextDocument supplies a fallback store
    // defaulting to editing mode — the command layer's mode-check
    // short-circuits so no suggestion marks are written, regardless of
    // what the user types.
    modeStore: EditorModeStore
    // Native-only: subscribe to {kind, payload} messages emitted by
    // the WebView's suggestion list bridge. The screen wires this to
    // its NativeSuggestionBridge's processIncomingMessage so the review
    // drawer's anchored/orphaned snapshot reflects the WebView-side
    // editor. Web variant ignores — its host-side bridge reads the
    // editor directly.
    onSuggestionMessage?: (kind: string, payload: unknown) => void
}

// Host-side surface for the comment system. Both variants implement
// the same interface, but the native one routes everything through
// the WebView's message-bus 'comment' namespace. The web variant
// binds directly to the in-page Tiptap editor.
//
// Comments are anchored outside the document (lib/editor/comment-anchors.ts):
// the host hands the editor the anchors stored on the text_comments rows
// with `setAnchors`, and the editor draws them. Nothing here writes to the
// document, so a read-only connection (a commentor) uses the same surface.
//
// `focusComment` and `getSelection` return Promises because native's
// implementation is a request/response round-trip; the web variant
// resolves synchronously but returns a Promise to keep the interface
// uniform across platforms.
//
// Unmount caveat (native only): a Promise returned by `focusComment`
// or `getSelection` that's still in flight when the editor unmounts
// will never resolve — the WebView is torn down before posting its
// response. Callers should either `void` the result (TextCommentDrawer's
// onJump does this) or guard their `await` with a mounted-flag pattern.
// The leaked resolver is cheap (one Map entry) and doesn't block
// teardown.
//
// Returns null until the underlying editor (Tiptap on web, WebView on
// native) is ready. Consumers should check `commentBridge != null`
// before invoking methods — web waits for Tiptap to mount; native
// waits for the page's first stateUpdate (the `isReady` flag on the
// EditorResult) so a tap that lands in the brief window before the
// WebView's message listener installs doesn't silently drop the
// request.
export interface DocumentCommentBridge {
    // Replace the anchors the editor draws.
    setAnchors: (anchors: readonly CommentAnchor[]) => void
    // Scroll the comment's range into view and select it. Resolves with
    // false when the range isn't in the doc (the anchor is orphaned) so
    // the caller can fall back to a drawer-only focus.
    focusComment: (commentId: string) => Promise<boolean>
    // The current selection with its anchor, or null when nothing is
    // selected.
    getSelection: () => Promise<CommentSelection | null>
    onTap: (handler: (commentId: string) => void) => () => void
    // Which comments the editor has anchors for, which of them are in the
    // document now, and which have been since it opened; null until the
    // editor first reports. A useSyncExternalStore source.
    subscribePresence: (listener: () => void) => () => void
    getPresence: () => CommentPresenceSnapshot | null
}

// The web variant exposes the raw Tiptap editor so web-only consumers
// (FileMenu's markdown export, EditMenu's paste-as-markdown) can walk
// the ProseMirror doc directly. `tiptapEditor` is null on native,
// where the WebView owns the canonical editor and the host shell has
// no ProseMirror dispatch handle. Live word count rides
// toolbarState.wordCount on both platforms — no editor handle needed.
//
// `findReplaceEditor` is the platform-agnostic FindReplaceController
// the FindReplaceBar consumes. Both variants implement it: web wraps
// the in-process Tiptap editor's state + dispatch; native posts
// commands across the WebView and reads state from a host-side
// mirror store. The name is kept for compatibility with existing
// consumers (the underlying type changed from FindReplaceEditor to
// FindReplaceController in D.3 — a future cleanup pass can rename).
export interface DocumentEditorResult extends EditorResult {
    tiptapEditor: TiptapEditor | null
    findReplaceEditor: FindReplaceController | null
    commentBridge: DocumentCommentBridge | null
}

export function useDocumentEditor(options: UseDocumentEditorOptions): DocumentEditorResult
