import type { Editor } from '@tiptap/react'
import {
    type CommentAnchor,
    type CommentPresence,
    commentPresence,
    commentSelection,
    findCommentRange,
    samePresence,
} from '../../../lib/editor/comment-anchors'

// Comment bridge for the text WebView. Owns the namespace='comment'
// half of the message-bus protocol declared in
// @tinycld/core/lib/editor/message-bus/types.ts:
//
//   host → WebView
//     comment.set-anchors          { anchors: CommentAnchor[] }        — replace the drawn anchors
//     comment.selection-request    { requestId }                       — reply with the selection + anchor
//     comment.focus-request        { requestId, commentId }            — find range, select+scroll, reply found:boolean
//
//   WebView → host
//     comment.tap                  { commentId }                       — user clicked a commented range
//     comment.presence             { anchored: string[], present: string[] } — see CommentPresence
//     comment.selection-response   { requestId, selection | null }     — reply to selection-request
//     comment.focus-response       { requestId, found: boolean }       — reply to focus-request
//
// Comments are anchored outside the document (lib/editor/comment-anchors.ts),
// so nothing here writes to it: the same bridge serves a read-only
// commentor. `selection-request` returns the anchor computed in the
// WebView, where the editor is bound to the Yjs document; the host
// captures it before opening the composer, which takes focus away.

interface BridgeMessage<P = unknown> {
    namespace: 'comment'
    type: string
    requestId?: string
    payload: P
}

interface IncomingMessage {
    namespace?: string
    type?: string
    requestId?: string
    payload?: unknown
}

type PostToNative = (message: unknown) => void

export interface CommentBridge {
    destroy: () => void
}

function anchorList(payload: unknown): CommentAnchor[] {
    const { anchors } = (payload ?? {}) as { anchors?: unknown }
    if (!Array.isArray(anchors)) return []
    return anchors.filter(
        (a): a is CommentAnchor =>
            typeof a === 'object' &&
            a !== null &&
            typeof (a as CommentAnchor).commentId === 'string' &&
            typeof (a as CommentAnchor).start === 'string' &&
            typeof (a as CommentAnchor).end === 'string'
    )
}

export function installCommentBridge(editor: Editor, postToNative: PostToNative): CommentBridge {
    let lastPresence: CommentPresence | null = null

    function send<P>(type: string, payload: P, requestId?: string): void {
        const message: BridgeMessage<P> = requestId
            ? { namespace: 'comment', type, requestId, payload }
            : { namespace: 'comment', type, payload }
        postToNative(message)
    }

    function reportPresence(): void {
        const next = commentPresence(editor.state)
        if (samePresence(lastPresence, next)) return
        lastPresence = next
        send('presence', { anchored: [...next.anchored], present: [...next.present] })
    }

    function onDomClick(evt: Event): void {
        const target = evt.target
        if (!(target instanceof Element)) return
        // Walk up to the span carrying data-comment-id: the anchor
        // decoration (or a legacy mark) wraps its range in one; nested
        // marks (bold inside a comment) shift the click target inward.
        const marked = target.closest('span[data-comment-id]')
        if (!marked) return
        const commentId = marked.getAttribute('data-comment-id')
        if (!commentId) return
        send('tap', { commentId })
    }

    function handleFocusRequest(requestId: string | undefined, payload: unknown): void {
        const { commentId } = (payload ?? {}) as { commentId?: string }
        if (!requestId || !commentId) return
        const range = findCommentRange(editor.state, commentId)
        if (range) {
            editor.chain().setTextSelection(range).scrollIntoView().focus().run()
            send('focus-response', { found: true }, requestId)
        } else {
            send('focus-response', { found: false }, requestId)
        }
    }

    function onMessage(evt: MessageEvent): void {
        if (typeof evt.data !== 'string') return
        let parsed: IncomingMessage
        try {
            parsed = JSON.parse(evt.data) as IncomingMessage
        } catch {
            return
        }
        if (parsed.namespace !== 'comment' || !parsed.type) return
        switch (parsed.type) {
            case 'set-anchors': {
                editor.commands.setCommentAnchors(anchorList(parsed.payload))
                return
            }
            case 'selection-request': {
                const { requestId } = parsed
                if (!requestId) return
                send('selection-response', { selection: commentSelection(editor.state) }, requestId)
                return
            }
            case 'focus-request': {
                handleFocusRequest(parsed.requestId, parsed.payload)
                return
            }
        }
    }

    editor.on('transaction', reportPresence)
    editor.view.dom.addEventListener('click', onDomClick)
    window.addEventListener('message', onMessage)
    document.addEventListener('message', onMessage as EventListener)
    reportPresence()

    return {
        destroy: () => {
            editor.off('transaction', reportPresence)
            editor.view.dom.removeEventListener('click', onDomClick)
            window.removeEventListener('message', onMessage)
            document.removeEventListener('message', onMessage as EventListener)
        },
    }
}
