// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import Collaboration from '@tiptap/extension-collaboration'
import type { Editor as ReactEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { afterEach, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { createCommentPresenceStore } from '~/tinycld/text/hooks/comment-presence-store'
import { createWebCommentBridge } from '~/tinycld/text/hooks/web-comment-bridge'
import {
    anchorForRange,
    type CommentAnchor,
    CommentAnchors,
    commentPresence,
    commentSelection,
    findCommentRange,
} from '~/tinycld/text/lib/editor/comment-anchors'
import { CommentMark } from '~/tinycld/text/lib/editor/comment-mark'

// Comment anchors are Yjs relative positions stored on the comment row and
// drawn as decorations. These tests run real editors bound to Yjs documents:
// the anchor must follow local and remote edits, a read-only editor must be
// able to make one without writing to the document, and an anchor the
// server makes from a legacy mark must resolve the same way.

const editors: Editor[] = []

afterEach(() => {
    for (const editor of editors.splice(0)) editor.destroy()
    document.body.innerHTML = ''
})

function makeEditor(doc: Y.Doc, editable = true): Editor {
    const element = document.createElement('div')
    document.body.appendChild(element)
    const editor = new Editor({
        element,
        editable,
        extensions: [
            StarterKit.configure({ undoRedo: false }),
            CommentMark,
            CommentAnchors,
            Collaboration.configure({ document: doc, field: 'prosemirror' }),
        ],
    })
    editors.push(editor)
    return editor
}

// Two Yjs documents kept in sync, as two clients of one room are.
function linkedDocs(): [Y.Doc, Y.Doc] {
    const a = new Y.Doc()
    const b = new Y.Doc()
    a.on('update', (update: Uint8Array, origin: unknown) => {
        if (origin !== 'peer') Y.applyUpdate(b, update, 'peer')
    })
    b.on('update', (update: Uint8Array, origin: unknown) => {
        if (origin !== 'peer') Y.applyUpdate(a, update, 'peer')
    })
    return [a, b]
}

// "Hello world!" — "world" spans positions 7..12.
function writerWithText(doc: Y.Doc): Editor {
    const editor = makeEditor(doc)
    editor.commands.setContent('<p>Hello world!</p>')
    return editor
}

function anchorFor(editor: Editor, commentId: string, from: number, to: number): CommentAnchor {
    const anchor = anchorForRange(editor.state, from, to)
    if (!anchor) throw new Error('editor is not bound to its Yjs document')
    return { commentId, ...anchor }
}

function commentedText(editor: Editor, commentId: string): string {
    const spans = editor.view.dom.querySelectorAll(`span[data-comment-id="${commentId}"]`)
    return [...spans].map(span => span.textContent ?? '').join('')
}

describe('comment anchors', () => {
    it('draws an anchor over the range it was made from', () => {
        const editor = writerWithText(new Y.Doc())
        editor.commands.setCommentAnchors([anchorFor(editor, 'c1', 7, 12)])

        expect(findCommentRange(editor.state, 'c1')).toEqual({ from: 7, to: 12 })
        expect(commentedText(editor, 'c1')).toBe('world')
    })

    // The screen hands the anchors over from an effect, and every editor
    // transaction re-renders the screen. Re-sending the same anchors must not
    // dispatch, or the effect and the render feed each other without end.
    it('does not dispatch when it is given the anchors it already has', () => {
        const editor = writerWithText(new Y.Doc())
        const anchor = anchorFor(editor, 'c1', 7, 12)
        editor.commands.setCommentAnchors([anchor])
        let transactions = 0
        editor.on('transaction', () => {
            transactions += 1
        })

        editor.commands.setCommentAnchors([{ ...anchor }])
        editor.commands.setCommentAnchors([])
        editor.commands.setCommentAnchors([])

        expect(transactions).toBe(1)
    })

    it('follows a local edit before the range', () => {
        const editor = writerWithText(new Y.Doc())
        editor.commands.setCommentAnchors([anchorFor(editor, 'c1', 7, 12)])

        editor.commands.insertContentAt(1, 'Oh, ')

        expect(findCommentRange(editor.state, 'c1')).toEqual({ from: 11, to: 16 })
        expect(commentedText(editor, 'c1')).toBe('world')
    })

    it('follows a remote edit before the range', () => {
        const [docA, docB] = linkedDocs()
        const editorA = writerWithText(docA)
        const editorB = makeEditor(docB)
        editorA.commands.setCommentAnchors([anchorFor(editorA, 'c1', 7, 12)])

        editorB.commands.insertContentAt(1, 'Oh, ')

        expect(editorA.getText()).toBe('Oh, Hello world!')
        expect(findCommentRange(editorA.state, 'c1')).toEqual({ from: 11, to: 16 })
        expect(commentedText(editorA, 'c1')).toBe('world')
    })

    it('reports an anchor whose text was deleted as anchored but not present', () => {
        const editor = writerWithText(new Y.Doc())
        editor.commands.setCommentAnchors([anchorFor(editor, 'c1', 7, 12)])
        expect(commentPresence(editor.state).present.has('c1')).toBe(true)

        editor.commands.deleteRange({ from: 7, to: 12 })

        const presence = commentPresence(editor.state)
        expect(presence.anchored.has('c1')).toBe(true)
        expect(presence.present.has('c1')).toBe(false)
        expect(findCommentRange(editor.state, 'c1')).toBeNull()
    })

    it('loses an anchor over the whole document when all its text is deleted', () => {
        const editor = writerWithText(new Y.Doc())
        editor.commands.selectAll()
        const selection = commentSelection(editor.state)
        if (!selection) throw new Error('no selection')
        editor.commands.setCommentAnchors([{ commentId: 'c1', ...selection.anchor }])
        expect(commentPresence(editor.state).present.has('c1')).toBe(true)

        editor.commands.deleteSelection()

        // Deleting everything leaves an empty paragraph, which the range
        // may still span; with no text in it the anchor is lost.
        expect(commentPresence(editor.state).present.has('c1')).toBe(false)
    })

    it('still reads a legacy comment mark', () => {
        const editor = writerWithText(new Y.Doc())
        editor
            .chain()
            .setTextSelection({ from: 1, to: 6 })
            .setMark('tinycldComment', { commentId: 'old' })
            .run()

        expect(commentPresence(editor.state).present.has('old')).toBe(true)
        expect(findCommentRange(editor.state, 'old')).toEqual({ from: 1, to: 6 })
        expect(commentedText(editor, 'old')).toBe('Hello')
    })

    // The server converts a legacy mark to positions made with
    // createRelativePositionFromTypeIndex on the paragraph's text, both
    // associated with the character before them (server/comment_anchors.go).
    it('resolves an anchor made the way the server converts a legacy mark', () => {
        const doc = new Y.Doc()
        const editor = writerWithText(doc)
        const paragraph = doc.getXmlFragment('prosemirror').get(0) as Y.XmlElement
        const text = paragraph.get(0) as Y.XmlText
        const encode = (index: number) =>
            btoa(
                String.fromCharCode(
                    ...Y.encodeRelativePosition(
                        Y.createRelativePositionFromTypeIndex(text, index, -1)
                    )
                )
            )

        editor.commands.setCommentAnchors([{ commentId: 'c1', start: encode(6), end: encode(11) }])

        expect(findCommentRange(editor.state, 'c1')).toEqual({ from: 7, to: 12 })
        expect(commentedText(editor, 'c1')).toBe('world')
    })

    it('lets a read-only editor anchor a comment without writing to the document', () => {
        const [docA, docB] = linkedDocs()
        const writer = writerWithText(docA)
        const reader = makeEditor(docB, false)
        const before = Y.encodeStateVector(docB)

        reader.commands.setTextSelection({ from: 7, to: 12 })
        const selection = commentSelection(reader.state)
        if (!selection) throw new Error('no selection')
        const anchor = { commentId: 'c1', ...selection.anchor }
        reader.commands.setCommentAnchors([anchor])

        expect(selection.text).toBe('world')
        expect(Y.encodeStateVector(docB)).toEqual(before)
        expect(commentedText(reader, 'c1')).toBe('world')

        // The anchor travels on the comment row; the writer draws it too.
        writer.commands.setCommentAnchors([anchor])
        expect(commentedText(writer, 'c1')).toBe('world')
    })
})

describe('createWebCommentBridge', () => {
    function bridgeFor(editor: Editor) {
        const presence = createCommentPresenceStore()
        editor.on('transaction', () => presence.set(commentPresence(editor.state)))
        presence.set(commentPresence(editor.state))
        const bridge = createWebCommentBridge({
            tiptapEditor: editor as unknown as ReactEditor,
            tapHandlers: new Set(),
            presence,
        })
        return bridge
    }

    it('returns the selection with its anchor, and null for an empty selection', async () => {
        const editor = writerWithText(new Y.Doc())
        const bridge = bridgeFor(editor)

        editor.commands.setTextSelection(3)
        expect(await bridge.getSelection()).toBeNull()

        editor.commands.setTextSelection({ from: 7, to: 12 })
        const selection = await bridge.getSelection()
        expect(selection?.text).toBe('world')
        expect(selection?.from).toBe(7)
        expect(selection?.to).toBe(12)
    })

    it('draws the anchors it is given and reports their presence', () => {
        const editor = writerWithText(new Y.Doc())
        const bridge = bridgeFor(editor)
        let notified = 0
        bridge.subscribePresence(() => {
            notified += 1
        })

        bridge.setAnchors([anchorFor(editor, 'c1', 7, 12)])

        expect(commentedText(editor, 'c1')).toBe('world')
        expect(bridge.getPresence()?.present.has('c1')).toBe(true)
        expect(notified).toBe(1)
    })

    it('resolves focusComment with false for a comment with no range', async () => {
        const editor = writerWithText(new Y.Doc())
        const bridge = bridgeFor(editor)
        expect(await bridge.focusComment('missing')).toBe(false)
    })
})
