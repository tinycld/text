import type { Editor as TiptapEditor } from '@tiptap/react'
import { commentSelection, findCommentRange } from '../lib/editor/comment-anchors'
import type { CommentPresenceStore } from './comment-presence-store'
import type { DocumentCommentBridge } from './use-document-editor'

// Host-side comment bridge for the web variant of useDocumentEditor.
// Mirrors the split that native already has (hooks/native-comment-bridge.ts)
// so the two platforms keep symmetric file layouts: the hook orchestrates
// refs + effects, the factory builds the bridge object.
//
// The tap handler Set and the presence store are owned by the hook (they
// need to survive across re-renders via refs, and the hook's effect fills
// the store from editor transactions); the factory only closes over them.
// That keeps the factory pure (no hooks, easy to unit-test).

export interface WebCommentBridgeOptions {
    tiptapEditor: TiptapEditor
    tapHandlers: Set<(commentId: string) => void>
    presence: CommentPresenceStore
}

export function createWebCommentBridge(opts: WebCommentBridgeOptions): DocumentCommentBridge {
    const { tiptapEditor, tapHandlers, presence } = opts

    return {
        setAnchors: anchors => {
            tiptapEditor.commands.setCommentAnchors(anchors)
        },
        focusComment: (commentId: string) => {
            // The Promise wrapping keeps the interface uniform with native,
            // which round-trips through the WebView message bus.
            const range = findCommentRange(tiptapEditor.state, commentId)
            if (!range) return Promise.resolve(false)
            tiptapEditor.chain().setTextSelection(range).scrollIntoView().focus().run()
            return Promise.resolve(true)
        },
        getSelection: () => Promise.resolve(commentSelection(tiptapEditor.state)),
        onTap: handler => {
            tapHandlers.add(handler)
            return () => {
                tapHandlers.delete(handler)
            }
        },
        subscribePresence: presence.subscribe,
        getPresence: presence.get,
    }
}
